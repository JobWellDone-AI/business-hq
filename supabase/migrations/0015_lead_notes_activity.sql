-- ============================================================
-- 0015_lc_notes_activity.sql
-- ============================================================
-- What: ingest_lead() logs the LaunchControl "Notes" field as its own activity
-- ("LaunchControl note", channel note) and no longer stores the SMS thread
-- (message / conversation) on the inbound-lead activity. A note already logged
-- on the deal word-for-word is not logged again, since LaunchControl re-sends
-- it with every push.
-- Why: the owner wanted the LaunchControl note in the CRM, not the message history.
-- 0007's coalesce(message, conversation, notes) logged the thread and dropped
-- the note whenever the lead had messages, which is almost always.
-- Rollback: re-run the ingest_lead body from 0013.
-- ============================================================
begin;

-- ingest_lead as of 0013. Changes are marked "0015".
create or replace function ingest_lead(p_payload jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_source text := lower(coalesce(nullif(btrim(p_payload->>'source'), ''), 'launchcontrol'));
  v_hash text := md5(p_payload::text);
  v_prev jsonb;
  v_name text;
  v_phones text[];
  v_phone text;
  v_e164 text;
  v_email text := lower(nullif(btrim(p_payload->>'email'), ''));
  v_apn text := nullif(btrim(p_payload->>'apn'), '');
  v_contact uuid;
  v_deal uuid;
  v_new_contact boolean := false;
  v_new_deal boolean := false;
  v_lead_source uuid;
  v_pipeline uuid;
  v_stage uuid;
  v_tags text[];
  v_tag text;
  v_rules integer;
  v_result jsonb;
  v_route lead_routes%rowtype;   -- 0013
  v_routed boolean := false;     -- 0013: deal was placed or moved by a route
  v_proposal numeric;               -- 0013
  v_won_lost boolean;            -- 0013
  v_note text;                   -- 0015
  v_note_summary constant text := 'LaunchControl note';  -- 0015
begin
  -- 1. idempotency
  select result into v_prev from inbound_events where payload_hash = v_hash and result is not null;
  if found then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  -- 2. contact
  v_name := coalesce(
    nullif(btrim(p_payload->>'full_name'), ''),
    nullif(btrim(concat_ws(' ', nullif(btrim(p_payload->>'first_name'), ''),
                                nullif(btrim(p_payload->>'last_name'), ''))), ''));

  select array_agg(x) into v_phones from (
    select btrim(x) as x from jsonb_array_elements_text(
      case jsonb_typeof(p_payload->'phones') when 'array' then p_payload->'phones' else '[]'::jsonb end) x
    union all select p_payload->>'phone'
    union all select p_payload->>'phone1'
    union all select p_payload->>'phone2'
    union all select p_payload->>'phone3'
  ) q where nullif(btrim(x), '') is not null;
  v_phones := coalesce(v_phones, '{}');

  if v_name is null and cardinality(v_phones) = 0 and v_email is null then
    raise exception 'ingest_lead: payload needs a name, phone or email';
  end if;

  foreach v_phone in array v_phones loop
    v_e164 := normalize_phone_e164(v_phone);
    if v_e164 is not null and v_contact is null then
      select cp.contact_id into v_contact
      from contact_phones cp join contacts s on s.id = cp.contact_id
      where cp.phone_e164 = v_e164 and cp.deleted_at is null and s.deleted_at is null
      order by s.created_at limit 1;
    end if;
  end loop;

  if v_contact is null and v_email is not null then
    select ce.contact_id into v_contact
    from contact_emails ce join contacts s on s.id = ce.contact_id
    where ce.email = v_email and ce.deleted_at is null and s.deleted_at is null
    order by s.created_at limit 1;
  end if;

  select id into v_lead_source from lookup_values
  where category = 'lead_source'
    and lower(regexp_replace(label, '\s', '', 'g')) = regexp_replace(v_source, '\s', '', 'g');

  if v_contact is null then
    insert into contacts (full_name, lead_source_id)
    values (coalesce(v_name, 'Unknown (' || v_source || ')'), v_lead_source)
    returning id into v_contact;
    v_new_contact := true;
  end if;

  -- add any phones/emails this contact doesn't have yet (first becomes primary if none)
  foreach v_phone in array v_phones loop
    v_e164 := normalize_phone_e164(v_phone);
    if not exists (select 1 from contact_phones
                   where contact_id = v_contact and deleted_at is null
                     and (phone_e164 = v_e164 or (v_e164 is null and raw = btrim(v_phone)))) then
      insert into contact_phones (contact_id, phone_e164, raw, is_primary, source)
      values (v_contact, v_e164, btrim(v_phone),
              not exists (select 1 from contact_phones
                          where contact_id = v_contact and is_primary and deleted_at is null),
              v_source);
    end if;
  end loop;

  if v_email is not null and not exists (
      select 1 from contact_emails where contact_id = v_contact and email = v_email and deleted_at is null) then
    insert into contact_emails (contact_id, email, is_primary, source)
    values (v_contact, v_email,
            not exists (select 1 from contact_emails
                        where contact_id = v_contact and is_primary and deleted_at is null),
            v_source);
  end if;

  -- keep the legacy columns filled (ContactsTab and older desktop builds still
  -- read them), same as syncLegacyContactColumns() in src/lib/contacts.ts;
  -- the 0005 sync trigger matches the existing channel rows, so no duplicates
  update contacts s set
    primary_phone = (select raw from contact_phones where contact_id = s.id and deleted_at is null
                     order by is_primary desc, created_at limit 1),
    secondary_phone = (select raw from contact_phones where contact_id = s.id and deleted_at is null
                       order by is_primary desc, created_at offset 1 limit 1),
    email = (select email from contact_emails where contact_id = s.id and deleted_at is null
             order by is_primary desc, created_at limit 1)
  where s.id = v_contact;

  -- 0013: tags first, so the route can pick the deal's pipeline/stage
  v_tags := split_inbound_tags(coalesce(p_payload->'tags', p_payload->'tag'));
  v_route := lead_route_for(v_tags);

  -- 3. deal
  if normalize_apn(v_apn) is not null then
    select id into v_deal from deals
    where deleted_at is null and normalize_apn(apn) = normalize_apn(v_apn)
    order by created_at limit 1;
  end if;

  if v_deal is null and not v_new_contact then
    select d.id into v_deal
    from deals d left join pipeline_stages ps on ps.id = d.stage_id
    where d.deleted_at is null
      and not coalesce(ps.is_won or ps.is_lost, false)
      and (d.primary_contact_id = v_contact
           or exists (select 1 from deal_contacts ds where ds.deal_id = d.id and ds.contact_id = v_contact))
    order by d.created_at desc limit 1;
  end if;

  if v_deal is null then
    if v_route.id is not null then
      -- 0013: the route decides where a new deal starts
      v_stage := v_route.stage_id;
      select pipeline_id into v_pipeline from pipeline_stages where id = v_stage;
      v_routed := true;
    else
      select id into v_pipeline from pipelines where is_default and not is_archived;
      select id into v_stage from pipeline_stages
      where pipeline_id = v_pipeline and not is_archived
      order by (lower(label) = 'new lead') desc, sort_order limit 1;
    end if;

    insert into deals (primary_contact_id, pipeline_id, stage_id, apn, county, state, acreage,
                       property_address, asking_price, campaign)
    values (v_contact, v_pipeline, v_stage, v_apn,
            nullif(btrim(p_payload->>'county'), ''),
            nullif(upper(btrim(p_payload->>'state')), ''),
            nullif(regexp_replace(coalesce(p_payload->>'acreage', ''), '[^0-9.]', '', 'g'), '')::numeric,
            nullif(btrim(p_payload->>'property_address'), ''),
            nullif(regexp_replace(coalesce(p_payload->>'asking_price', ''), '[^0-9.]', '', 'g'), '')::numeric,
            nullif(btrim(p_payload->>'campaign'), ''))
    returning id into v_deal;
    v_new_deal := true;
  else
    -- fill blanks only; never overwrite what a human entered
    update deals set
      apn = coalesce(apn, v_apn),
      county = coalesce(county, nullif(btrim(p_payload->>'county'), '')),
      state = coalesce(state, nullif(upper(btrim(p_payload->>'state')), '')),
      acreage = coalesce(acreage,
        nullif(regexp_replace(coalesce(p_payload->>'acreage', ''), '[^0-9.]', '', 'g'), '')::numeric),
      property_address = coalesce(property_address, nullif(btrim(p_payload->>'property_address'), '')),
      campaign = coalesce(campaign, nullif(btrim(p_payload->>'campaign'), ''))
    where id = v_deal;

    -- 0013: a repeat lead only moves FORWARD out of the fallback pipeline
    -- (e.g. 01. Leads → Acquisitions), never back out of a later pipeline
    if v_route.id is not null and not v_route.is_fallback
       and (select d.pipeline_id from deals d where d.id = v_deal) = (
             select ps.pipeline_id from lead_routes lr join pipeline_stages ps on ps.id = lr.stage_id
             where lr.is_fallback and lr.is_active)
       and (select d.stage_id from deals d where d.id = v_deal) is distinct from v_route.stage_id then
      update deals set stage_id = v_route.stage_id,
             pipeline_id = (select pipeline_id from pipeline_stages where id = v_route.stage_id)
        where id = v_deal;
      v_routed := true;
    end if;
  end if;

  if not exists (select 1 from deal_contacts where deal_id = v_deal and contact_id = v_contact) then
    insert into deal_contacts (deal_id, contact_id, role_on_title) values (v_deal, v_contact, 'owner');
  end if;

  -- 5. activity (before tags so rules see the touch)
  -- 0015: the message history (message / conversation) is no longer stored;
  -- the note is logged as its own activity below.
  insert into activities (deal_id, contact_id, activity_type, channel, summary)
  values (v_deal, v_contact, 'note', 'system',
          'Inbound lead via ' || v_source
            || coalesce(' — ' || nullif(btrim(p_payload->>'campaign'), ''), ''));

  -- 0015: the LaunchControl note, once per deal (every push re-sends it)
  v_note := nullif(btrim(p_payload->>'notes'), '');
  if v_note is not null and not exists (
      select 1 from activities
      where deal_id = v_deal and activity_type = 'note' and channel = 'note'
        and summary = v_note_summary and details = v_note) then
    insert into activities (deal_id, contact_id, activity_type, channel, summary, details)
    values (v_deal, v_contact, 'note', 'note', v_note_summary, v_note);
  end if;

  -- 4. tags (each new attachment fires tag_added rules via trigger)
  foreach v_tag in array v_tags loop
    insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag(v_tag))
    on conflict do nothing;
  end loop;

  -- 0013: route extras — record the LaunchControl proposal, start the cadence
  if v_routed then
    if v_route.record_proposal is not null then
      v_proposal := nullif(regexp_replace(coalesce(p_payload->>'proposal_amount', p_payload->>'proposal',
                                                p_payload->>'proposal_price', ''), '[^0-9.]', '', 'g'), '')::numeric;
      if v_proposal is not null then
        insert into proposals (deal_id, proposal_amount, proposal_status, notes)
        values (v_deal, v_proposal, v_route.record_proposal, 'From LaunchControl');
        update deals set proposal_price = coalesce(proposal_price, v_proposal) where id = v_deal;
      else
        insert into activities (deal_id, contact_id, activity_type, channel, summary)
        values (v_deal, v_contact, 'note', 'system',
                case v_route.record_proposal when 'declined' then 'Proposal declined in LaunchControl (amount unknown)'
                     else 'Proposal made in LaunchControl (amount unknown)' end);
      end if;
    end if;

    select coalesce(ps.is_won or ps.is_lost, false) into v_won_lost
      from deals d left join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
    if v_route.cadence_id is not null and not coalesce(v_won_lost, false) then
      perform enroll_deal(v_deal, v_route.cadence_id);
    end if;
  end if;

  -- 6. inbound_lead rules
  v_rules := fire_automation('inbound_lead', v_deal, p_payload);

  v_result := jsonb_build_object(
    'contact_id', v_contact, 'deal_id', v_deal,
    'created_contact', v_new_contact, 'created_deal', v_new_deal,
    'tags', to_jsonb(v_tags), 'inbound_rules_run', v_rules,
    'route', case when v_route.id is null then null
                  when v_route.is_fallback then 'fallback'
                  else v_route.tag end,
    'routed', v_routed);

  insert into inbound_events (source, payload, payload_hash, result)
  values (v_source, p_payload, v_hash, v_result)
  on conflict (payload_hash) do update set result = excluded.result
  where inbound_events.payload_hash = excluded.payload_hash;

  return v_result;
end;
$$;

commit;
