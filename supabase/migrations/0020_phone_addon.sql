-- ============================================================
-- 0020_phone_addon.sql
-- ============================================================
-- What: the optional in-app calling and texting add-on (Twilio). It is OFF
--   until the owner sets it up (setup/PHONE.md): with IN_APP_PHONE = false in
--   src/lib/brand.ts the app shows plain click-to-call links and nothing here
--   is used. Nothing here sends or dials by itself: only the twilio-* Edge
--   Functions (not deployed by default, service role) call these functions.
--   1. calls: one row per call, placed from the app or received on a team
--      number. start_call() / finish_call() are called by twilio-voice.
--      Who logs the activity, by calls.context:
--      - 'session' (Follow-Up card): the call outcome is the activity;
--        link_call_activity() attaches the call's talk time to it.
--      - 'deal' (deal page) and 'inbound': finish_call() writes the activity.
--   2. Team numbers (profiles.twilio_number, owner/admin only) and clock
--      in/out: a call to a teammate's number rings their browser while they
--      are clocked in, otherwise the owner's phone (call_route()).
--   3. Texting: sms_templates (saved texts with {merge} fields) and
--      sms_messages (every text, in and out). queue_sms() → twilio-sms
--      claims, sends and records it; Twilio's callbacks update delivery.
--      receive_sms() logs replies on the contact's deal and notifies the
--      number's owner. STOP-type replies mark the number Do Not Call.
--   4. Live inbox: calls and texts join Supabase Realtime; a missed inbound
--      call notifies the number's owner.
--   Guards: Do Not Call numbers are refused everywhere; only numbers that
--   phone_number_allowed() accepts can be called or texted (US/Canada by
--   default, without the Caribbean and premium +1 area codes; change it in a
--   new migration for other countries); at most 120 texts an hour per person.
--   Twilio's Geo Permissions and a usage alert (setup/PHONE.md) back them up.
-- Why: calling and texting from the browser is the most-asked add-on, and it
--   needs a phone provider account + carrier registration that each business
--   does on its own schedule. Shipping the tables means turning it on is
--   configuration, not a schema change.
-- Needs: 0018 (is_active_member, is_team_admin), 0005 (contact_phones,
--   normalize_phone_e164), 0006 (scheduled_jobs), 0013 (notifications).
-- Rollback (nothing else depends on it):
--   drop trigger if exists trg_calls_missed_notify on calls;
--   drop trigger if exists trg_profiles_guard_number on profiles;
--   drop table if exists sms_messages, sms_templates, calls;
--   drop function if exists trg_calls_missed_notify(), mark_sms_read(uuid),
--     receive_sms(text, text, text, text, integer), match_inbound_phone(text),
--     sms_status_update(text, text, integer, text), mark_sms_failed(uuid, integer, text),
--     mark_sms_sent(uuid, text, integer), claim_sms(uuid, integer),
--     queue_sms(uuid, uuid, text, uuid, timestamptz, text), call_route(text),
--     clock_heartbeat(), set_on_clock(boolean), set_team_number(uuid, text),
--     trg_profiles_guard_number(), link_call_activity(uuid, uuid),
--     finish_call(text, text, integer), start_call(text, text, text, text, uuid, uuid, uuid, text),
--     refresh_call_duration(uuid), phone_number_allowed(text);
--   alter table profiles drop column twilio_number, drop column on_clock,
--     drop column clocked_in_at, drop column on_clock_seen_at;
-- ============================================================
begin;

-- ============================================================
-- 0. Which numbers may be called or texted
-- ============================================================
-- US and Canada. +1 also reaches about twenty Caribbean countries, 900 premium
-- lines and the non-geographic 500/600/700 codes, which cost more and are
-- favorite targets of toll fraud: those area codes are refused. (US territories
-- such as Puerto Rico and Guam stay allowed.) For another country, replace this in a new migration, e.g.
-- for the UK: select coalesce(p_e164 ~ '^\+44[1-9][0-9]{8,9}$', false);
-- Twilio's own Geo Permissions are the second lock (setup/PHONE.md).
create or replace function phone_number_allowed(p_e164 text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_e164 ~ '^\+1[2-9][0-9]{9}$'
                  and substr(p_e164, 3, 3) not in (
                    '242', '246', '264', '268', '284', '345', '441', '473', '649', '658',
                    '664', '721', '758', '767', '784', '809', '829', '849', '868', '869',
                    '876', '500', '600', '700', '900'), false);
$$;

revoke all on function phone_number_allowed(text) from public, anon;
grant execute on function phone_number_allowed(text) to authenticated, service_role;

-- ============================================================
-- 1. Calls
-- ============================================================
create table calls (
    id uuid primary key default uuid_generate_v4(),
    call_sid text not null unique,            -- Twilio's parent CallSid
    direction text not null check (direction in ('outbound', 'inbound')),
    context text not null check (context in ('session', 'deal', 'inbound')),
    deal_id uuid references deals(id) on delete set null,
    contact_id uuid references contacts(id) on delete set null,
    phone_id uuid references contact_phones(id) on delete set null,
    user_id uuid references auth.users(id),   -- who placed it (outbound only)
    from_number text,
    to_number text,
    status text not null default 'initiated'
        check (status in ('initiated', 'completed', 'busy', 'no-answer', 'failed', 'canceled')),
    duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
    started_at timestamptz not null default now(),
    ended_at timestamptz,
    activity_id uuid references activities(id) on delete set null,
    created_at timestamptz not null default now()
);

comment on table calls is
  'Twilio calls placed from or received in the CRM. duration_seconds = talk time of the dialed leg. '
  'activity_id = the timeline entry for the call (the disposition on the Follow Up page).';

create index idx_calls_deal on calls(deal_id, started_at desc);
create index idx_calls_activity on calls(activity_id);
create index idx_calls_user_date on calls(user_id, started_at);

-- RLS: read-only for the team; rows are written by the Edge Function
-- (service role) and linked through link_call_activity().
alter table calls enable row level security;
create policy "auth read calls" on calls
  for select using (auth.role() = 'authenticated');
create policy "active team only" on public.calls as restrictive for all to authenticated
  using ((select public.is_active_member()))
  with check ((select public.is_active_member()));

-- Talk time of every call linked to an activity, onto that activity.
create or replace function refresh_call_duration(p_activity uuid)
returns void
language sql
as $$
  update activities a
     set duration_seconds = s.total
    from (select sum(duration_seconds)::integer as total from calls where activity_id = p_activity) s
   where a.id = p_activity and s.total is not null;
$$;

-- Called by twilio-voice when a call starts. Returns the number to dial
-- (outbound), or { blocked: reason }. Twilio retries webhooks, so the same
-- CallSid returns the first result.
create or replace function start_call(
  p_call_sid text, p_direction text, p_from text, p_to text,
  p_user uuid default null, p_deal uuid default null, p_phone uuid default null,
  p_context text default 'deal')
returns jsonb
language plpgsql
as $$
declare
  v_call calls%rowtype;
  v_e164 text;
  v_contact uuid;
  v_deal uuid := p_deal;
  v_phone uuid := p_phone;
begin
  select * into v_call from calls where call_sid = p_call_sid;
  if found then
    return jsonb_build_object('call_id', v_call.id, 'deal_id', v_call.deal_id, 'to', v_call.to_number);
  end if;

  if p_direction = 'outbound' then
    v_e164 := normalize_phone_e164(p_to);
    if not phone_number_allowed(v_e164) then
      return jsonb_build_object('blocked', 'This number is outside the countries you call (phone_number_allowed)');
    end if;
    if v_phone is not null then
      select contact_id into v_contact from contact_phones where id = v_phone;
    end if;
    if exists (select 1 from contact_phones
                where phone_e164 = v_e164 and status = 'dnc' and deleted_at is null) then
      return jsonb_build_object('blocked', 'This number is marked Do Not Call');
    end if;
    if v_deal is not null and v_contact is null then
      select primary_contact_id into v_contact from deals where id = v_deal;
    end if;
  else
    -- inbound: match the caller to a contact, then that contact's newest open deal
    v_e164 := normalize_phone_e164(p_from);
    select cp.id, cp.contact_id into v_phone, v_contact
      from contact_phones cp join contacts s on s.id = cp.contact_id
     where cp.phone_e164 = v_e164 and cp.deleted_at is null and s.deleted_at is null
     order by cp.is_primary desc, cp.created_at
     limit 1;
    if v_contact is not null then
      select d.id into v_deal
        from deals d left join pipeline_stages ps on ps.id = d.stage_id
       where d.primary_contact_id = v_contact and d.deleted_at is null
       order by coalesce(ps.is_won or ps.is_lost, false), d.last_activity_at desc nulls last, d.created_at desc
       limit 1;
    end if;
  end if;

  insert into calls (call_sid, direction, context, deal_id, contact_id, phone_id, user_id,
                     from_number, to_number)
  values (p_call_sid, p_direction,
          case when p_direction = 'inbound' then 'inbound' else coalesce(p_context, 'deal') end,
          v_deal, v_contact, v_phone, p_user,
          case when p_direction = 'inbound' then v_e164 else p_from end,
          case when p_direction = 'outbound' then v_e164 else p_to end)
  returning * into v_call;

  return jsonb_build_object('call_id', v_call.id, 'deal_id', v_call.deal_id, 'to', v_call.to_number);
end;
$$;

-- Called by twilio-voice when the dialed leg ends (Dial action callback).
-- Status is Twilio's DialCallStatus; duration its DialCallDuration.
create or replace function finish_call(p_call_sid text, p_status text, p_duration integer)
returns jsonb
language plpgsql
as $$
declare
  v_call calls%rowtype;
  v_status text := case when p_status in ('completed', 'busy', 'no-answer', 'failed', 'canceled')
                        then p_status else 'failed' end;
  v_dur integer := case when v_status = 'completed' then greatest(coalesce(p_duration, 0), 0) else 0 end;
  v_summary text;
  v_act uuid;
begin
  update calls set status = v_status, duration_seconds = v_dur, ended_at = now()
   where call_sid = p_call_sid and ended_at is null
  returning * into v_call;
  if not found then return jsonb_build_object('updated', false); end if;

  if v_call.activity_id is not null then
    perform refresh_call_duration(v_call.activity_id);
  elsif v_call.context in ('deal', 'inbound') and v_call.deal_id is not null then
    v_summary := case
      when v_call.direction = 'inbound' and v_status = 'completed'
        then format('Inbound call · %s:%s', v_dur / 60, lpad((v_dur % 60)::text, 2, '0'))
      when v_call.direction = 'inbound' then 'Missed call'
      when v_status = 'completed'
        then format('Call · %s:%s', v_dur / 60, lpad((v_dur % 60)::text, 2, '0'))
      when v_status = 'no-answer' then 'Call · no answer'
      when v_status = 'busy' then 'Call · busy'
      when v_status = 'canceled' then 'Call · hung up before answer'
      else 'Call · failed' end;
    insert into activities (deal_id, contact_id, user_id, activity_type, channel, direction,
                            phone_id, duration_seconds, summary, activity_date, external_ref)
    values (v_call.deal_id, v_call.contact_id, v_call.user_id, 'call', 'call', v_call.direction,
            v_call.phone_id, v_dur, v_summary, v_call.started_at, 'twilio:' || v_call.call_sid)
    on conflict (external_ref) where external_ref is not null do nothing
    returning id into v_act;
    if v_act is not null then
      update calls set activity_id = v_act where id = v_call.id;
    end if;
  end if;

  return jsonb_build_object('updated', true, 'call_id', v_call.id, 'activity_id', coalesce(v_call.activity_id, v_act));
end;
$$;

-- Follow Up page: after log_disposition(), attach the caller's recent calls on
-- this deal to the disposition's activity. Re-run after Back + a different
-- disposition (the old activity's delete set activity_id back to null).
create or replace function link_call_activity(p_deal uuid, p_activity uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  if not public.is_active_member() then raise exception 'inactive user'; end if;
  if not exists (select 1 from activities where id = p_activity and deal_id = p_deal) then
    raise exception 'Activity % is not on deal %', p_activity, p_deal;
  end if;
  update calls set activity_id = p_activity
   where deal_id = p_deal and user_id = auth.uid() and context = 'session'
     and activity_id is null and started_at > now() - interval '2 hours';
  get diagnostics v_n = row_count;
  if v_n > 0 then perform refresh_call_duration(p_activity); end if;
  return v_n;
end;
$$;

revoke all on function start_call(text, text, text, text, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function finish_call(text, text, integer) from public, anon, authenticated;
revoke all on function refresh_call_duration(uuid) from public, anon;
revoke all on function link_call_activity(uuid, uuid) from public, anon;
grant execute on function start_call(text, text, text, text, uuid, uuid, uuid, text) to service_role;
grant execute on function finish_call(text, text, integer) to service_role;
grant execute on function refresh_call_duration(uuid) to authenticated, service_role;
grant execute on function link_call_activity(uuid, uuid) to authenticated, service_role;

-- ============================================================
-- 2. Team numbers + clock in/out
-- ============================================================
alter table profiles
  add column twilio_number text unique check (twilio_number ~ '^\+[1-9][0-9]{7,14}$'),
  add column on_clock boolean not null default false,
  add column clocked_in_at timestamptz,
  add column on_clock_seen_at timestamptz;

comment on column profiles.twilio_number is
  'This person''s Twilio number (E.164). Their calls and texts go out from it; calls to it ring them while on the clock.';

-- Anyone may update their own profile row, so the number is guarded here:
-- changing which number someone uses is an owner/admin decision.
create or replace function trg_profiles_guard_number()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.twilio_number is distinct from old.twilio_number
     and auth.uid() is not null and not public.is_team_admin() then
    raise exception 'Only an owner or admin can change team phone numbers';
  end if;
  return new;
end;
$$;

create trigger trg_profiles_guard_number
  before update of twilio_number on profiles
  for each row execute function trg_profiles_guard_number();

create or replace function set_team_number(p_user uuid, p_number text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e164 text := nullif(normalize_phone_e164(p_number), '');
begin
  if not public.is_team_admin() then raise exception 'Only an owner or admin can assign numbers'; end if;
  if nullif(btrim(coalesce(p_number, '')), '') is not null and v_e164 is null then
    raise exception 'Not a valid phone number (include the + country code): %', p_number;
  end if;
  update profiles set twilio_number = v_e164 where id = p_user;
  return v_e164;
end;
$$;

-- Clock in/out (own row only). The browser calls clock_heartbeat() every
-- minute while clocked in; a closed tab stops it, so the clock lapses.
create or replace function set_on_clock(p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_active_member() then raise exception 'inactive user'; end if;
  update profiles
     set on_clock = p_on,
         clocked_in_at = case when p_on then now() else clocked_in_at end,
         on_clock_seen_at = case when p_on then now() else on_clock_seen_at end
   where id = auth.uid();
end;
$$;

create or replace function clock_heartbeat()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_on boolean;
begin
  update profiles set on_clock_seen_at = now()
   where id = auth.uid() and on_clock and is_active
  returning on_clock into v_on;
  return coalesce(v_on, false);
end;
$$;

-- Where a call to one of our numbers should ring (twilio-voice).
-- ring_browser = the number belongs to an active teammate who is clocked in
-- and whose browser checked in within 3 minutes.
create or replace function call_route(p_to text)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select jsonb_build_object(
              'user_id', p.id,
              'role', p.role,
              'ring_browser', p.is_active and p.on_clock
                              and p.on_clock_seen_at > now() - interval '3 minutes')
       from profiles p
      where p.twilio_number = normalize_phone_e164(p_to)),
    jsonb_build_object('user_id', null, 'role', null, 'ring_browser', false));
$$;

-- ============================================================
-- 3. Texting tables
-- ============================================================
create table sms_templates (
    id uuid primary key default uuid_generate_v4(),
    name text not null unique,
    body text not null check (length(btrim(body)) > 0),
    sort_order integer not null default 0,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

comment on table sms_templates is
  'Saved texts. Merge fields like {first_name} {company} {service} {my_name} are filled in by the app before queue_sms().';

create table sms_messages (
    id uuid primary key default uuid_generate_v4(),
    direction text not null check (direction in ('outbound', 'inbound')),
    deal_id uuid references deals(id) on delete set null,
    contact_id uuid references contacts(id) on delete set null,
    phone_id uuid references contact_phones(id) on delete set null,
    user_id uuid references auth.users(id),   -- sender (outbound) / number owner (inbound)
    from_number text not null,
    to_number text not null,
    body text not null,
    status text not null
        check (status in ('queued', 'sending', 'sent', 'delivered', 'undelivered',
                          'failed', 'canceled', 'received')),
    source text not null default 'manual' check (source in ('manual', 'sequence', 'automation')),
    template_id uuid references sms_templates(id) on delete set null,
    scheduled_for timestamptz not null default now(),
    twilio_sid text unique,
    segments integer,
    error_code integer,
    error_message text,
    activity_id uuid references activities(id) on delete set null,
    read_at timestamptz,                       -- inbound: when someone opened the thread
    created_at timestamptz not null default now(),
    sent_at timestamptz,
    delivered_at timestamptz,
    updated_at timestamptz not null default now()
);

comment on table sms_messages is
  'Every text sent or received through Twilio. status: queued → sending → sent → delivered | undelivered | failed; inbound = received. source: manual (typed in the CRM), sequence, automation.';

create index idx_sms_deal on sms_messages(deal_id, created_at);
create index idx_sms_to on sms_messages(to_number, created_at);
create index idx_sms_due on sms_messages(scheduled_for) where status = 'queued';
create index idx_sms_unread on sms_messages(deal_id) where direction = 'inbound' and read_at is null;

create trigger trg_sms_templates_updated_at before update on sms_templates
  for each row execute function set_updated_at();
create trigger trg_sms_messages_updated_at before update on sms_messages
  for each row execute function set_updated_at();

-- RLS. Templates: the team reads and edits them. Messages: read-only for the
-- team; written through the functions below.
alter table sms_templates enable row level security;
create policy "auth read sms_templates" on sms_templates
  for select using (auth.role() = 'authenticated');
create policy "auth insert sms_templates" on sms_templates
  for insert with check (auth.role() = 'authenticated');
create policy "auth update sms_templates" on sms_templates
  for update using (auth.role() = 'authenticated');
create policy "auth delete sms_templates" on sms_templates
  for delete using (auth.role() = 'authenticated');
create policy "active team only" on public.sms_templates as restrictive for all to authenticated
  using ((select public.is_active_member()))
  with check ((select public.is_active_member()));

alter table sms_messages enable row level security;
create policy "auth read sms_messages" on sms_messages
  for select using (auth.role() = 'authenticated');
create policy "active team only" on public.sms_messages as restrictive for all to authenticated
  using ((select public.is_active_member()))
  with check ((select public.is_active_member()));

-- ============================================================
-- 4. Sending texts
-- ============================================================
-- Queue a text from the caller's own number. The app shows the quiet-hours
-- warning; this enforces the hard rules (active user, a number assigned,
-- an allowed country, not DNC anywhere, sane length).
create or replace function queue_sms(
  p_deal uuid, p_phone uuid, p_body text,
  p_template uuid default null, p_scheduled_for timestamptz default null,
  p_source text default 'manual')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from text;
  v_phone contact_phones%rowtype;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  if not public.is_active_member() then raise exception 'inactive user'; end if;
  select twilio_number into v_from from profiles where id = auth.uid();
  if v_from is null then
    raise exception 'No texting number is assigned to you. Ask the owner to set one in Settings → Team.';
  end if;
  if v_body = '' then raise exception 'The text is empty'; end if;
  if length(v_body) > 1600 then raise exception 'Texts are limited to 1,600 characters'; end if;
  if coalesce(p_source, 'manual') not in ('manual', 'sequence', 'automation') then
    raise exception 'Unknown source %', p_source;
  end if;
  -- a brake on a stolen sign-in: nobody types 120 texts an hour by hand
  if (select count(*) from sms_messages
       where user_id = auth.uid() and direction = 'outbound'
         and created_at > now() - interval '1 hour') >= 120 then
    raise exception 'Hourly texting limit reached (120 an hour). Try again later.';
  end if;

  select * into v_phone from contact_phones where id = p_phone and deleted_at is null;
  if not found then raise exception 'Phone not found'; end if;
  if not phone_number_allowed(v_phone.phone_e164) then
    raise exception 'This number is outside the countries you text (phone_number_allowed)';
  end if;
  if exists (select 1 from contact_phones
              where phone_e164 = v_phone.phone_e164 and status = 'dnc' and deleted_at is null) then
    raise exception 'This number is marked Do Not Call / opted out';
  end if;

  insert into sms_messages (direction, deal_id, contact_id, phone_id, user_id, from_number,
                            to_number, body, status, source, template_id, scheduled_for)
  values ('outbound', p_deal, v_phone.contact_id, v_phone.id, auth.uid(), v_from,
          v_phone.phone_e164, v_body, 'queued', coalesce(p_source, 'manual'), p_template,
          coalesce(p_scheduled_for, now()))
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', 'queued');
end;
$$;

-- twilio-sms: claim one message (p_id) or the due batch. A claimed row is
-- 'sending' so two workers never send it twice. Rows stuck in 'sending' for
-- 10 minutes (a worker died mid-send) are picked up again.
create or replace function claim_sms(p_id uuid default null, p_limit integer default 20)
returns setof sms_messages
language plpgsql
as $$
begin
  return query
  update sms_messages m set status = 'sending'
   where m.id in (
     select s.id from sms_messages s
      where s.direction = 'outbound'
        and (p_id is null or s.id = p_id)
        and s.twilio_sid is null
        and ((s.status = 'queued' and s.scheduled_for <= now())
             or (s.status = 'sending' and s.updated_at < now() - interval '10 minutes'))
      order by s.scheduled_for
      limit greatest(p_limit, 1)
      for update skip locked)
  returning m.*;
end;
$$;

-- Twilio accepted it: record the SID and write the timeline entry.
create or replace function mark_sms_sent(p_id uuid, p_sid text, p_segments integer default null)
returns uuid
language plpgsql
as $$
declare
  v sms_messages%rowtype;
  v_act uuid;
begin
  update sms_messages
     set twilio_sid = p_sid, segments = p_segments, sent_at = now(),
         status = case when status in ('delivered', 'undelivered', 'failed') then status else 'sent' end
   where id = p_id
  returning * into v;
  if not found then return null; end if;
  if v.deal_id is not null and v.activity_id is null then
    insert into activities (deal_id, contact_id, user_id, activity_type, channel, direction,
                            phone_id, summary, activity_date, external_ref)
    values (v.deal_id, v.contact_id, v.user_id, 'text', 'sms', 'outbound', v.phone_id,
            left(v.body, 500), now(), 'twilio:' || p_sid)
    on conflict (external_ref) where external_ref is not null do nothing
    returning id into v_act;
    if v_act is not null then update sms_messages set activity_id = v_act where id = p_id; end if;
  end if;
  return v_act;
end;
$$;

create or replace function mark_sms_failed(p_id uuid, p_code integer, p_message text)
returns void
language sql
as $$
  update sms_messages
     set status = 'failed', error_code = p_code, error_message = left(p_message, 500)
   where id = p_id and status in ('queued', 'sending');
$$;

-- Twilio status callback (MessageStatus). Only moves forward: a late 'sent'
-- never overwrites 'delivered'.
create or replace function sms_status_update(p_sid text, p_status text,
                                             p_code integer default null, p_message text default null)
returns void
language plpgsql
as $$
declare
  v_new text := case p_status
                  when 'delivered' then 'delivered' when 'read' then 'delivered'
                  when 'undelivered' then 'undelivered' when 'failed' then 'failed'
                  when 'sent' then 'sent' else null end;
begin
  if v_new is null then return; end if;
  update sms_messages
     set status = v_new,
         delivered_at = case when v_new = 'delivered' then coalesce(delivered_at, now()) else delivered_at end,
         error_code = coalesce(p_code, error_code),
         error_message = coalesce(left(p_message, 500), error_message)
   where twilio_sid = p_sid
     and direction = 'outbound'
     and (case status when 'sending' then 1 when 'sent' then 2 when 'queued' then 0 else 3 end)
         < (case v_new when 'sent' then 2 else 3 end);
end;
$$;

-- ============================================================
-- 5. Receiving texts
-- ============================================================
-- The contact (and their newest open deal) behind a phone number. Same rule as
-- inbound calls in start_call() above.
create or replace function match_inbound_phone(p_e164 text)
returns table (phone_id uuid, contact_id uuid, deal_id uuid)
language sql
stable
set search_path = public
as $$
  with ph as (
    select cp.id, cp.contact_id
      from contact_phones cp join contacts s on s.id = cp.contact_id
     where cp.phone_e164 = p_e164 and cp.deleted_at is null and s.deleted_at is null
     order by cp.is_primary desc, cp.created_at
     limit 1)
  select ph.id, ph.contact_id,
         (select d.id from deals d left join pipeline_stages ps on ps.id = d.stage_id
           where d.primary_contact_id = ph.contact_id and d.deleted_at is null
           order by coalesce(ps.is_won or ps.is_lost, false), d.last_activity_at desc nulls last, d.created_at desc
           limit 1)
    from ph;
$$;

create or replace function receive_sms(p_sid text, p_from text, p_to text, p_body text,
                                       p_segments integer default null)
returns jsonb
language plpgsql
as $$
declare
  v_existing uuid;
  v_from text := normalize_phone_e164(p_from);
  v_to text := normalize_phone_e164(p_to);
  v_owner uuid;
  v_phone uuid; v_contact uuid; v_deal uuid;
  v_id uuid; v_act uuid;
  v_kw text := upper(btrim(coalesce(p_body, '')));
  v_stop boolean;
  v_name text;
begin
  select id into v_existing from sms_messages where twilio_sid = p_sid;
  if found then return jsonb_build_object('id', v_existing, 'duplicate', true); end if;

  select id into v_owner from profiles where twilio_number = v_to;
  select m.phone_id, m.contact_id, m.deal_id into v_phone, v_contact, v_deal
    from match_inbound_phone(v_from) m;
  v_stop := v_kw in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT', 'REVOKE');

  insert into sms_messages (direction, deal_id, contact_id, phone_id, user_id, from_number, to_number,
                            body, status, twilio_sid, segments)
  values ('inbound', v_deal, v_contact, v_phone, v_owner, coalesce(v_from, p_from), coalesce(v_to, p_to),
          coalesce(p_body, ''), 'received', p_sid, p_segments)
  returning id into v_id;

  if v_deal is not null then
    insert into activities (deal_id, contact_id, user_id, activity_type, channel, direction,
                            phone_id, summary, activity_date, external_ref)
    values (v_deal, v_contact, v_owner, 'text', 'sms', 'inbound', v_phone,
            left(coalesce(p_body, ''), 500), now(), 'twilio:' || p_sid)
    on conflict (external_ref) where external_ref is not null do nothing
    returning id into v_act;
    if v_act is not null then update sms_messages set activity_id = v_act where id = v_id; end if;
  end if;

  -- Any reply stops automated texts still waiting for this number.
  update sms_messages set status = 'canceled', error_message = 'Contact replied'
   where to_number = v_from and direction = 'outbound' and status = 'queued' and source <> 'manual';
  update scheduled_jobs set status = 'cancelled', last_error = 'Contact replied by text'
   where kind = 'send_sms' and status = 'pending' and v_deal is not null and deal_id = v_deal;

  if v_stop then
    update contact_phones set status = 'dnc'
     where phone_e164 = v_from and deleted_at is null and status <> 'dnc';
    update sms_messages set status = 'canceled', error_message = 'Opted out (STOP)'
     where to_number = v_from and direction = 'outbound' and status = 'queued';
  end if;

  select full_name into v_name from contacts where id = v_contact;
  insert into notifications (user_id, title, body, deal_id)
  values (v_owner,
          case when v_stop then 'Opted out: ' else 'Text from ' end || coalesce(v_name, v_from, p_from),
          left(coalesce(p_body, ''), 200), v_deal);

  return jsonb_build_object('id', v_id, 'deal_id', v_deal, 'opted_out', v_stop);
end;
$$;

-- Opening a contact's thread marks their inbound texts read.
create or replace function mark_sms_read(p_deal uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  if not public.is_active_member() then raise exception 'inactive user'; end if;
  update sms_messages set read_at = now()
   where deal_id = p_deal and direction = 'inbound' and read_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ============================================================
-- 6. Grants (team numbers, texting)
-- ============================================================
revoke all on function set_team_number(uuid, text), set_on_clock(boolean), clock_heartbeat(),
  queue_sms(uuid, uuid, text, uuid, timestamptz, text), mark_sms_read(uuid),
  trg_profiles_guard_number()
  from public, anon;
grant execute on function set_team_number(uuid, text), set_on_clock(boolean), clock_heartbeat(),
  queue_sms(uuid, uuid, text, uuid, timestamptz, text), mark_sms_read(uuid)
  to authenticated, service_role;

revoke all on function call_route(text), match_inbound_phone(text), claim_sms(uuid, integer),
  mark_sms_sent(uuid, text, integer), mark_sms_failed(uuid, integer, text),
  sms_status_update(text, text, integer, text), receive_sms(text, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function call_route(text), match_inbound_phone(text), claim_sms(uuid, integer),
  mark_sms_sent(uuid, text, integer), mark_sms_failed(uuid, integer, text),
  sms_status_update(text, text, integer, text), receive_sms(text, text, text, text, integer)
  to service_role;

-- ============================================================
-- 7. Live inbox: calls and texts on Realtime
-- ============================================================
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return; -- local test database: no Realtime
  end if;
  foreach t in array array['notifications', 'sms_messages', 'calls'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ============================================================
-- 8. Missed inbound calls → notification
-- ============================================================
create or replace function trg_calls_missed_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_name text;
begin
  if new.direction <> 'inbound' or new.status = 'completed'
     or old.ended_at is not null or new.ended_at is null then
    return new;
  end if;
  select id into v_owner from profiles where twilio_number = new.to_number;
  select full_name into v_name from contacts where id = new.contact_id;
  insert into notifications (user_id, title, body, deal_id)
  values (v_owner,
          'Missed call from ' || coalesce(v_name, new.from_number, 'unknown number'),
          case when v_name is not null then new.from_number end,
          new.deal_id);
  return new;
end;
$$;

revoke all on function trg_calls_missed_notify() from public, anon;

drop trigger if exists trg_calls_missed_notify on calls;
create trigger trg_calls_missed_notify
  after update of ended_at on calls
  for each row execute function trg_calls_missed_notify();

commit;
