-- 0020 phone add-on guards against toll fraud and a stolen sign-in: Caribbean
-- and premium +1 numbers are refused, and nobody sends more than 120 texts an
-- hour. Runs after 0020_phone_texting.test.sql (its people and numbers).
do $$
begin
  if not phone_number_allowed('+12025550142') or not phone_number_allowed('+14165550100')
     or not phone_number_allowed('+17875550100') then
    raise exception 'FAIL a US / Canada / Puerto Rico number was refused';
  end if;
  if phone_number_allowed('+18765550100') or phone_number_allowed('+18095550100')
     or phone_number_allowed('+19005550100') or phone_number_allowed('+17005550100')
     or phone_number_allowed('+442071234567')
     or phone_number_allowed(null) then
    raise exception 'FAIL a Caribbean, premium, foreign or empty number was allowed';
  end if;
  raise notice 'PASS phone_number_allowed';
end $$;

-- the VA again, with a Jamaican number and a fresh US one on file (the
-- texting test's number replied STOP)
update profiles set is_active = true where id = '22222222-2222-2222-2222-222222222222';
do $$
declare v_jm uuid; v_us uuid;
begin
  insert into contact_phones (contact_id, phone_e164, raw)
  values ((select v from t_ids where k = 'contact'), '+18765550100', '876-555-0100') returning id into v_jm;
  insert into contact_phones (contact_id, phone_e164, raw)
  values ((select v from t_ids where k = 'contact'), '+18035550148', '803-555-0148') returning id into v_us;
  insert into t_ids values ('jamaica', v_jm), ('us', v_us);
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
do $$
begin
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'jamaica'), 'hi');
    raise exception 'FAIL texted a Caribbean number';
  exception when raise_exception then
    if sqlerrm not like '%outside the countries%' then raise; end if;
  end;
end $$;
reset role;

insert into sms_messages (direction, user_id, from_number, to_number, body, status)
select 'outbound', '22222222-2222-2222-2222-222222222222', '+12025550142', '+18035550147', 'x', 'sent'
from generate_series(1, 120);

set role authenticated;
do $$
begin
  begin
    perform queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'us'), 'one more');
    raise exception 'FAIL text 121 in an hour went through';
  exception when raise_exception then
    if sqlerrm not like 'Hourly texting limit%' then raise; end if;
  end;
end $$;
reset role;

-- an hour later the limit has passed
update sms_messages set created_at = now() - interval '61 minutes'
where user_id = '22222222-2222-2222-2222-222222222222' and body = 'x';
set role authenticated;
select queue_sms((select v from t_ids where k = 'deal'), (select v from t_ids where k = 'us'), 'back again') is not null as queued;
reset role;

select 'PASS 0020 phone add-on: country guard and hourly texting limit' as result;
