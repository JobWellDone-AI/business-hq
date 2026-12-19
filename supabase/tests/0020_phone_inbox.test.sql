-- Behavior test for 0020 (phone add-on): missed inbound calls notify the number's owner.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant all on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
insert into team_invites (email, full_name, role) values ('va@test', 'Vera', 'va');
insert into auth.users (id, email) values ('22222222-2222-2222-2222-222222222222', 'va@test');

do $$
declare v_contact uuid; v_deal uuid; n notifications%rowtype;
begin
  update profiles set twilio_number = '+12025550142' where id = '22222222-2222-2222-2222-222222222222';
  insert into contacts (full_name) values ('Pat Contact') returning id into v_contact;
  insert into deals (primary_contact_id) values (v_contact) returning id into v_deal;
  insert into contact_phones (contact_id, phone_e164, raw, is_primary)
  values (v_contact, '+18035550147', '(803) 555-0147', true);

  -- answered inbound + any outbound: no notification
  perform start_call('CA-ok', 'inbound', '+18035550147', '+12025550142');
  perform finish_call('CA-ok', 'completed', 30);
  perform start_call('CA-out', 'outbound', 'client:x', '8035550147', null, v_deal, null, 'deal');
  perform finish_call('CA-out', 'no-answer', 0);
  if exists (select 1 from notifications) then raise exception 'notified for an answered/outbound call'; end if;

  -- missed inbound to the VA's number from a known contact → VA, named, linked to the deal
  perform start_call('CA-miss', 'inbound', '+18035550147', '+12025550142');
  perform finish_call('CA-miss', 'no-answer', 0);
  select * into n from notifications;
  if n.user_id is distinct from '22222222-2222-2222-2222-222222222222'
     or n.title <> 'Missed call from Pat Contact' or n.deal_id is distinct from v_deal
     or n.body <> '+18035550147'
    then raise exception 'missed call notification wrong: %', row_to_json(n); end if;

  -- finish_call retried: still one
  perform finish_call('CA-miss', 'no-answer', 0);
  if (select count(*) from notifications) <> 1 then raise exception 'duplicate notification'; end if;

  -- stranger to an unowned number → everyone, number in the title
  perform start_call('CA-str', 'inbound', '+12025550199', '+13015550100');
  perform finish_call('CA-str', 'busy', 0);
  if not exists (select 1 from notifications where user_id is null and title = 'Missed call from +12025550199' and deal_id is null)
    then raise exception 'stranger missed call not notified to everyone'; end if;
end $$;

select 'PASS 0020 phone add-on: missed calls' as result;
