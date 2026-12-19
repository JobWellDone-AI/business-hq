import { useEffect, useMemo, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";
import { inputCls } from "./ui";

type LookupValue = Tables<"lookup_values">;

const CATEGORIES: { key: string; label: string; hint: string }[] = [
  { key: "service", label: "Services", hint: "What you sell: products, services, packages…" },
  { key: "industry", label: "Industries", hint: "The company's trade: HVAC, dental, law…" },
  { key: "lead_temperature", label: "Lead Temperatures", hint: "Hot / Warm / Cold / Nurture…" },
  { key: "lead_source", label: "Lead Sources", hint: "Where companies come from" },
  { key: "task_type", label: "Task Types", hint: "Follow Up, Send proposal, Prep for call…" },
  { key: "priority", label: "Priorities", hint: "High / Medium / Low" },
];

export default function LookupManager() {
  const [cat, setCat] = useState(CATEGORIES[0].key);
  const [values, setValues] = useState<LookupValue[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const { data, error } = await supabase
      .from("lookup_values")
      .select("*")
      .order("sort_order");
    if (error) setError(error.message);
    else setValues(data);
  }

  useEffect(() => {
    void load();
  }, []);

  const active = useMemo(
    () => values.filter((v) => v.category === cat && !v.is_archived),
    [values, cat]
  );
  const archived = useMemo(
    () => values.filter((v) => v.category === cat && v.is_archived),
    [values, cat]
  );

  function friendlyError(msg: string): string {
    return msg.includes("duplicate key")
      ? "That name already exists in this category (it may be archived — check below)."
      : msg;
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label) return;
    setError(null);
    const maxOrder = Math.max(0, ...active.map((v) => v.sort_order));
    const { error } = await supabase.from("lookup_values").insert({
      category: cat,
      label,
      sort_order: maxOrder + 10,
    });
    if (error) {
      setError(friendlyError(error.message));
      return;
    }
    setNewLabel("");
    await load();
  }

  async function rename(id: string, label: string) {
    const trimmed = label.trim();
    const current = values.find((v) => v.id === id);
    if (!trimmed || !current || current.label === trimmed) return;
    setError(null);
    const { error } = await supabase
      .from("lookup_values")
      .update({ label: trimmed })
      .eq("id", id);
    if (error) setError(friendlyError(error.message));
    await load();
  }

  async function move(index: number, dir: -1 | 1) {
    const a = active[index];
    const b = active[index + dir];
    if (!a || !b) return;
    setError(null);
    const [ra, rb] = await Promise.all([
      supabase.from("lookup_values").update({ sort_order: b.sort_order }).eq("id", a.id),
      supabase.from("lookup_values").update({ sort_order: a.sort_order }).eq("id", b.id),
    ]);
    const err = ra.error ?? rb.error;
    if (err) setError(err.message);
    await load();
  }

  async function setArchivedFlag(id: string, is_archived: boolean) {
    setError(null);
    const { error } = await supabase
      .from("lookup_values")
      .update({ is_archived })
      .eq("id", id);
    if (error) setError(error.message);
    await load();
  }

  const activeCat = CATEGORIES.find((c) => c.key === cat)!;

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Customize dropdowns</h2>
      <p className="mt-1 text-sm text-slate-500">
        These values drive the dropdowns across the app. Archived values stay on
        existing records but disappear from new-record dropdowns.
      </p>

      <div className="mt-4 flex flex-wrap gap-1">
        {CATEGORIES.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setCat(c.key)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${
              cat === c.key
                ? "bg-emerald-600 text-white"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      <p className="mt-2 text-xs text-slate-400">{activeCat.hint}</p>

      {error && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {active.map((v, i) => (
          <li key={v.id} className="flex items-center gap-2 px-3 py-2">
            <div className="flex flex-col">
              <button
                type="button"
                onClick={() => void move(i, -1)}
                disabled={i === 0}
                className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25"
                aria-label="Move up"
              >
                ▲
              </button>
              <button
                type="button"
                onClick={() => void move(i, 1)}
                disabled={i === active.length - 1}
                className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25"
                aria-label="Move down"
              >
                ▼
              </button>
            </div>
            <input
              key={v.label}
              defaultValue={v.label}
              onBlur={(e) => void rename(v.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputCls} mt-0 flex-1 border-transparent hover:border-slate-300`}
            />
            <button
              type="button"
              onClick={() => void setArchivedFlag(v.id, true)}
              className="text-xs text-slate-400 hover:text-red-600"
            >
              Archive
            </button>
          </li>
        ))}
        {active.length === 0 && (
          <li className="px-3 py-4 text-sm text-slate-400">
            No active values — add one below.
          </li>
        )}
      </ul>

      <form onSubmit={(e) => void add(e)} className="mt-3 flex gap-2">
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder={`New ${activeCat.label.toLowerCase().replace(/s$/, "")}…`}
          className={`${inputCls} mt-0 flex-1`}
        />
        <button
          type="submit"
          disabled={!newLabel.trim()}
          className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Add
        </button>
      </form>

      {archived.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-500">
            Archived ({archived.length})
          </summary>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
            {archived.map((v) => (
              <li key={v.id} className="flex items-center justify-between px-3 py-2 text-sm text-slate-400">
                <span className="line-through">{v.label}</span>
                <button
                  type="button"
                  onClick={() => void setArchivedFlag(v.id, false)}
                  className="text-xs text-emerald-700 hover:underline"
                >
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
