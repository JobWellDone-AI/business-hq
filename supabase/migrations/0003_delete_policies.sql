-- ============================================================
-- 0003: delete policies for join/metadata tables
--
-- Business tables keep soft delete only (deleted_at). But pure
-- join rows and document records have no deleted_at column, so
-- removing a co-owner or a buyer-interest link needs real DELETE.
-- ============================================================

create policy "auth delete deal_contacts" on deal_contacts
  for delete using (auth.role() = 'authenticated');

create policy "auth delete buyer_interest" on buyer_interest
  for delete using (auth.role() = 'authenticated');

create policy "auth delete documents" on documents
  for delete using (auth.role() = 'authenticated');
