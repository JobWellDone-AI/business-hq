-- Behavior test for 0006. Every check raises on failure; the final SELECT prints a summary.
-- Acts as an authenticated owner.
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
update profiles set role = 'owner' where id = '11111111-1111-1111-1111-111111111111';
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare
  v_pipe uuid; v_s1 uuid; v_s2 uuid; v_s3 uuid; v_won uuid;
  v_contact uuid; v_deal uuid; v_deal2 uuid; v_phone uuid; v_out jsonb; v_n int; v_task uuid;
  v_no_answer uuid; v_not_int uuid; v_not_ready uuid; v_wrong uuid; v_rule uuid;
begin
  select id into v_pipe from pipelines where is_default;
  if v_pipe is null then raise exception 'no default pipeline from 0005'; end if;
  select id into v_s1 from pipeline_stages where pipeline_id = v_pipe order by sort_order limit 1;
  select id into v_s2 from pipeline_stages where pipeline_id = v_pipe order by sort_order offset 1 limit 1;
  select id into v_s3 from pipeline_stages where pipeline_id = v_pipe order by sort_order offset 2 limit 1;
  -- any pipeline's won stage (after 0008 the default, 02. Acquisitions, has none)
  select id into v_won from pipeline_stages where is_won and not is_archived order by sort_order limit 1;
  if v_won is null then raise exception 'no won stage'; end if;

  -- ---------- stage history ----------
  insert into contacts (full_name, primary_phone) values ('Test Contact', '(555) 201-3344') returning id into v_contact;
  select id into v_phone from contact_phones where contact_id = v_contact;
  if v_phone is null then raise exception 'legacy phone sync (0005) did not create contact_phones row'; end if;

  insert into deals (primary_contact_id, pipeline_id, stage_id, county, state, acreage)
  values (v_contact, v_pipe, v_s1, 'Polk', 'WI', 10) returning id into v_deal;
  select count(*) into v_n from deal_stage_history where deal_id = v_deal;
  if v_n <> 1 then raise exception 'expected 1 history row after insert, got %', v_n; end if;

  update deals set stage_id = v_s2 where id = v_deal;
  update deals set county = 'Polk County' where id = v_deal;   -- non-stage update: no history
  select count(*) into v_n from deal_stage_history where deal_id = v_deal;
  if v_n <> 2 then raise exception 'expected 2 history rows after move, got %', v_n; end if;
  if not exists (select 1 from deal_stage_history where deal_id = v_deal and from_stage_id = v_s1 and to_stage_id = v_s2)
    then raise exception 'history row s1→s2 missing'; end if;
  if (select days_in_stage from deal_stage_times where deal_id = v_deal) <> 0
    then raise exception 'days_in_stage should be 0'; end if;

  -- ---------- missing next step ----------
  if not exists (select 1 from deals_missing_next_step where deal_id = v_deal)
    then raise exception 'deal with no task should be missing next step'; end if;

  -- ---------- rule: tag "wants proposal" → enroll default cadence ----------
  update automation_rules set is_active = true where trigger_type = 'tag_added' returning id into v_rule;
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('tag: wants proposal - 3'));
  if not exists (select 1 from cadence_enrollments where deal_id = v_deal and status = 'active')
    then raise exception 'rule did not enroll deal'; end if;
  select count(*) into v_n from tasks where deal_id = v_deal and source = 'cadence' and not completed;
  if v_n <> 1 then raise exception 'expected 1 open cadence task, got %', v_n; end if;
  if (select due_date from tasks where deal_id = v_deal and source = 'cadence') <> current_date + 1
    then raise exception 'next-date rule: step 1 (offset 0) should be due tomorrow'; end if;
  if not exists (select 1 from automation_runs where rule_id = v_rule and deal_id = v_deal and status = 'done')
    then raise exception 'run not logged as done'; end if;
  if (select count(*) from automation_run_steps s join automation_runs r on r.id = s.run_id
      where r.rule_id = v_rule) <> 1 then raise exception 'run steps not logged'; end if;
  if exists (select 1 from deals_missing_next_step where deal_id = v_deal)
    then raise exception 'enrolled deal should have a next step'; end if;

  -- no re-entry: tagging again does not re-run
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('tag: wants proposal - 4'));
  if (select count(*) from automation_runs where rule_id = v_rule and deal_id = v_deal) <> 1
    then raise exception 'allow_reentry=false should block second run'; end if;

  -- ---------- disposition: No Answer → activity, last touch, advance cadence ----------
  select id into v_no_answer from dispositions where label = 'No Answer';
  select id into v_task from tasks where deal_id = v_deal and source = 'cadence' and not completed;
  v_out := log_disposition(v_deal, v_no_answer, v_task, v_phone, null, 'rang out');
  if (select completed from tasks where id = v_task) is not true then raise exception 'task not completed'; end if;
  if (select last_contact_date from deals where id = v_deal) <> current_date
    then raise exception 'auto last-touch did not update deal'; end if;
  if (select cadence_step_no from tasks where deal_id = v_deal and not completed) <> 2
    then raise exception 'cadence did not advance to step 2: %', v_out; end if;
  if (select attempts from deal_touch_stats where deal_id = v_deal) <> 1
    then raise exception 'touch stats attempts should be 1'; end if;

  -- ---------- disposition: Wrong Number → phone marked ----------
  select id into v_wrong from dispositions where label = 'Wrong Number';
  select id into v_task from tasks where deal_id = v_deal and not completed;
  perform log_disposition(v_deal, v_wrong, v_task, v_phone, null, null);
  if (select status from contact_phones where id = v_phone) <> 'wrong' then raise exception 'phone not marked wrong'; end if;

  -- ---------- disposition: Not Ready → end cadence + park; daily job unparks ----------
  select id into v_not_ready from dispositions where label = 'Talked – Not Ready';
  select id into v_task from tasks where deal_id = v_deal and not completed;
  perform log_disposition(v_deal, v_not_ready, v_task, v_phone, null, null);
  if not (select is_parked from deals where id = v_deal) then raise exception 'deal not parked'; end if;
  if exists (select 1 from cadence_enrollments where deal_id = v_deal and status = 'active')
    then raise exception 'cadence not ended'; end if;
  if exists (select 1 from deals_missing_next_step where deal_id = v_deal)
    then raise exception 'parked deal should not need a next step'; end if;
  update deals set parked_until = current_date where id = v_deal;
  v_out := run_daily_maintenance();
  if (v_out->>'unparked')::int <> 1 then raise exception 'daily job did not unpark: %', v_out; end if;
  if exists (select 1 from deals_missing_next_step where deal_id = v_deal)
    then raise exception 'unparked deal should have a follow-up task'; end if;

  -- ---------- failing action is logged, never blocks the write ----------
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active, allow_reentry)
  values ('bad', 'stage_changed', '{}', '[{"type":"move_stage","pipeline":"nope","stage":"nope"},{"type":"add_tag","tag":"moved"}]', true, true);
  update deals set stage_id = v_s3 where id = v_deal;   -- must succeed
  if not exists (select 1 from automation_runs r join automation_rules ru on ru.id = r.rule_id
                 where ru.name = 'bad' and r.status = 'failed') then raise exception 'failed run not logged'; end if;
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = v_deal and t.label = 'moved')
    then raise exception 'later action should still run after a failed one'; end if;

  -- ---------- recursion guard: tag rule that adds a tag that re-fires itself ----------
  insert into automation_rules (name, trigger_type, trigger_config, actions, is_active, allow_reentry)
  values ('loop', 'tag_added', '{"tag":"loop%"}', '[{"type":"add_tag","tag":"loop-next"}]', true, true);
  insert into deal_tags (deal_id, tag_id) values (v_deal, resolve_tag('loop-start'));
  select count(*) into v_n from automation_runs r join automation_rules ru on ru.id = r.rule_id where ru.name = 'loop';
  if v_n > 3 then raise exception 'recursion guard failed: % runs', v_n; end if;

  -- ---------- move_stage by name + stage_changed condition ----------
  insert into deals (primary_contact_id, pipeline_id, stage_id) values (v_contact, v_pipe, v_s1) returning id into v_deal2;
  v_out := apply_actions(v_deal2, jsonb_build_array(jsonb_build_object('type','move_stage',
            'pipeline', (select p.name from pipelines p join pipeline_stages ps on ps.pipeline_id = p.id where ps.id = v_won),
            'stage', (select label from pipeline_stages where id = v_won))), '{}');
  if (select stage_id from deals where id = v_deal2) <> v_won then raise exception 'move_stage by name failed: %', v_out; end if;
  if exists (select 1 from deals_missing_next_step where deal_id = v_deal2)
    then raise exception 'won deal should not need a next step'; end if;

  -- ---------- deal_matches ----------
  if not deal_matches(v_deal, '[{"field":"state","op":"eq","value":"wi"},{"field":"acreage","op":"gte","value":10}]')
    then raise exception 'deal_matches state/acreage'; end if;
  if deal_matches(v_deal, '[{"field":"tag","op":"has","value":"nope"}]') then raise exception 'deal_matches tag'; end if;
  if not deal_matches(v_deal, '[{"field":"tag","op":"matches","value":"%wants proposal%"}]') then raise exception 'deal_matches tag matches'; end if;

  -- ---------- purge (0004) still works with new child tables ----------
  perform purge_all_leads();
  if exists (select 1 from deals) or exists (select 1 from deal_stage_history)
     or exists (select 1 from automation_runs where deal_id is not null)
    then raise exception 'purge left rows behind'; end if;
end $$;

select 'ALL 0006 CHECKS PASSED' as result,
       (select count(*) from dispositions) as dispositions,
       (select count(*) from cadence_steps) as cadence_steps,
       (select count(*) from automation_rules) as rules;

-- KPI functions compile and run
select * from kpi_funnel((select id from pipelines where is_default), current_date - 30, current_date) limit 3;
select * from kpi_lead_source(current_date - 30, current_date);
select * from kpi_activity(current_date - 30, current_date);

-- funnel ignores backfilled history, counts real moves
do $$
declare v_pipe uuid; v_s1 uuid; v_s2 uuid; v_deal uuid;
begin
  select id into v_pipe from pipelines where is_default;
  select id into v_s1 from pipeline_stages where pipeline_id = v_pipe order by sort_order limit 1;
  select id into v_s2 from pipeline_stages where pipeline_id = v_pipe order by sort_order offset 1 limit 1;
  insert into deals (pipeline_id, stage_id) values (v_pipe, v_s1) returning id into v_deal;
  update deals set stage_id = v_s2 where id = v_deal;
  insert into deal_stage_history (deal_id, pipeline_id, to_stage_id, is_backfill) values (v_deal, v_pipe, v_s2, true);
  if (select entered from kpi_funnel(v_pipe, current_date, current_date) where stage_id = v_s2) <> 1
    then raise exception 'funnel should count 1 real entry into stage 2 (backfill excluded)'; end if;
  if (select entered from kpi_funnel(v_pipe, current_date, current_date) where stage_id = v_s1) <> 1
    then raise exception 'funnel stage 1'; end if;
  if (select step_pct from kpi_funnel(v_pipe, current_date, current_date) where stage_id = v_s2) <> 100
    then raise exception 'step conversion'; end if;
end $$;
select 'FUNNEL CHECKS PASSED' as result;
