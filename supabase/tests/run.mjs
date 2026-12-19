// Usage: node run.mjs <migration.sql>... [-- <test.sql>...]
// Applies migrations to a fresh in-memory PGlite with a minimal Supabase auth stub,
// then runs test files and prints each statement's result rows.
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const sep = args.indexOf("--");
const migrations = sep === -1 ? args : args.slice(0, sep);
const tests = sep === -1 ? [] : args.slice(sep + 1);

const db = new PGlite({ extensions: { uuid_ossp } });

await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create or replace function auth.role() returns text language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated') $$;
  create role authenticated; create role anon; create role service_role;
`);

for (const f of migrations) {
  try {
    await db.exec(readFileSync(f, "utf8"));
    console.log(`OK   ${f}`);
  } catch (e) {
    console.log(`FAIL ${f}\n  ${e.message}${e.position ? ` (pos ${e.position})` : ""}`);
    process.exit(1);
  }
}

for (const f of tests) {
  console.log(`\n== ${f}`);
  try {
    const results = await db.exec(readFileSync(f, "utf8"));
    for (const r of results) if (r.rows.length) console.table(r.rows);
  } catch (e) {
    console.log(`TEST FAIL ${f}\n  ${e.message}`);
    process.exit(1);
  }
}
