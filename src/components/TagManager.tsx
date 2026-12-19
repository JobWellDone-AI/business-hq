import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import type { Tag } from "../lib/contacts";
import { TagChip } from "./TagPicker";
import { inputCls } from "./ui";

const PALETTE = ["#059669", "#2563eb", "#7c3aed", "#db2777", "#dc2626", "#d97706", "#475569"];

export default function TagManager({ userId }: { userId: string }) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [t, st, dt] = await Promise.all([
      supabase.from("tags").select("*").order("label"),
      supabase.from("contact_tags").select("tag_id"),
      supabase.from("deal_tags").select("tag_id"),
    ]);
    const err = t.error ?? st.error ?? dt.error;
    if (err) setError(err.message);
    setTags(t.data ?? []);
    const counts: Record<string, number> = {};
    for (const r of [...(st.data ?? []), ...(dt.data ?? [])]) counts[r.tag_id] = (counts[r.tag_id] ?? 0) + 1;
    setUsage(counts);
  }

  useEffect(() => {
    void load();
  }, []);

  const friendly = (msg: string) =>
    msg.includes("duplicate key") ? "That tag already exists (it may be archived — check below)." : msg;

  async function run(op: PromiseLike<{ error: { message: string } | null }>) {
    setError(null);
    const { error } = await op;
    if (error) setError(friendly(error.message));
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label) return;
    await run(supabase.from("tags").insert({ label, created_by: userId, updated_by: userId }));
    setNewLabel("");
  }

  const update = (id: string, patch: Partial<Tag>) =>
    run(supabase.from("tags").update({ ...patch, updated_by: userId }).eq("id", id));

  const active = tags.filter((t) => !t.is_archived);
  const archived = tags.filter((t) => t.is_archived);

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Tags</h2>
      <p className="mt-1 text-sm text-slate-500">
        Tags go on contacts and deals. Later, tags on inbound form leads will route new leads to a pipeline and cadence.
        Archiving hides a tag from pickers but keeps it on existing records.
      </p>

      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {active.map((t) => (
          <li key={t.id} className="flex items-center gap-3 px-3 py-2">
            <TagChip tag={t} />
            <input
              key={t.label}
              defaultValue={t.label}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== t.label) void update(t.id, { label: v });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputCls} mt-0 flex-1 border-transparent hover:border-slate-300`}
            />
            <div className="flex gap-1">
              {PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => void update(t.id, { color: t.color === c ? null : c })}
                  className={`h-4 w-4 rounded-full ${t.color === c ? "ring-2 ring-offset-1 ring-slate-400" : ""}`}
                  style={{ backgroundColor: c }}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
            <span className="w-16 text-right text-xs text-slate-400">{usage[t.id] ?? 0} used</span>
            <button type="button" onClick={() => void update(t.id, { is_archived: true })} className="text-xs text-slate-400 hover:text-red-600">
              Archive
            </button>
          </li>
        ))}
        {active.length === 0 && <li className="px-3 py-4 text-sm text-slate-400">No tags yet.</li>}
      </ul>

      <form onSubmit={(e) => void add(e)} className="mt-3 flex gap-2">
        <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="New tag…" className={`${inputCls} mt-0 flex-1`} />
        <button type="submit" disabled={!newLabel.trim()} className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          Add
        </button>
      </form>

      {archived.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-500">Archived ({archived.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
            {archived.map((t) => (
              <li key={t.id} className="flex items-center justify-between px-3 py-2 text-sm text-slate-400">
                <span className="line-through">{t.label}</span>
                <button type="button" onClick={() => void update(t.id, { is_archived: false })} className="text-xs text-emerald-700 hover:underline">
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
