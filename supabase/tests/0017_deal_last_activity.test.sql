-- Behavior test for 0017: deals.last_activity_at follows logged contact only.
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare v_deal uuid; v_deal2 uuid; v_call uuid; v_old uuid; r jsonb;
begin
  insert into deals (county, state) values ('Polk', 'WI') returning id into v_deal;
  insert into deals (county, state) values ('Lee', 'FL') returning id into v_deal2;

  -- not contact: note, proposal, LaunchControl proposal marker, stage change
  insert into activities (deal_id, activity_type, channel, summary, activity_date) values
    (v_deal, 'note', 'note', 'Called back later', now()),
    (v_deal, 'proposal', 'system', 'Proposal $20,000', now()),
    (v_deal, 'note', 'system', 'Proposal made in LaunchControl (amount unknown)', now());
  insert into activities (deal_id, activity_type, activity_date) values (v_deal, 'status_change', now());
  if (select last_activity_at from deals where id = v_deal) is not null then raise exception 'non-contact counted'; end if;

  -- legacy Log Activity row (activity_type only) counts; text → sms
  insert into activities (deal_id, activity_type, activity_date)
  values (v_deal, 'text', '2026-10-01 15:00+00') returning id into v_old;
  if (select last_activity_channel from deals where id = v_deal) <> 'sms' then raise exception 'legacy text not counted'; end if;

  -- newer call wins; older voicemail doesn't move it back
  insert into activities (deal_id, activity_type, channel, direction, activity_date)
  values (v_deal, 'call', 'call', 'outbound', '2026-10-20 15:00+00') returning id into v_call;
  insert into activities (deal_id, activity_type, channel, activity_date)
  values (v_deal, 'voicemail', 'voicemail', '2026-10-05 15:00+00');
  if (select last_activity_at from deals where id = v_deal) <> '2026-10-20 15:00+00'
     or (select last_activity_channel from deals where id = v_deal) <> 'call'
    then raise exception 'newest contact not picked'; end if;

  -- deleting the newest falls back to the next one
  delete from activities where id = v_call;
  if (select last_activity_at from deals where id = v_deal) <> '2026-10-05 15:00+00'
     or (select last_activity_channel from deals where id = v_deal) <> 'voicemail'
    then raise exception 'delete did not roll back'; end if;

  -- editing the date and moving to another deal both recompute
  update activities set activity_date = '2026-10-10 15:00+00' where id = v_old;
  if (select last_activity_channel from deals where id = v_deal) <> 'sms' then raise exception 'date edit ignored'; end if;
  update activities set deal_id = v_deal2 where id = v_old;
  if (select last_activity_channel from deals where id = v_deal) <> 'voicemail'
     or (select last_activity_channel from deals where id = v_deal2) <> 'sms'
    then raise exception 'move between deals'; end if;

  -- hand-typed / imported last_contact_date has no effect
  update deals set last_contact_date = current_date where id = v_deal;
  if (select last_activity_at from deals where id = v_deal) <> '2026-10-05 15:00+00' then raise exception 'last_contact_date leaked'; end if;

  -- all contact gone → null
  delete from activities where deal_id = v_deal and channel = 'voicemail';
  if (select last_activity_at from deals where id = v_deal) is not null then raise exception 'not cleared'; end if;

  -- a LaunchControl push counts as contact; its LC note doesn't add anything
  r := ingest_lead('{"full_name":"Joe Sample","phone":"(803) 555-0147","notes":"Wants 40k"}');
  v_deal := (r->>'deal_id')::uuid;
  if (select last_activity_channel from deals where id = v_deal) is distinct from 'inbound'
    then raise exception 'LaunchControl push not counted'; end if;

  -- a call logged after the push takes over
  insert into activities (deal_id, activity_type, channel, activity_date)
  values (v_deal, 'call', 'call', now() + interval '1 minute');
  if (select last_activity_channel from deals where id = v_deal) <> 'call' then raise exception 'call after push'; end if;

  -- deleting that call falls back to the push
  delete from activities where deal_id = v_deal and channel = 'call';
  if (select last_activity_channel from deals where id = v_deal) <> 'inbound' then raise exception 'push fallback'; end if;

  raise notice 'PASS 0017 deal last activity';
end $$;
