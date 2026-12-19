-- Behavior test for 0019: generic business model + lead intake.
grant usage on schema public to authenticated, anon, service_role;
grant all on all tables in schema public to authenticated, anon, service_role;
grant all on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth to authenticated, anon, service_role;

insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

do $$
declare
  v_co uuid; v_ct uuid; v_deal uuid; v_p1 uuid; v_p2 uuid; n int; t text; r jsonb; r2 jsonb;
begin
  -- No function or view still reads a real-estate field.
  select string_agg(p.proname, ', ') into t
  from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname in ('public', 'reporting')
    and p.prosrc ~ '\m(apn|acreage|county|property_address|property_description|asking_price|proposal_price|estimated_resale_price|proposal_amount|buy_price|sell_price|assignment_fee|projected_gross_spread|realtor_id|title_company_id|deal_strategy_id|buyer_interest|realtors|title_companies|setup_fee|monthly_fee|contract_value)\M';
  if t is not null then raise exception 'FAIL functions still read old fields: %', t; end if;
  select string_agg(viewname, ', ') into t from pg_views
  where schemaname in ('public', 'reporting')
    and definition ~ '\m(apn|acreage|county|asking_price|proposal_price|realtor_id|title_company_id)\M';
  if t is not null then raise exception 'FAIL views still read old fields: %', t; end if;
  raise notice 'PASS no real-estate fields left in functions or views';

  if to_regclass('public.buyers') is not null or to_regclass('public.realtors') is not null
     or to_regclass('public.title_companies') is not null then
    raise exception 'FAIL real-estate tables still exist';
  end if;
  raise notice 'PASS real-estate tables dropped';

  -- Companies: domain normalized and unique among live rows.
  insert into companies (name, website) values ('Acme Plumbing', 'https://www.AcmePlumbing.com/about?x=1')
  returning id into v_co;
  select domain into t from companies where id = v_co;
  if t is distinct from 'acmeplumbing.com' then raise exception 'FAIL domain = %', t; end if;
  begin
    insert into companies (name, website) values ('Acme again', 'acmeplumbing.com');
    raise exception 'FAIL duplicate domain allowed';
  exception when unique_violation then null;
  end;
  raise notice 'PASS company domain normalized + unique';

  -- Money: total = one-time + monthly × term.
  insert into contacts (full_name, company_id, job_title, contact_role)
  values ('Dana Owner', v_co, 'Owner', 'decision_maker') returning id into v_ct;
  insert into deals (primary_contact_id, company_id, one_time_amount, monthly_amount, term_months,
                     service_id, pipeline_id, stage_id)
  values (v_ct, v_co, 2500, 500, 12,
          (select id from lookup_values where category = 'service' and label = 'Main product / service'),
          (select id from pipelines where name = 'Sales'),
          (select ps.id from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
           where p.name = 'Sales' and ps.label = 'Proposal sent'))
  returning id into v_deal;
  if (select total_value from deals where id = v_deal) <> 8500 then
    raise exception 'FAIL total_value = %', (select total_value from deals where id = v_deal);
  end if;
  insert into deals (pipeline_id, stage_id, one_time_amount)
  values ((select id from pipelines where name = 'Sales'),
          (select ps.id from pipeline_stages ps where ps.label = 'New lead'), 1200)
  returning id into v_p1;
  if (select total_value from deals where id = v_p1) <> 1200 then
    raise exception 'FAIL one-time-only total = %', (select total_value from deals where id = v_p1);
  end if;
  delete from deals where id = v_p1;
  raise notice 'PASS total value = one-time + monthly × term';

  begin
    insert into contacts (full_name, contact_role) values ('X', 'owner');
    raise exception 'FAIL bad contact_role allowed';
  exception when check_violation then null;
  end;
  raise notice 'PASS contact_role checked';

  -- Proposals: deleting the one the deal's price came from falls back.
  insert into proposals (deal_id, one_time_amount, monthly_amount, term_months, proposal_date)
  values (v_deal, 2000, 400, 12, current_date - 5) returning id into v_p1;
  insert into proposals (deal_id, one_time_amount, monthly_amount, term_months, proposal_date)
  values (v_deal, 2500, 500, 12, current_date) returning id into v_p2;
  delete from proposals where id = v_p2;
  if (select one_time_amount from deals where id = v_deal) <> 2000
     or (select monthly_amount from deals where id = v_deal) <> 400 then
    raise exception 'FAIL fallback after delete: % / %',
      (select one_time_amount from deals where id = v_deal), (select monthly_amount from deals where id = v_deal);
  end if;
  raise notice 'PASS proposal delete falls back to the latest remaining';
  begin
    insert into proposals (deal_id) values (v_deal);
    raise exception 'FAIL price-less proposal allowed';
  exception when check_violation then null;
  end;
  raise notice 'PASS proposal needs a price';

  -- Automation conditions on the new fields.
  if not deal_condition_ok(v_deal, '{"field":"total_value","op":"gte","value":5000}') then
    raise exception 'FAIL total_value condition';
  end if;
  update companies set state = 'MD', industry_id = (select id from lookup_values where category = 'industry' and label = 'Home services') where id = v_co;
  if not deal_condition_ok(v_deal, '{"field":"state","op":"eq","value":"md"}')
     or not deal_condition_ok(v_deal, '{"field":"industry","op":"eq","value":"Home services"}')
     or not deal_condition_ok(v_deal, '{"field":"service","op":"eq","value":"Main product / service"}') then
    raise exception 'FAIL company/service conditions';
  end if;
  raise notice 'PASS automation conditions read company + service';

  perform apply_actions(v_deal, '[{"type":"set_field","field":"service","value":"Other"}]');
  if (select lv.label from deals d join lookup_values lv on lv.id = d.service_id where d.id = v_deal) <> 'Other' then
    raise exception 'FAIL set_field service';
  end if;
  raise notice 'PASS set_field service';

  -- Waits use the owner's time zone.
  update profiles set time_zone = 'America/Los_Angeles' where role = 'owner';
  if business_time_zone() <> 'America/Los_Angeles' then
    raise exception 'FAIL business_time_zone = %', business_time_zone();
  end if;
  r := apply_actions(v_deal, '[{"type":"wait","days":1,"at_hour":9},{"type":"notify","title":"x"}]');
  if extract(hour from ((r#>>'{steps,0,result,resumes_at}')::timestamptz at time zone 'America/Los_Angeles')) <> 9 then
    raise exception 'FAIL wait at_hour not in the business zone: %', r;
  end if;
  raise notice 'PASS waits use the business time zone';

  -- Seeds: Sales (default) + Customers, fallback route to Sales › New lead,
  -- and every stage/outcome name the app refers to.
  select count(*) into n from pipelines where not is_archived;
  if n <> 2 or not exists (select 1 from pipelines where name = 'Sales' and is_default) then
    raise exception 'FAIL pipelines (% live)', n;
  end if;
  if not exists (select 1 from lead_routes r join pipeline_stages ps on ps.id = r.stage_id
                 where r.is_fallback and ps.label = 'New lead') then
    raise exception 'FAIL fallback route';
  end if;
  select count(*) into n from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
  where p.name = 'Sales' and ps.label in ('Negotiating', 'Won', 'Nurture', 'Not a fit');
  if n <> 4 or not exists (select 1 from dispositions where label = 'Talked – Not Ready')
     or not exists (select 1 from lookup_values where category = 'task_type' and label = 'Follow Up')
     or (select count(*) from cadences where name in ('Standard follow-up', 'Drip nurture')) <> 2 then
    raise exception 'FAIL a name the app depends on is missing';
  end if;
  raise notice 'PASS generic pipelines, outcomes + fallback route seeded';

  insert into field_definitions (entity, key, label, field_type) values ('company', 'tools_used', 'Tools used', 'text');
  insert into field_definitions (entity, key, label, field_type) values ('deal', 'job_size', 'Job size', 'text');
  raise notice 'PASS company custom fields allowed';

  if not exists (select 1 from pg_policies where tablename = 'companies' and policyname = 'active team only'
                 and permissive = 'RESTRICTIVE') then
    raise exception 'FAIL companies missing active team only policy';
  end if;
  raise notice 'PASS companies RLS';

  -- ---------- ingest_lead ----------
  -- A web-form lead with a company: company, person, deal, note, tags, money.
  r := ingest_lead('{"source":"website","first_name":"Pat","last_name":"Lee","email":"Pat@Example.com",
                     "phone":"(301) 555-0100","company":"Lee Bakery","website":"https://leebakery.example",
                     "city":"Austin","state":"tx","service":"Other","amount":"$1,200",
                     "message":"Need a quote for catering","tags":"form, catering",
                     "custom_fields":{"job_size":"large"}}');
  if not (r->>'created_contact')::boolean or not (r->>'created_company')::boolean or not (r->>'created_deal')::boolean then
    raise exception 'FAIL ingest create: %', r;
  end if;
  v_deal := (r->>'deal_id')::uuid;
  if (select one_time_amount from deals where id = v_deal) <> 1200
     or (select lv.label from deals d join lookup_values lv on lv.id = d.service_id where d.id = v_deal) <> 'Other'
     or (select custom_fields->>'job_size' from deals where id = v_deal) <> 'large'
     or (select ps.label from deals d join pipeline_stages ps on ps.id = d.stage_id where d.id = v_deal) <> 'New lead' then
    raise exception 'FAIL ingest deal fields';
  end if;
  if (select state from companies where id = (r->>'company_id')::uuid) <> 'TX'
     or (select company_id from contacts where id = (r->>'contact_id')::uuid) <> (r->>'company_id')::uuid
     or (select email from contacts where id = (r->>'contact_id')::uuid) <> 'pat@example.com'
     or (select lv.label from contacts c join lookup_values lv on lv.id = c.lead_source_id where c.id = (r->>'contact_id')::uuid) <> 'Website' then
    raise exception 'FAIL ingest company/person fields';
  end if;
  if (select count(*) from deal_tags where deal_id = v_deal) <> 2
     or not exists (select 1 from activities where deal_id = v_deal and details = 'Need a quote for catering') then
    raise exception 'FAIL ingest tags/note';
  end if;
  raise notice 'PASS ingest creates company + person + deal';

  -- Replay of the same payload: same result, marked duplicate.
  r2 := ingest_lead('{"source":"website","first_name":"Pat","last_name":"Lee","email":"Pat@Example.com",
                     "phone":"(301) 555-0100","company":"Lee Bakery","website":"https://leebakery.example",
                     "city":"Austin","state":"tx","service":"Other","amount":"$1,200",
                     "message":"Need a quote for catering","tags":"form, catering",
                     "custom_fields":{"job_size":"large"}}');
  if not (r2->>'duplicate')::boolean or r2->>'deal_id' <> r->>'deal_id' then
    raise exception 'FAIL replay: %', r2;
  end if;
  raise notice 'PASS replay returns the first result';

  -- Same person again (phone in another format): reuses the open deal, fills blanks only.
  update deals set one_time_amount = 999 where id = v_deal;
  r2 := ingest_lead('{"name":"P. Lee","phone":"+1 301-555-0100","amount":"5000","monthly_amount":"50","message":"Following up"}');
  if (r2->>'created_contact')::boolean or (r2->>'created_deal')::boolean or r2->>'deal_id' <> r->>'deal_id' then
    raise exception 'FAIL repeat lead matched wrong: %', r2;
  end if;
  if (select one_time_amount from deals where id = v_deal) <> 999 or (select monthly_amount from deals where id = v_deal) <> 50 then
    raise exception 'FAIL repeat lead overwrote or skipped a blank';
  end if;
  raise notice 'PASS repeat lead reuses the deal and fills blanks only';

  -- Another person at the same company (matched by website domain) joins its open deal.
  r2 := ingest_lead('{"full_name":"Sam Lee","email":"sam@leebakery.example","website":"www.leebakery.example/contact","company":"Lee Bakery LLC"}');
  if (r2->>'created_company')::boolean or r2->>'company_id' <> r->>'company_id' or r2->>'deal_id' <> r->>'deal_id' then
    raise exception 'FAIL company match: %', r2;
  end if;
  raise notice 'PASS company matched by domain; second person joins its deal';

  -- A person with no company works too (consumer business).
  r2 := ingest_lead('{"name":"Chris Home","phone":"2025550199","address":"1 Main St","city":"Springfield","state":"IL","zip":"62701"}');
  if r2->>'company_id' is not null or not (r2->>'created_deal')::boolean
     or (select mailing_address from contacts where id = (r2->>'contact_id')::uuid) <> '1 Main St, Springfield, IL 62701' then
    raise exception 'FAIL person-only lead: %', r2;
  end if;
  raise notice 'PASS person-only lead';

  begin
    perform ingest_lead('{"source":"website","message":"hi"}');
    raise exception 'FAIL empty lead accepted';
  exception when others then
    if sqlerrm not like 'ingest_lead: payload needs%' then raise; end if;
  end;
  raise notice 'PASS empty lead refused';

  -- An inbound-lead rule filtered by source sees the resolved source.
  insert into automation_rules (name, trigger_type, trigger_config, conditions, actions, is_active, sort_order)
  values ('referrals get a tag', 'inbound_lead', '{"source":"referral"}', '[]',
          '[{"type":"add_tag","tag":"from-referral"}]', true, 1);
  r2 := ingest_lead('{"source":"Referral","name":"Ref Erral","email":"ref@test.com"}');
  if not exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
                 where dt.deal_id = (r2->>'deal_id')::uuid and t.label = 'from-referral') then
    raise exception 'FAIL source-filtered rule did not fire: %', r2;
  end if;
  r2 := ingest_lead('{"name":"Web Lead","email":"web@test.com"}');
  if exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id
             where dt.deal_id = (r2->>'deal_id')::uuid and t.label = 'from-referral') then
    raise exception 'FAIL source-filtered rule fired for a website lead';
  end if;
  raise notice 'PASS inbound rule filtered by source';
end $$;

select '0019 business model + lead intake PASSED' as result;
