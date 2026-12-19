-- Runs the engine as the `authenticated` role (RLS on, Supabase-style grants),
-- then checks anon is locked out. Superuser only for setup.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant all on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data)
values ('22222222-2222-2222-2222-222222222222', 'va@test', '{"full_name":"VA","role":"va"}');
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
-- A tag rule that enrolls in the default cadence (the original seeds had one; 0019 removed it).
insert into automation_rules (name, trigger_type, trigger_config, conditions, actions, is_active, sort_order)
select 'test: tag → cadence', 'tag_added', '{"tag": "%wants proposal%"}', '[]', '[{"type":"enroll_cadence"}]', true, 10
where not exists (select 1 from automation_rules where trigger_type = 'tag_added');
update automation_rules set is_active = true where trigger_type = 'tag_added';
-- A "drip" tag route for the routing check (the original seeds had one; 0019 keeps only the fallback).
insert into lead_routes (sort_order, match, tag, stage_id)
select 5, 'exact', 'drip', (select ps.id from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
                             where p.is_default order by ps.sort_order offset 1 limit 1)
where not exists (select 1 from lead_routes where tag = 'drip');

set role authenticated;

do $$
declare v_pipe uuid; v_s1 uuid; v_s2 uuid; v_contact uuid; v_deal uuid; v_task uuid; v_disp uuid; r jsonb;
begin
  if current_user <> 'authenticated' then raise exception 'not running as authenticated'; end if;
  select id into v_pipe from pipelines where is_default;
  select id into v_s1 from pipeline_stages where pipeline_id = v_pipe order by sort_order limit 1;
  select id into v_s2 from pipeline_stages where pipeline_id = v_pipe order by sort_order offset 1 limit 1;

  insert into contacts (full_name, primary_phone, created_by) values ('RLS Contact', '555-201-9999', auth.uid()) returning id into v_contact;
  insert into deals (primary_contact_id, pipeline_id, stage_id, created_by) values (v_contact, v_pipe, v_s1, auth.uid()) returning id into v_deal;
  update deals set stage_id = v_s2, updated_by = auth.uid() where id = v_deal;          -- history + stage rules
  insert into deal_tags (deal_id, tag_id, created_by) values (v_deal, resolve_tag('wants proposal - 2'), auth.uid());  -- rule → cadence
  if not exists (select 1 from cadence_enrollments where deal_id = v_deal) then raise exception 'rule did not enroll as authenticated'; end if;

  select id into v_task from tasks where deal_id = v_deal and not completed;
  select id into v_disp from dispositions where label = 'No Answer';
  r := log_disposition(v_deal, v_disp, v_task, null, null, 'rls test');
  if exists (select 1 from jsonb_array_elements(r->'steps') s where s->>'status' = 'failed')
    then raise exception 'disposition step failed as authenticated: %', r; end if;

  perform kpi_funnel(v_pipe, current_date - 7, current_date);
  perform kpi_lead_source(current_date - 7, current_date);
  perform kpi_activity(current_date - 7, current_date);
  perform run_daily_maintenance();
  if to_regprocedure('ingest_lead(jsonb)') is not null then
    execute $q$select ingest_lead('{"full_name":"Ingest As VA","phone":"555-201-7777","tags":"tag: wants proposal - 4"}')$q$ into r;
    if not (r->>'created_deal')::boolean then raise exception 'ingest as authenticated: %', r; end if;
  end if;
  if (select count(*) from automation_run_steps) = 0 then raise exception 'run steps not visible/inserted'; end if;

  -- 0013: routing, builder RPCs, wait/notify as authenticated
  if to_regprocedure('ingest_lead(jsonb)') is not null then
    execute $q$select ingest_lead('{"full_name":"Route As VA","phone":"555-201-6666","tags":"tag: drip"}')$q$ into r;
    if r->>'route' <> 'drip' then raise exception 'routing as authenticated: %', r; end if;
  end if;
  perform count_matching_deals('[{"field":"state","op":"empty"}]');
  perform automation_health();
  perform kpi_stage_weekly(v_s1, 4);
  perform count_rule_backfill((select id from automation_rules limit 1));
  perform test_rule((select id from automation_rules limit 1), v_deal);
  r := apply_actions(v_deal, '[{"type":"notify","title":"rls"},{"type":"wait","days":0}]', '{}');
  if exists (select 1 from jsonb_array_elements(r->'steps') s where s->>'status' = 'failed')
    then raise exception 'notify/wait failed as authenticated: %', r; end if;
  perform run_due_jobs();
  insert into lead_routes (sort_order, tag, stage_id) values (5, 'rls route', v_s1);
  delete from lead_routes where tag = 'rls route';
end $$;

reset role;
select set_config('request.jwt.claim.role', 'anon', false);
select set_config('request.jwt.claim.sub', '', false);
set role anon;

do $$
begin
  begin
    perform log_disposition(gen_random_uuid(), gen_random_uuid());
    raise exception 'anon could call log_disposition';
  exception when insufficient_privilege then null;
  end;
  begin
    perform ingest_lead('{"full_name":"x"}');
    raise exception 'anon could call ingest_lead';
  exception when insufficient_privilege or undefined_function then null;
  end;
  begin
    perform run_rule_on_matches(gen_random_uuid());
    raise exception 'anon could call run_rule_on_matches';
  exception when insufficient_privilege then null;
  end;
  begin
    perform automation_health();
    raise exception 'anon could call automation_health';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from deals) then raise exception 'anon can read deals'; end if;
  if exists (select 1 from lead_routes) then raise exception 'anon can read lead_routes'; end if;
end $$;

reset role;
select 'RLS + GRANTS CHECKS PASSED' as result;
