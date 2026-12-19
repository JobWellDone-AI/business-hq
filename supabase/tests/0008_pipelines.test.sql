-- Assertions for 0008 (run after 0008_seed.sql and the 0008 migration).
do $$
declare r record; v_bad int;
begin
  if (select count(*) from pipelines where not is_archived) <> 7 then
    raise exception 'expected 7 active pipelines, got %', (select count(*) from pipelines where not is_archived);
  end if;
  if (select name from pipelines where is_default) <> '02. Acquisitions' then raise exception 'default pipeline'; end if;
  if not (select is_archived from pipelines where name = 'Land Acquisition') then raise exception 'Land Acquisition not archived'; end if;
  if (select count(*) from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
      where p.name = '02. Acquisitions' and not ps.is_archived) <> 10 then raise exception 'acquisitions stages'; end if;
  if not exists (select 1 from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
                 where p.name = '02. Acquisitions' and ps.label = 'Trashed' and ps.is_lost) then raise exception 'Trashed is_lost'; end if;
  if not exists (select 1 from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id
                 where p.name = '05. Dispositions' and ps.label = 'Sold' and ps.is_won) then raise exception 'Sold is_won'; end if;

  -- every seeded deal moved off Land Acquisition onto the mapped stage
  for r in
    select d.status_notes as old_label, p.name as pipeline, ps.label as stage
    from deals d join pipelines p on p.id = d.pipeline_id join pipeline_stages ps on ps.id = d.stage_id
    where d.county = 'Seed'
  loop
    if (r.old_label, r.pipeline, r.stage) not in (
      ('New Lead', '02. Acquisitions', 'Needs Comp'), ('Contacted', '02. Acquisitions', 'Needs Comp'),
      ('Due Diligence', '02. Acquisitions', 'Needs Comp'), ('Proposal To Make', '02. Acquisitions', 'Ready for Proposal'),
      ('Proposal Sent', '02. Acquisitions', 'Proposal Presented'), ('Negotiating', '02. Acquisitions', 'Counter-Proposal Received'),
      ('Verbal Acceptance', '02. Acquisitions', 'Verbal Acceptance'), ('Under Contract', '02. Acquisitions', 'Contract Signed'),
      ('Custom Hold', '02. Acquisitions', 'Needs Comp'), ('Buyer Under Contract', '05. Dispositions', 'Proposal Accepted'),
      ('Closed', '05. Dispositions', 'Sold'), ('Dead', '02. Acquisitions', 'Trashed'),
      ('(no pipeline)', '02. Acquisitions', 'Needs Comp')
    ) then
      raise exception 'bad mapping: % -> % / %', r.old_label, r.pipeline, r.stage;
    end if;
  end loop;
  if (select count(*) from deals d join pipelines p on p.id = d.pipeline_id where d.county = 'Seed') <> 13
    then raise exception 'not all 13 seeded deals mapped'; end if;

  -- remap moves are backfill (not today's funnel activity)
  select count(*) into v_bad from deal_stage_history h join deals d on d.id = h.deal_id
  where d.county = 'Seed' and h.changed_at::date = current_date and not h.is_backfill
    and h.from_stage_id is not null;
  if v_bad > 0 then raise exception '% remap history rows not marked backfill', v_bad; end if;

  -- legacy writer with an old label no longer clears the stage
  update deals set pipeline_stage_id = (select id from lookup_values where category = 'pipeline_stage' and label = 'Proposal Sent')
  where county = 'Seed' and status_notes = 'Closed';
  if (select stage_id from deals where county = 'Seed' and status_notes = 'Closed') is null
    then raise exception 'legacy write cleared the stage'; end if;
  -- legacy writer with a label that exists in 02 resolves into it
  update deals set pipeline_stage_id = (select id from lookup_values where category = 'pipeline_stage' and label = 'Verbal Acceptance')
  where county = 'Seed' and status_notes = 'New Lead';
  if (select ps.label from deals d join pipeline_stages ps on ps.id = d.stage_id
      where d.county = 'Seed' and d.status_notes = 'New Lead') <> 'Verbal Acceptance'
    then raise exception 'legacy label did not resolve into default pipeline'; end if;

  -- ingest puts campaign on the deal, new deals land in Needs Comp
  perform ingest_lead('{"full_name":"Campaign Test","phone":"555-201-4444","campaign":"SeminoleOK5-50acres2026July"}');
  if not exists (select 1 from deals d join pipeline_stages ps on ps.id = d.stage_id
                 where d.campaign = 'SeminoleOK5-50acres2026July' and ps.label = 'Needs Comp')
    then raise exception 'ingest campaign/entry stage'; end if;

  -- external_ref is unique
  update deals set external_ref = 'x:1' where county = 'Seed' and status_notes = 'Dead';
  begin
    update deals set external_ref = 'x:1' where county = 'Seed' and status_notes = 'Closed';
    raise exception 'external_ref not unique';
  exception when unique_violation then null;
  end;
end $$;
select 'ALL 0008 CHECKS PASSED' as result;
