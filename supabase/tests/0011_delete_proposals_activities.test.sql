-- Assertions for 0011 (the plan applies the migration twice to prove it re-pastes cleanly).
-- Deletes run as `authenticated` so RLS is actually exercised; anon must delete nothing.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data)
values ('33333333-3333-3333-3333-333333333333', 'del@test', '{"full_name":"Del","role":"va"}');
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;

do $$
declare v_deal uuid; v_proposal uuid; v_act uuid;
begin
  insert into deals (created_by) values (auth.uid()) returning id into v_deal;
  insert into proposals (deal_id, proposal_amount, created_by) values (v_deal, 10000, auth.uid()) returning id into v_proposal;
  insert into proposals (deal_id, proposal_amount, created_by) values (v_deal, 12000, auth.uid());
  insert into activities (deal_id, user_id, activity_type, summary) values (v_deal, auth.uid(), 'proposal', 'x') returning id into v_act;
  insert into activities (deal_id, user_id, activity_type, summary) values (v_deal, auth.uid(), 'note', 'y');

  delete from proposals where id = v_proposal;
  delete from activities where id = v_act;
  if exists (select 1 from proposals where id = v_proposal) then raise exception 'proposal not deleted'; end if;
  if exists (select 1 from activities where id = v_act) then raise exception 'activity not deleted'; end if;
  if (select count(*) from proposals where deal_id = v_deal) <> 1 then raise exception 'deleted the wrong proposals'; end if;
  if (select count(*) from activities where deal_id = v_deal) <> 1 then raise exception 'deleted the wrong activities'; end if;
end $$;

reset role;
select set_config('request.jwt.claim.role', 'anon', false);
select set_config('request.jwt.claim.sub', '', false);
set role anon;

do $$
begin
  delete from proposals where proposal_amount is not null;
  delete from activities where activity_type is not null;
end $$;

reset role;
do $$
begin
  if (select count(*) from proposals) <> 1 then raise exception 'anon deleted proposals'; end if;
  if (select count(*) from activities where summary = 'y') <> 1 then raise exception 'anon deleted activities'; end if;
end $$;

select 'ALL 0011 CHECKS PASSED' as result;
