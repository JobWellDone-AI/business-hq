# Customize the CRM from the business profile

Used in setup Phase 2 (by the `customizer` subagent in Claude Code, or by you directly in any
other tool). Read `AGENTS.md` and the confirmed `setup/BUSINESS_PROFILE.md` first. Change only
what the profile calls for: a working CRM today beats a perfect one next week. Big feature
requests stay in the profile's "Changes requested" for after go-live.

The database is empty during setup, so starter rows can be deleted. **After go-live**, archive
(`is_archived = true`) instead of deleting, and put changes in the next numbered migration.

## 1. Names, look and switches: `src/lib/brand.ts`, `index.html`, `src/index.css`

- `APP_NAME`, `COMPANY_NAME`, `TAGLINE`; `<title>` in `index.html`.
- Leave `LICENSE` as it is: the MIT License asks that its notice stays with every copy. The
  owner's own changes are theirs.
- `NAV_LABELS`: the menu words, also used as page headings ("Deals" → "Jobs").
- `USE_COMPANIES`: `false` if they sell only to people/households.
- `CURRENCY` / `LOCALE` (e.g. `"GBP"` / `"en-GB"`), `DEFAULT_TERM_MONTHS` for monthly pricing.
- Logo: have the owner drop their file (SVG or PNG, about 3:1 wide) into `public/`, then set
  `LOGO_URL = "/logo.png"`. Never invent a logo. Recolor `public/favicon.svg` to their color,
  or replace it with a square version of the logo.
- Brand color: in `src/index.css`, set `--color-accent` (a light or bright shade: it always
  carries dark text) and, for buttons and links, override the `--color-emerald-*` shades with
  their color's scale. **White text on `emerald-600` must reach 4.5:1 contrast** (compute it;
  the shipped 600 is `#047857`). Hover uses 700, so make it darker still.
- `ROLE_LABELS` in `src/lib/seedNames.ts` if they call team members something else.
- Appointment kinds: labels in `APPOINTMENT_TYPES` (`src/lib/appointments.ts`). Keep all five
  entries and their `value`s (fixed by migration 0014); rename labels, reorder freely. A kind they
  don't use can stay as is.

## 2. Starter data: `supabase/migrations/0021_my_business.sql`

One migration, with the standard header and `begin; … commit;` (see `AGENTS.md`). Use only what
the profile needs from these patterns:

```sql
-- 0021_my_business.sql
-- WHAT: <business>'s pipelines, lists, call outcomes, cadences and custom fields.
-- WHY: setup interview (setup/BUSINESS_PROFILE.md).
-- ROLLBACK: rows only; edit them in Settings, or reverse with the next migration.
begin;

-- Lists: replace a starter list
delete from lookup_values where category = 'service';
insert into lookup_values (category, label, sort_order, is_default) values
('service', 'Kitchen remodel', 10, true),
('service', 'Bathroom remodel', 20, true),
('service', 'Other', 90, true);
-- categories: service, industry, lead_source, task_type, lead_temperature, priority

-- Stages: rename, add, remove
update pipeline_stages set label = 'Estimate sent'
 where label = 'Proposal sent' and pipeline_id = (select id from pipelines where name = 'Sales');
insert into pipeline_stages (pipeline_id, label, sort_order, is_won, is_lost, is_contract)
select id, 'Site visit booked', 35, false, false, false from pipelines where name = 'Sales';
delete from pipeline_stages
 where label = 'Repeat customer' and pipeline_id = (select id from pipelines where name = 'Customers');

-- A pipeline: rename, or drop one they don't need (no deals yet)
update pipelines set name = 'Jobs' where name = 'Customers';

-- Call outcomes (the buttons in Follow-Up)
update dispositions set label = 'Left voicemail' where label = 'Left VM';
insert into dispositions (label, hotkey, color, sort_order, counts_as_attempt, counts_as_contact,
                          counts_as_conversation, actions) values
('Sent a DM', '8', '#6366f1', 80, true, false, false, '[{"type":"advance_cadence"}]');
-- action types: advance_cadence, end_cadence {reason}, enroll_cadence {cadence_id}, park {days},
-- move_stage {pipeline, stage}, create_task {title, offset_days, task_type}, add_tag {tag},
-- notify {title}, mark_phone {status}

-- Cadence: replace the Standard follow-up steps. Keep task type 'Follow Up' (the dashboard counts
-- follow-ups by it); the channel says call, text or email.
delete from cadence_steps where cadence_id = (select id from cadences where name = 'Standard follow-up');
insert into cadence_steps (cadence_id, step_no, offset_days, channel, task_type_id, title)
select c.id, v.step_no, v.offset_days, v.channel,
       (select id from lookup_values where category = 'task_type' and label = 'Follow Up'), v.title
from cadences c,
     (values (1, 0, 'call', 'Call the same day'),
             (2, 2, 'email', 'Follow-up email'),
             (3, 7, 'call', 'Call — week 1')) as v(step_no, offset_days, channel, title)
where c.name = 'Standard follow-up';
-- channel: call, sms, email, task

-- Custom fields (entity: company, contact, deal; type: text, number, date, select,
-- multiselect, bool, url; key: lowercase_with_underscores; options only for select types)
insert into field_definitions (entity, key, label, field_type, options, sort_order) values
('deal', 'event_date', 'Event date', 'date', '[]', 10),
('deal', 'roof_type', 'Roof type', 'select', '["Shingle", "Metal", "Tile", "Flat"]', 20);

commit;
```

Rules of thumb:
- **Custom fields go on the deal** unless they describe the company or person across many
  deals (a company's fleet size, a person's birthday). Deal fields are the ones you can filter on,
  use in automation conditions and fill from web forms.
- **Stage flags:** `is_won` = the sale is made (counts as won revenue); `is_lost` = closed, not
  won; `is_contract` = committed (signed / booked; counts as committed in forecasts). A won stage
  normally has `is_won` and `is_contract`.
- **Rename rather than delete** a stage that a lead route points at: the fallback route sends web
  leads to the Sales pipeline's first stage (New lead).
- Keep the lead source **Website**: web leads that name no source are filed under it.
- Keep task types **Follow Up** and **Meeting** (the Appointment Set outcome creates one).

### Names the code depends on

`src/lib/seedNames.ts` lists the pipeline, stages, cadences, call outcome and task type the app
finds by name. The test suite reads that file and fails if any name is missing after your
migration, or if a call outcome or rule moves deals to a stage (or makes a task type) that
doesn't exist. Each stage entry has a **job**; map it by meaning, not position:

| Entry | Job | Used by |
|---|---|---|
| `qualified` | worth pursuing; a proposal/quote is the next step | "Proposals to make" tile, Appointment Set outcome, "Qualified lead → notify" template |
| `negotiating` | a countered proposal is being worked out | "Proposal countered" template |
| `won` | the sale is made | "Won → start the work" template |
| `nurture` | not now, check back later | Drip templates |
| `notAFit` | disqualified | Lead quality chart, Not Interested outcome |

- Renaming one: change the migration and `seedNames.ts`, and any call outcome whose
  `move_stage` action names it (Not Interested → Not a fit, Appointment Set → Qualified).
- They don't have that step: point the entry at the stage that does that job (two entries may
  share one; e.g. no negotiation step → `negotiating` = their quote stage), update the outcomes'
  actions, then remove the stage.

## 3. Wording inside pages (only if they asked for different words)

`NAV_LABELS` already covers the menu and page headings, which is often enough: ask before going
further. For words inside pages ("deal" → "job", "proposal" → "estimate"):

- Find candidates with `grep -rnE "\b[Dd]eals?\b" src --include=*.tsx`, then change **visible
  text only**: JSX text, `label=`, `placeholder=`, `title=`, button text, messages.
- Never rename routes, database columns, types, variables, file names, or CSV column headers
  (`LEAD_SHEET_HEADERS`, `TARGETS` in `importDeals.ts`, the `Company:/Contact:/Deal:` prefixes
  in `customHeader()`): imports and exports depend on them.
- Strings that double as keys change on both sides: deal tab names (`TABS` and the
  `tab === "…"` checks in `DealDetail.tsx`) and `TRIGGER_CATEGORIES` and each trigger's
  `category`. Both are typed, so the build catches a half rename.
- Keep capitalization patterns, then run the build.

## 4. Check

1. `npm run build` passes.
2. `cd supabase/tests && npm test` passes (it runs your migration after all the others, and
   checks security policies and the names above). If you added columns or tables (not just
   rows): add a test plan, then `npm run types`.
3. During setup, don't commit: Phase 3 creates the repository with these changes in its first
   commit. After go-live, commit on a branch (see `AGENTS.md`, Shipping).

Then tell the owner in plain English what changed (a short list, not a diff), and anything
from the profile you left for later, and why.
