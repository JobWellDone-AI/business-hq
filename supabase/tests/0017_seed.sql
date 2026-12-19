-- Activities logged before 0017: one deal with contact, one with only a note.
insert into deals (id, county) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Seed contact'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Seed note only');
insert into activities (deal_id, activity_type, channel, activity_date) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'email', 'email', '2026-09-01 12:00+00'),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'text', null, '2026-09-15 12:00+00'),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'note', 'note', '2026-09-30 12:00+00'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'note', 'note', '2026-09-30 12:00+00');
