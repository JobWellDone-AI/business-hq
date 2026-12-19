-- Behavior test for 0020 (phone add-on): team numbers, clock in/out routing, texting pipeline.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant all on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

-- owner (first sign-up) + an invited VA
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
insert into team_invites (email, full_name, role) values ('va@test', 'Vera', 'va');
insert into auth.users (id, email) values ('22222222-2222-2222-2222-222222222222', 'va@test');

create temp table t_ids (k text primary key, v uuid);
grant all on t_ids to authenticated;
do $$
declare v_contact uuid; v_deal uuid; v_phone uuid; v_dnc uuid;
begin
  insert into contacts (full_name) values ('Text Contact') returning id into v_contact;
  insert into deals (primary_contact_id) values (v_contact) returning id into v_deal;
  insert into contact_phones (contact_id, phone_e164, raw, is_primary)
  values (v_contact, '+18035550147', '(803) 555-0147', true) returning id into v_phone;
  insert into contact_phones (contact_id, phone_e164, raw, status)
  values (v_contact, '+18035550111', '803-555-0111', 'dnc') returning id into v_dnc;
  insert into t_ids values ('contact', v_contact), ('deal', v_deal), ('phone', v_phone), ('dnc', v_dnc);
end $$;

-- ---------- as the VA: can't give herself a number ----------
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    update profiles set twilio_number = '+12025550142' where id = '22222222-2222-2222-2222-222222222222';
    raise exception 'VA changed her number';
  exception when raise_exception then
    if sqlerrm not like 'Only an owner%' then raise; end if;
  end;
  begin
    perform set_team_number('22222222-2222-2222-2222-222222222222', '2025550142');
    raise exception 'VA used set_team_number';
  exception when raise_exception then
    if sqlerrm not like 'Only an owner%' then raise; end if;
  end;
  -- no number yet → can't text
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'phone'), 'hi');
    raise exception 'texted without a number';
  exception when raise_exception then
    if sqlerrm not like 'No texting number%' then raise; end if;
  end;
  -- the service-side functions are not for the browser
  begin
    perform receive_sms('SMx', '+18035550147', '+12025550142', 'hi');
    raise exception 'authenticated could call receive_sms';
  exception when insufficient_privilege then null;
  end;
  begin
    perform call_route('+12025550142');
    raise exception 'authenticated could call call_route';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into sms_messages (direction, from_number, to_number, body, status)
    values ('outbound', '+1', '+1', 'x', 'queued');
    raise exception 'authenticated inserted sms_messages';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------- as the owner: assign numbers ----------
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
do $$
begin
  if set_team_number('11111111-1111-1111-1111-111111111111', '(202) 555-0143') <> '+12025550143'
    then raise exception 'owner number not normalized'; end if;
  perform set_team_number('22222222-2222-2222-2222-222222222222', '202-555-0142');
  begin
    perform set_team_number('22222222-2222-2222-2222-222222222222', 'abc');
    raise exception 'junk number accepted';
  exception when raise_exception then
    if sqlerrm not like 'Not a valid%' then raise; end if;
  end;
  begin
    perform set_team_number('11111111-1111-1111-1111-111111111111', '202-555-0142');
    raise exception 'same number given to two people';
  exception when unique_violation then null;
  end;
end $$;

-- ---------- clock in/out → call routing ----------
reset role;
do $$
begin
  if (call_route('+12025550142')->>'ring_browser')::boolean then raise exception 'rings before clock-in'; end if;
  if call_route('+12025550142')->>'user_id' <> '22222222-2222-2222-2222-222222222222' then raise exception 'wrong owner'; end if;
  if call_route('+19999999999')->>'user_id' is not null then raise exception 'unknown number has an owner'; end if;
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select set_on_clock(true);
select clock_heartbeat();
reset role;
do $$
begin
  if not (call_route('2025550142')->>'ring_browser')::boolean then raise exception 'clocked-in VA not rung'; end if;
  -- browser closed: no heartbeat for 5 minutes
  update profiles set on_clock_seen_at = now() - interval '5 minutes' where id = '22222222-2222-2222-2222-222222222222';
  if (call_route('+12025550142')->>'ring_browser')::boolean then raise exception 'stale clock still rings'; end if;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select clock_heartbeat();
select set_on_clock(false);
reset role;
do $$
begin
  if (call_route('+12025550142')->>'ring_browser')::boolean then raise exception 'clocked-out VA still rung'; end if;
end $$;

-- ---------- VA texts a contact ----------
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$
declare r jsonb;
begin
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'dnc'), 'hi');
    raise exception 'texted a DNC number';
  exception when raise_exception then
    if sqlerrm not like '%Do Not Call%' then raise; end if;
  end;
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'phone'), '   ');
    raise exception 'empty text queued';
  exception when raise_exception then
    if sqlerrm not like '%empty%' then raise; end if;
  end;
  r := queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'phone'),
                 ' Hi, are you still open to a proposal on the patio job? ');
  insert into t_ids values ('msg', (r->>'id')::uuid);
  if (select from_number from sms_messages where id = (r->>'id')::uuid) <> '+12025550142'
    then raise exception 'not sent from her number'; end if;
  if (select body from sms_messages where id = (r->>'id')::uuid) not like 'Hi,%' then raise exception 'body not trimmed'; end if;
end $$;
reset role;

-- ---------- the worker sends it ----------
do $$
declare v_msg uuid := (select v from t_ids where k = 'msg'); v_act uuid; n integer;
begin
  select count(*) into n from claim_sms(v_msg);
  if n <> 1 then raise exception 'claim returned %', n; end if;
  if (select status from sms_messages where id = v_msg) <> 'sending' then raise exception 'not sending'; end if;
  select count(*) into n from claim_sms(v_msg);
  if n <> 0 then raise exception 'claimed twice'; end if;

  v_act := mark_sms_sent(v_msg, 'SM-out-1', 1);
  if v_act is null then raise exception 'no activity'; end if;
  if (select channel || '/' || direction || '/' || activity_type from activities where id = v_act) <> 'sms/outbound/text'
    then raise exception 'activity wrong'; end if;
  if (select user_id from activities where id = v_act) <> '22222222-2222-2222-2222-222222222222'
    then raise exception 'activity user wrong'; end if;
  if (select last_activity_channel from deals where id = (select v from t_ids where k = 'deal')) <> 'sms'
    then raise exception 'deal last activity not updated'; end if;

  perform sms_status_update('SM-out-1', 'delivered');
  perform sms_status_update('SM-out-1', 'sent');   -- late callback must not regress
  if (select status from sms_messages where id = v_msg) <> 'delivered' then raise exception 'status regressed'; end if;
  if (select delivered_at from sms_messages where id = v_msg) is null then raise exception 'no delivered_at'; end if;
end $$;

-- a failed send
do $$
declare v_id uuid;
begin
  insert into sms_messages (direction, deal_id, phone_id, user_id, from_number, to_number, body, status)
  values ('outbound', (select v from t_ids where k = 'deal'), (select v from t_ids where k = 'phone'),
          '22222222-2222-2222-2222-222222222222', '+12025550142', '+18035550147', 'x', 'queued')
  returning id into v_id;
  perform claim_sms(v_id);
  perform mark_sms_failed(v_id, 21610, 'Attempt to send to unsubscribed recipient');
  if (select status || ':' || error_code from sms_messages where id = v_id) <> 'failed:21610'
    then raise exception 'failure not recorded'; end if;
  -- a stuck 'sending' row is reclaimed after 10 minutes
  insert into sms_messages (direction, user_id, from_number, to_number, body, status)
  values ('outbound', '22222222-2222-2222-2222-222222222222', '+12025550142', '+18035550147', 'stuck', 'queued')
  returning id into v_id;
  perform claim_sms(v_id);
  alter table sms_messages disable trigger trg_sms_messages_updated_at;
  update sms_messages set updated_at = now() - interval '11 minutes' where id = v_id;
  alter table sms_messages enable trigger trg_sms_messages_updated_at;
  if (select count(*) from claim_sms(v_id)) <> 1 then raise exception 'stuck row not reclaimed'; end if;
  perform mark_sms_failed(v_id, 0, 'test');
end $$;

-- ---------- the contact replies ----------
do $$
declare r jsonb; v_seq uuid; v_man uuid; n integer;
begin
  -- an automated text and a manual one waiting for this number
  insert into sms_messages (direction, deal_id, user_id, from_number, to_number, body, status, source, scheduled_for)
  values ('outbound', (select v from t_ids where k = 'deal'), '22222222-2222-2222-2222-222222222222',
          '+12025550142', '+18035550147', 'Day 3 follow-up', 'queued', 'sequence', now() + interval '2 days')
  returning id into v_seq;
  insert into sms_messages (direction, deal_id, user_id, from_number, to_number, body, status, scheduled_for)
  values ('outbound', (select v from t_ids where k = 'deal'), '22222222-2222-2222-2222-222222222222',
          '+12025550142', '+18035550147', 'Manual later', 'queued', now() + interval '1 hour')
  returning id into v_man;

  r := receive_sms('SM-in-1', '+18035550147', '+12025550142', 'Yes, still interested. Call me after 5.', 1);
  if (r->>'deal_id')::uuid is distinct from (select v from t_ids where k = 'deal') then raise exception 'reply not matched: %', r; end if;
  if (r->>'opted_out')::boolean then raise exception 'reply treated as STOP'; end if;
  if (receive_sms('SM-in-1', '+18035550147', '+12025550142', 'dup'))->>'duplicate' <> 'true' then raise exception 'duplicate stored'; end if;
  select count(*) into n from sms_messages where twilio_sid = 'SM-in-1';
  if n <> 1 then raise exception 'duplicate inbound row'; end if;

  if not exists (select 1 from activities where external_ref = 'twilio:SM-in-1' and channel = 'sms' and direction = 'inbound'
                 and user_id = '22222222-2222-2222-2222-222222222222')
    then raise exception 'inbound activity missing'; end if;
  if not exists (select 1 from notifications where user_id = '22222222-2222-2222-2222-222222222222'
                 and title = 'Text from Text Contact')
    then raise exception 'number owner not notified'; end if;
  if (select status from sms_messages where id = v_seq) <> 'canceled' then raise exception 'sequence text not paused by reply'; end if;
  if (select status from sms_messages where id = v_man) <> 'queued' then raise exception 'manual text was canceled'; end if;

  -- a stranger texting in: kept, no deal, everyone notified
  r := receive_sms('SM-in-2', '+12025550199', '+12025550143', 'Who is this?');
  if r->>'deal_id' is not null then raise exception 'stranger matched'; end if;
  if not exists (select 1 from notifications where user_id = '11111111-1111-1111-1111-111111111111' and title = 'Text from +12025550199')
    then raise exception 'owner of main number not notified'; end if;

  -- STOP: number goes DNC, every queued text to it is canceled
  r := receive_sms('SM-in-3', '+18035550147', '+12025550142', ' stop ');
  if not (r->>'opted_out')::boolean then raise exception 'STOP not detected'; end if;
  if (select status from contact_phones where id = (select v from t_ids where k = 'phone')) <> 'dnc'
    then raise exception 'phone not marked dnc'; end if;
  if (select status from sms_messages where id = v_man) <> 'canceled' then raise exception 'manual text sent after STOP'; end if;
end $$;

-- ---------- the VA opens the thread; STOP blocks new texts ----------
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$
begin
  if (select count(*) from sms_messages where direction = 'inbound' and read_at is null and deal_id = (select v from t_ids where k = 'deal')) <> 2
    then raise exception 'unread count wrong'; end if;
  if mark_sms_read((select v from t_ids where k = 'deal')) <> 2 then raise exception 'mark read count'; end if;
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'phone'), 'one more');
    raise exception 'texted after STOP';
  exception when raise_exception then
    if sqlerrm not like '%opted out%' then raise; end if;
  end;
  if not exists (select 1 from sms_templates where false) then null; end if;
  insert into sms_templates (name, body) values ('Intro', 'Hi {first_name}, this is {my_name} with Sample Co.');
end $$;
reset role;

-- ---------- deactivated: no texts, no clock ----------
update profiles set is_active = false where id = '22222222-2222-2222-2222-222222222222';
set role authenticated;
do $$
begin
  if exists (select 1 from sms_messages) then raise exception 'inactive user reads texts'; end if;
  if exists (select 1 from sms_templates) then raise exception 'inactive user reads templates'; end if;
  begin
    perform set_on_clock(true);
    raise exception 'inactive user clocked in';
  exception when raise_exception then
    if sqlerrm <> 'inactive user' then raise; end if;
  end;
end $$;
reset role;
do $$
begin
  if (call_route('+12025550142')->>'ring_browser')::boolean then raise exception 'inactive user rung'; end if;
end $$;

select 'PASS 0020 phone add-on: texting and team numbers' as result;
