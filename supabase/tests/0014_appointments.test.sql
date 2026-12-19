-- 0014: appointments + the Google sync-pending trigger, run as `authenticated`.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}'),
  ('22222222-2222-2222-2222-222222222222', 'va@test', '{"full_name":"VA","role":"va"}');
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.jwt.claim.role', 'authenticated', false);

set role authenticated;

do $$
declare v_owner uuid := '11111111-1111-1111-1111-111111111111'; v_id uuid; v_status text;
begin
  if (select time_zone from profiles where id = v_owner) <> 'America/New_York' then raise exception 'profile tz default'; end if;
  update profiles set google_calendar_id = 'owner@gmail.test' where id = v_owner;

  -- VA books a 30-minute call for the owner at 2pm Eastern
  insert into appointments (title, starts_at, ends_at, time_zone, assigned_to, created_by)
  values ('Call with contact', '2026-11-03 14:00 America/New_York', '2026-11-03 14:30 America/New_York',
          'America/New_York', v_owner, auth.uid())
  returning id into v_id;
  if (select google_sync_status from appointments where id = v_id) <> 'pending' then raise exception 'insert not pending'; end if;
  if (select starts_at from appointments where id = v_id) <> '2026-11-03 19:00+00' then raise exception 'instant stored wrong'; end if;

  -- what the Edge Function writes: sync columns only → stays synced
  update appointments set google_sync_status = 'synced', google_event_id = replace(v_id::text, '-', ''),
         google_calendar_id = 'owner@gmail.test', google_synced_at = now()
  where id = v_id;
  if (select google_sync_status from appointments where id = v_id) <> 'synced' then raise exception 'sync write re-flagged pending'; end if;

  -- content edits → pending again (time move, notes, cancel, soft delete)
  update appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour', updated_by = auth.uid() where id = v_id;
  if (select google_sync_status from appointments where id = v_id) <> 'pending' then raise exception 'reschedule not pending'; end if;

  update appointments set google_sync_status = 'error', google_sync_error = 'boom' where id = v_id;
  update appointments set notes = 'bring plat map' where id = v_id;
  select google_sync_status into v_status from appointments where id = v_id;
  if v_status <> 'pending' or (select google_sync_error from appointments where id = v_id) is not null
    then raise exception 'edit did not clear error: %', v_status; end if;

  update appointments set google_sync_status = 'synced' where id = v_id;
  update appointments set notes = 'bring plat map' where id = v_id;   -- no real change
  if (select google_sync_status from appointments where id = v_id) <> 'synced' then raise exception 'no-op edit flagged pending'; end if;

  update appointments set deleted_at = now() where id = v_id;
  if (select google_sync_status from appointments where id = v_id) <> 'pending' then raise exception 'delete not pending'; end if;

  -- validation
  begin
    insert into appointments (title, starts_at, ends_at, assigned_to)
    values ('Backwards', '2026-11-03 15:00Z', '2026-11-03 14:00Z', v_owner);
    raise exception 'end before start accepted';
  exception when check_violation then null;
  end;
  begin
    insert into appointments (title, starts_at, ends_at, assigned_to)
    values ('  ', '2026-11-03 14:00Z', '2026-11-03 15:00Z', v_owner);
    raise exception 'blank title accepted';
  exception when check_violation then null;
  end;
  begin
    insert into appointments (title, appointment_type, starts_at, ends_at, assigned_to)
    values ('Bad type', 'party', '2026-11-03 14:00Z', '2026-11-03 15:00Z', v_owner);
    raise exception 'bad type accepted';
  exception when check_violation then null;
  end;
end $$;

reset role;
select '0014 appointments PASSED' as result;
