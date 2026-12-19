# Business HQ: instructions for the AI assistant

A CRM (leads, customers, follow-ups, pipelines, tasks, calendar, automations) that any small
business can make its own. The person you're working with **owns a business and is not a
developer**. Explain things in plain English, do the technical work yourself, and only ask them
to do what needs their own eyes, decision or login.

This file is read by Claude Code, Codex and other coding agents. `CLAUDE.md` just points here.

## First: is setup finished?

Read `setup/PROGRESS.md`. If any required step is unchecked, the owner is mid-setup: follow
`setup/PLAYBOOK.md` from the first unchecked step, whatever words they used to start ("set up
my CRM", "continue", "hi"). Tick boxes and add notes in `setup/PROGRESS.md` after every step, so
a new session can pick up where this one stopped.

Once setup is done, treat every request as a change to a live business system (see Shipping).

## How to work with the owner

- **Do it, don't describe it.** Run commands, read errors, fix them. Hand over only what needs
  their eyes or login, and say exactly what to click.
- **One ask at a time**, in a sentence or two. Say what you're doing and why, without jargon.
- **Never ask them to paste a password, token or key into chat**, and never print one. Use the
  browser sign-in flows, generate secrets yourself, and keep them in `.env` / `.env.setup`
  (both git-ignored).
- **Decisions are theirs.** Money (paid plans), what goes public, deleting data, and anything
  the profile doesn't settle: ask. Everything technical: decide, then tell them briefly.
- **Usage limits.** AI plans have them. If one is close, finish the current step, update
  `setup/PROGRESS.md` and say where things stand.

## Helpers

| Job | Claude Code | Any other agent |
|---|---|---|
| Tailor the CRM to the business profile | `customizer` subagent (`.claude/agents/`) | follow `setup/CUSTOMIZE.md` |
| Independent check before go-live or merging | `qa-reviewer` subagent | follow `setup/QA.md` in a **fresh** session or thread |

## Stack

React 19 + TypeScript + Tailwind v4 + TanStack Table, built with Vite. Supabase (Postgres,
sign-in, realtime, edge functions) is the only backend; the browser talks to it directly with
`@supabase/supabase-js`. Hosted on Vercel, code on GitHub: **pushing to `main` deploys production.**

| Path | What |
|---|---|
| `src/lib/brand.ts` | App/company name, tagline, logo, menu labels, `USE_COMPANIES`, currency/locale, default term, `IN_APP_PHONE` |
| `src/lib/seedNames.ts` | Pipelines, stages, cadences, call outcomes and task types the code finds by name; role labels |
| `src/index.css` | Theme colors (`accent`, `ink`, `canvas`, `spark`) and overrides of Tailwind's `emerald` scale (the primary color) |
| `src/pages/` | One file per top-menu page. `deal/` = deal tabs, `deals-views/` = board and calendar, `dashboard/`, `automations/`, `followup/` |
| `src/components/` | Shared UI (`ui.tsx`: `inputCls`, `fmtMoney`), `QuickAdd`, `PipelineManager`, `FilterBuilder`, `ActionsEditor` |
| `src/lib/` | `deals.ts` (list/detail queries, `dealLabel`), `filters.ts`, `followup.ts`, `actions.ts`, `automationRegistry.ts` (triggers, templates), `importDeals.ts` + `leadSheet.ts` (CSV round trip), `appointments.ts`, `database.types.ts` |
| `supabase/migrations/` | Numbered SQL. `0018` = invite-only team security, `0019` = business model + starter data + `ingest_lead()`, `0020` = phone add-on tables (unused until it's on) |
| `supabase/tests/` | SQL test suite that runs without a server (own `package.json`) |
| `supabase/functions/` | `lead-ingest` (website forms / Zapier → CRM), `calendar-sync` (Google Calendar), `twilio-*` (phone add-on). `README.md` has deploy steps; never deploy the `twilio-*` ones outside `setup/PHONE.md` |
| `supabase/cron.sql` | Background schedule for automations (pg_cron); run once per project |
| `setup/` | Playbook, progress, business profile, customize + QA procedures |

## Commands

```sh
npm run dev                              # http://localhost:1420, needs .env
npm run build                            # tsc -b + vite build: run before every commit
npm run lint                             # oxlint; only-export-components warnings are known
cd supabase/tests && npm i && npm test   # all migrations + SQL behavior tests
cd supabase/tests && npm run types       # rewrite the Tables block of src/lib/database.types.ts from the migrations
npx supabase db push --remote --yes      # apply new migrations to the live project
```

There is no JS unit-test runner. Pure logic (e.g. `prepareRows` in `importDeals.ts`) can be
checked by bundling a scratch test with `node_modules/.bin/rolldown` and running it with node.

## Data model

- **companies** (optional) → **contacts** (people) → **deals** (one per opportunity or job) →
  **proposals** (quotes). Plus tasks, activities (calls, emails, notes), appointments, tags,
  and custom fields (`field_definitions` + a `custom_fields` jsonb on companies, contacts, deals).
- `USE_COMPANIES` in `brand.ts`: `true` for businesses that sell to businesses (or a mix: a
  deal's company is optional); `false` for businesses that sell to people (no Companies page,
  Quick Add and CSV import are person-first, the address lives on the contact).
- **Money:** `deals.one_time_amount`, `monthly_amount`, `term_months`; `total_value` is generated
  (one-time + monthly × term). Adding a proposal copies its price to the deal; deleting it falls
  back to the latest remaining proposal. Currency display comes from `brand.ts`.
- **Pipelines** (`deals.pipeline_id` / `stage_id`): starter pipelines **Sales** (default) and
  **Customers**. Won/lost/contract flags live on stages. `pipeline_stage_id` is a legacy column
  a trigger keeps in sync.
- **Time zone:** `business_time_zone()` = the owner's `profiles.time_zone` (fallback
  America/New_York). Automation waits and daily triggers use it.
- **Leads from outside** arrive through `ingest_lead(jsonb)` (via the `lead-ingest` function):
  matches an existing company/person, fills blanks only, places the deal with `lead_routes`,
  fires the `inbound_lead` automation trigger and logs to `inbound_events`.
- **Follow-up engine:** cadences (step lists), dispositions (call-outcome buttons with actions),
  automation rules (trigger → conditions → actions), `run_due_jobs()` / `run_daily_maintenance()`
  driven by pg_cron (`supabase/cron.sql`).

## Where each kind of change goes

| Change | Where |
|---|---|
| App name, company name, logo, menu words, B2B vs B2C, currency | `src/lib/brand.ts` (+ `<title>` in `index.html`, logo file in `public/`) |
| Colors | `src/index.css` `@theme` block (the comment there explains the scales) |
| Pipelines, stages, services, lead sources, industries, task types, call outcomes, cadence steps, custom fields, lead routes | a new migration, `supabase/migrations/0021_my_business.sql` (setup) or the next number (later). Owners can also change most of these in **Settings** and **Automations** themselves |
| A renamed name from `seedNames.ts` | the migration **and** `src/lib/seedNames.ts` **and** `supabase/tests/app_names.test.sql` |
| Appointment type labels | `APPOINTMENT_TYPES` in `src/lib/appointments.ts` (stored values are fixed by 0014) |
| Words inside pages ("Deal" → "Job") | the wording pass in `setup/CUSTOMIZE.md`: visible text only, never routes, columns or identifiers |
| A new field nothing calculates on | a custom field (`field_definitions`), not a new column |
| A new field that drives math, filters or automations | a column in a new migration + the UI + types + a test |

## Database rules

- **Never edit a migration that has been applied** to the live project. Add the next number.
- Each migration is numbered (`0021_…`), wrapped in `begin; … commit;`, starts with a header
  (what / why / rollback), and runs cleanly top to bottom on a fresh database.
- `pg-safeupdate` may be on: every `UPDATE`/`DELETE` needs a `WHERE`.
- Soft delete (`deleted_at`). Store inputs, derive the rest (generated columns, views, triggers).
  KPIs are views or functions, never hand-kept counters.
- **Every new table** needs RLS on, the starter policies spelled out per table (copy
  `0014_appointments.sql`; the SQL editor's RLS check can't see `execute format()` loops), and the restrictive `"active team only"` policy from 0018, or deactivated users keep
  access. `0018_invite_only_team.test.sql` fails if it's missing.
- New RPCs: `revoke … from public, anon`, grant `authenticated, service_role`, including helper
  functions they call. Functions used in index expressions must `set search_path = public`.
- After a schema change: add or extend a test in `supabase/tests` (add the plan to
  `test-all.mjs`), then `npm run types` in `supabase/tests` (Views and Functions in
  `database.types.ts` are typed by hand).
- Automation rules fire from triggers. A bulk insert should suppress them with
  `set_config('crm.automation_depth','3', true)`.
- The `reporting` schema's views run as their owner: never add `reporting` to the API's exposed
  schemas.
- A new automation trigger = a row in `automation_trigger_types` + its event source (table
  trigger, or `run_daily_maintenance()` if time-based) + an entry in `automationRegistry.ts`.

## App conventions

- PostgREST returns at most 1000 rows: page with `.range()` (see `fetchDealsList`).
- Show a deal with `dealLabel()` / `dealPlace()` and embed `DEAL_LABEL_FIELDS` (`lib/deals.ts`).
- Selects built from an interpolated string or cast `as unknown` aren't type-checked: a wrong
  column only fails at runtime. Check foreign-key names against the schema.
- `inputCls` includes `w-full mt-1`; for inline controls strip them instead of adding `w-auto`.
- The CSV importer and the lead-sheet export must keep round-tripping: every
  `LEAD_SHEET_HEADERS` entry must map back in `autoMapColumn()`.
- Don't hard-code the app or company name, currency or the seed names: use `brand.ts`,
  `formatMoney` / `fmtMoney` (`lib/money.ts`, `ui.tsx`) and `seedNames.ts`.
- Match the surrounding code's comment density and naming.

## Shipping changes (after setup)

1. Work on a branch, never directly on `main`.
2. `npm run build` and `cd supabase/tests && npm test` must pass.
3. Push and open a pull request (`gh pr create`). Vercel builds a preview link: show the owner
   what changed, in plain English, and let them click through it.
4. **Merging to `main` deploys production.** Merge only when the owner says so.
5. Apply migrations **before** merging UI that depends on them. Before a risky one, snapshot
   every table (`npx supabase db query --remote --yes --file <file>`), and drop that
   `backup_YYYYMMDD` schema once the change has proved itself: it's a full copy of customer data:
   ```sql
   do $$ declare t text; begin
     create schema if not exists backup_YYYYMMDD;
     for t in select tablename from pg_tables where schemaname = 'public' loop
       execute format('create table backup_YYYYMMDD.%I as table public.%I', t, t);
     end loop;
   end $$;
   ```

## Kit updates

The kit this CRM started from is the `upstream` remote. When the owner asks for updates (or a
security fix is announced): `git fetch upstream`, merge `upstream/main` into a branch, keep the
owner's customizations where they conflict, then ship it like any change. A new migration from
upstream that this project hasn't applied gets renamed to the next free number here (e.g. their
own run to `0023_…`, so upstream's file becomes `0024_…`) so numbers never collide.

## Secrets and customer data

- `.env`, `.env.setup` and anything holding a password or key stay out of git (`.gitignore`
  covers them, plus CSVs and exports) and out of Vercel uploads (`.vercelignore`: the Vercel
  CLI ignores `.gitignore`). Check `git status` before every commit.
- Only the public anon / publishable key goes in the browser (`VITE_` variables). The secret /
  service-role key, the database password and `INGEST_SECRET` never go in `src/`, a `VITE_`
  variable, a commit or the chat.
- Never commit customer data (CSV imports, exports, backups). Keep those outside this folder.
- The GitHub repo must stay **private**.

## Raise these before building (they're the owner's legal call, not yours)

- **Calling or texting leads** with an autodialer, prerecorded voice or bulk texts: consent and
  do-not-call rules (e.g. TCPA in the US) and carrier registration for business texting
  (A2P 10DLC). The CRM ships with click-to-call links; in-app calling and texting is an
  add-on that stays off until the owner asks (`setup/PHONE.md`).
- **Health, financial-account, children's or legal-case data:** this setup isn't certified for
  it (e.g. HIPAA needs a signed BAA and a paid Supabase plan). Store only what sales needs.
- **Customers in the EU/UK or California:** privacy laws give people rights to see and delete
  their data; pick a nearby Supabase region and keep deletion possible (soft delete + purge).
- **Marketing email:** unsubscribe and sender rules (e.g. CAN-SPAM, GDPR consent).
- Never store full card numbers or bank logins in any field.

## Known limits

- Every active team member can see and edit every record. Roles (`owner`, `admin`, and `va`,
  shown as "Team member") decide who manages Settings and the team; the database enforces the
  role and deactivation rules (0019 §13). There's no per-person record privacy.
- Supabase's built-in email only reaches people in the owner's Supabase organization, about 2
  an hour: teammates' "Forgot password" needs custom SMTP (playbook Phase 8), or reset it with
  the admin API.
- Free Supabase projects pause after a week without use and have no backups (Pro does both).
- Phone numbers are click-to-call links. Calling and texting from the browser is an add-on
  (`IN_APP_PHONE` in `brand.ts`, `setup/PHONE.md`: Twilio account + carrier registration).
  No email sending.
