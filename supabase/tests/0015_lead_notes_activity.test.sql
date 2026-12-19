insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare r jsonb; v_deal uuid;
begin
  -- message + note → thread is not stored, note is its own activity
  r := ingest_lead('{"first_name":"Joe","last_name":"Sample","phone":"(803) 555-0147","apn":"000-00-00-001",
                     "message":"Inherited from dad, might sell","notes":"Wants 40k, call after 5pm"}');
  v_deal := (r->>'deal_id')::uuid;
  if (select details from activities where deal_id = v_deal and channel = 'system') is not null
    then raise exception 'message history stored'; end if;
  if (select count(*) from activities where deal_id = v_deal and channel = 'note'
        and summary = 'LaunchControl note' and details = 'Wants 40k, call after 5pm') <> 1
    then raise exception 'note not logged'; end if;

  -- next push: new message, same note → note not repeated
  perform ingest_lead('{"phone":"8035550147","apn":"000-00-00-001","message":"Countered at 30k",
                        "notes":"Wants 40k, call after 5pm"}');
  if (select count(*) from activities where deal_id = v_deal and channel = 'note') <> 1
    then raise exception 'note duplicated'; end if;
  if (select count(*) from activities where deal_id = v_deal and channel = 'system') <> 2
    then raise exception 'second push not logged'; end if;

  -- edited note → logged
  perform ingest_lead('{"phone":"8035550147","apn":"000-00-00-001","message":"ok",
                        "notes":"Wants 40k, call after 5pm. Spouse on title."}');
  if (select count(*) from activities where deal_id = v_deal and channel = 'note') <> 2
    then raise exception 'edited note not logged'; end if;

  -- note only → still logged, inbound activity has no details
  r := ingest_lead('{"full_name":"Ann Poe","phone":"555-201-3344","notes":"Only a note"}');
  if (select details from activities where deal_id = (r->>'deal_id')::uuid and channel = 'note') <> 'Only a note'
    then raise exception 'note-only payload'; end if;
  if (select details from activities where deal_id = (r->>'deal_id')::uuid and channel = 'system') is not null
    then raise exception 'note also copied into inbound activity'; end if;

  -- notes do not count as touches
  if (select last_contact_date from deals where id = v_deal) is not null then raise exception 'note set last touch'; end if;

  raise notice 'PASS 0015 LaunchControl notes';
end $$;
