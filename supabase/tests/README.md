# SQL tests (PGlite)

Applies every migration in `../migrations` to a fresh in-memory Postgres
([PGlite](https://pglite.dev), Postgres compiled to WASM — no Docker, no local
Postgres), with a minimal stub of Supabase's `auth` schema, then runs each
`*.test.sql`. Each test raises on the first failed check and ends with a
`… PASSED` row.

```sh
cd supabase/tests
npm install
npm test
```

| Test | Covers |
|---|---|
| `0006_followup_engine.test.sql` | stage history, missing-next-step, tag rule → cadence (next-date rule), re-entry block, dispositions (advance / mark phone / park → daily unpark), failing action logged without blocking, recursion guard, move_stage by name, `deal_matches`, `purge_all_leads` still clean |
| `0007_lead_ingest.test.sql` | tag splitting, APN normalization, create, replay = duplicate, phone-format match, APN co-owner link, fill-blanks-only, validation, legacy phone/email columns |
| `0016_reporting_views.test.sql` | each reporting view's numbers on seeded deals (proposals, follow-up, cracks, weekly No Deal % = `kpi_stage_weekly`), deleted deals excluded, `reporting_reader` reads every view but no table, `authenticated` / `anon` locked out |
| `0018_invite_only_team.test.sql` | strangers refused, invite roles, one-use invites, every table covered, deactivated users see nothing |
| `0018_upgrade.test.sql` | 0018 applied over an existing team: nobody loses access, data unchanged, already-deactivated users locked out. A separate check in `test-all.mjs` confirms the guard stops on a login with no profile |
| `rls_and_grants.test.sql` | the whole engine run **as `authenticated`** with RLS on and Supabase-style grants; `anon` locked out of the RPCs and data |

Run a single file: `node run.mjs ../migrations/0*.sql -- 0007_lead_ingest.test.sql`.

## Regenerating `src/lib/database.types.ts`

`gentypes.mjs` emits the `Tables: { … }` block from the migrated schema in the
same format as the hand-maintained file (Row / Insert / Update / Relationships).
`npm run types` writes it to `/.types-tables.tmp.ts` at the repo root; paste it
over the `Tables` section. Views and Functions are still typed by hand. Once the
Supabase CLI is linked, `supabase gen types typescript` replaces all of this.
