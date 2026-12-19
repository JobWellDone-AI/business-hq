-- The 0018 guard must refuse to run, changing nothing, when it would lock someone out.
-- Runs on a database with a login that has no profile.
do $$
declare v_blocked boolean := false;
begin
  insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'owner@test');
  update profiles set role = 'owner';
  alter table auth.users disable trigger on_auth_user_created;
  insert into auth.users (id, email) values ('44444444-4444-4444-4444-444444444444', 'orphan@test');
  alter table auth.users enable trigger on_auth_user_created;
end $$;
