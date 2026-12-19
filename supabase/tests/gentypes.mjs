// Usage: node gentypes.mjs <out> <migration.sql>...
// Emits the `Tables: { ... }` body for every public table, in the hand-written
// database.types.ts format (Row / Insert / Update / Relationships). When <out>
// is database.types.ts, the Tables block is replaced in place (Views and
// Functions there are typed by hand and kept); otherwise the body is written.
import { PGlite } from "@electric-sql/pglite";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { readFileSync, writeFileSync } from "node:fs";

const [out, ...migrations] = process.argv.slice(2);
const db = new PGlite({ extensions: { uuid_ossp } });
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  create or replace function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
  create role authenticated; create role anon; create role service_role;
`);
for (const f of migrations) await db.exec(readFileSync(f, "utf8"));

const order = [
  "profiles", "lookup_values", "companies", "contacts", "deals",
  "deal_contacts", "tasks", "activities", "proposals", "documents",
  "contact_phones", "contact_emails", "pipelines", "pipeline_stages", "tags", "contact_tags",
  "deal_tags", "field_definitions",
];
const { rows: tbls } = await db.query(
  `select table_name from information_schema.tables
   where table_schema = 'public' and table_type = 'BASE TABLE'`);
const all = tbls.map((t) => t.table_name);
const tables = [...order.filter((t) => all.includes(t)), ...all.filter((t) => !order.includes(t)).sort()];

const tsType = (dt) =>
  ({ ARRAY: "string[]", boolean: "boolean", jsonb: "Json", json: "Json", integer: "number", bigint: "number",
     smallint: "number", numeric: "number", real: "number", "double precision": "number" })[dt] ?? "string";

let s = "";
for (const t of tables) {
  const { rows: cols } = await db.query(
    `select column_name, data_type, is_nullable, column_default, is_generated
     from information_schema.columns where table_schema = 'public' and table_name = $1
     order by ordinal_position`, [t]);
  const { rows: fks } = await db.query(
    `select con.conname, array_agg(a.attname order by k.ord) as cols, cl2.relname as ref,
            array_agg(a2.attname order by k.ord) as refcols
     from pg_constraint con
     join pg_class cl on cl.oid = con.conrelid
     join pg_class cl2 on cl2.oid = con.confrelid
     join pg_namespace n2 on n2.oid = cl2.relnamespace
     cross join lateral unnest(con.conkey, con.confkey) with ordinality as k(attnum, fattnum, ord)
     join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
     join pg_attribute a2 on a2.attrelid = con.confrelid and a2.attnum = k.fattnum
     where con.contype = 'f' and cl.relname = $1 and n2.nspname = 'public'
     group by con.conname, cl2.relname order by con.conname`, [t]);
  const row = cols.map((c) => `          ${c.column_name}: ${tsType(c.data_type)}${c.is_nullable === "YES" ? " | null" : ""};`);
  const writable = cols.filter((c) => c.is_generated !== "ALWAYS");
  const ins = writable.map((c) => {
    const opt = c.is_nullable === "YES" || c.column_default != null;
    return `          ${c.column_name}${opt ? "?" : ""}: ${tsType(c.data_type)}${c.is_nullable === "YES" ? " | null" : ""};`;
  });
  const upd = writable.map((c) => `          ${c.column_name}?: ${tsType(c.data_type)}${c.is_nullable === "YES" ? " | null" : ""};`);
  const rel = fks.map((f) => `          {
            foreignKeyName: "${f.conname}";
            columns: [${f.cols.map((c) => `"${c}"`).join(", ")}];
            isOneToOne: false;
            referencedRelation: "${f.ref}";
            referencedColumns: [${f.refcols.map((c) => `"${c}"`).join(", ")}];
          },`);
  s += `      ${t}: {
        Row: {
${row.join("\n")}
        };
        Insert: {
${ins.join("\n")}
        };
        Update: {
${upd.join("\n")}
        };
        Relationships: ${rel.length ? `[\n${rel.join("\n")}\n        ]` : "[]"};
      };
`;
}
if (out.endsWith("database.types.ts")) {
  const file = readFileSync(out, "utf8");
  const start = file.indexOf("    Tables: {\n");
  const end = file.indexOf("    };\n    Views: {");
  if (start < 0 || end < start) throw new Error(`${out}: Tables block not found`);
  writeFileSync(out, file.slice(0, start + "    Tables: {\n".length) + s + file.slice(end));
} else {
  writeFileSync(out, s);
}
console.log(`${tables.length} tables → ${out}`);
