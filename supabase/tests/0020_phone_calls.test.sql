-- Behavior test for 0020 (phone add-on): Twilio calls → activities, DNC guard, Follow Up linking.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant all on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
insert into team_invites (email, full_name, role) values ('va@test', 'Vera', 'va');
insert into auth.users (id, email) values ('22222222-2222-2222-2222-222222222222', 'va@test');

-- Edge Function side (service role ≈ superuser here)
do $$
declare v_contact uuid; v_deal uuid; v_phone uuid; v_dnc uuid; r jsonb; v_act uuid;
begin
  insert into contacts (full_name) values ('Call Contact') returning id into v_contact;
  insert into deals (primary_contact_id) values (v_contact) returning id into v_deal;
  insert into contact_phones (contact_id, phone_e164, raw, is_primary)
  values (v_contact, '+18035550147', '(803) 555-0147', true) returning id into v_phone;
  insert into contact_phones (contact_id, phone_e164, raw, status)
  values (v_contact, '+18035550111', '803-555-0111', 'dnc') returning id into v_dnc;

  -- guards: DNC (by number, even without phone_id), non-US, junk
  r := start_call('CA-dnc', 'outbound', 'client:x', '803 555 0111', '11111111-1111-1111-1111-111111111111', v_deal);
  if r->>'blocked' is null then raise exception 'DNC number not blocked: %', r; end if;
  r := start_call('CA-intl', 'outbound', 'client:x', '+442071234567', null, v_deal);
  if r->>'blocked' is null then raise exception 'international not blocked: %', r; end if;
  r := start_call('CA-junk', 'outbound', 'client:x', 'abc', null, v_deal);
  if r->>'blocked' is null then raise exception 'junk not blocked'; end if;
  if exists (select 1 from calls) then raise exception 'blocked call was recorded'; end if;

  -- deal page call: answered, 2:05 → activity written by finish_call, once
  r := start_call('CA-deal', 'outbound', 'client:x', '(803) 555-0147',
                  '11111111-1111-1111-1111-111111111111', v_deal, v_phone, 'deal');
  if r->>'to' <> '+18035550147' then raise exception 'not normalized: %', r; end if;
  if (start_call('CA-deal', 'outbound', 'client:x', '8035550147', null, v_deal))->>'call_id' <> r->>'call_id'
    then raise exception 'retry made a second row'; end if;
  r := finish_call('CA-deal', 'completed', 125);
  v_act := (r->>'activity_id')::uuid;
  if v_act is null then raise exception 'deal call not logged: %', r; end if;
  if (select summary from activities where id = v_act) <> 'Call · 2:05'
     or (select duration_seconds from activities where id = v_act) <> 125
     or (select user_id from activities where id = v_act) <> '11111111-1111-1111-1111-111111111111'
     or (select phone_id from activities where id = v_act) <> v_phone
    then raise exception 'deal call activity wrong'; end if;
  if (select last_activity_channel from deals where id = v_deal) <> 'call' then raise exception 'last activity not updated'; end if;
  if (finish_call('CA-deal', 'completed', 125))->>'updated' <> 'false' then raise exception 'finish ran twice'; end if;
  if (select count(*) from activities where channel = 'call') <> 1 then raise exception 'duplicate activity'; end if;

  -- no answer: logged, zero talk time; unknown status → failed
  perform start_call('CA-na', 'outbound', 'client:x', '8035550147', null, v_deal, v_phone, 'deal');
  perform finish_call('CA-na', 'no-answer', 0);
  if not exists (select 1 from activities where summary = 'Call · no answer' and duration_seconds = 0)
    then raise exception 'no-answer not logged'; end if;
  perform start_call('CA-odd', 'outbound', 'client:x', '8035550147', null, v_deal, null, 'deal');
  perform finish_call('CA-odd', 'weird', 30);
  if (select status from calls where call_sid = 'CA-odd') <> 'failed' then raise exception 'odd status kept'; end if;

  -- inbound from a known contact → matched to the deal; missed calls log too
  r := start_call('CA-in', 'inbound', '+18035550147', '+13015550100');
  if (r->>'deal_id')::uuid is distinct from v_deal then raise exception 'inbound not matched: %', r; end if;
  perform finish_call('CA-in', 'completed', 61);
  if not exists (select 1 from activities where summary = 'Inbound call · 1:01' and direction = 'inbound')
    then raise exception 'inbound not logged'; end if;
  perform start_call('CA-miss', 'inbound', '+18035550147', '+13015550100');
  perform finish_call('CA-miss', 'no-answer', 0);
  if not exists (select 1 from activities where summary = 'Missed call') then raise exception 'missed call not logged'; end if;

  -- inbound from a stranger: call kept, no activity
  r := start_call('CA-stranger', 'inbound', '+12025550199', '+13015550100');
  if r->>'deal_id' is not null then raise exception 'stranger matched'; end if;
  perform finish_call('CA-stranger', 'completed', 10);
  if (select activity_id from calls where call_sid = 'CA-stranger') is not null then raise exception 'stranger logged'; end if;

  -- Follow Up session call by the VA: ended before the disposition, no activity yet
  perform start_call('CA-s1', 'outbound', 'client:x', '8035550147',
                     '22222222-2222-2222-2222-222222222222', v_deal, v_phone, 'session');
  perform finish_call('CA-s1', 'completed', 40);
  if (select activity_id from calls where call_sid = 'CA-s1') is not null then raise exception 'session call self-logged'; end if;
  -- a second dial on the same card, still ringing when the disposition lands
  perform start_call('CA-s2', 'outbound', 'client:x', '8035550147',
                     '22222222-2222-2222-2222-222222222222', v_deal, v_phone, 'session');
end $$;

-- the VA logs the disposition and links, as authenticated (RLS on)
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;

do $$
declare v_deal uuid; v_disp uuid; r jsonb; v_act uuid; v_act2 uuid; v_n integer;
begin
  select deal_id into v_deal from calls where call_sid = 'CA-s1';
  select id into v_disp from dispositions where label = 'No Answer';
  if (select count(*) from calls) < 5 then raise exception 'team cannot read calls'; end if;

  -- the Edge Function's RPCs are not for the browser
  begin
    perform start_call('CA-x', 'outbound', 'client:x', '8035550147');
    raise exception 'authenticated could call start_call';
  exception when insufficient_privilege then null;
  end;
  begin
    perform finish_call('CA-s1', 'completed', 9999);
    raise exception 'authenticated could call finish_call';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into calls (call_sid, direction, context) values ('CA-fake', 'outbound', 'deal');
    raise exception 'authenticated could insert calls';
  exception when insufficient_privilege then null;
  end;

  r := log_disposition(v_deal, v_disp, null, null, null, 'session call');
  v_act := (r->>'activity_id')::uuid;
  v_n := link_call_activity(v_deal, v_act);
  if v_n <> 2 then raise exception 'linked % calls, expected 2', v_n; end if;
  if (select duration_seconds from activities where id = v_act) <> 40 then raise exception 'talk time not copied'; end if;

  -- linking again finds nothing new; a wrong deal is refused
  if link_call_activity(v_deal, v_act) <> 0 then raise exception 'relinked'; end if;
  begin
    perform link_call_activity(gen_random_uuid(), v_act);
    raise exception 'linked to a foreign deal';
  exception when raise_exception then
    if sqlerrm like 'linked to%' then raise; end if;
  end;

  -- Back + a different disposition: old activity deleted, calls relink
  delete from activities where id = v_act;
  if exists (select 1 from calls where activity_id = v_act) then raise exception 'activity delete left links'; end if;
  r := log_disposition(v_deal, v_disp, null, null, null, 'redo');
  v_act2 := (r->>'activity_id')::uuid;
  if link_call_activity(v_deal, v_act2) <> 2 then raise exception 'relink after undo failed'; end if;
end $$;

-- the still-ringing call ends after the disposition: talk time is added
reset role;
select finish_call('CA-s2', 'completed', 20);
do $$
begin
  if (select a.duration_seconds from activities a join calls c on c.activity_id = a.id
       where c.call_sid = 'CA-s2') <> 60 then raise exception 'late hang-up not added'; end if;
  if (select count(*) from activities where channel = 'call' and summary like 'Call ·%' and external_ref like 'twilio:CA-s%') > 0
    then raise exception 'session call wrote its own activity'; end if;
end $$;

-- a deactivated user can't link
update profiles set is_active = false where id = '22222222-2222-2222-2222-222222222222';
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$
begin
  begin
    perform link_call_activity(gen_random_uuid(), gen_random_uuid());
    raise exception 'inactive user linked';
  exception when raise_exception then
    if sqlerrm <> 'inactive user' then raise; end if;
  end;
  if exists (select 1 from calls) then raise exception 'inactive user can read calls'; end if;
end $$;
reset role;

select 'PASS 0020 phone add-on: calls' as result;
