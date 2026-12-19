-- ============================================================
-- 0006: follow-up engine, automations, stage history
-- Run AFTER 0005, in the Supabase SQL editor (paste top-to-bottom).
--
-- What this adds:
--   1. pipeline_stages.probability            (weighted pipeline value, GHL forecast)
--   2. deal_stage_history + trigger           (GHL has none)
--   3. dispositions, cadences, cadence_steps, cadence_enrollments,
--      follow_up_sessions, scheduled_jobs     (follow-up engine)
--   4. activities / tasks columns             (direction, channel, disposition, session, cadence)
--   5. automation_rules, automation_runs,
--      automation_run_steps                   (GHL workflows + enrollment/execution logs)
--   6. saved_views                            (GHL smart lists)
--   7. apply_actions() — ONE executor shared by dispositions, cadences and rules
--   8. RPCs: enroll_deal, log_disposition, fire_automation, run_daily_maintenance
--   9. triggers: auto last-touch, stage history, rule firing on deal create /
--      stage change / tag added / task completed
--  10. views: deal_stage_times, deals_missing_next_step, deal_touch_stats,
--      deal_badges, kpi_* functions
--  11. RLS, updated_at triggers, indexes, seeds
--
-- Additive only. Nothing existing is renamed or dropped.
-- Purge compatibility (0004): every new child of deals cascades on delete;
-- nothing new references contacts without a cascade.
-- pg-safeupdate: every UPDATE/DELETE below has a WHERE clause.
-- Runs in one transaction: any error rolls the whole migration back.
--
-- After running: optionally schedule the daily job (needs the pg_cron
-- extension enabled under Database → Extensions):
--   select cron.schedule('crm-daily', '15 10 * * *', 'select run_daily_maintenance()');
--
-- ------------------------------------------------------------
-- ROLLBACK (only if no app code depends on 0006 yet):
--   begin;
--   drop trigger if exists trg_deals_0_stage_history on deals;
--   drop trigger if exists trg_deals_z_automation_insert on deals;
--   drop trigger if exists trg_deals_z_automation_stage on deals;
--   drop trigger if exists trg_deal_tags_automation on deal_tags;
--   drop trigger if exists trg_tasks_automation_completed on tasks;
--   drop trigger if exists trg_activities_last_touch on activities;
--   drop function if exists kpi_funnel(uuid, date, date), kpi_lead_source(date, date),
--     kpi_activity(date, date), run_daily_maintenance(), log_disposition(uuid, uuid, uuid, uuid, uuid, text),
--     enroll_deal(uuid, uuid), fire_automation(text, uuid, jsonb), apply_actions(uuid, jsonb, jsonb),
--     deal_matches(uuid, jsonb), next_due_date(timestamptz, integer), resolve_tag(text),
--     trg_record_stage_history(), trg_activity_last_touch(), trg_deals_fire_insert(),
--     trg_deals_fire_stage(), trg_deal_tags_fire(), trg_tasks_fire_completed();
--   drop view if exists deal_badges, deal_touch_stats, deals_missing_next_step, deal_stage_times;
--   alter table activities drop column if exists direction, drop column if exists channel,
--     drop column if exists disposition_id, drop column if exists phone_id,
--     drop column if exists session_id, drop column if exists enrollment_id,
--     drop column if exists cadence_step_no, drop column if exists duration_seconds,
--     drop column if exists is_pinned;
--   alter table tasks drop column if exists source, drop column if exists enrollment_id,
--     drop column if exists cadence_step_no, drop column if exists automation_run_id;
--   alter table pipeline_stages drop column if exists probability;
--   drop table if exists saved_views, automation_run_steps, automation_runs, automation_rules,
--     scheduled_jobs, follow_up_sessions, cadence_enrollments, cadence_steps, cadences,
--     dispositions, deal_stage_history;
--   commit;
-- ============================================================

begin;

-- ============================================================
-- 1. Stage probability
-- ============================================================
alter table pipeline_stages
    add column probability numeric(5,2)
        check (probability is null or probability between 0 and 100);

-- ============================================================
-- 2. Stage history (trigger-written, append-only)
-- ============================================================
create table deal_stage_history (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid not null references deals(id) on delete cascade,
    pipeline_id uuid references pipelines(id),
    from_stage_id uuid references pipeline_stages(id),
    to_stage_id uuid references pipeline_stages(id),
    changed_at timestamptz not null default now(),
    changed_by uuid references auth.users(id),
    is_backfill boolean not null default false   -- true = reconstructed by this migration
);

-- Existing deals: one synthetic "entered current stage" row at creation time.
-- Time-in-stage for these is therefore an upper bound until the deal moves.
insert into deal_stage_history (deal_id, pipeline_id, from_stage_id, to_stage_id, changed_at, changed_by, is_backfill)
select d.id, d.pipeline_id, null, d.stage_id, d.created_at, d.created_by, true
from deals d
where d.stage_id is not null;

create or replace function trg_record_stage_history()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if new.stage_id is not null then
      insert into deal_stage_history (deal_id, pipeline_id, from_stage_id, to_stage_id, changed_by)
      values (new.id, new.pipeline_id, null, new.stage_id, coalesce(new.created_by, auth.uid()));
    end if;
  elsif new.stage_id is distinct from old.stage_id then
    insert into deal_stage_history (deal_id, pipeline_id, from_stage_id, to_stage_id, changed_by)
    values (new.id, new.pipeline_id, old.stage_id, new.stage_id, coalesce(new.updated_by, auth.uid()));
  end if;
  return null;
end;
$$;

create trigger trg_deals_0_stage_history
  after insert or update of stage_id on deals
  for each row execute function trg_record_stage_history();

-- ============================================================
-- 3. Follow-up engine tables
-- ============================================================
create table dispositions (
    id uuid primary key default uuid_generate_v4(),
    label text not null unique,
    hotkey char(1) unique,
    color text,
    sort_order integer not null default 0,
    counts_as_attempt boolean not null default true,
    counts_as_contact boolean not null default false,       -- live human reached
    counts_as_conversation boolean not null default false,  -- meaningful talk
    actions jsonb not null default '[]' check (jsonb_typeof(actions) = 'array'),
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

create table cadences (
    id uuid primary key default uuid_generate_v4(),
    name text not null unique,
    anchor text not null default 'enrolled_at' check (anchor in ('enrolled_at', 'lead_created')),
    is_default boolean not null default false,
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

create table cadence_steps (
    id uuid primary key default uuid_generate_v4(),
    cadence_id uuid not null references cadences(id) on delete cascade,
    step_no integer not null check (step_no > 0),
    offset_days integer not null check (offset_days >= 0),   -- from the cadence anchor
    channel text not null default 'call' check (channel in ('call', 'sms', 'email', 'task')),
    task_type_id uuid references lookup_values(id),
    title text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (cadence_id, step_no)
);

create table cadence_enrollments (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid not null references deals(id) on delete cascade,
    cadence_id uuid not null references cadences(id),
    current_step_no integer not null default 0,   -- last step whose task was created
    status text not null default 'active'
        check (status in ('active', 'paused', 'completed', 'exited')),
    anchor_at timestamptz not null default now(),
    started_at timestamptz not null default now(),
    ended_at timestamptz,
    exit_reason text,
    created_by uuid references auth.users(id)
);

create table follow_up_sessions (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid references auth.users(id),
    started_at timestamptz not null default now(),
    ended_at timestamptz,
    filter jsonb not null default '{}'
);

create table scheduled_jobs (
    id uuid primary key default uuid_generate_v4(),
    run_at timestamptz not null,
    kind text not null check (kind in ('send_sms', 'create_task', 'run_actions', 'webhook')),
    payload jsonb not null default '{}',
    status text not null default 'pending'
        check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
    attempts integer not null default 0,
    last_error text,
    deal_id uuid references deals(id) on delete cascade,
    created_at timestamptz not null default now()
);

-- ============================================================
-- 4. Automation rules + run log (GHL workflows / enrollment history / execution logs)
-- ============================================================
create table automation_rules (
    id uuid primary key default uuid_generate_v4(),
    name text not null,
    trigger_type text not null check (trigger_type in
        ('deal_created', 'stage_changed', 'tag_added', 'inbound_lead', 'deal_stale', 'task_completed')),
    trigger_config jsonb not null default '{}' check (jsonb_typeof(trigger_config) = 'object'),
    conditions jsonb not null default '[]' check (jsonb_typeof(conditions) = 'array'),
    actions jsonb not null default '[]' check (jsonb_typeof(actions) = 'array'),
    allow_reentry boolean not null default false,
    is_active boolean not null default false,
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

create table automation_runs (
    id uuid primary key default uuid_generate_v4(),
    rule_id uuid references automation_rules(id),
    deal_id uuid references deals(id) on delete cascade,
    trigger_type text not null,
    trigger_event jsonb not null default '{}',
    status text not null default 'running'
        check (status in ('running', 'done', 'failed', 'skipped')),
    skip_reason text,
    started_at timestamptz not null default now(),
    finished_at timestamptz
);

create table automation_run_steps (
    id uuid primary key default uuid_generate_v4(),
    run_id uuid not null references automation_runs(id) on delete cascade,
    step_no integer not null,
    action_type text not null,
    status text not null check (status in ('done', 'failed', 'skipped')),
    result jsonb not null default '{}',
    executed_at timestamptz not null default now()
);

-- ============================================================
-- 5. Saved views (GHL smart lists)
-- ============================================================
-- filters: {"groups": [[{"field": "...", "op": "...", "value": ...}, ...], ...]}
--          groups are OR'd, conditions inside a group are AND'd (same as GHL).
create table saved_views (
    id uuid primary key default uuid_generate_v4(),
    entity text not null default 'deal' check (entity in ('deal', 'contact')),
    name text not null,
    filters jsonb not null default '{"groups": []}' check (jsonb_typeof(filters) = 'object'),
    sort jsonb not null default '[]' check (jsonb_typeof(sort) = 'array'),
    columns jsonb not null default '[]' check (jsonb_typeof(columns) = 'array'),
    pipeline_id uuid references pipelines(id),
    is_shared boolean not null default true,
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ============================================================
-- 6. activities / tasks extensions
-- ============================================================
alter table activities
    add column direction text check (direction in ('outbound', 'inbound')),
    add column channel text check (channel in ('call', 'sms', 'email', 'voicemail', 'note', 'system')),
    add column disposition_id uuid references dispositions(id),
    add column phone_id uuid references contact_phones(id) on delete set null,
    add column session_id uuid references follow_up_sessions(id),
    add column enrollment_id uuid references cadence_enrollments(id) on delete set null,
    add column cadence_step_no integer,
    add column duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
    add column is_pinned boolean not null default false;

-- Backfill channel from the legacy activity_type vocabulary.
update activities set channel = case activity_type
    when 'call' then 'call'
    when 'text' then 'sms'
    when 'voicemail' then 'voicemail'
    when 'email' then 'email'
    when 'note' then 'note'
    else 'system' end,
  direction = case when activity_type in ('call', 'text', 'voicemail', 'email') then 'outbound' end
where channel is null;

alter table tasks
    add column source text not null default 'manual'
        check (source in ('manual', 'cadence', 'disposition', 'automation')),
    add column enrollment_id uuid references cadence_enrollments(id) on delete set null,
    add column cadence_step_no integer,
    add column automation_run_id uuid references automation_runs(id) on delete set null;

-- ============================================================
-- 7. Helpers
-- ============================================================

-- The plan's next-date rule: never schedule work in the past.
create or replace function next_due_date(p_anchor timestamptz, p_offset_days integer)
returns date
language sql
stable
as $$
  select greatest((p_anchor + make_interval(days => p_offset_days))::date, current_date + 1);
$$;

-- Find a tag by label (case-insensitive), creating it if missing.
create or replace function resolve_tag(p_label text)
returns uuid
language plpgsql
as $$
declare v_id uuid;
begin
  select id into v_id from tags where lower(label) = lower(btrim(p_label));
  if v_id is null then
    insert into tags (label, created_by) values (btrim(p_label), auth.uid()) returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- Does a deal satisfy every condition? (AND of conditions; [] = always true)
-- Condition: {"field": f, "op": o, "value": v}
--   tag:       op has | not_has | matches (ILIKE pattern, % wildcards)   value: label
--   stage:     op eq | neq                                              value: stage uuid
--   pipeline:  op eq | neq                                              value: pipeline uuid
--   state / county / lead_source:  op eq | neq | in                     value: text / text[]
--   acreage / proposal_price / estimated_resale_price: op gt | gte | lt | lte | eq   value: number
--   days_since_contact: op gt | lt                                      value: integer
create or replace function deal_matches(p_deal uuid, p_conditions jsonb)
returns boolean
language plpgsql
stable
as $$
declare
  c jsonb;
  d deals%rowtype;
  f text; o text; v jsonb;
  num numeric; txt text; ok boolean;
begin
  if p_conditions is null or jsonb_array_length(p_conditions) = 0 then
    return true;
  end if;
  select * into d from deals where id = p_deal;
  if not found then return false; end if;

  for c in select * from jsonb_array_elements(p_conditions) loop
    f := c->>'field'; o := coalesce(c->>'op', 'eq'); v := c->'value';
    ok := false;

    if f = 'tag' then
      if o = 'matches' then
        ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                      where dt.deal_id = p_deal and t.label ilike v#>>'{}');
      else
        ok := exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                      where dt.deal_id = p_deal and lower(t.label) = lower(v#>>'{}'));
        if o = 'not_has' then ok := not ok; end if;
      end if;

    elsif f in ('stage', 'pipeline') then
      txt := case f when 'stage' then d.stage_id::text else d.pipeline_id::text end;
      ok := (txt is not distinct from v#>>'{}');
      if o = 'neq' then ok := not ok; end if;

    elsif f in ('state', 'county', 'lead_source') then
      txt := case f
               when 'state' then d.state
               when 'county' then d.county
               else (select s.lead_source_id::text from contacts s where s.id = d.primary_contact_id)
             end;
      if o = 'in' and jsonb_typeof(v) = 'array' then
        ok := exists (select 1 from jsonb_array_elements_text(v) x where lower(x) = lower(txt));
      else
        ok := lower(coalesce(txt, '')) = lower(coalesce(v#>>'{}', ''));
        if o = 'neq' then ok := not ok; end if;
      end if;

    elsif f in ('acreage', 'proposal_price', 'estimated_resale_price', 'days_since_contact') then
      num := case f
               when 'acreage' then d.acreage
               when 'proposal_price' then d.proposal_price
               when 'estimated_resale_price' then d.estimated_resale_price
               else (current_date - d.last_contact_date)
             end;
      if num is null then
        ok := false;
      else
        ok := case o
                when 'gt'  then num >  (v#>>'{}')::numeric
                when 'gte' then num >= (v#>>'{}')::numeric
                when 'lt'  then num <  (v#>>'{}')::numeric
                when 'lte' then num <= (v#>>'{}')::numeric
                else num = (v#>>'{}')::numeric
              end;
      end if;

    else
      raise exception 'Unknown condition field: %', f;
    end if;

    if not ok then return false; end if;
  end loop;
  return true;
end;
$$;

-- ============================================================
-- 8. The action executor (shared by dispositions, cadences, automation rules)
-- ============================================================
-- p_ctx keys (all optional): run_id, enrollment_id, phone_id, source, task_id
-- Returns {"steps": [{"type", "status", "result"}...]}. Each action runs in its
-- own savepoint: a failing action is recorded and the rest still run, so a bad
-- rule can never block the user's save.
--
-- Actions:
--   {"type":"create_task","title":"...","offset_days":7,"anchor":"now|lead_created|enrolled_at",
--    "task_type":"Follow Up","assign_to":"<uuid>"}
--   {"type":"enroll_cadence","cadence_id":"<uuid>"}       (omit id → default cadence)
--   {"type":"advance_cadence"}
--   {"type":"end_cadence","reason":"..."}
--   {"type":"move_stage","stage_id":"<uuid>"}  or  {"type":"move_stage","pipeline":"name","stage":"label"}
--   {"type":"add_tag","tag":"label"}  /  {"type":"remove_tag","tag":"label"}
--   {"type":"mark_phone","status":"wrong|dnc|disconnected|good"}   (uses ctx.phone_id)
--   {"type":"park","days":90,"reason":"..."}
--   {"type":"set_field","field":"lead_temperature|custom:<key>","value":...}
--   {"type":"send_sms","template":"...","delay_days":0}          (queued; sent by Phase 4 worker)
--   {"type":"webhook","url":"https://..."}                         (queued)
create or replace function apply_actions(p_deal uuid, p_actions jsonb, p_ctx jsonb default '{}')
returns jsonb
language plpgsql
as $$
declare
  a jsonb;
  t text;
  steps jsonb := '[]';
  res jsonb;
  v_uid uuid := auth.uid();
  v_deal deals%rowtype;
  v_enr cadence_enrollments%rowtype;
  v_step cadence_steps%rowtype;
  v_anchor timestamptz;
  v_id uuid;
  v_stage uuid;
  v_pipeline uuid;
  v_task_type uuid;
  v_source text := coalesce(p_ctx->>'source', 'automation');
  v_run uuid := nullif(p_ctx->>'run_id', '')::uuid;
begin
  for a in select * from jsonb_array_elements(coalesce(p_actions, '[]')) loop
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
        insert into tasks (deal_id, contact_id, title, due_date, task_type_id, assigned_to,
                           source, automation_run_id, created_by)
        values (p_deal, v_deal.primary_contact_id,
                coalesce(a->>'title', 'Follow up'),
                next_due_date(coalesce(v_anchor, now()), coalesce((a->>'offset_days')::int, 0)),
                v_task_type,
                coalesce(nullif(a->>'assign_to', '')::uuid, v_uid),
                case when v_source in ('manual', 'cadence', 'disposition', 'automation')
                     then v_source else 'automation' end,
                v_run, v_uid)
        returning id into v_id;
        res := jsonb_build_object('task_id', v_id);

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
  end loop;
  return jsonb_build_object('steps', steps);
end;
$$;

-- Enroll a deal in a cadence (default cadence when p_cadence is null) and create
-- the first step's task. Re-enrolling ends any active enrollment first.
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
-- 9. Rule firing
-- ============================================================
-- Runs every active rule for p_trigger whose trigger_config and conditions match.
-- Recursion guard: actions can fire further rules (add_tag → tag_added) up to
-- depth 3, then stop. Each run + step is logged (GHL "enrollment history" and
-- "execution logs").
create or replace function fire_automation(p_trigger text, p_deal uuid, p_event jsonb default '{}')
returns integer
language plpgsql
as $$
declare
  r automation_rules%rowtype;
  v_depth integer := coalesce(nullif(current_setting('crm.automation_depth', true), ''), '0')::int;
  v_run uuid;
  v_out jsonb;
  v_step jsonb;
  v_n integer := 0;
  v_i integer;
  v_failed boolean;
  cfg jsonb;
begin
  if v_depth >= 3 or p_deal is null then
    return 0;
  end if;

  for r in select * from automation_rules
           where is_active and trigger_type = p_trigger
           order by sort_order, created_at loop
    cfg := r.trigger_config;

    -- trigger-specific filters
    if p_trigger = 'stage_changed' then
      if cfg ? 'to_stage_id' and (cfg->>'to_stage_id') is distinct from (p_event->>'to_stage_id') then continue; end if;
      if cfg ? 'from_stage_id' and (cfg->>'from_stage_id') is distinct from (p_event->>'from_stage_id') then continue; end if;
    elsif p_trigger = 'tag_added' then
      if cfg ? 'tag' and not ((p_event->>'tag') ilike (cfg->>'tag')) then continue; end if;
    elsif p_trigger = 'deal_stale' then
      if cfg ? 'days' and coalesce((p_event->>'days_stale')::int, 0) < (cfg->>'days')::int then continue; end if;
    end if;

    if not r.allow_reentry and exists (
        select 1 from automation_runs ar
        where ar.rule_id = r.id and ar.deal_id = p_deal and ar.status = 'done') then
      continue;
    end if;

    if not deal_matches(p_deal, r.conditions) then
      continue;
    end if;

    insert into automation_runs (rule_id, deal_id, trigger_type, trigger_event)
    values (r.id, p_deal, p_trigger, p_event) returning id into v_run;

    perform set_config('crm.automation_depth', (v_depth + 1)::text, true);
    v_out := apply_actions(p_deal, r.actions, jsonb_build_object('run_id', v_run, 'source', 'automation'));
    perform set_config('crm.automation_depth', v_depth::text, true);

    v_i := 0; v_failed := false;
    for v_step in select * from jsonb_array_elements(v_out->'steps') loop
      v_i := v_i + 1;
      insert into automation_run_steps (run_id, step_no, action_type, status, result)
      values (v_run, v_i, v_step->>'type', v_step->>'status', coalesce(v_step->'result', '{}'));
      v_failed := v_failed or (v_step->>'status') = 'failed';
    end loop;

    update automation_runs set status = case when v_failed then 'failed' else 'done' end,
           finished_at = now()
      where id = v_run;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

create or replace function trg_deals_fire_insert()
returns trigger language plpgsql as $$
begin
  perform fire_automation('deal_created', new.id, jsonb_build_object('stage_id', new.stage_id));
  return null;
end; $$;

create or replace function trg_deals_fire_stage()
returns trigger language plpgsql as $$
begin
  if new.stage_id is distinct from old.stage_id then
    perform fire_automation('stage_changed', new.id,
      jsonb_build_object('from_stage_id', old.stage_id, 'to_stage_id', new.stage_id));
  end if;
  return null;
end; $$;

create or replace function trg_deal_tags_fire()
returns trigger language plpgsql as $$
begin
  perform fire_automation('tag_added', new.deal_id,
    jsonb_build_object('tag', (select label from tags where id = new.tag_id)));
  return null;
end; $$;

create or replace function trg_tasks_fire_completed()
returns trigger language plpgsql as $$
begin
  if new.completed and not old.completed and new.deal_id is not null then
    perform fire_automation('task_completed', new.deal_id,
      jsonb_build_object('task_id', new.id, 'title', new.title, 'source', new.source));
  end if;
  return null;
end; $$;

-- Postgres fires same-event triggers alphabetically: "trg_deals_0_…" (history)
-- must run before "trg_deals_z_…" (automation), so a rule that moves the deal
-- again records its history row after the move that triggered it.
create trigger trg_deals_z_automation_insert
  after insert on deals for each row execute function trg_deals_fire_insert();
create trigger trg_deals_z_automation_stage
  after update of stage_id on deals for each row execute function trg_deals_fire_stage();
create trigger trg_deal_tags_automation
  after insert on deal_tags for each row execute function trg_deal_tags_fire();
create trigger trg_tasks_automation_completed
  after update of completed on tasks for each row execute function trg_tasks_fire_completed();

-- ============================================================
-- 10. Auto last-touch (deals.last_contact_date is never typed by hand again)
-- ============================================================
create or replace function trg_activity_last_touch()
returns trigger
language plpgsql
as $$
begin
  if new.deal_id is not null
     and (new.channel in ('call', 'sms', 'email', 'voicemail')
          or new.activity_type in ('call', 'text', 'voicemail', 'email')) then
    update deals set last_contact_date = new.activity_date::date
      where id = new.deal_id
        and (last_contact_date is null or last_contact_date < new.activity_date::date);
  end if;
  return null;
end;
$$;

create trigger trg_activities_last_touch
  after insert on activities for each row execute function trg_activity_last_touch();

-- ============================================================
-- 11. Disposition RPC (the follow-up session's one call per card)
-- ============================================================
-- Writes the activity, completes the task, runs the disposition's actions and
-- guarantees a next step (plan's one-next-step invariant): if after the actions
-- the deal has no open task and isn't parked/won/lost, the cadence advances.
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
-- 12. Views
-- ============================================================

-- When each deal entered its current stage, and for how long it's been there.
create view deal_stage_times with (security_invoker = on) as
select d.id as deal_id,
       d.stage_id,
       h.changed_at as entered_stage_at,
       (current_date - h.changed_at::date) as days_in_stage,
       h.is_backfill
from deals d
left join lateral (
  select changed_at, is_backfill from deal_stage_history
  where deal_id = d.id and to_stage_id is not distinct from d.stage_id
  order by changed_at desc limit 1
) h on true
where d.deleted_at is null;

-- The plan's core defense against CRM mess: active deals with no next step.
create view deals_missing_next_step with (security_invoker = on) as
select d.id as deal_id, d.primary_contact_id, d.stage_id, d.last_contact_date
from deals d
left join pipeline_stages ps on ps.id = d.stage_id
where d.deleted_at is null
  and not d.is_parked
  and not coalesce(ps.is_won, false)
  and not coalesce(ps.is_lost, false)
  and not exists (select 1 from tasks t
                  where t.deal_id = d.id and not t.completed and t.deleted_at is null);

create view deal_touch_stats with (security_invoker = on) as
select d.id as deal_id,
       count(a.id) filter (where coalesce(disp.counts_as_attempt,
                                          a.channel in ('call', 'sms', 'email', 'voicemail'))) as attempts,
       count(a.id) filter (where a.channel = 'call') as calls,
       count(a.id) filter (where a.channel = 'sms' and a.direction = 'outbound') as sms_sent,
       count(a.id) filter (where a.channel = 'voicemail') as voicemails,
       count(a.id) filter (where disp.counts_as_contact) as contacts,
       count(a.id) filter (where disp.counts_as_conversation) as conversations,
       min(a.activity_date) filter (where a.channel in ('call', 'sms', 'email', 'voicemail')) as first_touch_at,
       max(a.activity_date) filter (where a.channel in ('call', 'sms', 'email', 'voicemail')) as last_touch_at
from deals d
left join activities a on a.deal_id = d.id
left join dispositions disp on disp.id = a.disposition_id
where d.deleted_at is null
group by d.id;

-- Computed badges (GHL "smart tags", but driven by real activity + stage history).
create view deal_badges with (security_invoker = on) as
select d.id as deal_id,
       st.days_in_stage,
       (current_date - d.last_contact_date) as days_since_contact,
       (m.deal_id is not null) as needs_next_step,
       (not coalesce(ps.is_won or ps.is_lost, false) and not d.is_parked
        and coalesce(current_date - d.last_contact_date, current_date - d.created_at::date) > 14) as is_stale,
       (d.created_at > now() - interval '3 days') as is_new,
       (exists (select 1 from tasks t where t.deal_id = d.id and not t.completed
                and t.deleted_at is null and t.due_date < current_date)) as has_overdue_task
from deals d
left join pipeline_stages ps on ps.id = d.stage_id
left join deal_stage_times st on st.deal_id = d.id
left join deals_missing_next_step m on m.deal_id = d.id
where d.deleted_at is null;

-- ============================================================
-- 13. KPI functions (dashboard v2) — derived only, never stored
-- ============================================================

-- Funnel: deals that ENTERED each stage of a pipeline in [from, to], plus
-- cumulative conversion from the first stage and step conversion from the
-- previous one. Mirrors the GHL funnel widget but uses real stage history.
-- Backfilled rows are excluded: they place each pre-0006 deal in its CURRENT
-- stage at its creation date, which would inflate later stages.
create or replace function kpi_funnel(p_pipeline uuid, p_from date, p_to date)
returns table (stage_id uuid, label text, sort_order integer, entered bigint,
               cumulative_pct numeric, step_pct numeric)
language sql
stable
security invoker
as $$
  with s as (
    select ps.id, ps.label, ps.sort_order,
           (select count(distinct h.deal_id) from deal_stage_history h
            join deals d on d.id = h.deal_id and d.deleted_at is null
            where h.to_stage_id = ps.id
              and not h.is_backfill
              and h.changed_at::date between p_from and p_to) as entered
    from pipeline_stages ps
    where ps.pipeline_id = p_pipeline and not ps.is_archived
  ),
  o as (select *, first_value(entered) over (order by sort_order) as first_n,
               lag(entered) over (order by sort_order) as prev_n from s)
  select id, label, sort_order, entered,
         case when first_n > 0 then round(100.0 * entered / first_n, 1) end,
         case when prev_n > 0 then round(100.0 * entered / prev_n, 1) end
  from o order by sort_order;
$$;

-- Lead source report: by contact lead source, deals created in [from, to].
create or replace function kpi_lead_source(p_from date, p_to date)
returns table (source text, total bigint, open bigint, won bigint, lost bigint, win_pct numeric)
language sql
stable
security invoker
as $$
  select coalesce(lv.label, '(none)') as source,
         count(*) as total,
         count(*) filter (where not coalesce(ps.is_won or ps.is_lost, false)) as open,
         count(*) filter (where ps.is_won) as won,
         count(*) filter (where ps.is_lost) as lost,
         case when count(*) filter (where ps.is_won or ps.is_lost) > 0
              then round(100.0 * count(*) filter (where ps.is_won)
                         / count(*) filter (where ps.is_won or ps.is_lost), 1) end as win_pct
  from deals d
  left join contacts s on s.id = d.primary_contact_id
  left join lookup_values lv on lv.id = s.lead_source_id
  left join pipeline_stages ps on ps.id = d.stage_id
  where d.deleted_at is null and d.created_at::date between p_from and p_to
  group by 1
  order by total desc;
$$;

-- Activity / agent report: touches by user and channel in [from, to].
create or replace function kpi_activity(p_from date, p_to date)
returns table (user_id uuid, attempts bigint, calls bigint, sms bigint, emails bigint,
               contacts bigint, conversations bigint, talk_seconds bigint)
language sql
stable
security invoker
as $$
  select a.user_id,
         count(*) filter (where coalesce(disp.counts_as_attempt,
                                         a.channel in ('call', 'sms', 'email', 'voicemail'))),
         count(*) filter (where a.channel = 'call'),
         count(*) filter (where a.channel = 'sms'),
         count(*) filter (where a.channel = 'email'),
         count(*) filter (where disp.counts_as_contact),
         count(*) filter (where disp.counts_as_conversation),
         coalesce(sum(a.duration_seconds), 0)
  from activities a
  left join dispositions disp on disp.id = a.disposition_id
  where a.activity_date::date between p_from and p_to
  group by a.user_id;
$$;

-- ============================================================
-- 14. Daily maintenance (pg_cron, or call manually / from the app)
-- ============================================================
-- Unparks deals whose parked_until has arrived (and gives them a next step),
-- fires deal_stale rules, and marks overdue pending jobs it can run in-database.
create or replace function run_daily_maintenance()
returns jsonb
language plpgsql
as $$
declare
  d record;
  v_unparked integer := 0;
  v_stale integer := 0;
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

  return jsonb_build_object('unparked', v_unparked, 'stale_rule_runs', v_stale);
end;
$$;

-- ============================================================
-- 15. updated_at triggers
-- ============================================================
do $$
declare t text;
begin
  foreach t in array array['dispositions','cadences','cadence_steps','automation_rules','saved_views']
  loop
    execute format(
      'create trigger trg_%1$s_updated before update on %1$s
       for each row execute function set_updated_at();', t);
  end loop;
end $$;

-- ============================================================
-- 16. Indexes
-- ============================================================
create index idx_stage_history_deal    on deal_stage_history(deal_id, changed_at desc);
create index idx_stage_history_to      on deal_stage_history(to_stage_id, changed_at);
create index idx_enrollments_deal      on cadence_enrollments(deal_id) where status = 'active';
create index idx_enrollments_cadence   on cadence_enrollments(cadence_id);
create index idx_scheduled_jobs_due    on scheduled_jobs(run_at) where status = 'pending';
create index idx_scheduled_jobs_deal   on scheduled_jobs(deal_id);
create index idx_automation_rules_trig on automation_rules(trigger_type) where is_active;
create index idx_automation_runs_rule  on automation_runs(rule_id, deal_id);
create index idx_automation_runs_deal  on automation_runs(deal_id, started_at desc);
create index idx_automation_runs_start on automation_runs(started_at desc);
create index idx_run_steps_run         on automation_run_steps(run_id);
create index idx_activities_disp       on activities(disposition_id);
create index idx_activities_session    on activities(session_id);
create index idx_activities_user_date  on activities(user_id, activity_date);
create index idx_activities_phone      on activities(phone_id);
create index idx_activities_enrollment on activities(enrollment_id);
create index idx_tasks_deal_open       on tasks(deal_id) where not completed and deleted_at is null;
create index idx_tasks_enrollment      on tasks(enrollment_id);
create index idx_tasks_run             on tasks(automation_run_id);
create index idx_saved_views_entity    on saved_views(entity, sort_order) where deleted_at is null;
create unique index uq_cadences_one_default on cadences(is_default) where is_default;

-- ============================================================
-- 17. Row-Level Security (same starter policies as 0001/0005)
-- ============================================================
alter table deal_stage_history   enable row level security;
alter table dispositions         enable row level security;
alter table cadences             enable row level security;
alter table cadence_steps        enable row level security;
alter table cadence_enrollments  enable row level security;
alter table follow_up_sessions   enable row level security;
alter table scheduled_jobs       enable row level security;
alter table automation_rules     enable row level security;
alter table automation_runs      enable row level security;
alter table automation_run_steps enable row level security;
alter table saved_views          enable row level security;

do $$
declare t text;
begin
  foreach t in array array[
    'deal_stage_history','dispositions','cadences','cadence_steps','cadence_enrollments',
    'follow_up_sessions','scheduled_jobs','automation_rules','automation_runs',
    'automation_run_steps','saved_views'
  ]
  loop
    execute format(
      'create policy "auth read %1$s" on %1$s for select
         using (auth.role() = ''authenticated'');', t);
    execute format(
      'create policy "auth insert %1$s" on %1$s for insert
         with check (auth.uid() is not null);', t);
    execute format(
      'create policy "auth update %1$s" on %1$s for update
         using (auth.role() = ''authenticated'');', t);
  end loop;
end $$;

-- Cadence steps are edited as a list (delete + re-insert), like deal_tags.
create policy "auth delete cadence_steps" on cadence_steps
  for delete using (auth.role() = 'authenticated');

-- Triggers insert history/run rows on behalf of whoever made the change, and
-- background jobs run with no auth.uid(); the INSERT check above would reject
-- those, so let trigger-written log tables accept rows from any authenticated
-- session (the rows are written by our own functions, never by the UI).
drop policy "auth insert deal_stage_history" on deal_stage_history;
create policy "auth insert deal_stage_history" on deal_stage_history
  for insert with check (auth.role() = 'authenticated');
drop policy "auth insert automation_runs" on automation_runs;
create policy "auth insert automation_runs" on automation_runs
  for insert with check (auth.role() = 'authenticated');
drop policy "auth insert automation_run_steps" on automation_run_steps;
create policy "auth insert automation_run_steps" on automation_run_steps
  for insert with check (auth.role() = 'authenticated');
drop policy "auth insert scheduled_jobs" on scheduled_jobs;
create policy "auth insert scheduled_jobs" on scheduled_jobs
  for insert with check (auth.role() = 'authenticated');

-- ============================================================
-- 17b. Function privileges (same pattern as purge_all_leads in 0004)
-- ============================================================
-- Supabase grants EXECUTE on new public functions to anon by default. These
-- are logged-in-only; the Edge Function (service_role) needs them for
-- ingest → rules. Helpers called from inside them are granted too, because
-- nested calls check EXECUTE for the calling role.
revoke all on function
    next_due_date(timestamptz, integer), resolve_tag(text), deal_matches(uuid, jsonb),
    apply_actions(uuid, jsonb, jsonb), enroll_deal(uuid, uuid),
    fire_automation(text, uuid, jsonb),
    log_disposition(uuid, uuid, uuid, uuid, uuid, text),
    kpi_funnel(uuid, date, date), kpi_lead_source(date, date), kpi_activity(date, date),
    run_daily_maintenance()
  from public, anon;
grant execute on function
    next_due_date(timestamptz, integer), resolve_tag(text), deal_matches(uuid, jsonb),
    apply_actions(uuid, jsonb, jsonb), enroll_deal(uuid, uuid),
    fire_automation(text, uuid, jsonb),
    log_disposition(uuid, uuid, uuid, uuid, uuid, text),
    kpi_funnel(uuid, date, date), kpi_lead_source(date, date), kpi_activity(date, date),
    run_daily_maintenance()
  to authenticated, service_role;

-- ============================================================
-- 18. Seeds
-- ============================================================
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
   '[{"type":"end_cadence","reason":"Not interested"},{"type":"add_tag","tag":"not interested"}]'),
('Appointment / Proposal', '7', '#2563eb', 70, true, true, true,
   '[{"type":"create_task","title":"Prepare proposal","offset_days":1,"task_type":"Run Comps"}]');

-- Default cadence: weekly ×8, biweekly to week 16, monthly to month 12.
insert into cadences (name, anchor, is_default) values ('Standard follow-up', 'enrolled_at', true);

insert into cadence_steps (cadence_id, step_no, offset_days, channel, task_type_id, title)
select c.id, s.step_no, s.offset_days, 'call',
       (select id from lookup_values where category = 'task_type' and label = 'Follow Up'),
       s.title
from cadences c,
     (values
       (1, 0, 'Call 1 — first contact'),
       (2, 7, 'Call — week 1'), (3, 14, 'Call — week 2'), (4, 21, 'Call — week 3'),
       (5, 28, 'Call — week 4'), (6, 35, 'Call — week 5'), (7, 42, 'Call — week 6'),
       (8, 49, 'Call — week 7'), (9, 56, 'Call — week 8'),
       (10, 70, 'Call — week 10'), (11, 84, 'Call — week 12'), (12, 98, 'Call — week 14'),
       (13, 112, 'Call — week 16'),
       (14, 150, 'Call — month 5'), (15, 180, 'Call — month 6'), (16, 210, 'Call — month 7'),
       (17, 240, 'Call — month 8'), (18, 270, 'Call — month 9'), (19, 300, 'Call — month 10'),
       (20, 330, 'Call — month 11'), (21, 365, 'Call — month 12')
     ) as s(step_no, offset_days, title)
where c.name = 'Standard follow-up';

-- Example rule (inactive): the one GHL workflow the original owner ran.
-- LaunchControl tags "wants proposal…" → enroll in the default cadence.
insert into automation_rules (name, trigger_type, trigger_config, conditions, actions, is_active, sort_order)
values ('LaunchControl "wants proposal" → start follow-up cadence', 'tag_added',
        '{"tag": "%wants proposal%"}', '[]', '[{"type":"enroll_cadence"}]', false, 10);

commit;
