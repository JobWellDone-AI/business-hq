import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { customHeader, fetchFieldDefinitions, fieldOptions, type FieldDefinition } from "../lib/contacts";
import { inputCls } from "./ui";

const TYPES = ["text", "number", "date", "select", "multiselect", "bool", "url"] as const;
const TYPE_LABEL: Record<string, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Dropdown",
  multiselect: "Multi-select",
  bool: "Yes / No",
  url: "Link",
};

/** label → stable jsonb key. The key never changes after creation, so
 *  renaming a field keeps its stored values. */
function toKey(label: string): string {
  const k = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(k) ? k : `f_${k}`;
}

export default function CustomFieldManager({ userId }: { userId: string }) {
  const [entity, setEntity] = useState<"company" | "contact" | "deal">("company");
  const [defs, setDefs] = useState<FieldDefinition[]>([]);
  const [label, setLabel] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("text");
  const [options, setOptions] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setDefs(await fetchFieldDefinitions());
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const mine = defs.filter((d) => d.entity === entity);
  const active = mine.filter((d) => !d.is_archived);
  const archived = mine.filter((d) => d.is_archived);
  const needsOptions = type === "select" || type === "multiselect";

  async function run(op: PromiseLike<{ error: { message: string } | null }>) {
    setError(null);
    const { error } = await op;
    if (error)
      setError(error.message.includes("duplicate key") ? "A field with that name already exists (it may be archived)." : error.message);
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const l = label.trim();
    if (!l) return;
    const maxOrder = Math.max(0, ...mine.map((d) => d.sort_order));
    await run(
      supabase.from("field_definitions").insert({
        entity,
        key: toKey(l),
        label: l,
        field_type: type,
        options: needsOptions ? options.split(",").map((o) => o.trim()).filter(Boolean) : [],
        sort_order: maxOrder + 10,
        created_by: userId,
        updated_by: userId,
      })
    );
    setLabel("");
    setOptions("");
  }

  const update = (id: string, patch: Partial<FieldDefinition>) =>
    run(supabase.from("field_definitions").update({ ...patch, updated_by: userId }).eq("id", id));

  async function move(index: number, dir: -1 | 1) {
    const a = active[index];
    const b = active[index + dir];
    if (!a || !b) return;
    await Promise.all([
      supabase.from("field_definitions").update({ sort_order: b.sort_order }).eq("id", a.id),
      supabase.from("field_definitions").update({ sort_order: a.sort_order }).eq("id", b.id),
    ]);
    await load();
  }

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Custom fields</h2>
      <p className="mt-1 text-sm text-slate-500">
        Extra fields on companies, contacts or deals. Each one becomes a column in the lead sheet (e.g. “{customHeader({ entity, label: "CRM they use" })}”)
        and re-imports automatically. Archiving hides a field but keeps its data.
      </p>

      <div className="mt-4 flex gap-1">
        {(["company", "contact", "deal"] as const).map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => setEntity(e)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium capitalize ${
              entity === e ? "bg-accent text-ink font-semibold" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
            }`}
          >
            {e} fields
          </button>
        ))}
      </div>

      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {active.map((d, i) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <div className="flex flex-col">
              <button type="button" onClick={() => void move(i, -1)} disabled={i === 0} className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move up">
                ▲
              </button>
              <button type="button" onClick={() => void move(i, 1)} disabled={i === active.length - 1} className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move down">
                ▼
              </button>
            </div>
            <input
              key={d.label}
              defaultValue={d.label}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== d.label) void update(d.id, { label: v });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputCls} mt-0 flex-1 border-transparent hover:border-slate-300`}
            />
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{TYPE_LABEL[d.field_type]}</span>
            {(d.field_type === "select" || d.field_type === "multiselect") && (
              <input
                key={fieldOptions(d).join(",")}
                defaultValue={fieldOptions(d).join(", ")}
                onBlur={(e) => {
                  const next = e.target.value.split(",").map((o) => o.trim()).filter(Boolean);
                  if (next.join(",") !== fieldOptions(d).join(",")) void update(d.id, { options: next });
                }}
                placeholder="options, comma-separated"
                className={`${inputCls} mt-0 w-56 text-xs`}
              />
            )}
            <button type="button" onClick={() => void update(d.id, { is_archived: true })} className="text-xs text-slate-400 hover:text-red-600">
              Archive
            </button>
          </li>
        ))}
        {active.length === 0 && <li className="px-3 py-4 text-sm text-slate-400">No {entity} fields yet.</li>}
      </ul>

      <form onSubmit={(e) => void add(e)} className="mt-3 flex flex-wrap gap-2">
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Field name…" className={`${inputCls} mt-0 flex-1`} />
        <select value={type} onChange={(e) => setType(e.target.value as (typeof TYPES)[number])} className={`${inputCls} mt-0 w-36`}>
          {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        {needsOptions && (
          <input value={options} onChange={(e) => setOptions(e.target.value)} placeholder="Options, comma-separated" className={`${inputCls} mt-0 w-56`} />
        )}
        <button type="submit" disabled={!label.trim()} className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          Add
        </button>
      </form>

      {archived.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-500">Archived ({archived.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
            {archived.map((d) => (
              <li key={d.id} className="flex items-center justify-between px-3 py-2 text-sm text-slate-400">
                <span className="line-through">{d.label}</span>
                <button type="button" onClick={() => void update(d.id, { is_archived: false })} className="text-xs text-emerald-700 hover:underline">
                  Unarchive
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
