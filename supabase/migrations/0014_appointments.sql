-- ============================================================
-- 0014: appointments (Calendar page) + Google Calendar sync
-- Run in the Supabase SQL editor (paste top-to-bottom). Additive only.
--
-- A VA books an appointment for a person (usually the owner) at an exact time.
-- It shows on the Calendar page and, when that person has a Google Calendar
-- set in Settings, the calendar-sync Edge Function copies it there.
--   - starts_at / ends_at are real instants (timestamptz); time_zone records
--     the zone it was booked in, so Google shows it in that zone too.
--   - profiles.time_zone: the zone a person's calendar is shown in by default.
--   - profiles.google_calendar_id: the Google Calendar to copy appointments to
--     (for a Gmail account, the Gmail address). Null = not connected.
--   - Any change to an appointment's content marks it google_sync_status =
--     'pending' (trigger below); the Edge Function sets synced / error / skipped.
--   - Deleting (deleted_at) or canceling removes the Google event on next sync.
--
-- ROLLBACK:
--   drop table if exists appointments;
--   drop function if exists trg_appointment_mark_pending();
--   alter table profiles drop column if exists google_calendar_id;
--   alter table profiles drop column if exists time_zone;
-- ============================================================
begin;

alter table profiles
  add column if not exists time_zone text not null default 'America/New_York',
  add column if not exists google_calendar_id text;

create table if not exists appointments (
    id uuid primary key default uuid_generate_v4(),
    title text not null check (btrim(title) <> ''),
    appointment_type text not null default 'call'
      check (appointment_type in ('call', 'site_visit', 'meeting', 'closing', 'other')),
    status text not null default 'scheduled'
      check (status in ('scheduled', 'completed', 'canceled', 'no_show')),
    starts_at timestamptz not null,
    ends_at timestamptz not null,
    time_zone text not null default 'America/New_York',
    assigned_to uuid not null references profiles(id),   -- whose calendar it goes on
    deal_id uuid references deals(id),
    contact_id uuid references contacts(id),
    phone text,
    location text,
    notes text,
    google_event_id text,       -- set once the event exists in Google
    google_calendar_id text,    -- the calendar the event lives in (to move/delete it later)
    google_sync_status text not null default 'pending'
      check (google_sync_status in ('pending', 'synced', 'error', 'skipped')),
    google_sync_error text,
    google_synced_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz,
    check (ends_at > starts_at)
);

create index if not exists idx_appointments_range
  on appointments(starts_at, ends_at) where deleted_at is null;
create index if not exists idx_appointments_assignee
  on appointments(assigned_to, starts_at) where deleted_at is null;
create index if not exists idx_appointments_deal on appointments(deal_id);
create index if not exists idx_appointments_sync
  on appointments(google_sync_status) where google_sync_status in ('pending', 'error');

create trigger trg_appointments_updated before update on appointments
  for each row execute function set_updated_at();

-- Content changed → needs a (re)sync. The Edge Function only writes the
-- google_* columns, so its own writes never re-trigger this.
create or replace function trg_appointment_mark_pending()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT'
     or (new.title, new.appointment_type, new.status, new.starts_at, new.ends_at, new.time_zone,
         new.assigned_to, new.deal_id, new.contact_id, new.phone, new.location, new.notes, new.deleted_at)
        is distinct from
        (old.title, old.appointment_type, old.status, old.starts_at, old.ends_at, old.time_zone,
         old.assigned_to, old.deal_id, old.contact_id, old.phone, old.location, old.notes, old.deleted_at)
  then
    new.google_sync_status := 'pending';
    new.google_sync_error := null;
  end if;
  return new;
end;
$$;

create trigger trg_appointments_mark_pending before insert or update on appointments
  for each row execute function trg_appointment_mark_pending();

-- RLS: same starter policies as 0001 (soft delete, so no DELETE policy).
alter table appointments enable row level security;
create policy "auth read appointments" on appointments
  for select using (auth.role() = 'authenticated');
create policy "auth insert appointments" on appointments
  for insert with check (auth.uid() is not null);
create policy "auth update appointments" on appointments
  for update using (auth.role() = 'authenticated');

commit;
