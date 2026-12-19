-- ============================================================
-- 0011: let users delete proposals and activities
-- Run in the Supabase SQL editor (paste top-to-bottom). Additive only.
--
-- Proposals and activities had no DELETE policy (0001 grants select/insert/
-- update only), so a mis-logged proposal or its auto-written "proposal" activity
-- could never be removed. They get a real DELETE, like the record tables in
-- 0003, rather than soft delete: no table references either by foreign key,
-- and a deleted row should drop out of deal_touch_stats / kpi_activity, which
-- would otherwise all need a deleted_at filter.
--
-- ROLLBACK:
--   drop policy if exists "auth delete proposals" on proposals;
--   drop policy if exists "auth delete activities" on activities;
-- ============================================================
begin;

drop policy if exists "auth delete proposals" on proposals;
create policy "auth delete proposals" on proposals
  for delete using (auth.role() = 'authenticated');

drop policy if exists "auth delete activities" on activities;
create policy "auth delete activities" on activities
  for delete using (auth.role() = 'authenticated');

commit;
