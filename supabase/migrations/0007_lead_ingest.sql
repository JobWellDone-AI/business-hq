-- ============================================================
-- 0007: lead ingest (LaunchControl / Zapier / web forms)
-- Run AFTER 0006, in the Supabase SQL editor (paste top-to-bottom).
--
-- ingest_lead(payload) is the single front door every lead source writes
-- through. The Edge Function supabase/functions/lead-ingest only checks the
-- shared secret and forwards the JSON body here, so all of the logic lives
-- in SQL, runs in one transaction and is testable without Deno.
--
-- What it does, in order:
--   1. Idempotency: an identical payload (md5) returns the first result.
--   2. Contact: match a live contact by any phone (E.164), then by email;
--      otherwise create one. New phones/emails are added, never replaced.
--   3. Deal: match a live deal by normalized APN, else the contact's most
--      recent open deal (not won/lost); otherwise create one in the default
--      pipeline's entry stage.
--   4. Tags: LaunchControl → Zapier → GHL concatenates tags into one string
--      ("tag: wants proposal - 3 tag: realtor referral"); split, strip the
--      "tag:" prefix, normalize, attach. Each new tag fires tag_added rules.
--   5. Log a system activity with the message / conversation text.
--   6. Fire inbound_lead rules.
--
-- Accepted payload keys (all optional except a name or a phone/email):
--   full_name | first_name + last_name, phone | phones[] | phone1..phone3,
--   email, apn, county, state, acreage, property_address, asking_price,
--   tags (string or string[]), message | notes | conversation, campaign,
--   source (default 'launchcontrol')
--
-- pg-safeupdate: every UPDATE/DELETE below has a WHERE clause.
-- ROLLBACK:
--   begin;
--   drop function if exists ingest_lead(jsonb), split_inbound_tags(jsonb), normalize_apn(text);
--   drop table if exists inbound_events;
--   commit;
-- ============================================================

begin;

create table inbound_events (
    id uuid primary key default uuid_generate_v4(),
    source text not null,
    payload jsonb not null,
    payload_hash text not null unique,
    result jsonb,
    error text,
    received_at timestamptz not null default now()
);

create index idx_inbound_events_received on inbound_events(received_at desc);

alter table inbound_events enable row level security;
create policy "auth read inbound_events" on inbound_events
  for select using (auth.role() = 'authenticated');
create policy "auth insert inbound_events" on inbound_events
  for insert with check (auth.role() = 'authenticated');
create policy "auth update inbound_events" on inbound_events
  for update using (auth.role() = 'authenticated');

-- Same rule as normalizeApn() in src/lib/importDeals.ts.
create or replace function normalize_apn(p_raw text)
returns text
language sql
immutable
as $$
  select nullif(upper(regexp_replace(coalesce(p_raw, ''), '[^a-zA-Z0-9]', '', 'g')), '');
$$;

-- "tag: wants proposal - 3 tag: realtor referral" → {"wants proposal - 3","realtor referral"}
-- Accepts a JSON string or array of strings; also splits on , ; and newlines.
create or replace function split_inbound_tags(p_tags jsonb)
returns text[]
language sql
immutable
as $$
  with raw as (
    select value as s from jsonb_array_elements_text(
      case jsonb_typeof(p_tags)
        when 'array' then p_tags
        when 'string' then jsonb_build_array(p_tags)
        else '[]'::jsonb
      end)
  ),
  parts as (
    select regexp_split_to_table(s, '(?i)\s*tag:\s*|[,;\n]+') as t from raw
  )
  select coalesce(array_agg(distinct lower(regexp_replace(btrim(t), '\s+', ' ', 'g'))), '{}')
  from parts
  where btrim(t) <> '';
$$;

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
  v_msg text;
  v_rules integer;
  v_result jsonb;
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
    insert into contacts (full_name, lead_source_id, notes)
    values (coalesce(v_name, 'Unknown (' || v_source || ')'), v_lead_source,
            nullif(btrim(p_payload->>'campaign'), ''))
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
    select id into v_pipeline from pipelines where is_default and not is_archived;
    select id into v_stage from pipeline_stages
    where pipeline_id = v_pipeline and not is_archived
    order by (lower(label) = 'new lead') desc, sort_order limit 1;

    insert into deals (primary_contact_id, pipeline_id, stage_id, apn, county, state, acreage,
                       property_address, asking_price)
    values (v_contact, v_pipeline, v_stage, v_apn,
            nullif(btrim(p_payload->>'county'), ''),
            nullif(upper(btrim(p_payload->>'state')), ''),
            nullif(regexp_replace(coalesce(p_payload->>'acreage', ''), '[^0-9.]', '', 'g'), '')::numeric,
            nullif(btrim(p_payload->>'property_address'), ''),
            nullif(regexp_replace(coalesce(p_payload->>'asking_price', ''), '[^0-9.]', '', 'g'), '')::numeric)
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
      property_address = coalesce(property_address, nullif(btrim(p_payload->>'property_address'), ''))
    where id = v_deal;
  end if;

  if not exists (select 1 from deal_contacts where deal_id = v_deal and contact_id = v_contact) then
    insert into deal_contacts (deal_id, contact_id, role_on_title) values (v_deal, v_contact, 'owner');
  end if;

  -- 5. activity (before tags so rules see the touch)
  v_msg := coalesce(nullif(btrim(p_payload->>'message'), ''),
                    nullif(btrim(p_payload->>'conversation'), ''),
                    nullif(btrim(p_payload->>'notes'), ''));
  insert into activities (deal_id, contact_id, activity_type, channel, summary, details)
  values (v_deal, v_contact, 'note', 'system',
          'Inbound lead via ' || v_source
            || coalesce(' — ' || nullif(btrim(p_payload->>'campaign'), ''), ''),
          v_msg);

  -- 4. tags (each new attachment fires tag_added rules via trigger)
  v_tags := split_inbound_tags(coalesce(p_payload->'tags', p_payload->'tag'));
  foreach v_tag in array v_tags loop
    insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag(v_tag))
    on conflict do nothing;
  end loop;

  -- 6. inbound_lead rules
  v_rules := fire_automation('inbound_lead', v_deal, p_payload);

  v_result := jsonb_build_object(
    'contact_id', v_contact, 'deal_id', v_deal,
    'created_contact', v_new_contact, 'created_deal', v_new_deal,
    'tags', to_jsonb(v_tags), 'inbound_rules_run', v_rules);

  insert into inbound_events (source, payload, payload_hash, result)
  values (v_source, p_payload, v_hash, v_result)
  on conflict (payload_hash) do update set result = excluded.result
  where inbound_events.payload_hash = excluded.payload_hash;

  return v_result;
end;
$$;

-- The Edge Function calls this with the service-role key. Logged-in users may
-- also call it (e.g. a future "paste a lead" box); anon never can.
revoke all on function ingest_lead(jsonb) from public, anon;
grant execute on function ingest_lead(jsonb) to authenticated, service_role;

commit;
