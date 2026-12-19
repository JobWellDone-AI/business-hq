-- 0019_business_model.sql
-- WHAT: turns the engine's original real-estate schema (0001–0018) into the
--   generic business model this CRM ships with:
--   - new `companies` table (optional: a business a deal or person belongs to);
--     contacts gain company, job title, role and LinkedIn
--   - deals: company, service, needs, budget, timeline, a one-time amount, a
--     monthly amount, a term in months and a generated total value; every
--     real-estate column (APN, acreage, county, property, prices, spread,
--     realtor, title) is dropped
--   - proposals: one-time amount + monthly amount + term + document link
--   - buyers, buyer_interest, realtors, title_companies and the old views go
--   - generic lookups (services, industries, lead sources, task types),
--     pipelines (Sales, Customers), call outcomes and a fallback lead route
--   - business_time_zone(): wait steps use the owner's time zone
--   - functions that read deal fields are rewritten, and ingest_lead() (the
--     webhook front door, used by supabase/functions/lead-ingest) is rebuilt
--     for generic leads: person, company, deal, tags, notes, amount
--   - notifications join Supabase Realtime (the bell updates live)
--   - only owners/admins change roles or deactivate people; one owner stays
--   - team hardening: invites expire after 15 minutes, people edit only their
--     own profile (owners/admins: anyone's), time zones must be real
--   The old reporting views are dropped (they read real-estate columns).
-- WHY: one schema that any business can start from; setup/customization adds
--   the business's own words, stages and fields on top (0020+).
-- ROLLBACK: none in place (columns and tables are dropped). It runs on a fresh,
--   empty database during setup.

begin;

-- ============================================================
-- 1. Old views and functions that the column drops would break
-- ============================================================
drop view if exists deal_financials;
drop view if exists reporting.cracks;
drop view if exists reporting.weekly_kpis;
drop view if exists reporting.team_activity_weekly;
drop view if exists reporting.pipeline_snapshot;
drop view if exists reporting.proposal_log;
drop view if exists reporting.deal_overview;

drop function if exists ingest_lead(jsonb);
drop function if exists normalize_apn(text);

-- ============================================================
-- 2. Companies
-- ============================================================
-- "https://www.Acme.com/about" -> "acme.com": the dedupe key for websites.
create or replace function company_domain(p_raw text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(
    regexp_replace(
      regexp_replace(lower(btrim(coalesce(p_raw, ''))), '^[a-z]+://', ''),
      '^www\.|[/?#:].*$', '', 'g'),
    '')
$$;

create table companies (
    id uuid primary key default uuid_generate_v4(),
    name text not null check (btrim(name) <> ''),
    website text,
    domain text generated always as (company_domain(website)) stored,
    industry_id uuid references lookup_values(id),
    employee_band text check (employee_band in ('1-9', '10-24', '25-49', '50-99', '100-249', '250+')),
    revenue_band text check (revenue_band in ('<$500K', '$500K-$1M', '$1M-$5M', '$5M-$20M', '$20M+')),
    phone text,
    address text,
    city text,
    state text,
    zip text,
    linkedin_url text,
    lead_source_id uuid references lookup_values(id),
    notes text,
    custom_fields jsonb not null default '{}' check (jsonb_typeof(custom_fields) = 'object'),
    external_ref text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);
comment on table companies is 'An organization the business works with (optional). Contacts (people) and deals can hang off it.';
comment on column companies.domain is 'Normalized website (company_domain): the dedupe key for imports and inbound leads.';

create unique index uq_companies_domain on companies(domain) where deleted_at is null and domain is not null;
create unique index uq_companies_external_ref on companies(external_ref) where external_ref is not null;
create index idx_companies_name on companies(lower(name)) where deleted_at is null;
create index idx_companies_custom_fields on companies using gin (custom_fields);

create trigger trg_companies_updated before update on companies
  for each row execute function set_updated_at();

alter table companies enable row level security;
create policy "auth read companies" on companies
  for select using (auth.role() = 'authenticated');
create policy "auth insert companies" on companies
  for insert with check (auth.role() = 'authenticated');
create policy "auth update companies" on companies
  for update using (auth.role() = 'authenticated');
create policy "auth delete companies" on companies
  for delete using (auth.role() = 'authenticated');
create policy "active team only" on public.companies as restrictive for all to authenticated
  using ((select public.is_active_member()))
  with check ((select public.is_active_member()));

-- ============================================================
-- 3. Contacts: people, optionally at a company
-- ============================================================
alter table contacts
    add column company_id uuid references companies(id) on delete set null,
    add column job_title text,
    add column contact_role text
        check (contact_role in ('decision_maker', 'champion', 'influencer', 'gatekeeper', 'user', 'other')),
    add column linkedin_url text;
create index idx_contacts_company on contacts(company_id) where deleted_at is null;
comment on column contacts.contact_role is 'decision_maker | champion | influencer | gatekeeper | user | other';

alter table deal_contacts rename column role_on_title to role;

-- ============================================================
-- 4. Deals: business fields in, real-estate fields out
-- ============================================================
alter table deals drop column projected_gross_spread;
alter table deals
    drop column realtor_id,
    drop column title_company_id,
    drop column property_type_id,
    drop column county,
    drop column state,
    drop column apn,
    drop column acreage,
    drop column property_address,
    drop column property_description,
    drop column asking_price,
    drop column proposal_price,
    drop column estimated_resale_price,
    drop column buy_price,
    drop column sell_price,
    drop column assignment_fee;

alter table deals rename column deal_strategy_id to service_id;
alter table deals rename constraint deals_deal_strategy_id_fkey to deals_service_id_fkey;

alter table deals
    add column company_id uuid references companies(id) on delete set null,
    add column needs text,
    add column budget numeric(12,2),
    add column timeline text,
    add column one_time_amount numeric(12,2),
    add column monthly_amount numeric(12,2),
    add column term_months integer check (term_months >= 0),
    add column lost_reason text;
alter table deals
    add column total_value numeric(14,2) generated always as (
        case when one_time_amount is null and monthly_amount is null then null
             else coalesce(one_time_amount, 0) + coalesce(monthly_amount, 0) * coalesce(term_months, 0) end
    ) stored;
create index idx_deals_company on deals(company_id) where deleted_at is null;
comment on column deals.service_id is 'lookup_values category ''service'': what the deal is for (a product, service or package).';
comment on column deals.total_value is 'Generated: one_time_amount + monthly_amount * term_months.';

-- ============================================================
-- 5. Proposals: one-time + monthly + term
-- ============================================================
alter table proposals rename column proposal_amount to one_time_amount;
alter table proposals alter column one_time_amount drop not null;
alter table proposals
    add column monthly_amount numeric(12,2),
    add column term_months integer check (term_months >= 0),
    add column document_url text,
    add constraint proposals_has_price check (one_time_amount is not null or monthly_amount is not null);

-- Deleting the proposal a deal's price came from falls back to the latest
-- remaining proposal (replaces the 0012 proposal_price version).
create or replace function trg_proposal_after_delete()
returns trigger
language plpgsql
as $$
declare p proposals%rowtype;
begin
  if old.deal_id is not null then
    select * into p from proposals o where o.deal_id = old.deal_id
      order by o.proposal_date desc, o.created_at desc limit 1;
    update deals d
      set one_time_amount = p.one_time_amount, monthly_amount = p.monthly_amount,
          term_months = coalesce(p.term_months, d.term_months)
      where d.id = old.deal_id
        and d.one_time_amount is not distinct from old.one_time_amount
        and d.monthly_amount is not distinct from old.monthly_amount;
  end if;
  return null;
end;
$$;

-- ============================================================
-- 6. Real-estate tables
-- ============================================================
drop table buyer_interest;
drop table buyers;
drop table realtors;
drop table title_companies;

-- ============================================================
-- 7. Custom fields can live on companies too
-- ============================================================
alter table field_definitions drop constraint field_definitions_entity_check;
update field_definitions set entity = 'contact' where entity = 'seller';
alter table field_definitions add constraint field_definitions_entity_check
    check (entity in ('company', 'contact', 'deal'));

-- ============================================================
-- 8. Lookups (starter lists: Settings → Lookups, or setup's 0020, replaces them)
-- ============================================================
delete from lookup_values where category in ('deal_strategy', 'property_type', 'lead_source', 'pipeline_stage');
-- 'Follow Up' stays: the seeded cadence steps and the app point at it.
delete from lookup_values where category = 'task_type' and label <> 'Follow Up';

insert into lookup_values (category, label, sort_order, is_default) values
('service', 'Main product / service', 10, true),
('service', 'Other', 90, true),
('industry', 'Construction & trades', 10, true),
('industry', 'Home services', 20, true),
('industry', 'Professional services', 30, true),
('industry', 'Healthcare', 40, true),
('industry', 'Restaurants & hospitality', 50, true),
('industry', 'Retail', 60, true),
('industry', 'Real estate', 70, true),
('industry', 'Manufacturing', 80, true),
('industry', 'Technology', 90, true),
('industry', 'Education', 100, true),
('industry', 'Nonprofit', 110, true),
('industry', 'Government', 120, true),
('industry', 'Other', 130, true),
('lead_source', 'Website', 10, true),
('lead_source', 'Referral', 20, true),
('lead_source', 'Google search', 30, true),
('lead_source', 'Social media', 40, true),
('lead_source', 'Paid ads', 50, true),
('lead_source', 'Phone call', 60, true),
('lead_source', 'Walk-in', 70, true),
('lead_source', 'Repeat customer', 80, true),
('lead_source', 'Event', 90, true),
('lead_source', 'Cold outreach', 100, true),
('lead_source', 'Other', 110, true),
('task_type', 'Call', 20, true),
('task_type', 'Email', 30, true),
('task_type', 'Meeting', 40, true),
('task_type', 'Send proposal', 50, true),
('task_type', 'To-do', 60, true);

-- ============================================================
-- 9. Pipelines, call outcomes, routes (fresh database: no deals yet)
-- ============================================================
-- The app refers to a few of these by name (src/lib/seedNames.ts, checked by
-- tests/app_names.test.sql), and the call outcomes below name stages and the
-- Meeting task type inside their actions.
delete from lead_routes where id is not null;
delete from automation_rules where id is not null;
delete from dispositions where id is not null;
delete from deal_stage_history where deal_id is not null;
delete from pipeline_stages where id is not null;
delete from pipelines where id is not null;

insert into pipelines (name, sort_order, is_default) values
('Sales', 10, true),
('Customers', 20, false);

insert into pipeline_stages (pipeline_id, label, sort_order, is_won, is_lost, is_contract)
select p.id, v.label, v.sort_order, v.is_won, v.is_lost, v.is_contract
from (values
  ('Sales', 'New lead', 10, false, false, false),
  ('Sales', 'Contacted', 20, false, false, false),
  ('Sales', 'Qualified', 30, false, false, false),
  ('Sales', 'Proposal sent', 40, false, false, false),
  ('Sales', 'Negotiating', 50, false, false, false),
  ('Sales', 'Won', 60, true, false, true),
  ('Sales', 'Nurture', 70, false, false, false),
  ('Sales', 'Not a fit', 80, false, true, false),
  ('Sales', 'Lost', 90, false, true, false),
  ('Customers', 'Onboarding', 10, false, false, false),
  ('Customers', 'In progress', 20, false, false, false),
  ('Customers', 'Completed', 30, false, false, false),
  ('Customers', 'Repeat customer', 40, false, false, false),
  ('Customers', 'Churned', 90, false, true, false)
) as v(pipeline, label, sort_order, is_won, is_lost, is_contract)
join pipelines p on p.name = v.pipeline;

insert into dispositions (label, hotkey, color, sort_order, counts_as_attempt, counts_as_contact,
                          counts_as_conversation, actions) values
('No Answer', '1', '#94a3b8', 10, true, false, false, '[{"type":"advance_cadence"}]'),
('Left VM', '2', '#64748b', 20, true, false, false, '[{"type":"advance_cadence"}]'),
('Talked – Follow Up', '3', '#10b981', 30, true, true, true,
   '[{"type":"create_task","title":"Follow up (talked)","offset_days":3}]'),
('Talked – Not Ready', '4', '#f59e0b', 40, true, true, true,
   '[{"type":"end_cadence","reason":"Not ready"},{"type":"park","days":90,"reason":"Not ready"}]'),
('Wrong Number', '5', '#ef4444', 50, true, false, false,
   '[{"type":"mark_phone","status":"wrong"},{"type":"advance_cadence"}]'),
('Not Interested', '6', '#b91c1c', 60, true, true, false,
   '[{"type":"end_cadence","reason":"Not interested"},{"type":"move_stage","pipeline":"Sales","stage":"Not a fit"}]'),
('Appointment Set', '7', '#0f172a', 70, true, true, true,
   '[{"type":"move_stage","pipeline":"Sales","stage":"Qualified"},{"type":"end_cadence","reason":"Appointment set"},{"type":"create_task","title":"Prepare for the appointment","offset_days":1,"task_type":"Meeting"}]');

-- New inbound leads land in Sales › New lead unless a tag route says otherwise.
insert into lead_routes (sort_order, match, tag, stage_id, cadence_id, record_proposal, is_fallback)
select 1000, 'exact', null, ps.id, null, null, true
from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
where p.name = 'Sales' and ps.label = 'New lead';

-- ============================================================
-- 10. Functions that read deal fields
-- ============================================================
-- Automation conditions: company state/industry and the money fields
-- replace county/acreage/prices (0013 version).
create or replace function deal_condition_ok(p_deal uuid, c jsonb)
returns boolean
language plpgsql
stable
as $$
declare
  d deals%rowtype;
  f text := c->>'field';
  o text := coalesce(c->>'op', 'eq');
  v jsonb := c->'value';
  num numeric;
  txt text;
  ok boolean := false;
begin
  select * into d from deals where id = p_deal;
  if not found then return false; end if;

  if f = 'tag' then
    if o = 'matches' then
      ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                    where dt.deal_id = p_deal and t.label ilike v#>>'{}');
    elsif o in ('contains', 'starts_with') then
      ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                    where dt.deal_id = p_deal and tag_matches_mode(t.label, o, v#>>'{}'));
    elsif o in ('any_of', 'none_of') then
      ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                    join jsonb_array_elements_text(case jsonb_typeof(v) when 'array' then v else '[]' end) x
                      on lower(btrim(x)) = lower(t.label)
                    where dt.deal_id = p_deal);
      if o = 'none_of' then ok := not ok; end if;
    else
      ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                    where dt.deal_id = p_deal and lower(t.label) = lower(btrim(v#>>'{}')));
      if o = 'not_has' then ok := not ok; end if;
    end if;

  elsif f in ('stage', 'pipeline') then
    txt := case f when 'stage' then d.stage_id::text else d.pipeline_id::text end;
    ok := (txt is not distinct from v#>>'{}');
    if o = 'neq' then ok := not ok; end if;

  elsif f in ('state', 'industry', 'service', 'lead_source', 'lead_temperature') then
    txt := case f
             when 'state' then (select co.state from companies co where co.id = d.company_id)
             when 'industry' then (select co.industry_id::text from companies co where co.id = d.company_id)
             when 'service' then d.service_id::text
             when 'lead_temperature' then d.lead_temperature_id::text
             else coalesce((select co.lead_source_id::text from companies co where co.id = d.company_id),
                           (select s.lead_source_id::text from contacts s where s.id = d.primary_contact_id))
           end;
    if o in ('empty', 'not_empty') then
      ok := nullif(btrim(coalesce(txt, '')), '') is null;
      if o = 'not_empty' then ok := not ok; end if;
    elsif o = 'in' and jsonb_typeof(v) = 'array' then
      ok := exists (select 1 from jsonb_array_elements_text(v) x where lower(x) = lower(txt));
    else
      if f in ('industry', 'service', 'lead_temperature', 'lead_source') and v#>>'{}' !~* '^[0-9a-f-]{36}$' then
        -- value given as a label
        ok := exists (select 1 from lookup_values lv
                      where lv.id::text = txt and lower(lv.label) = lower(btrim(v#>>'{}')));
      else
        ok := lower(coalesce(txt, '')) = lower(coalesce(v#>>'{}', ''));
      end if;
      if o = 'neq' then ok := not ok; end if;
    end if;

  elsif f in ('one_time_amount', 'monthly_amount', 'total_value', 'budget',
              'days_since_contact', 'days_in_stage') then
    num := case f
             when 'one_time_amount' then d.one_time_amount
             when 'monthly_amount' then d.monthly_amount
             when 'total_value' then d.total_value
             when 'budget' then d.budget
             when 'days_since_contact' then (current_date - d.last_contact_date)
             else (select dst.days_in_stage from deal_stage_times dst where dst.deal_id = p_deal)
           end;
    if o in ('empty', 'not_empty') then
      ok := num is null;
      if o = 'not_empty' then ok := not ok; end if;
    elsif num is null then
      ok := false;
    elsif o = 'between' then
      ok := num between (v->>0)::numeric and (v->>1)::numeric;
    else
      ok := case o
              when 'gt'  then num >  (v#>>'{}')::numeric
              when 'gte' then num >= (v#>>'{}')::numeric
              when 'lt'  then num <  (v#>>'{}')::numeric
              when 'lte' then num <= (v#>>'{}')::numeric
              else num = (v#>>'{}')::numeric
            end;
    end if;

  elsif f in ('in_cadence', 'has_open_task', 'is_parked', 'has_proposal', 'has_good_phone', 'any_phone_dnc') then
    ok := case f
            when 'in_cadence' then exists (
              select 1 from cadence_enrollments e where e.deal_id = p_deal and e.status = 'active'
                and (nullif(v#>>'{}', '') is null or e.cadence_id::text = v#>>'{}'))
            when 'has_open_task' then exists (
              select 1 from tasks t where t.deal_id = p_deal and not t.completed and t.deleted_at is null)
            when 'is_parked' then coalesce(d.is_parked, false)
            when 'has_proposal' then exists (select 1 from proposals x where x.deal_id = p_deal)
            when 'has_good_phone' then exists (
              select 1 from contact_phones cp
              join deal_contacts ds on ds.contact_id = cp.contact_id and ds.deal_id = p_deal
              where cp.deleted_at is null and cp.status in ('good', 'unknown'))
            else exists (
              select 1 from contact_phones cp
              join deal_contacts ds on ds.contact_id = cp.contact_id and ds.deal_id = p_deal
              where cp.deleted_at is null and cp.status = 'dnc')
          end;
    if o = 'is_false' then ok := not ok; end if;

  elsif f like 'custom:%' then
    txt := d.custom_fields->>substr(f, 8);
    if o in ('empty', 'not_empty') then
      ok := nullif(btrim(coalesce(txt, '')), '') is null;
      if o = 'not_empty' then ok := not ok; end if;
    elsif txt is null then
      ok := (o = 'neq');
    elsif o = 'contains' then
      ok := position(lower(v#>>'{}') in lower(txt)) > 0;
    elsif o in ('gt', 'lt') then
      if txt ~ '^-?[0-9.]+$' and (v#>>'{}') ~ '^-?[0-9.]+$' then
        ok := case o when 'gt' then txt::numeric > (v#>>'{}')::numeric else txt::numeric < (v#>>'{}')::numeric end;
      else
        ok := case o when 'gt' then txt > v#>>'{}' else txt < v#>>'{}' end;   -- ISO dates compare as text
      end if;
    else
      ok := lower(txt) = lower(coalesce(v#>>'{}', ''));
      if o = 'neq' then ok := not ok; end if;
    end if;

  else
    raise exception 'Unknown condition field: %', f;
  end if;

  return coalesce(ok, false);
end;
$$;

-- The business's time zone: the owner's (profiles.time_zone, 0014), so wait
-- steps like "next weekday at 9" mean 9 where the business is.
create or replace function business_time_zone()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select p.time_zone from profiles p
      where p.role = 'owner' and p.is_active order by p.created_at limit 1),
    'America/New_York')
$$;
revoke all on function business_time_zone() from public, anon;
grant execute on function business_time_zone() to authenticated, service_role;

-- Automation action "set field": deal_strategy became service; waits use the
-- business time zone; no text-message action (0013 version otherwise).
create or replace function apply_actions(p_deal uuid, p_actions jsonb, p_ctx jsonb default '{}')
returns jsonb
language plpgsql
as $$
declare
  a jsonb;
  t text;
  i integer;
  n integer := jsonb_array_length(coalesce(p_actions, '[]'));
  steps jsonb := '[]';
  res jsonb;
  v_stop boolean := false;
  v_uid uuid := auth.uid();
  v_deal deals%rowtype;
  v_enr cadence_enrollments%rowtype;
  v_step cadence_steps%rowtype;
  v_anchor timestamptz;
  v_resume timestamptz;
  v_tz text := business_time_zone();
  v_rest jsonb;
  v_id uuid;
  v_assignee uuid;
  v_stage uuid;
  v_pipeline uuid;
  v_task_type uuid;
  v_source text := coalesce(p_ctx->>'source', 'automation');
  v_run uuid := nullif(p_ctx->>'run_id', '')::uuid;
begin
  for i in 0 .. n - 1 loop
    a := p_actions->i;
    t := a->>'type';
    res := '{}';
    begin
      select * into v_deal from deals where id = p_deal;

      if t = 'create_task' then
        v_anchor := case coalesce(a->>'anchor', 'now')
                      when 'lead_created' then v_deal.created_at
                      when 'enrolled_at' then (select anchor_at from cadence_enrollments
                                               where deal_id = p_deal and status = 'active'
                                               order by started_at desc limit 1)
                      else now()
                    end;
        select id into v_task_type from lookup_values
          where category = 'task_type' and lower(label) = lower(a->>'task_type');
        if a->>'assign_to' = 'round_robin' then
          select p.id into v_assignee from profiles p
          where p.role = 'va' and p.is_active
          order by (select count(*) from tasks x
                    where x.assigned_to = p.id and not x.completed and x.deleted_at is null), p.created_at
          limit 1;
        else
          v_assignee := nullif(a->>'assign_to', '')::uuid;
        end if;
        insert into tasks (deal_id, contact_id, title, due_date, task_type_id, assigned_to,
                           source, automation_run_id, created_by)
        values (p_deal, v_deal.primary_contact_id,
                coalesce(a->>'title', 'Follow up'),
                next_due_date(coalesce(v_anchor, now()), coalesce((a->>'offset_days')::int, 0)),
                v_task_type,
                coalesce(v_assignee, v_uid),
                case when v_source in ('manual', 'cadence', 'disposition', 'automation')
                     then v_source else 'automation' end,
                v_run, v_uid)
        returning id into v_id;
        res := jsonb_build_object('task_id', v_id, 'assigned_to', coalesce(v_assignee, v_uid));

      elsif t = 'enroll_cadence' then
        res := to_jsonb(enroll_deal(p_deal, nullif(a->>'cadence_id', '')::uuid));

      elsif t = 'advance_cadence' then
        select * into v_enr from cadence_enrollments
          where deal_id = p_deal and status = 'active' order by started_at desc limit 1;
        if not found then
          res := jsonb_build_object('note', 'no active enrollment');
        else
          select * into v_step from cadence_steps
            where cadence_id = v_enr.cadence_id and step_no > v_enr.current_step_no
            order by step_no limit 1;
          if not found then
            update cadence_enrollments set status = 'completed', ended_at = now(),
                   exit_reason = 'all steps done'
              where id = v_enr.id;
            res := jsonb_build_object('enrollment', 'completed');
          else
            insert into tasks (deal_id, contact_id, title, due_date, task_type_id, assigned_to,
                               source, enrollment_id, cadence_step_no, created_by)
            values (p_deal, v_deal.primary_contact_id, v_step.title,
                    next_due_date(v_enr.anchor_at, v_step.offset_days), v_step.task_type_id,
                    v_uid, 'cadence', v_enr.id, v_step.step_no, v_uid)
            returning id into v_id;
            update cadence_enrollments set current_step_no = v_step.step_no where id = v_enr.id;
            res := jsonb_build_object('task_id', v_id, 'step_no', v_step.step_no);
          end if;
        end if;

      elsif t = 'end_cadence' then
        update cadence_enrollments
          set status = 'exited', ended_at = now(), exit_reason = coalesce(a->>'reason', 'ended')
          where deal_id = p_deal and status in ('active', 'paused');
        -- close the open cadence tasks so the deal leaves the follow-up queue
        update tasks set completed = true, completed_at = now(), updated_by = v_uid
          where deal_id = p_deal and source = 'cadence' and not completed and deleted_at is null;
        res := jsonb_build_object('ended', true);

      elsif t = 'move_stage' then
        if a ? 'stage_id' then
          v_stage := (a->>'stage_id')::uuid;
        else
          select ps.id into v_stage
          from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
          where lower(p.name) = lower(a->>'pipeline') and lower(ps.label) = lower(a->>'stage')
            and not ps.is_archived;
        end if;
        if v_stage is null then
          raise exception 'move_stage: stage not found (%)', a;
        end if;
        select pipeline_id into v_pipeline from pipeline_stages where id = v_stage;
        update deals set pipeline_id = v_pipeline, stage_id = v_stage, updated_by = v_uid
          where id = p_deal and stage_id is distinct from v_stage;
        res := jsonb_build_object('stage_id', v_stage);

      elsif t = 'add_tag' then
        v_id := resolve_tag(a->>'tag');
        insert into deal_tags (deal_id, tag_id, created_by) values (p_deal, v_id, v_uid)
          on conflict do nothing;
        res := jsonb_build_object('tag_id', v_id);

      elsif t = 'remove_tag' then
        delete from deal_tags dt using tags tg
          where dt.deal_id = p_deal and dt.tag_id = tg.id and lower(tg.label) = lower(a->>'tag');
        res := jsonb_build_object('removed', a->>'tag');

      elsif t = 'mark_phone' then
        if nullif(p_ctx->>'phone_id', '') is null then
          res := jsonb_build_object('note', 'no phone in context');
        else
          update contact_phones set status = a->>'status', updated_by = v_uid
            where id = (p_ctx->>'phone_id')::uuid;
          res := jsonb_build_object('phone_id', p_ctx->>'phone_id', 'status', a->>'status');
        end if;

      elsif t = 'park' then
        update deals set is_parked = true,
               parked_until = current_date + coalesce((a->>'days')::int, 90),
               parked_reason = a->>'reason', updated_by = v_uid
          where id = p_deal;
        res := jsonb_build_object('parked_until', current_date + coalesce((a->>'days')::int, 90));

      elsif t = 'set_field' then
        if (a->>'field') like 'custom:%' then
          update deals set custom_fields = custom_fields
                 || jsonb_build_object(substr(a->>'field', 8), a->'value'), updated_by = v_uid
            where id = p_deal;
        elsif a->>'field' in ('lead_temperature', 'service') then
          select id into v_id from lookup_values
            where category = a->>'field' and lower(label) = lower(a->>'value');
          if v_id is null then raise exception 'set_field: no % "%"', a->>'field', a->>'value'; end if;
          if a->>'field' = 'lead_temperature' then
            update deals set lead_temperature_id = v_id, updated_by = v_uid where id = p_deal;
          else
            update deals set service_id = v_id, updated_by = v_uid where id = p_deal;
          end if;
        else
          raise exception 'set_field: unsupported field %', a->>'field';
        end if;
        res := jsonb_build_object('field', a->>'field');

      elsif t = 'notify' then
        insert into notifications (user_id, title, body, deal_id, run_id)
        values (nullif(a->>'user_id', '')::uuid, coalesce(nullif(a->>'title', ''), 'Automation'),
                nullif(a->>'body', ''), p_deal, v_run)
        returning id into v_id;
        res := jsonb_build_object('notification_id', v_id);

      elsif t = 'wait' then
        v_resume := now() + make_interval(days => coalesce((a->>'days')::int, 0),
                                          hours => coalesce((a->>'hours')::int, 0));
        if nullif(a->>'at_hour', '') is not null then
          v_resume := ((v_resume at time zone v_tz)::date
                       + make_interval(hours => (a->>'at_hour')::int)) at time zone v_tz;
        end if;
        if coalesce((a->>'weekdays_only')::boolean, false) then
          while extract(isodow from v_resume at time zone v_tz) in (6, 7) loop
            v_resume := v_resume + interval '1 day';
          end loop;
        end if;
        select coalesce(jsonb_agg(e order by k), '[]') into v_rest
          from jsonb_array_elements(p_actions) with ordinality as x(e, k) where k > i + 1;
        insert into scheduled_jobs (run_at, kind, payload, deal_id)
        values (v_resume, 'run_actions', jsonb_build_object('actions', v_rest, 'ctx', p_ctx), p_deal)
        returning id into v_id;
        res := jsonb_build_object('job_id', v_id, 'resumes_at', v_resume,
                                  'remaining', jsonb_array_length(v_rest));
        v_stop := true;

      elsif t = 'webhook' then
        insert into scheduled_jobs (run_at, kind, payload, deal_id)
        values (now() + make_interval(days => coalesce((a->>'delay_days')::int, 0)),
                t, a || jsonb_build_object('phone_id', p_ctx->>'phone_id'), p_deal)
        returning id into v_id;
        res := jsonb_build_object('job_id', v_id);

      else
        raise exception 'Unknown action type: %', t;
      end if;

      steps := steps || jsonb_build_object('type', t, 'status', 'done', 'result', res);
    exception when others then
      steps := steps || jsonb_build_object('type', t, 'status', 'failed',
                                           'result', jsonb_build_object('error', sqlerrm));
    end;
    exit when v_stop;
  end loop;
  return jsonb_build_object('steps', steps);
end;
$$;

-- Proposal automations carry setup + monthly instead of one amount (0013 version).
create or replace function trg_proposals_fire()
returns trigger language plpgsql as $$
declare v_event jsonb;
begin
  if new.deal_id is null then return null; end if;
  v_event := jsonb_build_object('proposal_id', new.id, 'one_time_amount', new.one_time_amount,
                                'monthly_amount', new.monthly_amount, 'term_months', new.term_months);
  if tg_op = 'INSERT' then
    if coalesce(new.proposal_status, 'sent') = 'sent' then
      perform fire_automation('proposal_sent', new.deal_id, v_event);
    else
      perform fire_automation('proposal_status_changed', new.deal_id,
        v_event || jsonb_build_object('to_status', new.proposal_status));
    end if;
  elsif new.proposal_status is distinct from old.proposal_status then
    perform fire_automation('proposal_status_changed', new.deal_id,
      v_event || jsonb_build_object('from_status', old.proposal_status, 'to_status', new.proposal_status));
  end if;
  return null;
end; $$;

-- Purge (0004 version) also clears companies.
create or replace function public.purge_all_leads()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_role   text;
  caller_active boolean;
  deals_deleted   integer;
  contacts_deleted integer;
  companies_deleted integer;
  tasks_deleted     integer;
  activities_deleted integer;
begin
  select role, is_active into caller_role, caller_active
    from public.profiles
    where id = auth.uid();
  if caller_role is null then
    raise exception 'Not authorized: no profile for caller';
  end if;
  if caller_active is not true or caller_role not in ('owner', 'admin') then
    raise exception 'Not authorized: purge_all_leads requires an active owner or admin';
  end if;

  -- The `id <> all-zeros` predicates only satisfy pg-safeupdate (DELETE needs a WHERE).
  delete from public.deals
    where id <> '00000000-0000-0000-0000-000000000000'::uuid;
  get diagnostics deals_deleted = row_count;

  delete from public.tasks where contact_id is not null;
  get diagnostics tasks_deleted = row_count;
  delete from public.activities where contact_id is not null;
  get diagnostics activities_deleted = row_count;

  delete from public.contacts
    where id <> '00000000-0000-0000-0000-000000000000'::uuid;
  get diagnostics contacts_deleted = row_count;

  delete from public.companies
    where id <> '00000000-0000-0000-0000-000000000000'::uuid;
  get diagnostics companies_deleted = row_count;

  return json_build_object(
    'deals_deleted', deals_deleted,
    'contacts_deleted', contacts_deleted,
    'companies_deleted', companies_deleted,
    'tasks_deleted', tasks_deleted,
    'activities_deleted', activities_deleted
  );
end;
$$;
revoke all on function public.purge_all_leads() from public, anon;
grant execute on function public.purge_all_leads() to authenticated;


-- ============================================================
-- 11. Live notifications: the bell hears new rows over Supabase Realtime
-- ============================================================
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return; -- local test database: no Realtime
  end if;
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- ============================================================
-- 12. ingest_lead(): the front door for web forms, Zapier, Make, etc.
-- ============================================================
-- Called by the lead-ingest Edge Function (service role) with the request body.
-- Every key is optional, but a lead needs a name, phone, email or company:
--   source            lead source label, matched to Settings → Lookups (default "Website")
--   full_name | name | first_name + last_name
--   email, phone, phones (array), phone2
--   company, website, job_title
--   address, city, state, zip        stored on the company if there is one,
--                                    else address goes on the person
--   service           a service label from Lookups
--   amount            a one-time amount (number; "$1,200" is fine)
--   monthly_amount    a monthly amount
--   message | notes   logged on the deal as a note (once per deal per text)
--   campaign, tags (string or array; "a, b" splits), custom_fields (object,
--   keys from Settings → Custom fields, deal fields; blanks only)
-- Matching: a person by phone, then email; a company by website domain, then
-- exact name. A repeat lead reuses the person's (else the company's) newest
-- open deal and only fills blanks; it never overwrites what a person typed.
-- Replaying the exact same payload returns the first result (duplicate: true).
create or replace function ingest_lead(p_payload jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_source text := coalesce(nullif(btrim(p_payload->>'source'), ''), 'Website');
  v_hash text := md5(p_payload::text);
  v_prev jsonb;
  v_name text;
  v_phones text[];
  v_phone text;
  v_e164 text;
  -- one plain address: no spaces, '?', '&', commas or brackets (a mailto: link can't be
  -- rigged to BCC someone); accented and new domains are fine
  v_email text := case when lower(btrim(coalesce(p_payload->>'email', ''))) ~ '^[^\s@?&,;<>"()\[\]\\]+@[^\s@?&,;<>"()\[\]\\.]+(\.[^\s@?&,;<>"()\[\]\\.]+)*\.[^\s@?&,;<>"()\[\]\\.]{2,}$'
                       then lower(btrim(p_payload->>'email')) end;
  v_company_name text := nullif(btrim(p_payload->>'company'), '');
  v_website text := nullif(btrim(p_payload->>'website'), '');
  v_address text := nullif(btrim(p_payload->>'address'), '');
  v_city text := nullif(btrim(p_payload->>'city'), '');
  v_state text := nullif(upper(btrim(p_payload->>'state')), '');
  v_zip text := nullif(btrim(p_payload->>'zip'), '');
  v_note text := nullif(btrim(coalesce(p_payload->>'message', p_payload->>'notes')), '');
  v_amount numeric := nullif(regexp_replace(coalesce(p_payload->>'amount', ''), '[^0-9.]', '', 'g'), '')::numeric;
  v_monthly numeric := nullif(regexp_replace(coalesce(p_payload->>'monthly_amount', ''), '[^0-9.]', '', 'g'), '')::numeric;
  -- only keys of active deal custom fields, and only plain values (text, number, true/false, a list)
  v_custom jsonb := coalesce((
    select jsonb_object_agg(e.key, e.value)
    from jsonb_each(case jsonb_typeof(p_payload->'custom_fields') when 'object' then p_payload->'custom_fields' else '{}' end) e
    where jsonb_typeof(e.value) in ('string', 'number', 'boolean', 'array')
      and exists (select 1 from field_definitions fd
                  where fd.entity = 'deal' and fd.key = e.key and not fd.is_archived)), '{}');
  v_service uuid;
  v_contact uuid;
  v_company uuid;
  v_deal uuid;
  v_new_contact boolean := false;
  v_new_company boolean := false;
  v_new_deal boolean := false;
  v_lead_source uuid;
  v_pipeline uuid;
  v_stage uuid;
  v_tags text[];
  v_tag text;
  v_rules integer;
  v_result jsonb;
  v_route lead_routes%rowtype;
  v_routed boolean := false;
  v_won_lost boolean;
  v_note_summary constant text := 'Message from the lead';
begin
  -- 1. idempotency
  select result into v_prev from inbound_events where payload_hash = v_hash and result is not null;
  if found then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  v_name := coalesce(
    nullif(btrim(p_payload->>'full_name'), ''),
    nullif(btrim(p_payload->>'name'), ''),
    nullif(btrim(concat_ws(' ', nullif(btrim(p_payload->>'first_name'), ''),
                                nullif(btrim(p_payload->>'last_name'), ''))), ''));

  select array_agg(x) into v_phones from (
    select btrim(x) as x from jsonb_array_elements_text(
      case jsonb_typeof(p_payload->'phones') when 'array' then p_payload->'phones' else '[]'::jsonb end) x
    union all select p_payload->>'phone'
    union all select p_payload->>'phone2'
  ) q where nullif(btrim(x), '') is not null;
  v_phones := coalesce(v_phones, '{}');

  if v_name is null and cardinality(v_phones) = 0 and v_email is null and v_company_name is null then
    raise exception 'ingest_lead: payload needs a name, phone, email or company';
  end if;

  select id into v_lead_source from lookup_values
  where category = 'lead_source' and not is_archived
    and lower(regexp_replace(label, '\s', '', 'g')) = lower(regexp_replace(v_source, '\s', '', 'g'))
  limit 1;
  select id into v_service from lookup_values
  where category = 'service' and not is_archived
    and lower(label) = lower(btrim(coalesce(p_payload->>'service', '')))
  limit 1;

  -- 2. company (optional)
  if v_website is not null and company_domain(v_website) is not null then
    select id into v_company from companies
    where deleted_at is null and domain = company_domain(v_website) limit 1;
  end if;
  if v_company is null and v_company_name is not null then
    select id into v_company from companies
    where deleted_at is null and lower(name) = lower(v_company_name)
    order by created_at limit 1;
  end if;
  if v_company is null and v_company_name is not null then
    insert into companies (name, website, address, city, state, zip, lead_source_id)
    values (v_company_name, v_website, v_address, v_city, v_state, v_zip, v_lead_source)
    returning id into v_company;
    v_new_company := true;
  elsif v_company is not null then
    update companies set
      website = coalesce(website, v_website),
      address = coalesce(address, v_address),
      city = coalesce(city, v_city),
      state = coalesce(state, v_state),
      zip = coalesce(zip, v_zip)
    where id = v_company;
  end if;

  -- 3. person: by phone, then email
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

  if v_contact is null and (v_name is not null or cardinality(v_phones) > 0 or v_email is not null) then
    insert into contacts (full_name, lead_source_id, company_id, job_title, mailing_address)
    values (coalesce(v_name, v_email, 'Unknown (' || v_source || ')'), v_lead_source, v_company,
            nullif(btrim(p_payload->>'job_title'), ''),
            case when v_company is null then nullif(concat_ws(', ', v_address, v_city, nullif(concat_ws(' ', v_state, v_zip), '')), '') end)
    returning id into v_contact;
    v_new_contact := true;
  elsif v_contact is not null then
    update contacts set
      company_id = coalesce(company_id, v_company),
      job_title = coalesce(job_title, nullif(btrim(p_payload->>'job_title'), ''))
    where id = v_contact;
  end if;

  if v_contact is not null then
    foreach v_phone in array v_phones loop
      v_e164 := normalize_phone_e164(v_phone);
      if not exists (select 1 from contact_phones
                     where contact_id = v_contact and deleted_at is null
                       and (phone_e164 = v_e164 or (v_e164 is null and raw = btrim(v_phone)))) then
        -- on someone already in the CRM a form's number is never made primary: a
        -- stranger who knows a customer's phone can't redirect their contact details
        insert into contact_phones (contact_id, phone_e164, raw, is_primary, source)
        values (v_contact, v_e164, btrim(v_phone),
                v_new_contact and not exists (select 1 from contact_phones
                            where contact_id = v_contact and is_primary and deleted_at is null),
                lower(v_source));
      end if;
    end loop;

    if v_email is not null and not exists (
        select 1 from contact_emails where contact_id = v_contact and email = v_email and deleted_at is null) then
      insert into contact_emails (contact_id, email, is_primary, source)
      values (v_contact, v_email,
              v_new_contact and not exists (select 1 from contact_emails
                          where contact_id = v_contact and is_primary and deleted_at is null),
              lower(v_source));
    end if;

    -- keep the legacy single-value columns filled (same as syncLegacyContactColumns());
    -- for someone already in the CRM they keep showing what the team entered
    update contacts s set
      primary_phone = (select raw from contact_phones where contact_id = s.id and deleted_at is null
                       order by is_primary desc, created_at limit 1),
      secondary_phone = (select raw from contact_phones where contact_id = s.id and deleted_at is null
                         order by is_primary desc, created_at offset 1 limit 1),
      email = (select email from contact_emails where contact_id = s.id and deleted_at is null
               order by is_primary desc, created_at limit 1)
    where s.id = v_contact and v_new_contact;
  end if;

  -- tags first, so a route can pick the deal's pipeline/stage
  v_tags := split_inbound_tags(coalesce(p_payload->'tags', p_payload->'tag'));
  v_route := lead_route_for(v_tags);

  -- 4. deal: the person's newest open deal, else the company's, else a new one
  if not v_new_contact and v_contact is not null then
    select d.id into v_deal
    from deals d left join pipeline_stages ps on ps.id = d.stage_id
    where d.deleted_at is null
      and not coalesce(ps.is_won or ps.is_lost, false)
      and (d.primary_contact_id = v_contact
           or exists (select 1 from deal_contacts dc where dc.deal_id = d.id and dc.contact_id = v_contact))
    order by d.created_at desc limit 1;
  end if;
  if v_deal is null and not v_new_company and v_company is not null then
    select d.id into v_deal
    from deals d left join pipeline_stages ps on ps.id = d.stage_id
    where d.deleted_at is null and d.company_id = v_company
      and not coalesce(ps.is_won or ps.is_lost, false)
    order by d.created_at desc limit 1;
  end if;

  if v_deal is null then
    if v_route.id is not null then
      v_stage := v_route.stage_id;
      select pipeline_id into v_pipeline from pipeline_stages where id = v_stage;
      v_routed := true;
    else
      select id into v_pipeline from pipelines where is_default and not is_archived;
      select id into v_stage from pipeline_stages
      where pipeline_id = v_pipeline and not is_archived
      order by sort_order limit 1;
    end if;

    insert into deals (primary_contact_id, company_id, pipeline_id, stage_id, service_id,
                       one_time_amount, monthly_amount, campaign, custom_fields)
    values (v_contact, v_company, v_pipeline, v_stage, v_service, v_amount, v_monthly,
            nullif(btrim(p_payload->>'campaign'), ''), v_custom)
    returning id into v_deal;
    v_new_deal := true;
  else
    -- fill blanks only; never overwrite what a person entered
    update deals set
      primary_contact_id = coalesce(primary_contact_id, v_contact),
      company_id = coalesce(company_id, v_company),
      service_id = coalesce(service_id, v_service),
      one_time_amount = coalesce(one_time_amount, v_amount),
      monthly_amount = coalesce(monthly_amount, v_monthly),
      campaign = coalesce(campaign, nullif(btrim(p_payload->>'campaign'), '')),
      custom_fields = v_custom || custom_fields
    where id = v_deal;

    -- a repeat lead only moves FORWARD out of the fallback stage's pipeline,
    -- never back out of a later pipeline
    if v_route.id is not null and not v_route.is_fallback
       and (select d.pipeline_id from deals d where d.id = v_deal) = (
             select ps.pipeline_id from lead_routes lr join pipeline_stages ps on ps.id = lr.stage_id
             where lr.is_fallback and lr.is_active limit 1)
       and (select d.stage_id from deals d where d.id = v_deal) is distinct from v_route.stage_id then
      update deals set stage_id = v_route.stage_id,
             pipeline_id = (select pipeline_id from pipeline_stages where id = v_route.stage_id)
        where id = v_deal;
      v_routed := true;
    end if;
  end if;

  if v_contact is not null and not exists (
      select 1 from deal_contacts where deal_id = v_deal and contact_id = v_contact) then
    insert into deal_contacts (deal_id, contact_id, role) values (v_deal, v_contact, 'lead');
  end if;

  -- 5. activity (before tags so rules see the touch)
  insert into activities (deal_id, contact_id, activity_type, channel, summary)
  values (v_deal, v_contact, 'note', 'system',
          'Inbound lead via ' || v_source
            || coalesce(' — ' || nullif(btrim(p_payload->>'campaign'), ''), ''));

  -- the lead's own message, once per deal (some tools re-send it every time)
  if v_note is not null and not exists (
      select 1 from activities
      where deal_id = v_deal and activity_type = 'note' and channel = 'note'
        and summary = v_note_summary and details = v_note) then
    insert into activities (deal_id, contact_id, activity_type, channel, summary, details)
    values (v_deal, v_contact, 'note', 'note', v_note_summary, v_note);
  end if;

  -- 6. tags (each new attachment fires tag_added rules via trigger)
  foreach v_tag in array v_tags loop
    insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag(v_tag))
    on conflict do nothing;
  end loop;

  -- route extras: record a proposal, start the route's cadence
  if v_routed then
    if v_route.record_proposal is not null and (v_amount is not null or v_monthly is not null) then
      insert into proposals (deal_id, one_time_amount, monthly_amount, proposal_status, notes)
      values (v_deal, v_amount, v_monthly, v_route.record_proposal, 'From ' || v_source);
    end if;

    select coalesce(ps.is_won or ps.is_lost, false) into v_won_lost
      from deals d left join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
    if v_route.cadence_id is not null and not coalesce(v_won_lost, false) then
      perform enroll_deal(v_deal, v_route.cadence_id);
    end if;
  end if;

  -- 7. inbound_lead rules (they see the resolved source, e.g. "Website")
  v_rules := fire_automation('inbound_lead', v_deal, p_payload || jsonb_build_object('source', v_source));

  v_result := jsonb_build_object(
    'contact_id', v_contact, 'company_id', v_company, 'deal_id', v_deal,
    'created_contact', v_new_contact, 'created_company', v_new_company, 'created_deal', v_new_deal,
    'tags', to_jsonb(v_tags), 'inbound_rules_run', v_rules,
    'route', case when v_route.id is null then null
                  when v_route.is_fallback then 'fallback'
                  else v_route.tag end,
    'routed', v_routed);

  insert into inbound_events (source, payload, payload_hash, result)
  values (lower(v_source), p_payload, v_hash, v_result)
  on conflict (payload_hash) do update set result = excluded.result
  where inbound_events.payload_hash = excluded.payload_hash;

  return v_result;
end;
$$;
revoke all on function ingest_lead(jsonb) from public, anon;
grant execute on function ingest_lead(jsonb) to authenticated, service_role;

-- ============================================================
-- 13. Only owners and admins change roles or deactivate people
-- ============================================================
-- 0001's update policy lets any active member edit any profile. The app hides
-- team settings from team members; this makes the database agree. Statements
-- not run as a signed-in user (SQL editor, migrations, service role) pass.
create or replace function trg_profiles_guard_role()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user <> 'authenticated'
     or (new.role is not distinct from old.role and new.is_active is not distinct from old.is_active) then
    return new;
  end if;
  if not public.is_team_admin() then
    raise exception 'Only an owner or admin can change roles or deactivate people';
  end if;
  if (new.role = 'owner' or old.role = 'owner')
     and not exists (select 1 from profiles where id = auth.uid() and is_active and role = 'owner') then
    raise exception 'Only an owner can make someone an owner or change an owner';
  end if;
  if old.role = 'owner' and old.is_active and (new.role <> 'owner' or not new.is_active)
     and not exists (select 1 from profiles where role = 'owner' and is_active and id <> old.id) then
    raise exception 'Make someone else an owner first: the team needs at least one';
  end if;
  return new;
end;
$$;
revoke all on function trg_profiles_guard_role() from public, anon;

drop trigger if exists profiles_guard_role on profiles;
create trigger profiles_guard_role before update on profiles
  for each row execute function trg_profiles_guard_role();

-- ============================================================
-- 14. Team hardening
-- ============================================================
-- Sign-ups stay open (that's how Settings creates a teammate's account), so an
-- invite is the only thing standing between a stranger and the team. The app
-- writes the invite and creates the account in the same click; an invite that
-- wasn't used within 15 minutes (the account creation failed, or the tab was
-- closed) no longer admits anyone. The server stamps the time, not the browser.
create or replace function trg_team_invites_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_at := now();
  new.invited_by := coalesce(auth.uid(), new.invited_by);
  return new;
end;
$$;
revoke all on function trg_team_invites_stamp() from public, anon;
drop trigger if exists team_invites_stamp on team_invites;
create trigger team_invites_stamp before insert or update on team_invites
  for each row when (new.used_at is null)
  execute function trg_team_invites_stamp();

-- Replaces 0018's: the same, plus the 15-minute limit.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_invite team_invites%rowtype;
begin
  -- serialize: two simultaneous first sign-ups must not both become owner
  perform pg_advisory_xact_lock(hashtext('handle_new_user'));

  if not exists (select 1 from profiles) then
    insert into public.profiles (id, full_name, email, role)
    values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), new.email, 'owner');
    return new;
  end if;

  select * into v_invite from team_invites
  where email = lower(new.email) and used_at is null;
  if not found then
    raise exception 'Sign-ups are invite-only. Ask the account owner to add you.';
  end if;
  if v_invite.created_at < now() - interval '15 minutes' then
    raise exception 'This invite has expired. Ask the account owner to add you again.';
  end if;

  insert into public.profiles (id, full_name, email, role)
  values (new.id,
          coalesce(v_invite.full_name, new.raw_user_meta_data->>'full_name', new.email),
          new.email,
          v_invite.role);
  update team_invites set used_at = now() where email = v_invite.email;
  return new;
end;
$$;

-- Profiles: a real role, and team member (not owner) when nothing says otherwise.
-- Rows are only ever created by handle_new_user() (security definer), so the
-- starter insert policy goes.
alter table profiles alter column role set default 'va';
alter table profiles add constraint profiles_role_check check (role in ('owner', 'admin', 'va'));
drop policy if exists "auth insert profiles" on profiles;

-- Replaces §13's guard: also, only owners and admins edit someone else's
-- profile (name, email, time zone, calendar), and a time zone must exist.
create or replace function trg_profiles_guard_role()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.time_zone is distinct from old.time_zone and new.time_zone is not null
     and not exists (select 1 from pg_timezone_names where name = new.time_zone) then
    raise exception 'Unknown time zone: % (use a name like America/Chicago)', new.time_zone;
  end if;
  if current_user <> 'authenticated' then
    return new;
  end if;
  if old.id is distinct from auth.uid() and not public.is_team_admin() then
    raise exception 'You can only change your own profile';
  end if;
  if new.role is not distinct from old.role and new.is_active is not distinct from old.is_active then
    return new;
  end if;
  if not public.is_team_admin() then
    raise exception 'Only an owner or admin can change roles or deactivate people';
  end if;
  if (new.role = 'owner' or old.role = 'owner')
     and not exists (select 1 from profiles where id = auth.uid() and is_active and role = 'owner') then
    raise exception 'Only an owner can make someone an owner or change an owner';
  end if;
  if old.role = 'owner' and old.is_active and (new.role <> 'owner' or not new.is_active)
     and not exists (select 1 from profiles where role = 'owner' and is_active and id <> old.id) then
    raise exception 'Make someone else an owner first: the team needs at least one';
  end if;
  return new;
end;
$$;

commit;
