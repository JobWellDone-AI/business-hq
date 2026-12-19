-- 0018 applied to a database that already has a team (0018_seed.sql ran first).
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

do $$
begin
  if (select count(*) from profiles) <> 3 then raise exception 'existing profiles changed'; end if;
  if (select role from profiles where email = 'owner@test') <> 'owner' then raise exception 'owner changed'; end if;
  if (select count(*) from contacts) <> 1 then raise exception 'data changed'; end if;
end $$;

-- existing owner and VA keep full access without an invite
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
do $$
begin
  if (select count(*) from contacts) <> 1 then raise exception 'owner lost access'; end if;
  insert into team_invites (email, role) values ('new@test', 'va');
end $$;
reset role;

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$
begin
  if (select count(*) from contacts) <> 1 then raise exception 'VA lost access'; end if;
  insert into contacts (full_name) values ('VA Can Still Write');
end $$;
reset role;

-- someone already deactivated before the migration is locked out by it
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;
do $$
begin
  if (select count(*) from contacts) <> 0 then raise exception 'deactivated user can read'; end if;
end $$;
reset role;

select '0018 upgrade PASSED' as result;
