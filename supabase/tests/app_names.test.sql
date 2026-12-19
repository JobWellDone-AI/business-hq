-- Names the app finds by label must exist after EVERY migration, including the
-- business's own (0020+). test-all.mjs loads them from src/lib/seedNames.ts into
-- the temp tables app_names / app_pipeline. Also: every stage and task type that a
-- call outcome or automation rule names inside its actions must exist.
do $$
declare
  missing text[] := '{}';
  v_pipeline text := (select name from app_pipeline);
  v_sales uuid;
begin
  select id into v_sales from pipelines where name = v_pipeline and not is_archived;
  if v_sales is null then
    missing := missing || ('pipeline ' || v_pipeline);
  else
    missing := missing || array(
      select 'stage ' || v_pipeline || ' › ' || n.name from app_names n
      where n.kind = 'stage'
        and not exists (select 1 from pipeline_stages s where s.pipeline_id = v_sales and s.label = n.name and not s.is_archived));
  end if;
  missing := missing || array(
    select 'cadence ' || n.name from app_names n where n.kind = 'cadence'
      and not exists (select 1 from cadences c where c.name = n.name and not c.is_archived));
  missing := missing || array(
    select 'call outcome ' || n.name from app_names n where n.kind = 'disposition'
      and not exists (select 1 from dispositions d where d.label = n.name and not d.is_archived));
  missing := missing || array(
    select 'task type ' || n.name from app_names n where n.kind = 'task_type'
      and not exists (select 1 from lookup_values l where l.category = 'task_type' and l.label = n.name and not l.is_archived));
  -- ingest_lead() files web leads with no source under 'Website' (0019)
  if not exists (select 1 from lookup_values where category = 'lead_source' and label = 'Website' and not is_archived) then
    missing := missing || 'lead source Website'::text;
  end if;

  -- names inside call-outcome and automation-rule actions
  missing := missing || array(
    select distinct x.owner || ' moves to ' || (x.a->>'pipeline') || ' › ' || (x.a->>'stage')
    from (select 'call outcome ' || d.label as owner, a from dispositions d, jsonb_array_elements(d.actions) a where not d.is_archived
          union all
          select 'rule ' || r.name, a from automation_rules r, jsonb_array_elements(r.actions) a) x
    where x.a->>'type' = 'move_stage' and x.a ? 'stage'
      and not exists (select 1 from pipeline_stages s join pipelines p on p.id = s.pipeline_id
                      where p.name = x.a->>'pipeline' and s.label = x.a->>'stage' and not s.is_archived and not p.is_archived));
  missing := missing || array(
    select distinct x.owner || ' creates a ' || (x.a->>'task_type') || ' task'
    from (select 'call outcome ' || d.label as owner, a from dispositions d, jsonb_array_elements(d.actions) a where not d.is_archived
          union all
          select 'rule ' || r.name, a from automation_rules r, jsonb_array_elements(r.actions) a) x
    where x.a->>'type' = 'create_task' and x.a ? 'task_type'
      and not exists (select 1 from lookup_values l where l.category = 'task_type' and l.label = x.a->>'task_type' and not l.is_archived));

  if cardinality(missing) > 0 then
    raise exception 'names the app depends on are missing: % (see src/lib/seedNames.ts and setup/CUSTOMIZE.md)', array_to_string(missing, '; ');
  end if;

  -- the basics every screen assumes
  if (select count(*) from pipelines where is_default and not is_archived) <> 1 then
    raise exception 'there must be exactly one default pipeline';
  end if;
  if exists (select 1 from pipelines p where not p.is_archived
             and not exists (select 1 from pipeline_stages s where s.pipeline_id = p.id and not s.is_archived)) then
    raise exception 'every active pipeline needs at least one stage';
  end if;
  if not exists (select 1 from pipeline_stages where is_won and not is_archived) then
    raise exception 'no won stage: won revenue and the dashboard need one';
  end if;
  if (select count(*) from cadences where is_default and not is_archived) <> 1 then
    raise exception 'there must be exactly one default cadence';
  end if;
end $$;

select 'names the app depends on PASSED' as result;
