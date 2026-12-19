-- ============================================================
-- 0004: purge_all_leads() RPC for "Replace All Leads"
-- Run AFTER 0003, in the Supabase SQL editor.
--
-- HARD-deletes every lead (deals + their contacts) in one transaction so the
-- Google Sheet can be re-uploaded cleanly. Must be a hard delete, not a soft
-- one: the importer dedupes against APNs of ALL deals including soft-deleted,
-- so soft-deleted rows would block the re-upload as "duplicates".
--
-- Guard is server-side and authoritative: any authenticated user could call
-- this RPC directly, so the function itself refuses unless the caller is an
-- active owner/admin. Hiding the UI is defense-in-depth, not the gate.
-- ============================================================

create or replace function public.purge_all_leads()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_role   text;
  caller_active boolean;
  deals_deleted   integer;
  contacts_deleted integer;
  tasks_deleted     integer;
  activities_deleted integer;
begin
  -- ---- authorization: active owner/admin only ----
  select role, is_active into caller_role, caller_active
    from public.profiles
    where id = auth.uid();

  if caller_role is null then
    raise exception 'Not authorized: no profile for caller';
  end if;
  if caller_active is not true or caller_role not in ('owner', 'admin') then
    raise exception 'Not authorized: purge_all_leads requires an active owner or admin';
  end if;

  -- ---- delete deals first: cascades tasks/activities/proposals/deal_contacts/
  --      buyer_interest/documents rows tied to deals ----
  -- The `id <> all-zeros` predicate is a no-op filter (no real row has that
  -- sentinel id) that exists only to satisfy the pg-safeupdate extension,
  -- which rejects DELETE without a WHERE clause. It is NOT foldable to a
  -- constant, so the guard is satisfied while every row is still removed.
  delete from public.deals
    where id <> '00000000-0000-0000-0000-000000000000'::uuid;
  get diagnostics deals_deleted = row_count;

  -- Any tasks/activities left now are contact-linked but not deal-linked
  -- (deal-linked ones just cascaded). They FK to contacts with no cascade, so
  -- clear them before deleting contacts or the contact delete would fail.
  delete from public.tasks where contact_id is not null;
  get diagnostics tasks_deleted = row_count;

  delete from public.activities where contact_id is not null;
  get diagnostics activities_deleted = row_count;

  -- ---- now safe to remove the contacts themselves ----
  -- Same no-op WHERE as above to satisfy pg-safeupdate.
  delete from public.contacts
    where id <> '00000000-0000-0000-0000-000000000000'::uuid;
  get diagnostics contacts_deleted = row_count;

  -- buyers, realtors, title_companies, lookup_values are intentionally left
  -- untouched.

  return json_build_object(
    'deals_deleted', deals_deleted,
    'contacts_deleted', contacts_deleted,
    'tasks_deleted', tasks_deleted,
    'activities_deleted', activities_deleted
  );
end;
$$;

-- Callable only by logged-in users (the in-function guard narrows to
-- owner/admin); never by the anon role.
revoke all on function public.purge_all_leads() from public, anon;
grant execute on function public.purge_all_leads() to authenticated;
