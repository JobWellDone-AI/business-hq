-- Seed for 0008_ghl_pipelines.test.sql: deals in every old Land Acquisition
-- stage, one renamed stage, and one pre-0005 deal with no pipeline at all.
-- Applied BEFORE 0008 (see README: run.mjs 0001-0007 -- this seed, 0008, test).
insert into auth.users (id, email, raw_user_meta_data)
values ('33333333-3333-3333-3333-333333333333', 'seed@test', '{"full_name":"Seed"}');
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);

do $$
declare s record;
begin
  -- a stage renamed by hand (not in the mapping) → must fall back to Needs Comp
  update pipeline_stages set label = 'Custom Hold'
  where label = 'Marketing' and pipeline_id = (select id from pipelines where name = 'Land Acquisition');
  for s in select ps.id, ps.label from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
           where p.name = 'Land Acquisition' loop
    insert into deals (pipeline_id, stage_id, county, status_notes)
    values ((select id from pipelines where name = 'Land Acquisition'), s.id, 'Seed', s.label);
  end loop;
  insert into deals (county, status_notes) values ('Seed', '(no pipeline)');
end $$;
select count(*) as seeded from deals where county = 'Seed';
