-- ============================================================
-- 0010: per-pipeline deal-card display settings
-- Run in the Supabase SQL editor (paste top-to-bottom). Additive only.
--
-- pipelines.card_fields picks which data points show on that pipeline's
-- Kanban cards ("Card display" in Edit pipelines). It is a map of field key
-- -> true/false; a key that is absent uses the field's default (see
-- CARD_FIELDS in src/lib/cardFields.ts), so fields added later show up with
-- their default instead of silently disappearing. '{}' = all defaults.
-- Existing RLS on pipelines already covers the column.
--
-- ROLLBACK: alter table pipelines drop column if exists card_fields;
-- ============================================================
begin;

alter table pipelines
  add column if not exists card_fields jsonb not null default '{}'::jsonb;

alter table pipelines drop constraint if exists pipelines_card_fields_object;
alter table pipelines
  add constraint pipelines_card_fields_object check (jsonb_typeof(card_fields) = 'object');

commit;
