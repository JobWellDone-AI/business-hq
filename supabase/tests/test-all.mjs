// Runs every SQL test plan; each plan gets a fresh database.
// A plan = migrations to apply first, then files to run in order (tests,
// seeds, or a later migration that needs data in place before it runs).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const migrations = readdirSync("../migrations").filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort().map((f) => `../migrations/${f}`);
const upTo = (n) => migrations.filter((f) => Number(f.match(/(\d{4})_/)[1]) <= n);

// Plans through 0017 run on the engine as it was, before 0018 made sign-ups
// invite-only: they create several users with no invites.
const engine = upTo(17);
// Plans for 0018 behavior run on the original schema it was written against;
// 0019 (generic business model) has its own plan below.
const beforeBusinessModel = upTo(18);
// 0019's test checks the starter seeds as shipped, so it stops before the
// business's own migrations (0021+), which may rename or replace them.
const shipped = upTo(20);

// The names the app finds by label, read from src/lib/seedNames.ts so the test
// and the app can't drift: written as a temp table for app_names.test.sql.
const seedNamesSql = (() => {
  const src = readFileSync("../../src/lib/seedNames.ts", "utf8");
  const block = (key) => {
    const m = src.match(new RegExp(`\\b${key}:\\s*\\{([^}]*)\\}`));
    if (!m) throw new Error(`seedNames.ts: no ${key} block`);
    return [...m[1].matchAll(/:\s*"([^"]+)"/g)].map((x) => x[1]);
  };
  const pipeline = src.match(/salesPipeline:\s*"([^"]+)"/)?.[1];
  if (!pipeline) throw new Error("seedNames.ts: no salesPipeline");
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const rows = [
    ["pipeline", pipeline],
    ...block("stages").map((n) => ["stage", n]),
    ...block("cadences").map((n) => ["cadence", n]),
    ...block("dispositions").map((n) => ["disposition", n]),
    ...block("taskTypes").map((n) => ["task_type", n]),
  ];
  const file = join(tmpdir(), "crm-app-names.sql");
  writeFileSync(file, `create temp table app_names (kind text, name text);\ninsert into app_names values\n${rows
    .map(([k, n]) => `(${q(k)}, ${q(n)})`).join(",\n")};\ncreate temp table app_pipeline as select ${q(pipeline)}::text as name;\n`);
  return file;
})();

const plans = [
  { name: "0006 follow-up engine", before: engine, run: ["0006_followup_engine.test.sql"] },
  { name: "0007 lead ingest", before: engine, run: ["0007_lead_ingest.test.sql"] },
  { name: "RLS + grants", before: engine, run: ["rls_and_grants.test.sql"] },
  { name: "0008 pipelines (seeded)", before: upTo(7), run: ["0008_seed.sql", "../migrations/0008_pipelines.sql", "0008_pipelines.test.sql"] },
  { name: "0010 pipeline card fields", before: engine, run: ["../migrations/0010_pipeline_card_fields.sql", "0010_pipeline_card_fields.test.sql"] },
  { name: "0011 delete proposals + activities", before: engine, run: ["../migrations/0011_delete_proposals_activities.sql", "0011_delete_proposals_activities.test.sql"] },
  { name: "0013 automations builder", before: engine, run: ["0013_automations_builder.test.sql"] },
  { name: "0015 lead notes", before: engine, run: ["0015_lead_notes_activity.test.sql"] },
  { name: "0012 proposal ↔ activity link (seeded)", before: upTo(11), run: ["0012_seed.sql", "../migrations/0012_proposal_activity_link.sql", "../migrations/0012_proposal_activity_link.sql", "0012_proposal_activity_link.test.sql"] },
  { name: "0014 appointments", before: engine, run: ["0014_appointments.test.sql"] },
  { name: "0016 reporting views", before: engine, run: ["0016_reporting_views.test.sql"] },
  { name: "0017 deal last activity", before: engine, run: ["0017_deal_last_activity.test.sql"] },
  { name: "0017 backfill + re-run (seeded)", before: upTo(16), run: ["0017_seed.sql", "../migrations/0017_deal_last_activity.sql", "../migrations/0017_deal_last_activity.sql", "0017_backfill.test.sql"] },
  { name: "RLS + grants (with 0018)", before: beforeBusinessModel, run: ["rls_and_grants.test.sql"] },
  { name: "0018 invite-only team", before: beforeBusinessModel, run: ["0018_invite_only_team.test.sql"] },
  { name: "0019 business model + lead intake", before: shipped, run: ["0019_business_model.test.sql"] },
  { name: "0020 phone add-on: calls (all migrations)", before: migrations, run: ["0020_phone_calls.test.sql"] },
  { name: "0020 phone add-on: texting + team numbers (all migrations)", before: migrations, run: ["0020_phone_texting.test.sql", "0020_phone_guards.test.sql"] },
  { name: "0020 phone add-on: missed calls (all migrations)", before: migrations, run: ["0020_phone_inbox.test.sql"] },
  { name: "Names the app depends on (all migrations)", before: migrations, run: [seedNamesSql, "app_names.test.sql"] },
  { name: "Team roles guard (all migrations)", before: migrations, run: ["team_roles.test.sql"] },
  { name: "Team hardening: invites, profiles, ingest (all migrations)", before: migrations, run: ["team_hardening.test.sql"] },
  { name: "RLS + grants (all migrations)", before: migrations, run: ["rls_and_grants.test.sql"] },
  { name: "0018 invite-only team (all migrations)", before: migrations, run: ["0018_invite_only_team.test.sql"] },
  { name: "0018 upgrade with an existing team", before: engine, run: ["0018_seed.sql", "../migrations/0018_invite_only_team.sql", "0018_upgrade.test.sql"] },
];

let failed = 0;
for (const p of plans) {
  try {
    const out = execFileSync("node", ["run.mjs", ...p.before, "--", ...p.run], { encoding: "utf8" });
    const ok = !/FAIL/.test(out);
    console.log(`${ok ? "PASS" : "FAIL"}  ${p.name}`);
    if (!ok) {
      failed++;
      console.log(out.split("\n").filter((l) => /FAIL|^\s{2}\S/.test(l)).join("\n"));
    }
  } catch (e) {
    failed++;
    console.log(`FAIL  ${p.name}\n${(e.stdout ?? "").split("\n").filter((l) => /FAIL|^\s{2}\S/.test(l)).join("\n")}`);
  }
}
// The 0018 guard: the migration must fail on a login with no profile, and leave no trace.
{
  const out = (() => {
    try {
      return execFileSync("node", ["run.mjs", ...engine, "--", "0018_guard.test.sql", "../migrations/0018_invite_only_team.sql"], { encoding: "utf8" });
    } catch (e) {
      return e.stdout ?? "";
    }
  })();
  const ok = /would be locked out: orphan@test/.test(out);
  console.log(`${ok ? "PASS" : "FAIL"}  0018 guard stops on a login with no profile`);
  if (!ok) {
    failed++;
    console.log(out.split("\n").slice(-6).join("\n"));
  }
}
console.log(failed ? `\n${failed} plan(s) failed` : "\nall SQL test plans passed");
process.exit(failed ? 1 : 0);
