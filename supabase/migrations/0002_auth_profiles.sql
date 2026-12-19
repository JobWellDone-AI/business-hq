-- ============================================================
-- 0002: auth ↔ profiles wiring
-- Run AFTER 0001_schema_v2.sql, in the Supabase SQL editor.
-- ============================================================

-- Auto-create a profiles row whenever an auth user is created
-- (dashboard "Add user", app signup, or invite).
-- Role comes from signup metadata but is capped at 'va' / 'admin':
-- 'owner' can never be granted through signup — only manually via SQL
-- or by an existing owner editing the profile.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.email),
    new.email,
    case
      when new.raw_user_meta_data->>'role' in ('va', 'admin')
        then new.raw_user_meta_data->>'role'
      else 'va'
    end
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Postgres views run as their creator by default, which would let the
-- view bypass RLS on the underlying tables. Make it run as the caller.
alter view public.deal_financials set (security_invoker = on);
