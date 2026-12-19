-- ============================================================
-- 0012: link a proposal to its activity, delete them together
-- Run in the Supabase SQL editor (paste top-to-bottom). Additive only.
--
-- Logging a proposal from the Proposals tab writes a proposals row AND an "proposal"
-- activity, but nothing tied the two together, so deleting one (0011) left
-- the other behind. activities.proposal_id now links them:
--   - delete a proposal    → its activity goes too (FK on delete cascade)
--   - delete an activity → its proposal goes too (trigger below)
--   - deleting the proposal the deal's proposal_price came from falls back to the
--     latest remaining proposal (or null), whichever side the delete started on.
-- Existing proposal activities are backfilled by deal + amount parsed from the
-- summary ("Proposal $12,000 (40% of value)"), closest in time, one-to-one.
--
-- ROLLBACK:
--   drop trigger if exists trg_activities_delete_proposal on activities;
--   drop trigger if exists trg_proposals_after_delete on proposals;
--   drop function if exists trg_activity_delete_proposal();
--   drop function if exists trg_proposal_after_delete();
--   alter table activities drop column if exists proposal_id;
-- ============================================================
begin;

alter table activities
  add column if not exists proposal_id uuid references proposals(id) on delete cascade;
create index if not exists idx_activities_proposal on activities(proposal_id);

-- Backfill: pair each unlinked proposal activity with the nearest-in-time
-- unlinked proposal on the same deal for the same amount.
do $$
declare a record; v_proposal uuid;
begin
  for a in
    select id, deal_id, activity_date,
           replace(substring(summary from '^Proposal \$([0-9,]+)'), ',', '')::numeric as amount
    from activities
    where activity_type = 'proposal' and proposal_id is null and deal_id is not null
      and summary ~ '^Proposal \$[0-9,]+'
    order by activity_date
  loop
    select o.id into v_proposal
    from proposals o
    where o.deal_id = a.deal_id and o.proposal_amount = a.amount
      and not exists (select 1 from activities x where x.proposal_id = o.id)
    order by abs(extract(epoch from (o.created_at - a.activity_date)))
    limit 1;
    if v_proposal is not null then
      update activities set proposal_id = v_proposal where id = a.id;
    end if;
  end loop;
end $$;

-- Deleting a proposal-linked activity deletes its proposal (which cascades back
-- here as a no-op: the activity is already gone).
create or replace function trg_activity_delete_proposal()
returns trigger
language plpgsql
as $$
begin
  if old.proposal_id is not null then
    delete from proposals where id = old.proposal_id;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_activities_delete_proposal on activities;
create trigger trg_activities_delete_proposal
  after delete on activities for each row execute function trg_activity_delete_proposal();

-- The deal's proposal_price shouldn't keep pointing at a deleted proposal.
create or replace function trg_proposal_after_delete()
returns trigger
language plpgsql
as $$
begin
  if old.deal_id is not null then
    update deals d
      set proposal_price = (select o.proposal_amount from proposals o where o.deal_id = old.deal_id
                         order by o.proposal_date desc, o.created_at desc limit 1)
      where d.id = old.deal_id and d.proposal_price = old.proposal_amount;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_proposals_after_delete on proposals;
create trigger trg_proposals_after_delete
  after delete on proposals for each row execute function trg_proposal_after_delete();

commit;
