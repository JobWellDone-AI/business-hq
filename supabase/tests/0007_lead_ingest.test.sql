insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare r jsonb; r2 jsonb; r3 jsonb; v_n int; v_tags text[];
begin
  -- tag splitting
  v_tags := split_inbound_tags('"tag: wants proposal - 3 tag: realtor referral"');
  if v_tags <> array['realtor referral', 'wants proposal - 3'] then raise exception 'split: %', v_tags; end if;
  v_tags := split_inbound_tags('["Hot Deal", "tag:  Proposal   Made, nurture"]');
  if v_tags <> array['hot deal', 'nurture', 'proposal made'] then raise exception 'split array: %', v_tags; end if;
  if cardinality(split_inbound_tags('null')) <> 0 then raise exception 'split null'; end if;
  if normalize_apn(' 000-00-00-001 ') <> '0000000001' then raise exception 'apn'; end if;

  -- activate the seeded LaunchControl rule (tag %wants proposal% → cadence)
  update automation_rules set is_active = true where trigger_type = 'tag_added';

  -- new lead
  r := ingest_lead('{"first_name":"Joe","last_name":"Sample","phone":"(803) 555-0147","apn":"000-00-00-001",
                     "county":"Lincoln","state":"sc","acreage":"4.1 ac","tags":"tag: wants proposal - 3 tag: realtor referral",
                     "message":"Inherited from dad, might sell","campaign":"SCLincolnMay26"}');
  if not (r->>'created_contact')::boolean or not (r->>'created_deal')::boolean then raise exception 'not created: %', r; end if;
  if (select state from deals where id = (r->>'deal_id')::uuid) <> 'SC' then raise exception 'state upper'; end if;
  if (select acreage from deals where id = (r->>'deal_id')::uuid) <> 4.1 then raise exception 'acreage parse'; end if;
  if (select lv.label from contacts s join lookup_values lv on lv.id = s.lead_source_id where s.id = (r->>'contact_id')::uuid) <> 'Launch Control'
    then raise exception 'lead source mapping'; end if;
  if (select count(*) from deal_tags where deal_id = (r->>'deal_id')::uuid) <> 2 then raise exception 'tags attached'; end if;
  if not exists (select 1 from cadence_enrollments where deal_id = (r->>'deal_id')::uuid and status = 'active')
    then raise exception 'wants-proposal rule did not enroll'; end if;
  if not exists (select 1 from deal_stage_history where deal_id = (r->>'deal_id')::uuid) then raise exception 'history'; end if;

  -- exact replay → duplicate, no new rows
  r2 := ingest_lead('{"first_name":"Joe","last_name":"Sample","phone":"(803) 555-0147","apn":"000-00-00-001",
                     "county":"Lincoln","state":"sc","acreage":"4.1 ac","tags":"tag: wants proposal - 3 tag: realtor referral",
                     "message":"Inherited from dad, might sell","campaign":"SCLincolnMay26"}');
  if not (r2->>'duplicate')::boolean then raise exception 'replay not detected: %', r2; end if;
  if (select count(*) from activities) <> 1 then raise exception 'replay created activity'; end if;

  -- same person, new message + new phone, different format → same contact & deal, phone added
  r3 := ingest_lead('{"full_name":"Joseph Sample","phones":["+1 803 555 0147","803-555-0199"],"tags":["proposal made"],"message":"Countered at 30k"}');
  if (r3->>'contact_id') <> (r->>'contact_id') then raise exception 'phone match failed'; end if;
  if (r3->>'deal_id') <> (r->>'deal_id') then raise exception 'open-deal match failed'; end if;
  if (select count(*) from contact_phones where contact_id = (r->>'contact_id')::uuid) <> 2 then raise exception 'second phone'; end if;
  if (select count(*) from deal_tags where deal_id = (r->>'deal_id')::uuid) <> 3 then raise exception 'third tag'; end if;
  select count(*) into v_n from cadence_enrollments where deal_id = (r->>'deal_id')::uuid;
  if v_n <> 1 then raise exception 'reentry should be blocked: % enrollments', v_n; end if;

  -- APN match across a different contact: deal reused, second contact linked
  r3 := ingest_lead('{"full_name":"Brenda Sample","phone":"803-555-0123","apn":"0000000001"}');
  if (r3->>'deal_id') <> (r->>'deal_id') then raise exception 'apn match failed'; end if;
  if (select count(*) from deal_contacts where deal_id = (r->>'deal_id')::uuid) <> 2 then raise exception 'co-owner link'; end if;

  -- fill-blanks-only
  update deals set county = 'Hand Edited' where id = (r->>'deal_id')::uuid;
  perform ingest_lead('{"phone":"8035550147","county":"Lincoln","message":"again"}');
  if (select county from deals where id = (r->>'deal_id')::uuid) <> 'Hand Edited' then raise exception 'overwrote human edit'; end if;

  -- validation
  begin
    perform ingest_lead('{"tags":"x"}');
    raise exception 'should have failed';
  exception when others then
    if sqlerrm not like 'ingest_lead: payload needs%' then raise; end if;
  end;
end $$;

select 'ALL 0007 CHECKS PASSED' as result, (select count(*) from inbound_events) as events,
       (select count(*) from contacts) as contacts, (select count(*) from deals) as deals;

do $$ begin
  if (select count(*) from contact_phones cp join contacts s on s.id = cp.contact_id where s.full_name = 'Joe Sample') <> 2
    then raise exception 'legacy sync duplicated phones'; end if;
  if (select primary_phone from contacts where full_name = 'Joe Sample') <> '(803) 555-0147'
    then raise exception 'legacy primary_phone not filled'; end if;
  if (select secondary_phone from contacts where full_name = 'Joe Sample') <> '803-555-0199'
    then raise exception 'legacy secondary_phone not filled'; end if;
end $$;
select 'LEGACY COLUMNS OK' as result;
