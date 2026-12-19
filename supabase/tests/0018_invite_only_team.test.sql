-- Invite-only sign-ups, deactivation, and the restrictive policy on every table.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

do $$
declare v_blocked boolean := false; t text;
begin
  -- first account ever = owner, whatever the metadata says
  insert into auth.users (id, email, raw_user_meta_data)
  values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"role":"va"}');
  if (select role from profiles where email = 'owner@test') <> 'owner' then raise exception 'first user not owner'; end if;

  -- a stranger is refused, and asking for admin in metadata doesn't help
  begin
    insert into auth.users (id, email, raw_user_meta_data)
    values ('99999999-9999-9999-9999-999999999999', 'stranger@test', '{"role":"admin"}');
  exception when others then v_blocked := true;
  end;
  if not v_blocked then raise exception 'uninvited sign-up was allowed'; end if;
  if exists (select 1 from profiles where email = 'stranger@test') then raise exception 'stranger got a profile'; end if;

  -- an invited person gets the role on the invite, not the one they ask for
  insert into team_invites (email, full_name, role) values ('va@test', 'Vera', 'va');
  insert into auth.users (id, email, raw_user_meta_data)
  values ('22222222-2222-2222-2222-222222222222', 'VA@test', '{"role":"admin"}');
  if (select role from profiles where id = '22222222-2222-2222-2222-222222222222') <> 'va' then raise exception 'invite role ignored'; end if;
  if (select full_name from profiles where id = '22222222-2222-2222-2222-222222222222') <> 'Vera' then raise exception 'invite name ignored'; end if;
  if (select used_at from team_invites where email = 'va@test') is null then raise exception 'invite not consumed'; end if;

  -- an invite works once
  v_blocked := false;
  begin
    insert into auth.users (id, email) values ('88888888-8888-8888-8888-888888888888', 'va@test');
  exception when others then v_blocked := true;
  end;
  if not v_blocked then raise exception 'invite reused'; end if;

  -- every public table has RLS on and the restrictive policy
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity loop
    raise exception 'RLS off on %', t;
  end loop;
  for t in select tablename from pg_tables where schemaname = 'public'
           and tablename not in (select tablename from pg_policies
                                 where policyname = 'active team only' and permissive = 'RESTRICTIVE') loop
    raise exception 'no restrictive policy on %', t;
  end loop;

  insert into contacts (full_name) values ('Visible Contact');
end $$;

-- active VA: sees data, can't manage invites
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare v_blocked boolean := false;
begin
  if (select count(*) from contacts) <> 1 then raise exception 'active VA cannot read'; end if;
  begin
    insert into team_invites (email) values ('friend@test');
  exception when others then v_blocked := true;
  end;
  if not v_blocked then raise exception 'VA created an invite'; end if;
end $$;
reset role;

-- deactivated VA: sees only their own profile, can't write
update profiles set is_active = false where id = '22222222-2222-2222-2222-222222222222';
set role authenticated;
do $$
declare v_blocked boolean := false;
begin
  if (select count(*) from contacts) <> 0 then raise exception 'deactivated VA can read contacts'; end if;
  if (select count(*) from deals) <> 0 then raise exception 'deactivated VA can read deals'; end if;
  if (select count(*) from profiles) <> 1 then raise exception 'deactivated VA should see only self'; end if;
  begin
    insert into contacts (full_name) values ('Should Fail');
  exception when others then v_blocked := true;
  end;
  if not v_blocked then raise exception 'deactivated VA could write'; end if;
end $$;
reset role;

-- a signed-in token with no profile at all sees nothing
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);
set role authenticated;
do $$
begin
  if (select count(*) from contacts) <> 0 then raise exception 'non-member can read'; end if;
end $$;
reset role;

-- owner can invite
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into team_invites (email, role) values ('admin2@test', 'admin');
reset role;

select '0018 invite-only team PASSED' as result;
