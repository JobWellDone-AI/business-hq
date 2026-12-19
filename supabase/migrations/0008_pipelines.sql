-- ============================================================
-- 0008: GHL pipelines, deal campaign, external refs
-- Run AFTER 0007, in the Supabase SQL editor (paste top-to-bottom).
--
-- What this does:
--   1. deals.campaign (LaunchControl campaign / "which list it came from"),
--      deals.date_mailed, and external_ref on deals / contacts / activities /
--      tasks (unique when set) so imports from GHL — or any other system —
--      can be re-run without duplicating anything.
--   2. Recreates the original 7 GHL pipelines with their stages, in GHL order,
--      with won / lost / contract flags.
--   3. Makes "02. Acquisitions" the default pipeline.
--   4. Moves every deal in the old "Land Acquisition" pipeline to the closest
--      GHL stage (mapping table below), then archives Land Acquisition.
--      Those moves are marked as backfill in deal_stage_history so they don't
--      show up as today's funnel activity.
--   5. Keeps the legacy pipeline_stage_id mirror working: the new default
--      pipeline's stage labels are added to lookup_values, and the 0005 sync
--      trigger no longer CLEARS a deal's stage when a legacy label has no
--      match (it leaves the stage alone instead).
--   6. ingest_lead() now stores the campaign on the deal (was contact notes).
--
-- Stage mapping (Land Acquisition → GHL). Unlisted / renamed stages → Needs Comp:
--   New Lead, Contacted, Due Diligence      → 02. Acquisitions › Needs Comp
--   Proposal To Make                           → 02. Acquisitions › Ready for Proposal
--   Proposal Sent                              → 02. Acquisitions › Proposal Presented
--   Negotiating                             → 02. Acquisitions › Counter-Proposal Received
--   Verbal Acceptance                       → 02. Acquisitions › Verbal Acceptance
--   Under Contract                          → 02. Acquisitions › Contract Signed
--   Marketing                               → 05. Dispositions › Property Listed
--   Buyer Under Contract                    → 05. Dispositions › Proposal Accepted
--   Closed                                  → 05. Dispositions › Sold
--   Dead                                    → 02. Acquisitions › Trashed
--
-- pg-safeupdate: every UPDATE/DELETE below has a WHERE clause.
-- Runs in one transaction: any error rolls the whole migration back.
--
-- ROLLBACK (before any GHL import or new data lands in the new pipelines):
--   begin;
--   update pipelines set is_default = false where is_default;
--   update pipelines set is_default = true, is_archived = false where name = 'Land Acquisition';
--   update pipeline_stages set is_archived = false
--     where pipeline_id = (select id from pipelines where name = 'Land Acquisition');
--   -- moved deals keep their GHL stage; move back with the mapping reversed if needed
--   commit;
-- ============================================================

begin;

-- ============================================================
-- 1. Columns
-- ============================================================
alter table deals
    add column campaign text,
    add column date_mailed date,
    add column external_ref text;
alter table contacts    add column external_ref text;
alter table activities add column external_ref text;
alter table tasks      add column external_ref text;

create unique index uq_deals_external_ref      on deals(external_ref)      where external_ref is not null;
create unique index uq_contacts_external_ref    on contacts(external_ref)    where external_ref is not null;
create unique index uq_activities_external_ref on activities(external_ref) where external_ref is not null;
create unique index uq_tasks_external_ref      on tasks(external_ref)      where external_ref is not null;
create index idx_deals_campaign on deals(campaign) where deleted_at is null;

-- ============================================================
-- 2. GHL pipelines + stages
-- ============================================================
create temporary table ghl_stage_seed (
    pipeline text, p_order int, label text, s_order int,
    is_won boolean default false, is_lost boolean default false, is_contract boolean default false
) on commit drop;

insert into ghl_stage_seed (pipeline, p_order, label, s_order, is_won, is_lost, is_contract) values
('01. Leads', 10, 'Hot lead', 10, false, false, false),
('01. Leads', 10, 'Warm lead', 20, false, false, false),
('01. Leads', 10, 'Cool lead - Nurturing', 30, false, false, false),
('01. Leads', 10, 'Trash', 40, false, true, false),
('01. Leads', 10, 'Won', 50, true, false, false),
('02. Acquisitions', 20, 'Needs Comp', 10, false, false, false),
('02. Acquisitions', 20, 'Ready for Proposal', 20, false, false, false),
('02. Acquisitions', 20, 'Needs Realtor Opinion', 30, false, false, false),
('02. Acquisitions', 20, 'Proposal Presented', 40, false, false, false),
('02. Acquisitions', 20, 'Verbal Acceptance', 50, false, false, false),
('02. Acquisitions', 20, 'Counter-Proposal Received', 60, false, false, false),
('02. Acquisitions', 20, 'Additional Info Requested', 70, false, false, false),
('02. Acquisitions', 20, 'Contract Signed', 80, false, false, true),
('02. Acquisitions', 20, 'Couldn''t Agree On Number - Drip', 90, false, false, false),
('02. Acquisitions', 20, 'Trashed', 100, false, true, false),
('03. Due Diligence', 30, 'Final Due Diligence', 10, false, false, false),
('03. Due Diligence', 30, 'Renegotiation', 20, false, false, false),
('03. Due Diligence', 30, 'Closing Scheduled', 30, false, false, false),
('03. Due Diligence', 30, 'Deal Cancelled', 40, false, true, false),
('04. Value Add Opportunities', 40, 'New Value Add', 10, false, false, false),
('04. Value Add Opportunities', 40, 'Opportunity (Underwriting)', 20, false, false, false),
('04. Value Add Opportunities', 40, 'Gathering Cost Estimates', 30, false, false, false),
('04. Value Add Opportunities', 40, 'Improvements in Progress', 40, false, false, false),
('05. Dispositions', 50, 'Pre-Listing Stage', 10, false, false, false),
('05. Dispositions', 50, 'Property Listed', 20, false, false, false),
('05. Dispositions', 50, 'Proposal Accepted', 30, false, false, false),
('05. Dispositions', 50, 'Closing Scheduled', 40, false, false, false),
('05. Dispositions', 50, 'Sold', 50, true, false, false),
('Realtor Referrals', 60, 'Prospect', 10, false, false, false),
('Realtor Referrals', 60, 'Introduction Made', 20, false, false, false),
('Realtor Referrals', 60, 'Listing Agreement Signed', 30, false, false, false),
('Realtor Referrals', 60, 'Closed', 40, true, false, false),
('Subdivides/Entitlements', 70, 'New Lead', 10, false, false, false),
('Subdivides/Entitlements', 70, 'Proposal Sent', 20, false, false, false),
('Subdivides/Entitlements', 70, 'Negotiating', 30, false, false, false),
('Subdivides/Entitlements', 70, 'Deal Won', 40, true, false, false);

-- re-runnable: existing pipelines/stages with the same names are reused
insert into pipelines (name, sort_order)
select distinct pipeline, p_order from ghl_stage_seed
on conflict (name) do update set is_archived = false, sort_order = excluded.sort_order
where pipelines.name = excluded.name;

insert into pipeline_stages (pipeline_id, label, sort_order, is_won, is_lost, is_contract)
select p.id, s.label, s.s_order, s.is_won, s.is_lost, s.is_contract
from ghl_stage_seed s join pipelines p on p.name = s.pipeline
on conflict (pipeline_id, label) do nothing;

-- ============================================================
-- 3. Default pipeline → 02. Acquisitions
-- ============================================================
update pipelines set is_default = false where is_default and name <> '02. Acquisitions';
update pipelines set is_default = true where name = '02. Acquisitions';

-- legacy mirror: let the 0005 transition trigger resolve the new stage labels
insert into lookup_values (category, label, sort_order)
select 'pipeline_stage', s.label, 1000 + s.s_order
from ghl_stage_seed s where s.pipeline = '02. Acquisitions'
on conflict (category, label) do nothing;

-- ============================================================
-- 4. Legacy sync: never CLEAR a stage because a legacy label has no match
-- ============================================================
create or replace function sync_legacy_deal_stage()
returns trigger
language plpgsql
as $$
declare
  legacy_changed boolean;
  stage_changed  boolean;
  v_legacy_id    uuid;
  v_pipeline     uuid;
  v_stage        uuid;
begin
  if tg_op = 'INSERT' then
    legacy_changed := new.pipeline_stage_id is not null and new.stage_id is null;
    stage_changed  := new.stage_id is not null and new.pipeline_stage_id is null;
  else
    legacy_changed := new.pipeline_stage_id is distinct from old.pipeline_stage_id
                      and new.stage_id is not distinct from old.stage_id;
    stage_changed  := new.stage_id is distinct from old.stage_id
                      and new.pipeline_stage_id is not distinct from old.pipeline_stage_id;
  end if;

  if legacy_changed then
    if new.pipeline_stage_id is null then
      new.pipeline_id := null;
      new.stage_id := null;
    else
      select ps.pipeline_id, ps.id into v_pipeline, v_stage
      from lookup_values lv
      join pipeline_stages ps on lower(ps.label) = lower(lv.label) and not ps.is_archived
      join pipelines p        on p.id = ps.pipeline_id and p.is_default
      where lv.id = new.pipeline_stage_id;
      -- 0008: an old label with no match in the default pipeline leaves the stage as is
      if found then
        new.pipeline_id := v_pipeline;
        new.stage_id := v_stage;
      end if;
    end if;
  elsif stage_changed then
    select lv.id into v_legacy_id
    from pipeline_stages ps
    join pipelines p     on p.id = ps.pipeline_id and p.is_default
    join lookup_values lv on lv.category = 'pipeline_stage' and lower(lv.label) = lower(ps.label)
    where ps.id = new.stage_id;
    if found then
      new.pipeline_stage_id := v_legacy_id;
    elsif new.stage_id is null then
      new.pipeline_stage_id := null;
    end if;
    if new.stage_id is not null and new.pipeline_id is null then
      select ps.pipeline_id into new.pipeline_id from pipeline_stages ps where ps.id = new.stage_id;
    end if;
  end if;
  return new;
end;
$$;

-- ============================================================
-- 5. Move Land Acquisition deals onto GHL stages, then archive it
-- ============================================================
create temporary table land_acq_map (old_label text primary key, pipeline text, stage text) on commit drop;
insert into land_acq_map values
('new lead', '02. Acquisitions', 'Needs Comp'),
('contacted', '02. Acquisitions', 'Needs Comp'),
('due diligence', '02. Acquisitions', 'Needs Comp'),
('proposal to make', '02. Acquisitions', 'Ready for Proposal'),
('proposal sent', '02. Acquisitions', 'Proposal Presented'),
('negotiating', '02. Acquisitions', 'Counter-Proposal Received'),
('verbal acceptance', '02. Acquisitions', 'Verbal Acceptance'),
('under contract', '02. Acquisitions', 'Contract Signed'),
('marketing', '05. Dispositions', 'Property Listed'),
('buyer under contract', '05. Dispositions', 'Proposal Accepted'),
('closed', '05. Dispositions', 'Sold'),
('dead', '02. Acquisitions', 'Trashed');

update deals d set
  pipeline_id = tgt.pipeline_id,
  stage_id = tgt.stage_id
from (
  select d2.id as deal_id, ps_new.pipeline_id, ps_new.id as stage_id
  from deals d2
  join pipelines old_p on old_p.id = d2.pipeline_id and old_p.name = 'Land Acquisition'
  left join pipeline_stages ps_old on ps_old.id = d2.stage_id
  left join land_acq_map m on m.old_label = lower(ps_old.label)
  join pipelines p_new on p_new.name = coalesce(m.pipeline, '02. Acquisitions')
  join pipeline_stages ps_new on ps_new.pipeline_id = p_new.id
                              and ps_new.label = coalesce(m.stage, 'Needs Comp')
) tgt
where d.id = tgt.deal_id;

-- deals that never had a pipeline (pre-0005 rows) land in Needs Comp too
update deals d set
  pipeline_id = (select id from pipelines where name = '02. Acquisitions'),
  stage_id = (select ps.id from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
              where p.name = '02. Acquisitions' and ps.label = 'Needs Comp')
where d.pipeline_id is null and d.deleted_at is null;

-- these moves are a re-mapping, not real pipeline activity (now() is fixed per transaction)
update deal_stage_history set is_backfill = true
where changed_at = now();

update pipeline_stages set is_archived = true
where pipeline_id = (select id from pipelines where name = 'Land Acquisition');
update pipelines set is_archived = true where name = 'Land Acquisition';

-- ============================================================
-- 6. ingest_lead(): campaign is stored on the deal
-- ============================================================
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

commit;
