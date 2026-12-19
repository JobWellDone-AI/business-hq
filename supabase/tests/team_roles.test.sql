-- Only owners/admins change roles or deactivation; only owners touch owners;
-- the last owner can't be removed. The SQL editor (not 'authenticated') is free.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'owner@test');
insert into team_invites (email, full_name, role) values ('admin@test', 'Ada', 'admin'), ('member@test', 'Max', 'va');
insert into auth.users (id, email) values ('22222222-2222-2222-2222-222222222222', 'admin@test');
insert into auth.users (id, email) values ('33333333-3333-3333-3333-333333333333', 'member@test');

create function pg_temp.blocked(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end $$;

-- a team member can edit their own name and zone, but not roles or deactivation
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;
do $$ begin
  update profiles set full_name = 'Maxine', time_zone = 'Europe/London' where id = auth.uid();
  if not pg_temp.blocked($q$update profiles set role = 'owner' where id = '33333333-3333-3333-3333-333333333333'$q$) then
    raise exception 'member promoted themselves';
  end if;
  if not pg_temp.blocked($q$update profiles set is_active = false where id = '22222222-2222-2222-2222-222222222222'$q$) then
    raise exception 'member deactivated someone';
  end if;
end $$;
reset role;

-- an admin manages members but not owners
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$ begin
  update profiles set role = 'admin' where id = '33333333-3333-3333-3333-333333333333';
  update profiles set role = 'va', is_active = false where id = '33333333-3333-3333-3333-333333333333';
  if not pg_temp.blocked($q$update profiles set role = 'owner' where id = '22222222-2222-2222-2222-222222222222'$q$) then
    raise exception 'admin made themselves owner';
  end if;
  if not pg_temp.blocked($q$update profiles set is_active = false where id = '11111111-1111-1111-1111-111111111111'$q$) then
    raise exception 'admin deactivated the owner';
  end if;
end $$;
reset role;

-- the owner can promote, but the last owner can't step down
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
do $$ begin
  if not pg_temp.blocked($q$update profiles set role = 'admin' where id = '11111111-1111-1111-1111-111111111111'$q$) then
    raise exception 'last owner stepped down';
  end if;
  update profiles set role = 'owner' where id = '22222222-2222-2222-2222-222222222222';
  update profiles set role = 'admin' where id = '11111111-1111-1111-1111-111111111111';
end $$;
reset role;

do $$ begin
  if (select full_name from profiles where id = '33333333-3333-3333-3333-333333333333') <> 'Maxine' then
    raise exception 'own name edit lost';
  end if;
  if (select role from profiles where id = '22222222-2222-2222-2222-222222222222') <> 'owner'
     or (select role from profiles where id = '11111111-1111-1111-1111-111111111111') <> 'admin' then
    raise exception 'owner hand-over did not stick';
  end if;
  -- the SQL editor is not limited
  update profiles set role = 'owner' where id = '33333333-3333-3333-3333-333333333333';
end $$;

select 'team roles guard PASSED' as result;
