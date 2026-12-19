do $$
begin
  if (select last_activity_at from deals where id = 'aaaaaaaa-0000-0000-0000-000000000001') <> '2026-09-15 12:00+00'
     or (select last_activity_channel from deals where id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 'sms'
    then raise exception 'backfill picked wrong activity'; end if;
  if (select last_activity_at from deals where id = 'aaaaaaaa-0000-0000-0000-000000000002') is not null
    then raise exception 'note-only deal backfilled'; end if;
  raise notice 'PASS 0017 backfill';
end $$;
