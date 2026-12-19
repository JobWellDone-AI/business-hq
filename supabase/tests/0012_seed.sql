-- Pre-0012 data: two calculator proposals on one deal, each with its activity,
-- plus a note whose text looks like a proposal but isn't one.
insert into deals (id, proposal_price) values ('aaaaaaaa-0000-0000-0000-000000000001', 12000);
insert into proposals (id, deal_id, proposal_amount, proposal_date, created_at) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 10000, current_date - 1, now() - interval '1 day'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 12000, current_date, now());
insert into activities (id, deal_id, activity_type, activity_date, summary) values
  ('cccccccc-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'proposal', now() - interval '1 day', 'Proposal $10,000 (40% of value)'),
  ('cccccccc-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'proposal', now(), 'Proposal $12,000 (48% of value)'),
  ('cccccccc-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'note', now(), 'Proposal $12,000 talk');
