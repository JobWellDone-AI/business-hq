-- Assertions for 0012 (the plan seeds pre-0012 data, then applies the migration
-- twice to prove it re-pastes cleanly). Deletes run as `authenticated`.
do $$
begin
  if (select proposal_id from activities where id = 'cccccccc-0000-0000-0000-000000000001') is distinct from 'bbbbbbbb-0000-0000-0000-000000000001'
    then raise exception 'backfill: $10k activity not linked'; end if;
  if (select proposal_id from activities where id = 'cccccccc-0000-0000-0000-000000000002') is distinct from 'bbbbbbbb-0000-0000-0000-000000000002'
    then raise exception 'backfill: $12k activity not linked'; end if;
  if (select proposal_id from activities where id = 'cccccccc-0000-0000-0000-000000000003') is not null
    then raise exception 'backfill linked a note'; end if;
end $$;

grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;
insert into auth.users (id, email, raw_user_meta_data)
values ('44444444-4444-4444-4444-444444444444', 'link@test', '{"full_name":"Link","role":"va"}');
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;

do $$
declare v_deal uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; v_new uuid;
begin
  -- Activity side: deleting the $12k activity removes the $12k proposal, and
  -- proposal_price (12000) falls back to the remaining $10k proposal.
  delete from activities where id = 'cccccccc-0000-0000-0000-000000000002';
  if exists (select 1 from proposals where id = 'bbbbbbbb-0000-0000-0000-000000000002') then raise exception 'activity delete left its proposal'; end if;
  if (select proposal_price from deals where id = v_deal) is distinct from 10000 then raise exception 'proposal_price did not fall back to 10000'; end if;

  -- Proposal side: deleting the $10k proposal removes its activity; proposal_price → null.
  delete from proposals where id = 'bbbbbbbb-0000-0000-0000-000000000001';
  if exists (select 1 from activities where id = 'cccccccc-0000-0000-0000-000000000001') then raise exception 'proposal delete left its activity'; end if;
  if (select proposal_price from deals where id = v_deal) is not null then raise exception 'proposal_price should be null with no proposals left'; end if;
  if not exists (select 1 from activities where id = 'cccccccc-0000-0000-0000-000000000003') then raise exception 'note was deleted'; end if;

  -- Deleting a proposal for a different amount leaves proposal_price alone.
  update deals set proposal_price = 5000 where id = v_deal;
  insert into proposals (deal_id, proposal_amount) values (v_deal, 7000) returning id into v_new;
  delete from proposals where id = v_new;
  if (select proposal_price from deals where id = v_deal) <> 5000 then raise exception 'proposal_price changed by unrelated proposal delete'; end if;

  -- A link written by the app cascades too.
  insert into proposals (deal_id, proposal_amount) values (v_deal, 8000) returning id into v_new;
  insert into activities (deal_id, activity_type, summary, proposal_id) values (v_deal, 'proposal', 'Proposal $8,000', v_new);
  delete from proposals where id = v_new;
  if exists (select 1 from activities where proposal_id = v_new) then raise exception 'new link did not cascade'; end if;
end $$;

reset role;
select 'ALL 0012 CHECKS PASSED' as result;
