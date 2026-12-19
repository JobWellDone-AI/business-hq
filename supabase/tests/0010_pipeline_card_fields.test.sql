-- Assertions for 0010 (the plan applies the migration twice to prove it re-pastes cleanly).
do $$
declare v_id uuid;
begin
  select id into v_id from pipelines where is_default;
  if v_id is null then raise exception 'no default pipeline'; end if;
  if (select card_fields from pipelines where id = v_id) <> '{}'::jsonb then
    raise exception 'existing pipelines should default to {}';
  end if;

  update pipelines set card_fields = '{"email": false, "temperature": true}' where id = v_id;
  if (select card_fields ->> 'email' from pipelines where id = v_id) <> 'false' then
    raise exception 'card_fields not saved';
  end if;

  begin
    update pipelines set card_fields = '["email"]' where id = v_id;
    raise exception 'array card_fields was accepted';
  exception when check_violation then null;
  end;
end $$;

select 'ALL 0010 CHECKS PASSED' as result;
