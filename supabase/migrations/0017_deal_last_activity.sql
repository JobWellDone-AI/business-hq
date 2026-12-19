-- ============================================================
-- 0017_deal_last_activity.sql
-- ============================================================
-- What: deals.last_activity_at / last_activity_channel — the newest owner
-- contact on the deal: a call, text, email or voicemail logged in the CRM, or a
-- lead push from LaunchControl (the "Inbound lead via …" activity
-- ingest_lead() writes on every push). Recomputed from activities on every
-- insert, edit and delete, so it can only ever point at a real activity.
-- Why: the team tracks everything in the CRM from here on and wants a "Last
-- Activity" column on Deals that is always one of those two. last_contact_date
-- doesn't qualify: GHL/sheet imports fill it, it's editable on the Overview
-- tab, and deleting an activity never rolls it back. Notes (incl. imported GHL
-- notes and the LaunchControl note), proposals and stage changes don't count.
-- Rollback:
--   drop trigger if exists trg_activities_last_activity on activities;
--   drop function if exists trg_activity_last_activity();
--   drop function if exists refresh_deal_last_activity(uuid);
--   drop function if exists activity_contact_channel(text, text, text);
--   alter table deals drop column if exists last_activity_at,
--                     drop column if exists last_activity_channel;
-- ============================================================
-- Safe to re-run: existing pieces are kept, the backfill recomputes every deal.
-- ============================================================
begin;

alter table deals
    add column if not exists last_activity_at timestamptz,
    add column if not exists last_activity_channel text;

-- A same-named column from somewhere else must not be silently reused.
do $$
begin
  if (select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'deals' and column_name = 'last_activity_at')
     <> 'timestamp with time zone'
     or (select data_type from information_schema.columns
          where table_schema = 'public' and table_name = 'deals' and column_name = 'last_activity_channel')
     <> 'text' then
    raise exception 'deals.last_activity_at / last_activity_channel exist with an unexpected type — stop and check';
  end if;
end $$;

create index if not exists idx_deals_last_activity on deals(last_activity_at) where deleted_at is null;

-- The channel an activity counts as, or null if it isn't owner contact.
-- Rows from the manual Log Activity form only carry activity_type, so the
-- legacy vocabulary counts too (same rule as 0006's last-touch trigger).
-- 'inbound' = a lead push from LaunchControl (or another ingest source).
create or replace function activity_contact_channel(p_channel text, p_type text, p_summary text)
returns text
language sql
immutable
as $$
  select case
    when p_channel in ('call', 'sms', 'email', 'voicemail') then p_channel
    when p_channel = 'system' and p_summary like 'Inbound lead via %' then 'inbound'
    when p_channel is null and p_type in ('call', 'voicemail', 'email') then p_type
    when p_channel is null and p_type = 'text' then 'sms'
  end;
$$;

-- One deal: newest contact activity, or null when none is logged.
create or replace function refresh_deal_last_activity(p_deal uuid)
returns void
language plpgsql
as $$
declare
  v_at timestamptz;
  v_channel text;
begin
  select a.activity_date, activity_contact_channel(a.channel, a.activity_type, a.summary)
    into v_at, v_channel
    from activities a
   where a.deal_id = p_deal
     and activity_contact_channel(a.channel, a.activity_type, a.summary) is not null
   order by a.activity_date desc
   limit 1;
  update deals
     set last_activity_at = v_at, last_activity_channel = v_channel
   where id = p_deal
     and (last_activity_at is distinct from v_at
          or last_activity_channel is distinct from v_channel);
end;
$$;

create or replace function trg_activity_last_activity()
returns trigger
language plpgsql
as $$
begin
  -- Edits that can't move the answer (details, pin…) are skipped.
  if tg_op = 'UPDATE'
     and new.deal_id is not distinct from old.deal_id
     and new.activity_date = old.activity_date
     and activity_contact_channel(new.channel, new.activity_type, new.summary)
         is not distinct from activity_contact_channel(old.channel, old.activity_type, old.summary) then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.deal_id is not null then
    perform refresh_deal_last_activity(old.deal_id);
  end if;
  if tg_op <> 'DELETE' and new.deal_id is not null
     and (tg_op = 'INSERT' or new.deal_id is distinct from old.deal_id) then
    perform refresh_deal_last_activity(new.deal_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_activities_last_activity on activities;
create trigger trg_activities_last_activity
  after insert or update or delete on activities
  for each row execute function trg_activity_last_activity();

-- Backfill from what's already logged; deals with no contact are cleared.
update deals d
   set last_activity_at = la.activity_date,
       last_activity_channel = la.channel
  from deals d2
  left join (select distinct on (a.deal_id) a.deal_id, a.activity_date,
                    activity_contact_channel(a.channel, a.activity_type, a.summary) as channel
               from activities a
              where a.deal_id is not null
                and activity_contact_channel(a.channel, a.activity_type, a.summary) is not null
              order by a.deal_id, a.activity_date desc) la on la.deal_id = d2.id
 where d.id = d2.id
   and (d.last_activity_at is distinct from la.activity_date
        or d.last_activity_channel is distinct from la.channel);

commit;
