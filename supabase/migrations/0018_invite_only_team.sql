-- ============================================================
-- 0018: invite-only team, deactivation that really locks
-- Run in the Supabase SQL editor (paste top-to-bottom), BEFORE merging the
-- matching Settings change.
--
-- What: 1. team_invites: an owner/admin lists an email before the account is
--          created. handle_new_user() refuses any other sign-up.
--       2. Roles come from the invite, never from signup metadata.
--       3. A restrictive policy on every public table: only ACTIVE team members
--          can read or write, on top of the starter policies.
-- Why:  The public key ships in the browser and the starter policies let any
--       signed-in user read and write everything, so Supabase's "Allow new users
--       to sign up" switch was the only thing keeping strangers out. "Add team
--       member" needs that switch on, and with it on anyone could create an
--       account through the API, reach all contact data and pick role = admin.
--       Separately, unticking "Active" on a teammate changed nothing in the
--       database. After this, sign-ups can stay on safely.
--
-- Existing accounts keep working: anyone with an active profile is a member.
-- Safety: the guard below stops the migration, changing nothing, if a login has
-- no profile (it would be locked out) or no active owner/admin would remain.
--
-- After this: add people with Settings → Add team member. The Supabase
-- dashboard's "Invite user" / "Add user" are refused unless the email is in
-- team_invites first.
--
-- The policy loop covers every public table that exists when this runs, so it
-- works whether or not 0014 is applied. A table added later needs its own
-- "active team only" policy, including 0014's if it is applied after this.
--
-- ROLLBACK (reopens the gap, for emergencies only):
--   begin;
--   do $$ declare t text; begin
--     for t in select tablename from pg_tables where schemaname = 'public' loop
--       execute format('drop policy if exists "active team only" on public.%I', t);
--     end loop;
--   end $$;
--   -- restore handle_new_user() from 0002
--   drop table if exists team_invites;
--   drop function if exists is_active_member(), is_team_admin();
--   commit;
-- ============================================================
begin;

-- Stop here, before anything changes, if this would lock someone out.
do $$
declare v_orphans text;
begin
  select string_agg(u.email, ', ') into v_orphans
  from auth.users u left join public.profiles p on p.id = u.id
  where p.id is null;
  if v_orphans is not null then
    raise exception 'Logins with no profile would be locked out: %. Add a profiles row for each or delete the login, then run this again.', v_orphans;
  end if;
  if exists (select 1 from public.profiles)
     and not exists (select 1 from public.profiles where is_active and role in ('owner', 'admin')) then
    raise exception 'No active owner or admin: nobody could add teammates. Fix profiles first.';
  end if;
end $$;

create table team_invites (
    email text primary key check (email = lower(email)),
    full_name text,
    role text not null default 'va' check (role in ('va', 'admin')),
    invited_by uuid references auth.users(id),
    created_at timestamptz not null default now(),
    used_at timestamptz
);

create or replace function public.is_active_member()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from profiles where id = auth.uid() and is_active);
$$;

create or replace function public.is_team_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from profiles
                 where id = auth.uid() and is_active and role in ('owner', 'admin'));
$$;

revoke all on function public.is_active_member(), public.is_team_admin() from public, anon;
grant execute on function public.is_active_member(), public.is_team_admin()
  to authenticated, service_role;

alter table team_invites enable row level security;
create policy "admins read team_invites" on team_invites
  for select using (public.is_team_admin());
create policy "admins insert team_invites" on team_invites
  for insert with check (public.is_team_admin());
create policy "admins update team_invites" on team_invites
  for update using (public.is_team_admin());
create policy "admins delete team_invites" on team_invites
  for delete using (public.is_team_admin());

-- Replaces 0002. The role comes from the invite, never from signup metadata.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_invite team_invites%rowtype;
begin
  -- serialize: two simultaneous first sign-ups must not both become owner
  perform pg_advisory_xact_lock(hashtext('handle_new_user'));

  if not exists (select 1 from profiles) then
    insert into public.profiles (id, full_name, email, role)
    values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), new.email, 'owner');
    return new;
  end if;

  select * into v_invite from team_invites
  where email = lower(new.email) and used_at is null;
  if not found then
    raise exception 'Sign-ups are invite-only. Ask the account owner to add you.';
  end if;

  insert into public.profiles (id, full_name, email, role)
  values (new.id,
          coalesce(v_invite.full_name, new.raw_user_meta_data->>'full_name', new.email),
          new.email,
          v_invite.role);
  update team_invites set used_at = now() where email = v_invite.email;
  return new;
end;
$$;

-- Restrictive policies are ANDed with the starter policies, so this one rule
-- closes every table. A person can always read their own profile, so a
-- deactivated user gets a clean "no access" instead of a broken app.
do $$
declare t text;
begin
  for t in select tablename from pg_tables
           where schemaname = 'public' and tablename <> 'profiles'
  loop
    execute format(
      'create policy "active team only" on public.%I as restrictive for all to authenticated
         using ((select public.is_active_member()))
         with check ((select public.is_active_member()));', t);
  end loop;
end $$;

create policy "active team only" on public.profiles as restrictive for all to authenticated
  using ((select public.is_active_member()) or id = auth.uid())
  with check ((select public.is_active_member()));

commit;
