-- Behavior test for 0013. Every check raises on failure; the final SELECT prints a summary.
-- Acts as an authenticated owner; one VA exists for round-robin assignment.
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}'),
       ('33333333-3333-3333-3333-333333333333', 'va@test', '{"full_name":"VA","role":"va"}');
update profiles set role = 'owner' where id = '11111111-1111-1111-1111-111111111111';
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

-- ---------- stages, seeds, routing ----------
do $$
declare
  r jsonb; v_deal uuid; v_stage text; v_pipe text; v_n int;
begin
  if (select count(*) from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
      where p.name = '02. Acquisitions' and ps.label in ('Declined', 'No Deal') and ps.is_lost) <> 2
    then raise exception 'Declined / No Deal stages missing or not lost'; end if;
  if (select min(ps.sort_order) from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
      where p.name = '02. Acquisitions' and ps.label in ('Declined', 'No Deal'))
     <= (select ps.sort_order from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
         where p.name = '02. Acquisitions' and ps.label = 'Trashed')
    then raise exception 'new lost stages must sort after Trashed'; end if;
  if (select count(*) from lead_routes) <> 7 then raise exception 'routes seeded: %', (select count(*) from lead_routes); end if;
  if not exists (select 1 from dispositions where label = 'No Deal') then raise exception 'No Deal disposition'; end if;
  if (select steps from cadence_stats cs join cadences c on c.id = cs.cadence_id where c.name = 'Drip nurture') <> 6
    then raise exception 'Drip nurture steps'; end if;

  -- realtor referral beats wants proposal
  r := ingest_lead('{"full_name":"Route Referral","phone":"555-301-0001","tags":"tag: wants proposal - 3 tag: realtor referral"}');
  select p.name, ps.label into v_pipe, v_stage from deals d join pipelines p on p.id = d.pipeline_id
    join pipeline_stages ps on ps.id = d.stage_id where d.id = (r->>'deal_id')::uuid;
  if v_pipe <> 'Realtor Referrals' or v_stage <> 'Prospect' then raise exception 'referral routed to % › %', v_pipe, v_stage; end if;
  if r->>'route' <> 'realtor referral' then raise exception 'route in result: %', r; end if;
  -- routed at creation: history has only the routed stage (no Needs Comp entry)
  if (select count(*) from deal_stage_history where deal_id = (r->>'deal_id')::uuid) <> 1
    then raise exception 'routing should not pass through the default stage'; end if;

  -- Subdivide (LaunchControl capitalizes it)
  r := ingest_lead('{"full_name":"Route Subdivide","phone":"555-301-0002","tags":"tag: Subdivide"}');
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = (r->>'deal_id')::uuid;
  if v_stage <> 'New Lead' then raise exception 'subdivide stage %', v_stage; end if;

  -- drip → Drip stage + Drip nurture cadence
  r := ingest_lead('{"full_name":"Route Drip","phone":"555-301-0003","tags":"tag: drip"}');
  v_deal := (r->>'deal_id')::uuid;
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Couldn''t Agree On Number - Drip' then raise exception 'drip stage %', v_stage; end if;
  if (select c.name from cadence_enrollments e join cadences c on c.id = e.cadence_id
      where e.deal_id = v_deal and e.status = 'active') <> 'Drip nurture' then raise exception 'drip cadence'; end if;

  -- wants proposal → Needs Comp + Standard follow-up
  r := ingest_lead('{"full_name":"Route Wants","phone":"555-301-0004","tags":"tag: wants proposal - 5"}');
  v_deal := (r->>'deal_id')::uuid;
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Needs Comp' then raise exception 'wants proposal stage %', v_stage; end if;
  if not exists (select 1 from cadence_enrollments e join cadences c on c.id = e.cadence_id
                 where e.deal_id = v_deal and e.status = 'active' and c.name = 'Standard follow-up')
    then raise exception 'wants proposal cadence'; end if;

  -- proposal made with an amount → Proposal Presented + proposal row (sent)
  r := ingest_lead('{"full_name":"Route Proposal","phone":"555-301-0005","tags":"tag: proposal made","proposal_amount":"$42,500"}');
  v_deal := (r->>'deal_id')::uuid;
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Proposal Presented' then raise exception 'proposal made stage %', v_stage; end if;
  if (select proposal_amount from proposals where deal_id = v_deal and proposal_status = 'sent') <> 42500
    then raise exception 'proposal row not recorded'; end if;

  -- declined proposal without amount → Declined (lost), note, no cadence
  r := ingest_lead('{"full_name":"Route Declined","phone":"555-301-0006","tags":"tag: declined proposal"}');
  v_deal := (r->>'deal_id')::uuid;
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Declined' then raise exception 'declined stage %', v_stage; end if;
  if not exists (select 1 from activities where deal_id = v_deal and summary like 'Proposal declined in LaunchControl%')
    then raise exception 'declined note'; end if;
  if exists (select 1 from cadence_enrollments where deal_id = v_deal) then raise exception 'declined got a cadence'; end if;

  -- no routing tag → 01. Leads (fallback); then the same contact says "wants proposal" → moved forward
  r := ingest_lead('{"full_name":"Route Plain","phone":"555-301-0007","tags":"tag: hot deal"}');
  v_deal := (r->>'deal_id')::uuid;
  select p.name into v_pipe from deals d join pipelines p on p.id = d.pipeline_id where d.id = v_deal;
  if v_pipe <> '01. Leads' or r->>'route' <> 'fallback' then raise exception 'fallback: % %', v_pipe, r; end if;
  r := ingest_lead('{"full_name":"Route Plain","phone":"555-301-0007","tags":"tag: wants proposal","message":"ready now"}');
  if (r->>'deal_id')::uuid <> v_deal then raise exception 'repeat lead should reuse deal'; end if;
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Needs Comp' then raise exception 'repeat lead not moved forward: %', v_stage; end if;
  -- …and an untagged message later never pulls it back
  r := ingest_lead('{"full_name":"Route Plain","phone":"555-301-0007","message":"call me"}');
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Needs Comp' then raise exception 'repeat lead moved backward: %', v_stage; end if;
  -- …nor does a lower route move it sideways out of Acquisitions
  r := ingest_lead('{"full_name":"Route Plain","phone":"555-301-0007","tags":"tag: subdivide","message":"x"}');
  select ps.label into v_stage from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal;
  if v_stage <> 'Needs Comp' then raise exception 'repeat lead moved out of Acquisitions: %', v_stage; end if;
end $$;
select 'ROUTING CHECKS PASSED' as result;

-- ---------- tag match modes, conditions ----------
do $$
declare v_contact uuid; v_deal uuid; v_pipe uuid; v_stage uuid;
begin
  if not tag_config_matches('wants proposal - 3', '{"tag":"%wants proposal%"}') then raise exception 'legacy ilike'; end if;
  if not tag_config_matches('Wants Proposal - 3', '{"match":"contains","tag":"wants proposal"}') then raise exception 'contains'; end if;
  if tag_config_matches('declined proposal', '{"match":"starts_with","tag":"proposal"}') then raise exception 'starts_with'; end if;
  if not tag_config_matches('drip', '{"match":"any","tags":["nurture","Drip"]}') then raise exception 'any'; end if;
  if tag_config_matches('dripping', '{"match":"exact","tag":"drip"}') then raise exception 'exact'; end if;
  if not tag_config_matches('anything', '{}') then raise exception 'empty config = any tag'; end if;

  select id into v_pipe from pipelines where name = '02. Acquisitions';
  select id into v_stage from pipeline_stages where pipeline_id = v_pipe and label = 'Needs Comp';
  insert into contacts (full_name) values ('Cond Contact') returning id into v_contact;
  insert into deals (primary_contact_id, pipeline_id, stage_id, state, county, acreage, custom_fields)
  values (v_contact, v_pipe, v_stage, 'SC', 'Aiken', 12, '{"road":"paved","frontage":"300"}') returning id into v_deal;
  insert into deal_contacts (deal_id, contact_id) values (v_deal, v_contact);
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('wants proposal - 2'));

  if not deal_matches(v_deal, '[{"field":"acreage","op":"between","value":[10,20]}]') then raise exception 'between'; end if;
  if deal_matches(v_deal, '[{"field":"proposal_price","op":"not_empty"}]') then raise exception 'not_empty'; end if;
  if not deal_matches(v_deal, '[{"field":"tag","op":"contains","value":"wants proposal"}]') then raise exception 'tag contains'; end if;
  if not deal_matches(v_deal, '[{"field":"tag","op":"none_of","value":["realtor referral"]}]') then raise exception 'none_of'; end if;
  if not deal_matches(v_deal, '[{"any":[{"field":"acreage","op":"gt","value":100},{"field":"state","op":"eq","value":"sc"}]}]')
    then raise exception 'any group'; end if;
  if deal_matches(v_deal, '[{"any":[{"field":"acreage","op":"gt","value":100},{"field":"state","op":"eq","value":"WI"}]}]')
    then raise exception 'any group false'; end if;
  if not deal_matches(v_deal, '[{"field":"is_parked","op":"is_false"},{"field":"in_cadence","op":"is_false"}]') then raise exception 'facts'; end if;
  if not deal_matches(v_deal, '[{"field":"custom:road","op":"eq","value":"Paved"},{"field":"custom:frontage","op":"gt","value":"250"}]')
    then raise exception 'custom fields'; end if;
  if (explain_conditions(v_deal, '[{"field":"state","op":"eq","value":"SC"},{"field":"acreage","op":"lt","value":5}]')->1->>'ok')::boolean
    then raise exception 'explain'; end if;
  if count_matching_deals('[{"field":"county","op":"eq","value":"aiken"}]') <> 1 then raise exception 'count_matching_deals'; end if;
end $$;
select 'CONDITION CHECKS PASSED' as result;

-- ---------- actions: wait / notify / round robin, run_due_jobs ----------
do $$
declare v_deal uuid; v_rule uuid; v_job uuid; v_run uuid; v_n int;
begin
  select id into v_deal from deals where county = 'Aiken';
  insert into automation_rules (name, trigger_type, trigger_config, conditions, actions, is_active)
  values ('wait test', 'tag_added', '{"match":"exact","tag":"wait me"}', '[]',
          '[{"type":"notify","title":"Tagged"},{"type":"wait","days":2},
            {"type":"create_task","title":"After wait","assign_to":"round_robin"}]', true)
  returning id into v_rule;
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('wait me'));

  select id into v_run from automation_runs where rule_id = v_rule;
  if v_run is null then raise exception 'wait rule did not run'; end if;
  if not exists (select 1 from notifications where deal_id = v_deal and title = 'Tagged') then raise exception 'notify'; end if;
  if exists (select 1 from tasks where deal_id = v_deal and title = 'After wait') then raise exception 'ran past the wait'; end if;
  select id into v_job from scheduled_jobs where deal_id = v_deal and kind = 'run_actions' and status = 'pending';
  if v_job is null then raise exception 'no resume job'; end if;

  if run_due_jobs() <> 0 then raise exception 'job ran early'; end if;
  update scheduled_jobs set run_at = now() - interval '1 minute' where id = v_job;
  if run_due_jobs() <> 1 then raise exception 'job did not run'; end if;
  if (select assigned_to from tasks where deal_id = v_deal and title = 'After wait') <> '33333333-3333-3333-3333-333333333333'
    then raise exception 'round robin should pick the VA'; end if;
  select count(*) into v_n from automation_run_steps where run_id = v_run;
  if v_n <> 3 then raise exception 'resumed steps not appended to the run: %', v_n; end if;

  -- a resumed job is cancelled when the rule was switched off
  update automation_rules set allow_reentry = true where id = v_rule;
  delete from deal_tags where deal_id = v_deal and tag_id = resolve_tag('wait me');
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('wait me'));
  update automation_rules set is_active = false where id = v_rule;
  update scheduled_jobs set run_at = now() - interval '1 minute' where deal_id = v_deal and status = 'pending';
  perform run_due_jobs();
  if not exists (select 1 from scheduled_jobs where deal_id = v_deal and status = 'cancelled' and last_error = 'rule switched off')
    then raise exception 'job should be cancelled for an inactive rule'; end if;

  -- weekday-only wait never lands on a weekend
  perform apply_actions(v_deal, '[{"type":"wait","days":1,"at_hour":9,"weekdays_only":true}]', '{}');
  if (select extract(isodow from run_at at time zone 'America/New_York') from scheduled_jobs
      where deal_id = v_deal and status = 'pending' order by created_at desc limit 1) in (6, 7)
    then raise exception 'weekday wait landed on a weekend'; end if;
end $$;
select 'ACTION CHECKS PASSED' as result;

-- ---------- cadence exit + re-enroll ----------
do $$
declare v_deal uuid; v_old_task uuid; v_pipe uuid; v_lost uuid; v_drip uuid;
begin
  select id into v_pipe from pipelines where name = '02. Acquisitions';
  select id into v_lost from pipeline_stages where pipeline_id = v_pipe and label = 'No Deal';
  select d.id into v_deal from deals d join contacts s on s.id = d.primary_contact_id where s.full_name = 'Route Wants';
  select id into v_old_task from tasks where deal_id = v_deal and source = 'cadence' and not completed and deleted_at is null;
  if v_old_task is null then raise exception 'expected an open cadence task'; end if;

  -- re-enroll into Drip nurture removes the Standard cadence's open task
  select id into v_drip from cadences where name = 'Drip nurture';
  perform enroll_deal(v_deal, v_drip);
  if (select deleted_at from tasks where id = v_old_task) is null then raise exception 're-enroll left the old task'; end if;
  if (select count(*) from tasks where deal_id = v_deal and source = 'cadence' and not completed and deleted_at is null) <> 1
    then raise exception 'exactly one open cadence task after re-enroll'; end if;

  -- moving to a lost stage ends the cadence
  update deals set stage_id = v_lost where id = v_deal;
  if exists (select 1 from cadence_enrollments where deal_id = v_deal and status = 'active') then raise exception 'lost stage did not end cadence'; end if;
  if exists (select 1 from tasks where deal_id = v_deal and source = 'cadence' and not completed and deleted_at is null)
    then raise exception 'cadence task left open'; end if;

  -- an exit tag ends it too
  select d.id into v_deal from deals d join contacts s on s.id = d.primary_contact_id where s.full_name = 'Route Drip';
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('Not Interested'));
  if (select exit_reason from cadence_enrollments where deal_id = v_deal order by started_at desc limit 1) not like 'tag:%'
    then raise exception 'exit tag did not end cadence'; end if;
end $$;
select 'CADENCE EXIT CHECKS PASSED' as result;

-- ---------- new triggers ----------
do $$
declare v_deal uuid; v_rule uuid; v_disp uuid; v_cad uuid; v_enr uuid;
begin
  select id into v_deal from deals where county = 'Aiken';

  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active)
  values ('proposal sent', 'proposal_sent', '{"min_amount": 1000}', '[{"type":"add_tag","tag":"proposal out"}]', true),
         ('countered', 'proposal_status_changed', '{"to_status":"countered"}', '[{"type":"add_tag","tag":"countered"}]', true),
         ('untagged', 'tag_removed', '{"match":"exact","tag":"hot"}', '[{"type":"add_tag","tag":"was hot"}]', true);
  insert into proposals (deal_id, proposal_amount) values (v_deal, 25000);
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'proposal out')
    then raise exception 'proposal_sent'; end if;
  update proposals set proposal_status = 'countered' where deal_id = v_deal;
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'countered')
    then raise exception 'proposal_status_changed'; end if;
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('hot'));
  delete from deal_tags where deal_id = v_deal and tag_id = resolve_tag('hot');
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'was hot')
    then raise exception 'tag_removed'; end if;

  -- disposition_logged: the No Deal button moves the stage; a rule on it adds a tag
  select id into v_disp from dispositions where label = 'No Deal';
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active)
  values ('no deal logged', 'disposition_logged', jsonb_build_object('disposition_id', v_disp),
          '[{"type":"add_tag","tag":"va review"}]', true);
  perform log_disposition(v_deal, v_disp);
  if (select ps.label from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal) <> 'No Deal'
    then raise exception 'No Deal disposition stage'; end if;
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'va review')
    then raise exception 'disposition_logged'; end if;

  -- cadence_finished (no contact)
  insert into cadences (name) values ('One step') returning id into v_cad;
  insert into cadence_steps (cadence_id, step_no, offset_days, channel, title) values (v_cad, 1, 0, 'call', 'Only call');
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active)
  values ('finished cold', 'cadence_finished', jsonb_build_object('cadence_id', v_cad, 'no_contact', true),
          '[{"type":"add_tag","tag":"cold"}]', true);
  update deals set stage_id = (select ps.id from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
                               where p.name = '02. Acquisitions' and ps.label = 'Needs Comp')
    where id = v_deal;
  perform enroll_deal(v_deal, v_cad);
  perform apply_actions(v_deal, '[{"type":"advance_cadence"}]', '{"source":"cadence"}');
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'cold')
    then raise exception 'cadence_finished'; end if;

  -- time_in_stage via daily maintenance (threshold day only)
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active)
  values ('3 days in stage', 'time_in_stage', '{"days": 3}', '[{"type":"add_tag","tag":"sitting"}]', true);
  update deal_stage_history set changed_at = now() - interval '3 days' where deal_id = v_deal
    and changed_at = (select max(changed_at) from deal_stage_history where deal_id = v_deal);
  perform run_daily_maintenance();
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'sitting')
    then raise exception 'time_in_stage'; end if;
end $$;
select 'TRIGGER CHECKS PASSED' as result;

-- ---------- backfill, run by hand, dry run, health, weekly KPI ----------
do $$
declare v_rule uuid; v_n int; r jsonb; v_deal uuid; v_stage uuid;
begin
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active)
  values ('backfill wants', 'tag_added', '{"match":"contains","tag":"wants proposal"}', '[{"type":"add_tag","tag":"backfilled"}]', false)
  returning id into v_rule;
  v_n := count_rule_backfill(v_rule);
  if v_n < 1 then raise exception 'backfill should find existing wants-proposal deals'; end if;
  r := run_rule_on_matches(v_rule, 1);
  if (r->>'ran')::int <> 1 or (r->>'remaining')::int <> v_n - 1 then raise exception 'backfill batch: % (of %)', r, v_n; end if;
  r := run_rule_on_matches(v_rule);
  if (r->>'remaining')::int <> 0 then raise exception 'backfill not finished: %', r; end if;
  if count_rule_backfill(v_rule) <> 0 then raise exception 'backfill should not repeat'; end if;

  select id into v_deal from deals where county = 'Aiken';
  r := test_rule(v_rule, v_deal);
  if (r->>'would_run')::boolean then raise exception 'dry run: already ran → would not run: %', r; end if;
  r := run_rule_on_deals(v_rule, array[v_deal]);
  if (r->>'ran')::int <> 1 then raise exception 'run by hand ignores once-per-deal: %', r; end if;

  r := automation_health();
  if not (r ? 'new_tags' and r ? 'failed_runs' and r ? 'unrouted_leads' and r ? 'overdue_jobs') then raise exception 'health: %', r; end if;
  if exists (select 1 from jsonb_array_elements(r->'new_tags') x where x->>'label' = 'drip')
    then raise exception 'drip is routed, so not a "new tag with no automation"'; end if;

  select ps.id into v_stage from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
    where p.name = '02. Acquisitions' and ps.label = 'No Deal';
  if (select sum(entered) from kpi_stage_weekly(v_stage, 4)) < 1 then raise exception 'weekly No Deal entries'; end if;
  if (select sum(new_leads) from kpi_stage_weekly(v_stage, 4)) < 7 then raise exception 'weekly new leads'; end if;
  if (select count(*) from kpi_stage_weekly(v_stage, 4)) <> 4 then raise exception 'weeks'; end if;
end $$;
select 'BUILDER RPC CHECKS PASSED' as result;
