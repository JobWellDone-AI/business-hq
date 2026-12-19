-- Behavior test for 0016 reporting views. Every check raises on failure.
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare
  v_owner constant uuid := '11111111-1111-1111-1111-111111111111';
  v_acq uuid := (select id from pipelines where name = '02. Acquisitions');
  v_comp uuid; v_proposal_st uuid; v_drip uuid; v_nodeal uuid;
  a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; g uuid;
  r jsonb; k record;
begin
  select id into v_comp from pipeline_stages where pipeline_id = v_acq and label = 'Needs Comp';
  select id into v_proposal_st from pipeline_stages where pipeline_id = v_acq and label = 'Proposal Presented';
  select id into v_drip from pipeline_stages where pipeline_id = v_acq and label = 'Couldn''t Agree On Number - Drip';
  select id into v_nodeal from pipeline_stages where pipeline_id = v_acq and label = 'No Deal';

  -- A: proposal stage, no proposal logged
  insert into deals (pipeline_id, stage_id, county, state, asking_price, created_by)
  values (v_acq, v_proposal_st, 'Lincoln', 'TN', 50000, v_owner) returning id into a;
  -- B: proposal 10 days ago, no touch since; deal proposal_price disagrees
  insert into deals (pipeline_id, stage_id, asking_price, proposal_price, created_by)
  values (v_acq, v_proposal_st, 40000, 25000, v_owner) returning id into b;
  insert into proposals (deal_id, proposal_amount, proposal_date, proposal_status, created_by)
  values (b, 20000, current_date - 10, 'sent', v_owner);
  -- C: proposal 10 days ago, called 2 days ago; one task 10 days overdue
  insert into deals (pipeline_id, stage_id, asking_price, proposal_price, last_contact_date, created_by)
  values (v_acq, v_proposal_st, 60000, 30000, current_date - 2, v_owner) returning id into c;
  insert into proposals (deal_id, proposal_amount, proposal_date, proposal_status, created_by)
  values (c, 30000, current_date - 10, 'sent', v_owner);
  insert into activities (deal_id, user_id, activity_type, channel, direction, activity_date)
  values (c, v_owner, 'call', 'call', 'outbound', now() - interval '2 days');
  insert into tasks (deal_id, title, due_date, created_by) values (c, 'Call back', current_date - 10, v_owner);
  -- D: never contacted, 30 days old → stale + no next step
  insert into deals (pipeline_id, stage_id, created_at, created_by)
  values (v_acq, v_comp, now() - interval '30 days', v_owner) returning id into d;
  -- E: Drip, 30 days old → not stale
  insert into deals (pipeline_id, stage_id, created_at, created_by)
  values (v_acq, v_drip, now() - interval '30 days', v_owner) returning id into e;
  -- F: soft-deleted deal with a proposal → excluded everywhere
  insert into deals (pipeline_id, stage_id, created_by) values (v_acq, v_proposal_st, v_owner) returning id into f;
  insert into proposals (deal_id, proposal_amount, proposal_date, created_by) values (f, 99999, current_date, v_owner);
  update deals set deleted_at = now() where id = f;
  -- G: LaunchControl lead this week, then marked No Deal
  r := ingest_lead('{"full_name":"Gina Lead","phone":"555-401-0007"}');
  g := (r->>'deal_id')::uuid;
  update deals set pipeline_id = v_acq, stage_id = v_nodeal where id = g;

  -- deal_overview
  if exists (select 1 from reporting.deal_overview where deal_id = f) then raise exception 'deleted deal in overview'; end if;
  select * into k from reporting.deal_overview where deal_id = b;
  if k.latest_proposal_amount <> 20000 or k.proposal_count <> 1 or k.stage <> 'Proposal Presented' or k.outcome <> 'open'
    then raise exception 'overview B: %', row_to_json(k); end if;
  if (select overdue_tasks from reporting.deal_overview where deal_id = c) <> 1 then raise exception 'overview C overdue'; end if;
  if (select outcome from reporting.deal_overview where deal_id = g) <> 'lost' then raise exception 'overview G outcome'; end if;

  -- proposal_log
  select * into k from reporting.proposal_log where deal_id = b;
  if k.touches_after_proposal <> 0 or k.days_since_proposal <> 10 or k.proposal_pct_of_ask <> 50.0
     or k.sent_by <> 'Owner' or not k.is_latest
    then raise exception 'proposal_log B: %', row_to_json(k); end if;
  if (select touches_after_proposal from reporting.proposal_log where deal_id = c) <> 1 then raise exception 'proposal_log C follow-up'; end if;
  if exists (select 1 from reporting.proposal_log where deal_id = f) then raise exception 'deleted deal in proposal_log'; end if;

  -- cracks
  if not exists (select 1 from reporting.cracks where deal_id = a and issue = 'proposal_stage_no_proposal') then raise exception 'crack A'; end if;
  if not exists (select 1 from reporting.cracks where deal_id = b and issue = 'proposal_no_follow_up') then raise exception 'crack B follow-up'; end if;
  if not exists (select 1 from reporting.cracks where deal_id = b and issue = 'proposal_price_mismatch') then raise exception 'crack B mismatch'; end if;
  if exists (select 1 from reporting.cracks where deal_id = c and issue in ('proposal_no_follow_up', 'proposal_price_mismatch', 'no_next_step', 'stale'))
    then raise exception 'crack C false positive: %', (select array_agg(issue) from reporting.cracks where deal_id = c); end if;
  if not exists (select 1 from reporting.cracks where deal_id = c and issue = 'overdue_task') then raise exception 'crack C overdue'; end if;
  if not exists (select 1 from reporting.cracks where deal_id = d and issue = 'stale') then raise exception 'crack D stale'; end if;
  if not exists (select 1 from reporting.cracks where deal_id = d and issue = 'no_next_step') then raise exception 'crack D next step'; end if;
  if exists (select 1 from reporting.cracks where deal_id = e and issue = 'stale') then raise exception 'Drip counted stale'; end if;
  if exists (select 1 from reporting.cracks where deal_id in (f, g)) then raise exception 'deleted / lost deal in cracks'; end if;

  -- weekly_kpis (current week)
  select * into k from reporting.weekly_kpis where week_start = date_trunc('week', now())::date;
  if k.new_lc_leads <> 1 or k.no_deal <> 1 or k.no_deal_pct <> 100.0
    then raise exception 'weekly no deal: %', row_to_json(k); end if;
  if (select count(*) from reporting.weekly_kpis) <> 26 then raise exception 'weekly rows'; end if;
  if (select sum(proposals_sent) from reporting.weekly_kpis) <> 2 then raise exception 'proposals_sent total (deleted excluded)'; end if;
  -- matches the dashboard function
  if (select no_deal from reporting.weekly_kpis where week_start = date_trunc('week', now())::date)
     <> (select entered from kpi_stage_weekly(v_nodeal, 1))
    then raise exception 'weekly no deal disagrees with kpi_stage_weekly'; end if;

  -- pipeline_snapshot
  if (select deals from reporting.pipeline_snapshot where pipeline = '02. Acquisitions' and stage = 'Proposal Presented') <> 3
    then raise exception 'snapshot Proposal Presented'; end if;

  -- team_activity_weekly
  if (select sum(proposals_sent) from reporting.team_activity_weekly where user_name = 'Owner') <> 2
    then raise exception 'team proposals'; end if;
  if (select sum(calls) from reporting.team_activity_weekly where user_name = 'Owner') <> 1
    then raise exception 'team calls'; end if;
end $$;

-- ---------- access ----------
set role reporting_reader;
select (select count(*) from reporting.deal_overview) as overview, (select count(*) from reporting.proposal_log) as proposals,
       (select count(*) from reporting.pipeline_snapshot) > 0 as snapshot, (select count(*) from reporting.weekly_kpis) as weeks,
       (select count(*) from reporting.team_activity_weekly) as team_rows, (select count(*) from reporting.cracks) as cracks;
do $$ begin
  begin perform 1 from public.deals limit 1; raise exception 'reporting_reader read public.deals';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set role authenticated;
do $$ begin
  begin perform 1 from reporting.deal_overview limit 1; raise exception 'authenticated read reporting';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set role anon;
do $$ begin
  begin perform 1 from reporting.proposal_log limit 1; raise exception 'anon read reporting';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select 'PASS 0016 reporting views' as result;
