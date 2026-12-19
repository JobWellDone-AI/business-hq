-- 0019 §14 team hardening: invites expire, people edit only their own profile
-- (owners/admins: anyone's), real time zones and roles only; ingest_lead
-- doesn't let a web form take over an existing person's contact details.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

create function pg_temp.blocked(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end $$;

insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'owner@test');

-- ---------- invites ----------
-- the browser can't backdate (or forward-date) an invite: the server stamps it
insert into team_invites (email, full_name, role, created_at) values ('member@test', 'Max', 'va', '2099-01-01');
do $$ begin
  if (select created_at from team_invites where email = 'member@test') > now() + interval '1 minute' then
    raise exception 'FAIL invite kept a client-chosen time';
  end if;
end $$;
insert into auth.users (id, email) values ('33333333-3333-3333-3333-333333333333', 'member@test');

-- changing only an unused invite's time restamps it too
insert into team_invites (email, full_name, role) values ('stamp@test', 'Sy', 'va');
update team_invites set created_at = '2000-01-01' where email = 'stamp@test';
do $$ begin
  if (select created_at from team_invites where email = 'stamp@test') < now() - interval '1 minute' then
    raise exception 'FAIL an invite was backdated';
  end if;
end $$;
delete from team_invites where email = 'stamp@test';

-- an invite left unused for more than 15 minutes admits nobody
insert into team_invites (email, full_name, role) values ('late@test', 'Lee', 'va');
-- (even an admin can't backdate one: any change restamps it; this is the SQL editor
-- simulating the passing of time, with the trigger off)
alter table team_invites disable trigger team_invites_stamp;
update team_invites set created_at = now() - interval '16 minutes' where email = 'late@test';
alter table team_invites enable trigger team_invites_stamp;
do $$ begin
  if not pg_temp.blocked($q$insert into auth.users (id, email) values ('44444444-4444-4444-4444-444444444444', 'late@test')$q$) then
    raise exception 'FAIL expired invite let someone in';
  end if;
end $$;
-- inviting them again (what Settings does) restarts the clock
insert into team_invites (email, full_name, role, used_at) values ('late@test', 'Lee', 'va', null)
  on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, used_at = null;
insert into auth.users (id, email) values ('44444444-4444-4444-4444-444444444444', 'late@test');
do $$ begin
  if (select role from profiles where id = '44444444-4444-4444-4444-444444444444') <> 'va' then
    raise exception 'FAIL re-invite did not work';
  end if;
  raise notice 'PASS invites expire after 15 minutes';
end $$;

-- ---------- profiles ----------
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;
do $$ begin
  update profiles set full_name = 'Maxine', time_zone = 'America/Chicago' where id = auth.uid();
  if not pg_temp.blocked($q$update profiles set full_name = 'Hacked' where id = '44444444-4444-4444-4444-444444444444'$q$) then
    raise exception 'FAIL member renamed a teammate';
  end if;
  if not pg_temp.blocked($q$update profiles set email = 'me@evil.test' where id = '11111111-1111-1111-1111-111111111111'$q$) then
    raise exception 'FAIL member changed the owner''s email';
  end if;
  if not pg_temp.blocked($q$update profiles set time_zone = 'Mars/Olympus' where id = auth.uid()$q$) then
    raise exception 'FAIL made-up time zone accepted';
  end if;
  if not pg_temp.blocked($q$insert into profiles (id, full_name, email, role) values ('55555555-5555-5555-5555-555555555555', 'X', 'x@test', 'owner')$q$) then
    raise exception 'FAIL browser inserted a profile';
  end if;
end $$;
reset role;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
do $$ begin
  update profiles set full_name = 'Lee Ann' where id = '44444444-4444-4444-4444-444444444444';
end $$;
reset role;

do $$ begin
  if (select full_name from profiles where id = '33333333-3333-3333-3333-333333333333') <> 'Maxine'
     or (select full_name from profiles where id = '44444444-4444-4444-4444-444444444444') <> 'Lee Ann'
     or (select email from profiles where id = '11111111-1111-1111-1111-111111111111') <> 'owner@test' then
    raise exception 'FAIL profile edits';
  end if;
  if not pg_temp.blocked($q$update profiles set role = 'boss' where id = '33333333-3333-3333-3333-333333333333'$q$) then
    raise exception 'FAIL unknown role accepted';
  end if;
  if (select column_default from information_schema.columns
      where table_name = 'profiles' and column_name = 'role') not like '''va''%' then
    raise exception 'FAIL role default is not team member';
  end if;
  raise notice 'PASS profiles: own edits only (admins: anyone), real time zones and roles';
end $$;

-- ---------- ingest_lead on someone already in the CRM ----------
do $$
declare r jsonb; r2 jsonb; v_contact uuid;
begin
  insert into field_definitions (entity, key, label, field_type) values ('deal', 'job_size', 'Job size', 'text');
  insert into contacts (full_name, primary_phone, email) values ('Pat Known', '(202) 555-0100', 'pat@known.example')
    returning id into v_contact;
  -- (a trigger files the phone and email as Pat's primary channels)
  if (select count(*) from contact_phones where contact_id = v_contact and is_primary) <> 1
     or (select count(*) from contact_emails where contact_id = v_contact and is_primary) <> 1 then
    raise exception 'FAIL setup: channels not filed';
  end if;

  -- a form that knows Pat's email adds a phone and an email, but neither becomes primary
  r := ingest_lead('{"name":"Pat","email":"pat@known.example","phone":"202-555-0199",
                     "custom_fields":{"job_size":"big","is_vip":true,"nested":{"a":1}}}');
  if (r->>'contact_id')::uuid <> v_contact then raise exception 'FAIL did not match: %', r; end if;
  if (select primary_phone from contacts where id = v_contact) <> '(202) 555-0100'
     or (select phone_e164 from contact_phones where contact_id = v_contact and is_primary) <> '+12025550100'
     or not exists (select 1 from contact_phones where contact_id = v_contact and phone_e164 = '+12025550199' and not is_primary) then
    raise exception 'FAIL a form changed an existing person''s primary phone';
  end if;
  r := ingest_lead('{"phone":"202-555-0100","email":"pat.new@other.example"}');
  if (select email from contacts where id = v_contact) <> 'pat@known.example'
     or (select email from contact_emails where contact_id = v_contact and is_primary) <> 'pat@known.example' then
    raise exception 'FAIL a form changed an existing person''s primary email';
  end if;
  -- only keys of real deal custom fields, with plain values
  if (select custom_fields from deals where id = (r->>'deal_id')::uuid) <> '{"job_size":"big"}'::jsonb then
    raise exception 'FAIL custom_fields not filtered: %', (select custom_fields from deals where id = (r->>'deal_id')::uuid);
  end if;

  -- Jo has a phone but no email yet: someone who knows Jo's number can't make
  -- their own address the one the team writes to (it's kept, not primary)
  insert into contacts (full_name, primary_phone) values ('Jo Phone', '(202) 555-0123') returning id into v_contact;
  r := ingest_lead('{"phone":"202-555-0123","email":"intercept@evil.example"}');
  if (r->>'contact_id')::uuid <> v_contact then raise exception 'FAIL Jo not matched: %', r; end if;
  if (select email from contacts where id = v_contact) is not null
     or exists (select 1 from contact_emails where contact_id = v_contact and is_primary)
     or not exists (select 1 from contact_emails where contact_id = v_contact and email = 'intercept@evil.example') then
    raise exception 'FAIL a form set the email of someone already in the CRM';
  end if;

  -- unusual but real addresses still arrive
  r := ingest_lead('{"name":"Zoë","email":"zoe@café.example"}');
  r2 := ingest_lead('{"name":"Kim","email":"kim+leads@shop.xn--p1ai"}');
  if (select email from contacts where id = (r->>'contact_id')::uuid) is distinct from 'zoe@café.example'
     or (select email from contacts where id = (r2->>'contact_id')::uuid) is distinct from 'kim+leads@shop.xn--p1ai' then
    raise exception 'FAIL a valid email was dropped';
  end if;

  -- an address rigged to add a BCC is dropped (the lead still arrives)
  r := ingest_lead('{"name":"Rigged","email":"a@b.example?bcc=spy@evil.example"}');
  if exists (select 1 from contact_emails where email like '%bcc%')
     or (select email from contacts where id = (r->>'contact_id')::uuid) is not null then
    raise exception 'FAIL rigged email stored';
  end if;
  raise notice 'PASS ingest_lead never takes over an existing person''s details';
end $$;

select 'team hardening PASSED' as result;
