-- ============================================================
-- 0013_automations_builder.sql
-- ============================================================
-- What: the engine side of the automations builder (Phase B and
-- the wait step from Phase C).
--   1. Acquisitions end stages: Declined + No Deal (both Lost, after Trashed).
--   2. Trigger registry (automation_trigger_types) replaces the trigger_type
--      check constraint; new triggers: tag_removed, proposal_sent,
--      proposal_status_changed, proposal_no_reply, disposition_logged,
--      cadence_finished, time_in_stage, task_overdue, date_reached, manual.
--   3. Tag match modes (exact / contains / starts_with / any) for tag triggers
--      and conditions; legacy "%pattern%" configs keep working.
--   4. Conditions: any/all groups, between / empty, lead temperature, days in
--      stage, spread, yes/no facts (in cadence, open task, parked, proposal,
--      good phone, DNC) and custom fields.
--   5. Actions: wait (resumes via scheduled_jobs + run_due_jobs()), notify,
--      create_task assign_to = "round_robin" (least-loaded active VA).
--   6. Lead routing table (lead_routes): ingest_lead() picks the pipeline/stage
--      from the LaunchControl tags when it creates a deal, moves a repeat lead
--      forward out of the fallback pipeline only, can start a cadence, and
--      records proposals for "proposal made" / "declined proposal".
--   7. Cadence exit rules: won/lost/contract stage or an exit tag ends the
--      cadence. Re-enrolling now removes the old cadence's open task.
--   8. RPCs for the builder: count_matching_deals, test_rule,
--      count_rule_backfill / run_rule_on_matches, run_rule_on_deals,
--      automation_health, kpi_stage_weekly; views tag_usage, cadence_stats.
--   9. Seeds: Drip nurture cadence, "No Deal" disposition, routing rows.
-- Why: LaunchControl tags decide the pipeline; the Automations page needs a
-- builder that doesn't expose SQL patterns; VA lead quality is measured by
-- No Deal entries per week.
-- Rollback:
--   drop table if exists lead_routes, notifications cascade;
--   alter table automation_rules drop constraint automation_rules_trigger_type_fkey;
--   drop table automation_trigger_types;
--   alter table cadences drop column exit_on_outcome, drop column exit_tags;
--   then re-run the function bodies from 0006 (deal_matches, apply_actions,
--   enroll_deal, fire_automation, log_disposition, run_daily_maintenance) and
--   0008 (ingest_lead), and drop the functions/views/triggers created below.
--   Stages, cadence, disposition: archive them in the app.
-- ============================================================
begin;

-- ============================================================
-- 1. Acquisitions end stages
-- ============================================================
-- After Trashed (sort 100): the GHL importer sends lost opportunities to the
-- FIRST lost stage by sort order.
insert into pipeline_stages (pipeline_id, label, sort_order, is_won, is_lost, is_contract)
select p.id, v.label, v.sort_order, false, true, false
from pipelines p, (values ('Declined', 110), ('No Deal', 120)) as v(label, sort_order)
where p.name = '02. Acquisitions'
on conflict (pipeline_id, label) do nothing;

-- ============================================================
-- 2. Trigger registry
-- ============================================================
create table automation_trigger_types (
    key text primary key,
    label text not null,
    category text not null,
    is_time_based boolean not null default false,
    sort_order integer not null default 0
);

insert into automation_trigger_types (key, label, category, is_time_based, sort_order) values
('inbound_lead',         'New inbound lead',     'Leads',     false, 10),
('tag_added',            'Tag added',            'Leads',     false, 20),
('tag_removed',          'Tag removed',          'Leads',     false, 30),
('deal_created',         'Deal created',         'Pipeline',  false, 40),
('stage_changed',        'Stage changed',        'Pipeline',  false, 50),
('time_in_stage',        'Time in stage',        'Pipeline',  true,  60),
('deal_stale',           'Deal stale',           'Pipeline',  true,  70),
('proposal_sent',           'Proposal sent',           'Proposals',    false, 80),
('proposal_status_changed', 'Proposal status changed', 'Proposals',    false, 90),
('proposal_no_reply',       'No reply to proposal',    'Proposals',    true,  100),
('disposition_logged',   'Call outcome logged',  'Follow-up', false, 110),
('cadence_finished',     'Cadence finished',     'Follow-up', false, 120),
('task_completed',       'Task completed',       'Follow-up', false, 130),
('task_overdue',         'Task overdue',         'Follow-up', true,  140),
('date_reached',         'Date reached',         'Dates',     true,  150),
('manual',               'Run by hand',          'Manual',    false, 160);

alter table automation_rules drop constraint if exists automation_rules_trigger_type_check;
alter table automation_rules
  add constraint automation_rules_trigger_type_fkey
  foreign key (trigger_type) references automation_trigger_types(key);

-- ============================================================
-- 3. Cadence exit rules, lead routes, notifications
-- ============================================================
alter table cadences
  add column exit_on_outcome boolean not null default true,       -- won / lost / contract stage ends it
  add column exit_tags text[] not null default '{not interested}'; -- any of these tags ends it

create table lead_routes (
    id uuid primary key default uuid_generate_v4(),
    sort_order integer not null default 0,
    match text not null default 'exact' check (match in ('exact', 'contains', 'starts_with')),
    tag text,
    stage_id uuid not null references pipeline_stages(id),
    cadence_id uuid references cadences(id),
    record_proposal text check (record_proposal in ('sent', 'declined')),
    is_fallback boolean not null default false,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    check (is_fallback or nullif(btrim(tag), '') is not null)
);
create unique index uq_lead_routes_one_fallback on lead_routes(is_fallback) where is_fallback;
create index idx_lead_routes_order on lead_routes(sort_order) where is_active;

create table notifications (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid references auth.users(id),      -- null = everyone
    title text not null,
    body text,
    deal_id uuid references deals(id) on delete cascade,
    run_id uuid references automation_runs(id) on delete set null,
    read_at timestamptz,
    created_at timestamptz not null default now()
);
create index idx_notifications_unread on notifications(created_at desc) where read_at is null;

-- ============================================================
-- 4. Tag matching
-- ============================================================
create or replace function tag_matches_mode(p_label text, p_mode text, p_pattern text)
returns boolean
language sql
immutable
as $$
  select case coalesce(p_mode, 'exact')
           when 'contains'    then position(lower(btrim(p_pattern)) in lower(p_label)) > 0
           when 'starts_with' then left(lower(p_label), length(btrim(p_pattern))) = lower(btrim(p_pattern))
           else lower(btrim(p_label)) = lower(btrim(p_pattern))
         end
$$;

-- Trigger config for tag triggers:
--   {"match": "exact|contains|starts_with", "tag": "wants proposal"}
--   {"match": "any", "tags": ["drip", "nurture"]}
--   {"tag": "%wants proposal%"}   (no match key: legacy ILIKE pattern)
--   {}                         (any tag)
create or replace function tag_config_matches(p_label text, p_cfg jsonb)
returns boolean
language sql
immutable
as $$
  select case
    when p_label is null then false
    when p_cfg ? 'match' and p_cfg->>'match' = 'any' then
      exists (select 1 from jsonb_array_elements_text(coalesce(p_cfg->'tags', '[]')) x
              where lower(btrim(x)) = lower(btrim(p_label)))
    when p_cfg ? 'match' then tag_matches_mode(p_label, p_cfg->>'match', p_cfg->>'tag')
    when p_cfg ? 'tag' then p_label ilike (p_cfg->>'tag')
    else true
  end
$$;

-- ============================================================
-- 5. Conditions
-- ============================================================
-- One condition {"field", "op", "value"} against one deal.
--   tag:         has | not_has | matches (ILIKE) | contains | starts_with | any_of | none_of
--   stage / pipeline: eq | neq                                    value: uuid
--   state / county / lead_source: eq | neq | in | empty | not_empty
--   lead_temperature: eq | neq                                    value: label or uuid
--   acreage / proposal_price / estimated_resale_price / spread /
--   days_since_contact / days_in_stage:
--                gt | gte | lt | lte | eq | between [a,b] | empty | not_empty
--   in_cadence / has_open_task / is_parked / has_proposal / has_good_phone / any_phone_dnc:
--                is_true | is_false     (in_cadence value: optional cadence uuid)
--   custom:<key>: eq | neq | contains | gt | lt | empty | not_empty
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

  elsif f in ('state', 'county', 'lead_source', 'lead_temperature') then
    txt := case f
             when 'state' then d.state
             when 'county' then d.county
             when 'lead_temperature' then d.lead_temperature_id::text
             else (select s.lead_source_id::text from contacts s where s.id = d.primary_contact_id)
           end;
    if o in ('empty', 'not_empty') then
      ok := nullif(btrim(coalesce(txt, '')), '') is null;
      if o = 'not_empty' then ok := not ok; end if;
    elsif o = 'in' and jsonb_typeof(v) = 'array' then
      ok := exists (select 1 from jsonb_array_elements_text(v) x where lower(x) = lower(txt));
    else
      if f in ('lead_temperature', 'lead_source') and v#>>'{}' !~* '^[0-9a-f-]{36}$' then
        -- value given as a label
        ok := exists (select 1 from lookup_values lv
                      where lv.id::text = txt and lower(lv.label) = lower(btrim(v#>>'{}')));
      else
        ok := lower(coalesce(txt, '')) = lower(coalesce(v#>>'{}', ''));
      end if;
      if o = 'neq' then ok := not ok; end if;
    end if;

  elsif f in ('acreage', 'proposal_price', 'estimated_resale_price', 'spread',
              'days_since_contact', 'days_in_stage') then
    num := case f
             when 'acreage' then d.acreage
             when 'proposal_price' then d.proposal_price
             when 'estimated_resale_price' then d.estimated_resale_price
             when 'spread' then d.projected_gross_spread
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

-- AND of conditions ([] = always true). An element may be a group:
-- {"any": [conditions...]} (OR) or {"all": [conditions...]} (AND).
create or replace function deal_matches(p_deal uuid, p_conditions jsonb)
returns boolean
language plpgsql
stable
as $$
declare
  c jsonb;
  e jsonb;
  ok boolean;
begin
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'array' or jsonb_array_length(p_conditions) = 0 then
    return true;
  end if;
  if not exists (select 1 from deals where id = p_deal) then return false; end if;

  for c in select * from jsonb_array_elements(p_conditions) loop
    if c ? 'any' then
      ok := false;
      for e in select * from jsonb_array_elements(coalesce(c->'any', '[]')) loop
        if deal_matches(p_deal, jsonb_build_array(e)) then ok := true; exit; end if;
      end loop;
      if jsonb_array_length(coalesce(c->'any', '[]')) = 0 then ok := true; end if;
    elsif c ? 'all' then
      ok := deal_matches(p_deal, c->'all');
    else
      ok := deal_condition_ok(p_deal, c);
    end if;
    if not ok then return false; end if;
  end loop;
  return true;
end;
$$;

-- Each top-level condition with its result, for "Test on a deal".
create or replace function explain_conditions(p_deal uuid, p_conditions jsonb)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object('condition', c, 'ok', deal_matches(p_deal, jsonb_build_array(c)))
                            order by n), '[]')
  from jsonb_array_elements(coalesce(p_conditions, '[]')) with ordinality as x(c, n)
$$;

-- Active (not deleted, not won/lost) deals matching the conditions: the live
-- "N deals match right now" count in the builder.
create or replace function count_matching_deals(p_conditions jsonb)
returns integer
language sql
stable
as $$
  select count(*)::int
  from deals d left join pipeline_stages ps on ps.id = d.stage_id
  where d.deleted_at is null and not coalesce(ps.is_won or ps.is_lost, false)
    and deal_matches(d.id, p_conditions)
$$;

-- ============================================================
-- 6. Cadences: re-enroll removes the old cadence's open task
-- ============================================================
create or replace function enroll_deal(p_deal uuid, p_cadence uuid default null)
returns uuid
language plpgsql
as $$
declare
  v_cadence uuid := p_cadence;
  v_anchor timestamptz;
  v_enr uuid;
begin
  if v_cadence is null then
    select id into v_cadence from cadences where is_default and not is_archived limit 1;
  end if;
  if v_cadence is null then
    raise exception 'No cadence given and no default cadence configured';
  end if;

  -- 0013: the old cadence's next call isn't done, it's replaced: remove it
  -- (soft delete, so it doesn't count as a completed follow-up)
  update tasks set deleted_at = now(), updated_by = auth.uid()
    where deal_id = p_deal and source = 'cadence' and not completed and deleted_at is null
      and enrollment_id in (select id from cadence_enrollments
                            where deal_id = p_deal and status in ('active', 'paused'));
  update cadence_enrollments set status = 'exited', ended_at = now(), exit_reason = 're-enrolled'
    where deal_id = p_deal and status in ('active', 'paused');

  select case c.anchor when 'lead_created' then d.created_at else now() end
    into v_anchor
    from cadences c, deals d where c.id = v_cadence and d.id = p_deal;

  insert into cadence_enrollments (deal_id, cadence_id, anchor_at, created_by)
  values (p_deal, v_cadence, coalesce(v_anchor, now()), auth.uid())
  returning id into v_enr;

  perform apply_actions(p_deal, '[{"type":"advance_cadence"}]', '{"source":"cadence"}');
  return v_enr;
end;
$$;

-- ============================================================
-- 7. Action executor (0006 + wait, notify, round-robin assignment)
-- ============================================================
-- New actions:
--   {"type":"wait","days":2,"hours":0,"at_hour":9,"weekdays_only":true}
--       stops here; the remaining actions are queued as a scheduled_jobs row
--       (kind run_actions) and resumed by run_due_jobs(). at_hour is local
--       time in America/New_York.
--   {"type":"notify","title":"...","body":"...","user_id":"<uuid>|null"}
--   create_task "assign_to": "round_robin" → the active VA with the fewest open tasks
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
        elsif a->>'field' in ('lead_temperature', 'deal_strategy') then
          select id into v_id from lookup_values
            where category = a->>'field' and lower(label) = lower(a->>'value');
          if v_id is null then raise exception 'set_field: no % "%"', a->>'field', a->>'value'; end if;
          if a->>'field' = 'lead_temperature' then
            update deals set lead_temperature_id = v_id, updated_by = v_uid where id = p_deal;
          else
            update deals set deal_strategy_id = v_id, updated_by = v_uid where id = p_deal;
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
          v_resume := ((v_resume at time zone 'America/New_York')::date
                       + make_interval(hours => (a->>'at_hour')::int)) at time zone 'America/New_York';
        end if;
        if coalesce((a->>'weekdays_only')::boolean, false) then
          while extract(isodow from v_resume at time zone 'America/New_York') in (6, 7) loop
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

      elsif t in ('send_sms', 'webhook') then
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

-- ============================================================
-- 8. Rule firing
-- ============================================================
-- Does an event satisfy a rule's trigger options? (Time-based triggers are
-- matched when run_daily_maintenance() picks the deals, so they pass here.)
create or replace function rule_trigger_matches(p_trigger text, cfg jsonb, ev jsonb)
returns boolean
language plpgsql
stable
as $$
begin
  cfg := coalesce(cfg, '{}');
  ev := coalesce(ev, '{}');
  if ev ? 'backfill' or ev ? 'manual' then
    return true;
  end if;
  if p_trigger = 'stage_changed' then
    if cfg ? 'to_stage_id' and (cfg->>'to_stage_id') is distinct from (ev->>'to_stage_id') then return false; end if;
    if cfg ? 'from_stage_id' and (cfg->>'from_stage_id') is distinct from (ev->>'from_stage_id') then return false; end if;
    if cfg ? 'to_pipeline_id' then
      -- "enters pipeline": lands in it from a different pipeline (or from no stage)
      if (select pipeline_id::text from pipeline_stages where id = nullif(ev->>'to_stage_id', '')::uuid)
           is distinct from cfg->>'to_pipeline_id' then return false; end if;
      if (select pipeline_id::text from pipeline_stages where id = nullif(ev->>'from_stage_id', '')::uuid)
           is not distinct from cfg->>'to_pipeline_id' then return false; end if;
    end if;
  elsif p_trigger = 'deal_created' then
    if cfg ? 'pipeline_id' and (select pipeline_id::text from pipeline_stages
                                where id = nullif(ev->>'stage_id', '')::uuid) is distinct from cfg->>'pipeline_id' then
      return false;
    end if;
  elsif p_trigger in ('tag_added', 'tag_removed') then
    return tag_config_matches(ev->>'tag', cfg);
  elsif p_trigger = 'inbound_lead' then
    if cfg ? 'source' and lower(coalesce(nullif(btrim(ev->>'source'), ''), 'launchcontrol'))
                          <> lower(cfg->>'source') then return false; end if;
  elsif p_trigger = 'deal_stale' then
    if cfg ? 'days' and coalesce((ev->>'days_stale')::int, 0) < (cfg->>'days')::int then return false; end if;
  elsif p_trigger = 'task_completed' then
    if nullif(cfg->>'title_contains', '') is not null
       and position(lower(cfg->>'title_contains') in lower(coalesce(ev->>'title', ''))) = 0 then return false; end if;
  elsif p_trigger = 'proposal_sent' then
    if cfg ? 'min_amount' and coalesce((ev->>'amount')::numeric, 0) < (cfg->>'min_amount')::numeric then return false; end if;
    if cfg ? 'max_amount' and coalesce((ev->>'amount')::numeric, 0) > (cfg->>'max_amount')::numeric then return false; end if;
  elsif p_trigger = 'proposal_status_changed' then
    if cfg ? 'to_status' and (cfg->>'to_status') is distinct from (ev->>'to_status') then return false; end if;
  elsif p_trigger = 'disposition_logged' then
    if cfg ? 'disposition_id' and (cfg->>'disposition_id') is distinct from (ev->>'disposition_id') then return false; end if;
  elsif p_trigger = 'cadence_finished' then
    if cfg ? 'cadence_id' and (cfg->>'cadence_id') is distinct from (ev->>'cadence_id') then return false; end if;
    if coalesce((cfg->>'no_contact')::boolean, false) and coalesce((ev->>'contacted')::boolean, false) then return false; end if;
  end if;
  return true;
end;
$$;

-- Run one rule on one deal: re-entry check, conditions, actions, run log.
-- Returns true when it ran. p_ignore_reentry is for "Run by hand".
create or replace function execute_rule(p_rule uuid, p_deal uuid, p_trigger text,
                                        p_event jsonb default '{}', p_ignore_reentry boolean default false)
returns boolean
language plpgsql
as $$
declare
  r automation_rules%rowtype;
  v_depth integer := coalesce(nullif(current_setting('crm.automation_depth', true), ''), '0')::int;
  v_run uuid;
  v_out jsonb;
  v_step jsonb;
  v_i integer := 0;
  v_failed boolean := false;
begin
  if v_depth >= 3 or p_deal is null then
    return false;
  end if;
  select * into r from automation_rules where id = p_rule;
  if not found then return false; end if;
  if not exists (select 1 from deals where id = p_deal and deleted_at is null) then return false; end if;

  if not r.allow_reentry and not p_ignore_reentry and exists (
      select 1 from automation_runs ar
      where ar.rule_id = r.id and ar.deal_id = p_deal and ar.status = 'done') then
    return false;
  end if;
  if not deal_matches(p_deal, r.conditions) then
    return false;
  end if;

  insert into automation_runs (rule_id, deal_id, trigger_type, trigger_event)
  values (r.id, p_deal, p_trigger, coalesce(p_event, '{}')) returning id into v_run;

  perform set_config('crm.automation_depth', (v_depth + 1)::text, true);
  v_out := apply_actions(p_deal, r.actions,
                         jsonb_build_object('run_id', v_run, 'rule_id', r.id, 'source', 'automation'));
  perform set_config('crm.automation_depth', v_depth::text, true);

  for v_step in select * from jsonb_array_elements(v_out->'steps') loop
    v_i := v_i + 1;
    insert into automation_run_steps (run_id, step_no, action_type, status, result)
    values (v_run, v_i, v_step->>'type', v_step->>'status', coalesce(v_step->'result', '{}'));
    v_failed := v_failed or (v_step->>'status') = 'failed';
  end loop;

  update automation_runs set status = case when v_failed then 'failed' else 'done' end,
         finished_at = now()
    where id = v_run;
  return true;
end;
$$;

create or replace function fire_automation(p_trigger text, p_deal uuid, p_event jsonb default '{}')
returns integer
language plpgsql
as $$
declare
  r automation_rules%rowtype;
  v_depth integer := coalesce(nullif(current_setting('crm.automation_depth', true), ''), '0')::int;
  v_n integer := 0;
begin
  if v_depth >= 3 or p_deal is null then
    return 0;
  end if;
  for r in select * from automation_rules
           where is_active and trigger_type = p_trigger
           order by sort_order, created_at loop
    if not rule_trigger_matches(p_trigger, r.trigger_config, p_event) then
      continue;
    end if;
    if execute_rule(r.id, p_deal, p_trigger, p_event) then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

-- ============================================================
-- 9. New event sources
-- ============================================================
create or replace function trg_deal_tags_fire_removed()
returns trigger language plpgsql as $$
begin
  perform fire_automation('tag_removed', old.deal_id,
    jsonb_build_object('tag', (select label from tags where id = old.tag_id)));
  return null;
end; $$;

create trigger trg_deal_tags_automation_removed
  after delete on deal_tags for each row execute function trg_deal_tags_fire_removed();

create or replace function trg_proposals_fire()
returns trigger language plpgsql as $$
begin
  if new.deal_id is null then return null; end if;
  if tg_op = 'INSERT' then
    if coalesce(new.proposal_status, 'sent') = 'sent' then
      perform fire_automation('proposal_sent', new.deal_id,
        jsonb_build_object('proposal_id', new.id, 'amount', new.proposal_amount));
    else
      perform fire_automation('proposal_status_changed', new.deal_id,
        jsonb_build_object('proposal_id', new.id, 'amount', new.proposal_amount, 'to_status', new.proposal_status));
    end if;
  elsif new.proposal_status is distinct from old.proposal_status then
    perform fire_automation('proposal_status_changed', new.deal_id,
      jsonb_build_object('proposal_id', new.id, 'amount', new.proposal_amount,
                         'from_status', old.proposal_status, 'to_status', new.proposal_status));
  end if;
  return null;
end; $$;

create trigger trg_proposals_automation
  after insert or update of proposal_status on proposals for each row execute function trg_proposals_fire();

create or replace function trg_enrollments_fire_finished()
returns trigger language plpgsql as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    perform fire_automation('cadence_finished', new.deal_id,
      jsonb_build_object('cadence_id', new.cadence_id, 'enrollment_id', new.id,
        'contacted', exists (select 1 from activities a join dispositions d on d.id = a.disposition_id
                             -- strictly after: the call that started the cadence doesn't count
                             where a.deal_id = new.deal_id and a.activity_date > new.started_at
                               and d.counts_as_contact)));
  end if;
  return null;
end; $$;

create trigger trg_enrollments_automation_finished
  after update of status on cadence_enrollments for each row execute function trg_enrollments_fire_finished();

-- Cadence exit rules. Runs before the stage automation trigger ("y" < "z"),
-- so a rule that starts a new cadence on the new stage still wins.
create or replace function cadence_exit_check(p_deal uuid, p_tag text default null)
returns boolean
language plpgsql
as $$
declare
  v_reason text;
begin
  select case
           when p_tag is not null then
             case when lower(btrim(p_tag)) = any (select lower(x) from unnest(c.exit_tags) x)
                  then 'tag: ' || p_tag end
           when c.exit_on_outcome and coalesce(ps.is_won or ps.is_lost or ps.is_contract, false)
             then 'stage: ' || ps.label
         end
    into v_reason
  from cadence_enrollments e
  join cadences c on c.id = e.cadence_id
  join deals d on d.id = e.deal_id
  left join pipeline_stages ps on ps.id = d.stage_id
  where e.deal_id = p_deal and e.status = 'active'
  order by e.started_at desc limit 1;

  if v_reason is null then return false; end if;
  perform apply_actions(p_deal, jsonb_build_array(jsonb_build_object('type', 'end_cadence', 'reason', v_reason)),
                        '{"source":"automation"}');
  return true;
end;
$$;

create or replace function trg_deals_cadence_exit()
returns trigger language plpgsql as $$
begin
  if new.stage_id is distinct from old.stage_id then
    perform cadence_exit_check(new.id);
  end if;
  return null;
end; $$;

create trigger trg_deals_y_cadence_exit
  after update of stage_id on deals for each row execute function trg_deals_cadence_exit();

create or replace function trg_deal_tags_cadence_exit()
returns trigger language plpgsql as $$
begin
  perform cadence_exit_check(new.deal_id, (select label from tags where id = new.tag_id));
  return null;
end; $$;

create trigger trg_deal_tags_cadence_exit
  after insert on deal_tags for each row execute function trg_deal_tags_cadence_exit();

-- log_disposition (0006) + fires disposition_logged after the disposition's
-- own actions and before the next-step guarantee, so a rule's task counts.
create or replace function log_disposition(
  p_deal uuid, p_disposition uuid, p_task uuid default null,
  p_phone uuid default null, p_session uuid default null, p_notes text default null)
returns jsonb
language plpgsql
as $$
declare
  v_disp dispositions%rowtype;
  v_deal deals%rowtype;
  v_act uuid;
  v_enr uuid;
  v_out jsonb;
  v_won_lost boolean;
begin
  select * into v_disp from dispositions where id = p_disposition;
  if not found then raise exception 'Unknown disposition %', p_disposition; end if;
  select * into v_deal from deals where id = p_deal;
  if not found then raise exception 'Unknown deal %', p_deal; end if;

  select id into v_enr from cadence_enrollments
    where deal_id = p_deal and status = 'active' order by started_at desc limit 1;

  insert into activities (deal_id, contact_id, user_id, activity_type, channel, direction,
                          disposition_id, phone_id, session_id, enrollment_id, cadence_step_no,
                          summary, details)
  values (p_deal, v_deal.primary_contact_id, auth.uid(), 'call', 'call', 'outbound',
          p_disposition, p_phone, p_session, v_enr,
          (select cadence_step_no from tasks where id = p_task),
          v_disp.label, p_notes)
  returning id into v_act;

  if p_task is not null then
    update tasks set completed = true, completed_at = now(), updated_by = auth.uid()
      where id = p_task and not completed;
  end if;

  v_out := apply_actions(p_deal, v_disp.actions,
             jsonb_build_object('phone_id', p_phone, 'source', 'disposition'));

  perform fire_automation('disposition_logged', p_deal,
    jsonb_build_object('disposition_id', p_disposition, 'activity_id', v_act));

  select coalesce(ps.is_won or ps.is_lost, false) into v_won_lost
    from deals d left join pipeline_stages ps on ps.id = d.stage_id where d.id = p_deal;

  if not coalesce(v_won_lost, false)
     and not exists (select 1 from deals where id = p_deal and is_parked)
     and not exists (select 1 from tasks where deal_id = p_deal and not completed and deleted_at is null)
     and exists (select 1 from cadence_enrollments where deal_id = p_deal and status = 'active') then
    v_out := jsonb_set(v_out, '{steps}', (v_out->'steps') ||
      (apply_actions(p_deal, '[{"type":"advance_cadence"}]', '{"source":"cadence"}')->'steps'));
  end if;

  return jsonb_build_object('activity_id', v_act) || v_out;
end;
$$;

-- ============================================================
-- 10. Lead routing
-- ============================================================
-- First active route (by sort order) whose tag matches any of the lead's
-- tags; otherwise the fallback route; otherwise nothing.
create or replace function lead_route_for(p_tags text[])
returns lead_routes
language plpgsql
stable
as $$
declare
  r lead_routes%rowtype;
begin
  select lr.* into r from lead_routes lr
  join pipeline_stages ps on ps.id = lr.stage_id and not ps.is_archived
  where lr.is_active and not lr.is_fallback
    and exists (select 1 from unnest(coalesce(p_tags, '{}')) t where tag_matches_mode(t, lr.match, lr.tag))
  order by lr.sort_order, lr.created_at
  limit 1;
  if not found then
    select lr.* into r from lead_routes lr
    join pipeline_stages ps on ps.id = lr.stage_id and not ps.is_archived
    where lr.is_active and lr.is_fallback;
  end if;
  return r;
end;
$$;

-- ingest_lead (0008) + routing. Changes are marked "0013".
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
  v_route lead_routes%rowtype;   -- 0013
  v_routed boolean := false;     -- 0013: deal was placed or moved by a route
  v_proposal numeric;               -- 0013
  v_won_lost boolean;            -- 0013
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
  v_msg := coalesce(nullif(btrim(p_payload->>'message'), ''),
                    nullif(btrim(p_payload->>'conversation'), ''),
                    nullif(btrim(p_payload->>'notes'), ''));
  insert into activities (deal_id, contact_id, activity_type, channel, summary, details)
  values (v_deal, v_contact, 'note', 'system',
          'Inbound lead via ' || v_source
            || coalesce(' — ' || nullif(btrim(p_payload->>'campaign'), ''), ''),
          v_msg);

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

-- ============================================================
-- 11. Scheduled jobs: resume waits
-- ============================================================
-- Runs due run_actions jobs (rules paused by a wait step). Before resuming it
-- re-checks the rule: switched off or conditions no longer true → cancelled.
-- Schedule with pg_cron every 15 minutes (see the plan doc); the daily
-- maintenance also calls it.
create or replace function run_due_jobs(p_limit integer default 200)
returns integer
language plpgsql
as $$
declare
  j scheduled_jobs%rowtype;
  v_rule automation_rules%rowtype;
  v_out jsonb;
  v_step jsonb;
  v_i integer;
  v_failed boolean;
  v_run uuid;
  v_n integer := 0;
begin
  for j in select * from scheduled_jobs
           where status = 'pending' and kind = 'run_actions' and run_at <= now()
           order by run_at limit p_limit
           for update skip locked loop
    begin
      update scheduled_jobs set status = 'running', attempts = attempts + 1 where id = j.id;
      v_run := nullif(j.payload#>>'{ctx,run_id}', '')::uuid;
      select * into v_rule from automation_rules where id = nullif(j.payload#>>'{ctx,rule_id}', '')::uuid;

      if not exists (select 1 from deals where id = j.deal_id and deleted_at is null) then
        update scheduled_jobs set status = 'cancelled', last_error = 'deal deleted' where id = j.id;
      elsif v_rule.id is not null and (not v_rule.is_active or not deal_matches(j.deal_id, v_rule.conditions)) then
        update scheduled_jobs set status = 'cancelled',
               last_error = case when not v_rule.is_active then 'rule switched off' else 'conditions no longer match' end
          where id = j.id;
      else
        v_out := apply_actions(j.deal_id, j.payload->'actions', coalesce(j.payload->'ctx', '{}'));
        if v_run is not null then
          select coalesce(max(step_no), 0) into v_i from automation_run_steps where run_id = v_run;
          v_failed := false;
          for v_step in select * from jsonb_array_elements(v_out->'steps') loop
            v_i := v_i + 1;
            insert into automation_run_steps (run_id, step_no, action_type, status, result)
            values (v_run, v_i, v_step->>'type', v_step->>'status', coalesce(v_step->'result', '{}'));
            v_failed := v_failed or (v_step->>'status') = 'failed';
          end loop;
          if v_failed then update automation_runs set status = 'failed' where id = v_run; end if;
        end if;
        update scheduled_jobs set status = 'done' where id = j.id;
        v_n := v_n + 1;
      end if;
    exception when others then
      update scheduled_jobs set status = 'failed', last_error = sqlerrm where id = j.id;
    end;
  end loop;
  return v_n;
end;
$$;

-- ============================================================
-- 12. Daily maintenance (0006 + time-based triggers + due jobs)
-- ============================================================
-- Time-based triggers fire on the day the threshold is reached (= N days), so
-- a rule with re-entry doesn't repeat every day.
create or replace function run_daily_maintenance()
returns jsonb
language plpgsql
as $$
declare
  d record;
  r automation_rules%rowtype;
  v_unparked integer := 0;
  v_stale integer := 0;
  v_timed integer := 0;
  v_jobs integer;
  v_days integer;
  v_field text;
begin
  for d in select id from deals
           where is_parked and parked_until is not null and parked_until <= current_date
             and deleted_at is null loop
    update deals set is_parked = false, parked_until = null where id = d.id;
    perform apply_actions(d.id,
      '[{"type":"create_task","title":"Unparked — follow up","offset_days":0}]',
      '{"source":"automation"}');
    v_unparked := v_unparked + 1;
  end loop;

  if exists (select 1 from automation_rules where is_active and trigger_type = 'deal_stale') then
    for d in select b.deal_id, coalesce(b.days_since_contact, 0) as days
             from deal_badges b where b.is_stale loop
      v_stale := v_stale + fire_automation('deal_stale', d.deal_id,
                                           jsonb_build_object('days_stale', d.days));
    end loop;
  end if;

  for r in select * from automation_rules
           where is_active and trigger_type in ('time_in_stage', 'task_overdue', 'proposal_no_reply', 'date_reached')
           order by sort_order, created_at loop
    v_days := coalesce((r.trigger_config->>'days')::int, 7);
    if r.trigger_type = 'time_in_stage' then
      for d in select dst.deal_id from deal_stage_times dst
               where dst.days_in_stage = v_days
                 and (nullif(r.trigger_config->>'stage_id', '') is null
                      or dst.stage_id::text = r.trigger_config->>'stage_id') loop
        if execute_rule(r.id, d.deal_id, r.trigger_type, jsonb_build_object('days', v_days)) then
          v_timed := v_timed + 1; end if;
      end loop;
    elsif r.trigger_type = 'task_overdue' then
      for d in select distinct t.deal_id from tasks t
               where t.deal_id is not null and not t.completed and t.deleted_at is null
                 and current_date - t.due_date = v_days loop
        if execute_rule(r.id, d.deal_id, r.trigger_type, jsonb_build_object('days', v_days)) then
          v_timed := v_timed + 1; end if;
      end loop;
    elsif r.trigger_type = 'proposal_no_reply' then
      for d in select distinct o.deal_id from proposals o
               where o.deal_id is not null and coalesce(o.proposal_status, 'sent') = 'sent'
                 and current_date - o.proposal_date = v_days
                 and not exists (select 1 from proposals o2 where o2.deal_id = o.deal_id and o2.proposal_date > o.proposal_date) loop
        if execute_rule(r.id, d.deal_id, r.trigger_type, jsonb_build_object('days', v_days)) then
          v_timed := v_timed + 1; end if;
      end loop;
    else
      -- date_reached: {"field": "expected_close_date|signed_contract_date|actual_close_date|parked_until|custom:<key>",
      --                "offset_days": -3}   (fires on field date + offset_days)
      v_field := coalesce(r.trigger_config->>'field', 'expected_close_date');
      for d in select x.id as deal_id from deals x
               where x.deleted_at is null
                 and (case v_field
                        when 'expected_close_date' then x.expected_close_date
                        when 'signed_contract_date' then x.signed_contract_date
                        when 'actual_close_date' then x.actual_close_date
                        when 'parked_until' then x.parked_until
                        else case when x.custom_fields->>substr(v_field, 8) ~ '^\d{4}-\d{2}-\d{2}'
                                  then left(x.custom_fields->>substr(v_field, 8), 10)::date end
                      end) + coalesce((r.trigger_config->>'offset_days')::int, 0) = current_date loop
        if execute_rule(r.id, d.deal_id, r.trigger_type, jsonb_build_object('field', v_field)) then
          v_timed := v_timed + 1; end if;
      end loop;
    end if;
  end loop;

  v_jobs := run_due_jobs();

  return jsonb_build_object('unparked', v_unparked, 'stale_rule_runs', v_stale,
                            'timed_rule_runs', v_timed, 'jobs_run', v_jobs);
end;
$$;

-- ============================================================
-- 13. Builder RPCs: backfill, run by hand, test
-- ============================================================
-- Active deals a rule would run on if it were switched on now: the trigger's
-- "current state" (has the tag, is in the stage, …), the conditions, and
-- not already run (or already backfilled, for re-entry rules).
create or replace function rule_backfill_deals(p_rule uuid)
returns setof uuid
language plpgsql
stable
as $$
declare
  r automation_rules%rowtype;
  cfg jsonb;
begin
  select * into r from automation_rules where id = p_rule;
  if not found then return; end if;
  cfg := coalesce(r.trigger_config, '{}');

  return query
  select d.id
  from deals d left join pipeline_stages ps on ps.id = d.stage_id
  where d.deleted_at is null
    and not coalesce(ps.is_won or ps.is_lost, false)
    and case r.trigger_type
          when 'tag_added' then exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                                        where dt.deal_id = d.id and tag_config_matches(t.label, cfg))
          when 'tag_removed' then not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                                              where dt.deal_id = d.id and tag_config_matches(t.label, cfg))
          when 'stage_changed' then (nullif(cfg->>'to_stage_id', '') is null or d.stage_id::text = cfg->>'to_stage_id')
                                and (nullif(cfg->>'to_pipeline_id', '') is null or d.pipeline_id::text = cfg->>'to_pipeline_id')
          when 'deal_created' then nullif(cfg->>'pipeline_id', '') is null or d.pipeline_id::text = cfg->>'pipeline_id'
          when 'inbound_lead' then exists (select 1 from inbound_events ie where ie.result->>'deal_id' = d.id::text)
          when 'time_in_stage' then exists (select 1 from deal_stage_times dst where dst.deal_id = d.id
                                              and dst.days_in_stage >= coalesce((cfg->>'days')::int, 7)
                                              and (nullif(cfg->>'stage_id', '') is null or dst.stage_id::text = cfg->>'stage_id'))
          when 'deal_stale' then current_date - coalesce(d.last_contact_date, d.created_at::date) >= coalesce((cfg->>'days')::int, 14)
          when 'disposition_logged' then exists (select 1 from activities a where a.deal_id = d.id
                                                   and a.disposition_id is not null
                                                   and (nullif(cfg->>'disposition_id', '') is null or a.disposition_id::text = cfg->>'disposition_id'))
          when 'proposal_sent' then exists (select 1 from proposals o where o.deal_id = d.id and coalesce(o.proposal_status, 'sent') = 'sent')
          when 'proposal_status_changed' then exists (select 1 from proposals o where o.deal_id = d.id
                                                     and (nullif(cfg->>'to_status', '') is null or o.proposal_status = cfg->>'to_status'))
          when 'cadence_finished' then exists (select 1 from cadence_enrollments e where e.deal_id = d.id and e.status = 'completed'
                                                 and (nullif(cfg->>'cadence_id', '') is null or e.cadence_id::text = cfg->>'cadence_id'))
          else true
        end
    and not exists (select 1 from automation_runs ar
                    where ar.rule_id = r.id and ar.deal_id = d.id
                      and ((not r.allow_reentry and ar.status = 'done') or ar.trigger_event ? 'backfill'))
    and deal_matches(d.id, r.conditions);
end;
$$;

create or replace function count_rule_backfill(p_rule uuid)
returns integer
language sql
stable
as $$ select count(*)::int from rule_backfill_deals(p_rule) $$;

-- Runs the rule on up to p_limit matching deals; call again while remaining > 0.
create or replace function run_rule_on_matches(p_rule uuid, p_limit integer default 200)
returns jsonb
language plpgsql
as $$
declare
  r automation_rules%rowtype;
  v_deal uuid;
  v_ran integer := 0;
begin
  select * into r from automation_rules where id = p_rule;
  if not found then raise exception 'Unknown rule %', p_rule; end if;
  for v_deal in select x from rule_backfill_deals(p_rule) x limit p_limit loop
    if execute_rule(r.id, v_deal, r.trigger_type, '{"backfill": true}', true) then
      v_ran := v_ran + 1;
    end if;
  end loop;
  return jsonb_build_object('ran', v_ran, 'remaining', count_rule_backfill(p_rule));
end;
$$;

-- "Run by hand" on chosen deals (ignores once-per-deal; conditions still apply).
create or replace function run_rule_on_deals(p_rule uuid, p_deals uuid[])
returns jsonb
language plpgsql
as $$
declare
  v_deal uuid;
  v_ran integer := 0;
  v_skipped integer := 0;
begin
  if not exists (select 1 from automation_rules where id = p_rule) then
    raise exception 'Unknown rule %', p_rule;
  end if;
  foreach v_deal in array coalesce(p_deals, '{}') loop
    if execute_rule(p_rule, v_deal, 'manual', '{"manual": true}', true) then
      v_ran := v_ran + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;
  return jsonb_build_object('ran', v_ran, 'skipped', v_skipped);
end;
$$;

-- Dry run: what would this rule do on this deal? Writes nothing.
create or replace function test_rule(p_rule uuid, p_deal uuid)
returns jsonb
language plpgsql
stable
as $$
declare
  r automation_rules%rowtype;
  v_already boolean;
  v_ok boolean;
begin
  select * into r from automation_rules where id = p_rule;
  if not found then raise exception 'Unknown rule %', p_rule; end if;
  v_already := exists (select 1 from automation_runs ar
                       where ar.rule_id = r.id and ar.deal_id = p_deal and ar.status = 'done');
  v_ok := deal_matches(p_deal, r.conditions);
  return jsonb_build_object(
    'conditions', explain_conditions(p_deal, r.conditions),
    'conditions_ok', v_ok,
    'already_ran', v_already,
    'would_run', v_ok and (r.allow_reentry or not v_already),
    'actions', r.actions);
end;
$$;

-- ============================================================
-- 14. Health, tag usage, cadence stats, weekly stage KPI
-- ============================================================
create view tag_usage with (security_invoker = on) as
select t.id, t.label, t.color, t.created_at,
       count(dt.deal_id) as deal_count,
       max(dt.created_at) as last_seen
from tags t
left join deal_tags dt on dt.tag_id = t.id
where not t.is_archived
group by t.id;

create view cadence_stats with (security_invoker = on) as
select c.id as cadence_id,
       count(*) filter (where e.status = 'active') as active,
       count(*) filter (where e.status = 'completed') as completed,
       count(*) filter (where e.status = 'exited') as exited,
       (select count(*) from cadence_steps s where s.cadence_id = c.id) as steps
from cadences c
left join cadence_enrollments e on e.cadence_id = c.id
group by c.id;

create or replace function automation_health()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'new_tags', coalesce((
      select jsonb_agg(jsonb_build_object('label', tu.label, 'deal_count', tu.deal_count, 'last_seen', tu.last_seen)
                       order by tu.deal_count desc)
      from tag_usage tu
      where tu.created_at >= now() - interval '30 days' and tu.deal_count > 0
        and not exists (select 1 from automation_rules ar
                        where position(lower(tu.label) in lower(ar.trigger_config::text || ar.conditions::text)) > 0)
        and not exists (select 1 from lead_routes lr where lr.tag is not null
                          and tag_matches_mode(tu.label, lr.match, lr.tag))), '[]'),
    'unrouted_leads', (
      select count(*) from inbound_events ie
      where ie.received_at >= now() - interval '30 days' and ie.error is null
        and coalesce(ie.result->>'route', 'fallback') = 'fallback'
        and coalesce((ie.result->>'inbound_rules_run')::int, 0) = 0),
    'failed_runs', coalesce((
      select jsonb_agg(x order by x->>'last' desc) from (
        select jsonb_build_object('rule_id', ar.rule_id, 'name', r.name, 'count', count(*),
                                  'last', max(ar.started_at),
                                  'error', (select s.result->>'error' from automation_run_steps s
                                            join automation_runs a2 on a2.id = s.run_id
                                            where a2.rule_id = ar.rule_id and s.status = 'failed'
                                            order by s.executed_at desc limit 1)) as x
        from automation_runs ar left join automation_rules r on r.id = ar.rule_id
        where ar.status = 'failed' and ar.started_at >= now() - interval '7 days'
        group by ar.rule_id, r.name) q), '[]'),
    'silent_rules', coalesce((
      select jsonb_agg(jsonb_build_object('rule_id', r.id, 'name', r.name))
      from automation_rules r
      where r.is_active and r.trigger_type <> 'manual' and r.created_at < now() - interval '7 days'
        and not exists (select 1 from automation_runs ar
                        where ar.rule_id = r.id and ar.started_at >= now() - interval '30 days')), '[]'),
    'missing_next_step', (select count(*) from deals_missing_next_step),
    'overdue_jobs', (select count(*) from scheduled_jobs
                     where status = 'pending' and kind = 'run_actions' and run_at < now() - interval '1 day'))
$$;

-- Deals that ENTERED a stage per week, next to new leads that week: the VA
-- lead-quality KPI (No Deal ÷ new leads).
create or replace function kpi_stage_weekly(p_stage uuid, p_weeks integer default 12)
returns table (week_start date, entered bigint, new_leads bigint)
language sql
stable
security invoker
as $$
  select w::date,
         (select count(distinct h.deal_id) from deal_stage_history h
          join deals d on d.id = h.deal_id and d.deleted_at is null
          where h.to_stage_id = p_stage and not h.is_backfill
            and h.changed_at >= w and h.changed_at < w + interval '7 days'),
         (select count(*) from inbound_events ie
          where ie.error is null and (ie.result->>'created_deal')::boolean
            and ie.received_at >= w and ie.received_at < w + interval '7 days')
  from generate_series(date_trunc('week', now()) - make_interval(weeks => greatest(p_weeks, 1) - 1),
                       date_trunc('week', now()), interval '7 days') as w
  order by 1;
$$;

-- ============================================================
-- 15. Seeds
-- ============================================================
-- Slow nurture for the Drip stage: every ~2 months for a year.
insert into cadences (name, anchor, is_default) values ('Drip nurture', 'enrolled_at', false)
on conflict (name) do nothing;

insert into cadence_steps (cadence_id, step_no, offset_days, channel, task_type_id, title)
select c.id, s.step_no, s.offset_days, 'call',
       (select id from lookup_values where category = 'task_type' and label = 'Follow Up'),
       s.title
from cadences c,
     (values (1, 60, 'Drip check-in — month 2'), (2, 120, 'Drip check-in — month 4'),
             (3, 180, 'Drip check-in — month 6'), (4, 240, 'Drip check-in — month 8'),
             (5, 300, 'Drip check-in — month 10'), (6, 365, 'Drip check-in — month 12')
     ) as s(step_no, offset_days, title)
where c.name = 'Drip nurture'
  and not exists (select 1 from cadence_steps x where x.cadence_id = c.id);

-- One-click "No Deal" in the follow-up session (VA lead-quality KPI).
insert into dispositions (label, hotkey, color, sort_order, counts_as_attempt, counts_as_contact,
                          counts_as_conversation, actions)
select 'No Deal',
       case when exists (select 1 from dispositions where hotkey = '8') then null else '8' end,
       '#7c3aed', 80, true, true, false,
       '[{"type":"move_stage","pipeline":"02. Acquisitions","stage":"No Deal"},{"type":"end_cadence","reason":"No deal"}]'
on conflict (label) do nothing;

-- LaunchControl tag → pipeline/stage (first match wins; fallback last).
insert into lead_routes (sort_order, match, tag, stage_id, cadence_id, record_proposal, is_fallback)
select v.sort_order, v.match, v.tag, ps.id,
       (select id from cadences where name = v.cadence and not is_archived),
       v.record_proposal, v.is_fallback
from (values
  (10, 'exact',    'realtor referral', 'Realtor Referrals',       'Prospect',                        null,                 null,       false),
  (20, 'exact',    'subdivide',        'Subdivides/Entitlements', 'New Lead',                        null,                 null,       false),
  (30, 'exact',    'drip',             '02. Acquisitions',        'Couldn''t Agree On Number - Drip', 'Drip nurture',       null,       false),
  (40, 'contains', 'declined proposal',   '02. Acquisitions',        'Declined',                        null,                 'declined', false),
  (50, 'contains', 'proposal made',       '02. Acquisitions',        'Proposal Presented',                 'Standard follow-up', 'sent',     false),
  (60, 'contains', 'wants proposal',      '02. Acquisitions',        'Needs Comp',                      'Standard follow-up', null,       false),
  (1000, 'exact',  null,               '01. Leads',               'Hot lead',                        null,                 null,       true)
) as v(sort_order, match, tag, pipeline, stage, cadence, record_proposal, is_fallback)
join pipelines p on p.name = v.pipeline
join pipeline_stages ps on ps.pipeline_id = p.id and ps.label = v.stage
where not exists (select 1 from lead_routes);

-- ============================================================
-- 16. updated_at, RLS, privileges
-- ============================================================
create trigger trg_lead_routes_updated before update on lead_routes
  for each row execute function set_updated_at();

alter table automation_trigger_types enable row level security;
alter table lead_routes              enable row level security;
alter table notifications            enable row level security;

create policy "auth read automation_trigger_types" on automation_trigger_types
  for select using (auth.role() = 'authenticated');

create policy "auth read lead_routes" on lead_routes
  for select using (auth.role() = 'authenticated');
create policy "auth insert lead_routes" on lead_routes
  for insert with check (auth.uid() is not null);
create policy "auth update lead_routes" on lead_routes
  for update using (auth.role() = 'authenticated');
-- Routes are edited as a list (like cadence_steps).
create policy "auth delete lead_routes" on lead_routes
  for delete using (auth.role() = 'authenticated');

create policy "auth read notifications" on notifications
  for select using (auth.role() = 'authenticated');
-- written by apply_actions on behalf of whoever triggered the rule
create policy "auth insert notifications" on notifications
  for insert with check (auth.role() = 'authenticated');
create policy "auth update notifications" on notifications
  for update using (auth.role() = 'authenticated');

revoke all on function
    tag_matches_mode(text, text, text), tag_config_matches(text, jsonb),
    deal_condition_ok(uuid, jsonb), explain_conditions(uuid, jsonb), count_matching_deals(jsonb),
    rule_trigger_matches(text, jsonb, jsonb), execute_rule(uuid, uuid, text, jsonb, boolean),
    cadence_exit_check(uuid, text), lead_route_for(text[]), run_due_jobs(integer),
    rule_backfill_deals(uuid), count_rule_backfill(uuid), run_rule_on_matches(uuid, integer),
    run_rule_on_deals(uuid, uuid[]), test_rule(uuid, uuid), automation_health(),
    kpi_stage_weekly(uuid, integer)
  from public, anon;
grant execute on function
    tag_matches_mode(text, text, text), tag_config_matches(text, jsonb),
    deal_condition_ok(uuid, jsonb), explain_conditions(uuid, jsonb), count_matching_deals(jsonb),
    rule_trigger_matches(text, jsonb, jsonb), execute_rule(uuid, uuid, text, jsonb, boolean),
    cadence_exit_check(uuid, text), lead_route_for(text[]), run_due_jobs(integer),
    rule_backfill_deals(uuid), count_rule_backfill(uuid), run_rule_on_matches(uuid, integer),
    run_rule_on_deals(uuid, uuid[]), test_rule(uuid, uuid), automation_health(),
    kpi_stage_weekly(uuid, integer)
  to authenticated, service_role;

commit;
