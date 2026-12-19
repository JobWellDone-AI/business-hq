# Independent check

Run before go-live (setup Phase 7) and before merging any change that touches the database,
sign-in, team permissions or money fields. Check work you didn't do: assume nothing is right
until you've seen it. **Don't edit files**; report.

Read `AGENTS.md`, then report **pass / fail / couldn't check** for each item, with the evidence
(the command and the relevant line of output).

## Code and data
1. `npm run build` passes and `cd supabase/tests && npm test` passes.
2. `git ls-files` has no `.env`, `.env.setup`, CSV/XLSX, export, backup or key file, and
   `.vercelignore` still lists `.env` and `.env.*`. Search
   tracked files for `service_role`, `sb_secret_`, `SUPABASE_DB_PASSWORD=`, `INGEST_SECRET=`
   followed by a real value, and for JWTs other than in `.env.example` (`git grep -n "eyJ"`).
3. Nothing under `src/` reads a secret; the only `VITE_` variables are the Supabase URL and the
   anon / publishable key.
4. `gh repo view --json visibility` says `PRIVATE`.

## Live project (refs and URLs are in `setup/PROGRESS.md`)
5. `npx supabase migration list --remote --password "$SUPABASE_DB_PASSWORD"` (loaded from
   `.env.setup` in the same command) shows every local migration applied, none missing.
6. `npx supabase db query --remote --read-only "select jobname, active from cron.job"` shows
   both `crm-` jobs active.
7. `select email, role, is_active from profiles` shows the owner, and nobody unexpected.
8. A stranger can't sign up: POST `https://<ref>.supabase.co/auth/v1/signup` with the anon key
   in the `apikey` header and a made-up email + password. Expect an error, and no new profile.
9. The anon key alone reads nothing: GET `https://<ref>.supabase.co/rest/v1/deals?select=id`
   and `.../contacts?select=id` with only the anon key return `[]` or an error.
10. The production URL loads, shows the business's app name, and the sign-in page works.
11. `supabase/config.toml`'s `site_url` is the production URL (invite and reset links land there).

## Fits the business
12. The pipelines, stages, lists and custom fields in the database match the confirmed
    `setup/BUSINESS_PROFILE.md` (`select name from pipelines`, stages, `lookup_values`,
    `field_definitions`). List any mismatch.

End with one line: **Ready**, or **Not ready** and what blocks it. Be plain about what you
couldn't check.
