-- Live-shaped data for the 0018 upgrade test: the state before the migration,
-- including an account made under the old open sign-up rules.
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-1111-1111-111111111111', 'owner@test', '{"full_name":"Owner"}'),
  ('22222222-2222-2222-2222-222222222222', 'va@test', '{"full_name":"Active VA","role":"va"}'),
  ('33333333-3333-3333-3333-333333333333', 'oldva@test', '{"full_name":"Old VA","role":"va"}');
update profiles set role = 'owner' where email = 'owner@test';
update profiles set is_active = false where email = 'oldva@test';
insert into contacts (full_name) values ('Existing Contact');
