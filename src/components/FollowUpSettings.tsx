import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Json } from "../lib/database.types";
import { fetchDispositions, type Cadence, type CadenceStep, type Disposition } from "../lib/followup";
import ActionsEditor from "./ActionsEditor";
import { describeAction, parseActions, type Action } from "../lib/actions";
import { inputCls } from "./ui";

/** Settings: dispositions (buttons in the follow-up session). Cadences live in Automations → Cadences. */
export default function FollowUpSettings({ userId }: { userId: string }) {
  return (
    <>
      <DispositionManager userId={userId} />
      <p className="mt-6 max-w-3xl text-sm text-slate-500">
        Cadences moved to{" "}
        <Link to="/automations?tab=cadences" className="text-emerald-700 hover:underline">
          Automations → Cadences
        </Link>
        , next to the automations that start them.
      </p>
    </>
  );
}

function DispositionManager({ userId }: { userId: string }) {
  const [rows, setRows] = useState<Disposition[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Action[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  async function load() {
    try {
      setRows(await fetchDispositions(true));
    } catch {
      setUnavailable(true);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function patch(id: string, p: Partial<Disposition>) {
    setError(null);
    const { error } = await supabase.from("dispositions").update({ ...p, updated_by: userId }).eq("id", id);
    if (error) setError(error.message.includes("duplicate") ? "That label or hotkey is already used." : error.message);
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label) return;
    setError(null);
    const { error } = await supabase.from("dispositions").insert({
      label,
      sort_order: Math.max(0, ...rows.map((r) => r.sort_order)) + 10,
      actions: [{ type: "advance_cadence" }],
      created_by: userId,
      updated_by: userId,
    });
    if (error) setError(error.message);
    setNewLabel("");
    await load();
  }

  if (unavailable) return null;

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Dispositions</h2>
      <p className="mt-1 text-sm text-slate-500">
        The outcome buttons in a Follow-Up session. Each one logs a call and runs its actions. If a deal is left
        with no open task, its cadence advances automatically.
      </p>
      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {rows.map((d) => (
          <li key={d.id} className={`px-3 py-2 ${d.is_archived ? "opacity-50" : ""}`}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                key={`k${d.id}${d.hotkey}`}
                defaultValue={d.hotkey ?? ""}
                maxLength={1}
                onBlur={(e) => {
                  const v = e.target.value.trim() || null;
                  if (v !== d.hotkey) void patch(d.id, { hotkey: v });
                }}
                className="w-8 rounded border border-slate-200 px-1 py-0.5 text-center text-xs"
                aria-label="Hotkey"
                title="Hotkey"
              />
              <input
                key={`c${d.id}${d.color}`}
                type="color"
                defaultValue={d.color ?? "#94a3b8"}
                onBlur={(e) => e.target.value !== d.color && void patch(d.id, { color: e.target.value })}
                className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent p-0"
                aria-label="Color"
              />
              <input
                key={`l${d.id}${d.label}`}
                defaultValue={d.label}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== d.label) void patch(d.id, { label: v });
                }}
                className={`${inputCls} mt-0 w-48 border-transparent hover:border-slate-300`}
              />
              {(
                [
                  ["counts_as_attempt", "Attempt"],
                  ["counts_as_contact", "Contact"],
                  ["counts_as_conversation", "Conversation"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => void patch(d.id, { [k]: !d[k] })}
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    d[k] ? "bg-emerald-100 text-emerald-800" : "bg-slate-50 text-slate-300 hover:text-slate-500"
                  }`}
                  title={`Counts toward ${label.toLowerCase()} KPIs`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setEditing(editing === d.id ? null : d.id);
                  setDraft(parseActions(d.actions));
                }}
                className="ml-auto text-xs text-emerald-700 hover:underline"
              >
                {editing === d.id ? "Close" : "Actions"}
              </button>
              <button
                type="button"
                onClick={() => void patch(d.id, { is_archived: !d.is_archived })}
                className="text-xs text-slate-400 hover:text-red-600"
              >
                {d.is_archived ? "Unarchive" : "Archive"}
              </button>
            </div>
            {editing !== d.id && (
              <p className="mt-1 pl-10 text-xs text-slate-400">
                {parseActions(d.actions).map(describeAction).join(" → ") || "No actions"}
              </p>
            )}
            {editing === d.id && (
              <div className="mt-2 pl-10">
                <ActionsEditor value={draft} onChange={setDraft} />
                <button
                  type="button"
                  onClick={() => {
                    void patch(d.id, { actions: draft as unknown as Json });
                    setEditing(null);
                  }}
                  className="mt-2 rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  Save actions
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} className="mt-3 flex gap-2">
        <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="New disposition…" className={`${inputCls} mt-0 flex-1`} />
        <button type="submit" disabled={!newLabel.trim()} className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          Add
        </button>
      </form>
    </section>
  );
}

export function CadenceManager({ userId }: { userId: string }) {
  const [cadences, setCadences] = useState<Cadence[]>([]);
  const [steps, setSteps] = useState<CadenceStep[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ offset_days: number; title: string }[] | null>(null);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  async function load() {
    const [c, s] = await Promise.all([
      supabase.from("cadences").select("*").order("name"),
      supabase.from("cadence_steps").select("*").order("step_no"),
    ]);
    if (c.error) {
      setUnavailable(true);
      return;
    }
    setCadences(c.data);
    setSteps(s.data ?? []);
    setSelected((cur) => cur ?? c.data.find((x) => x.is_default)?.id ?? c.data[0]?.id ?? null);
  }
  useEffect(() => {
    void load();
  }, []);

  const cadence = cadences.find((c) => c.id === selected) ?? null;
  const mine = steps.filter((s) => s.cadence_id === selected);

  async function saveSteps() {
    if (!cadence || !draft) return;
    setError(null);
    const rows = draft
      .filter((s) => s.title.trim())
      .sort((a, b) => a.offset_days - b.offset_days)
      .map((s, i) => ({
        cadence_id: cadence.id,
        step_no: i + 1,
        offset_days: Math.max(0, Math.round(s.offset_days)),
        title: s.title.trim(),
        channel: "call",
        task_type_id: mine[0]?.task_type_id ?? null,
      }));
    // upsert by (cadence, step_no) first, then trim the tail, so a failed save
    // never leaves the cadence empty (active enrollments keep their current_step_no)
    const up = await supabase.from("cadence_steps").upsert(rows, { onConflict: "cadence_id,step_no" });
    if (up.error) {
      setError(up.error.message);
      return;
    }
    const del = await supabase.from("cadence_steps").delete().eq("cadence_id", cadence.id).gt("step_no", rows.length);
    if (del.error) setError(del.error.message);
    setDraft(null);
    await load();
  }

  async function addCadence(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const { data, error } = await supabase
      .from("cadences")
      .insert({ name, created_by: userId, updated_by: userId })
      .select("id")
      .single();
    if (error) setError(error.message);
    else setSelected(data.id);
    setNewName("");
    await load();
  }

  async function makeDefault() {
    if (!cadence) return;
    setError(null);
    const off = await supabase.from("cadences").update({ is_default: false, updated_by: userId }).eq("is_default", true);
    if (off.error) {
      setError(off.error.message);
      return;
    }
    const on = await supabase.from("cadences").update({ is_default: true, updated_by: userId }).eq("id", cadence.id);
    if (on.error) setError(on.error.message);
    await load();
  }

  if (unavailable) return null;

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Cadences</h2>
      <p className="mt-1 text-sm text-slate-500">
        Follow-up schedules. Each step becomes a task due on <i>start + days</i>, or tomorrow if that date has already
        passed, so falling behind never schedules work in the past.
      </p>
      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-1">
        {cadences.filter((c) => !c.is_archived).map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => {
              setSelected(c.id);
              setDraft(null);
            }}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${
              selected === c.id ? "bg-emerald-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
            }`}
          >
            {c.name}
            {c.is_default && <span className="ml-1 opacity-70">★</span>}
          </button>
        ))}
        <form onSubmit={(e) => void addCadence(e)} className="ml-2 flex gap-1">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New cadence…" className={`${inputCls} mt-0 w-40`} />
          <button type="submit" disabled={!newName.trim()} className="rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            Add
          </button>
        </form>
      </div>

      {cadence && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
          <div className="flex items-center gap-3 text-sm">
            <span className="font-medium">{cadence.name}</span>
            {cadence.is_default ? (
              <span className="text-xs text-slate-500">★ Default (used by “Start cadence” and new leads)</span>
            ) : (
              <button type="button" onClick={() => void makeDefault()} className="text-xs text-emerald-700 hover:underline">
                Make default
              </button>
            )}
            {draft == null && (
              <button
                type="button"
                onClick={() => setDraft(mine.map((s) => ({ offset_days: s.offset_days, title: s.title })))}
                className="ml-auto text-xs text-emerald-700 hover:underline"
              >
                Edit steps
              </button>
            )}
          </div>

          {draft == null ? (
            <ol className="mt-2 grid grid-cols-2 gap-x-6 gap-y-0.5 text-xs text-slate-600 sm:grid-cols-3">
              {mine.map((s) => (
                <li key={s.id}>
                  <span className="inline-block w-12 text-slate-400">day {s.offset_days}</span>
                  {s.title}
                </li>
              ))}
              {mine.length === 0 && <li className="text-slate-400">No steps yet.</li>}
            </ol>
          ) : (
            <div className="mt-2 space-y-1">
              {draft.map((s, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="w-8 text-xs text-slate-400">day</span>
                  <input
                    type="number"
                    min={0}
                    value={s.offset_days}
                    onChange={(e) => setDraft(draft.map((x, j) => (j === i ? { ...x, offset_days: Number(e.target.value) } : x)))}
                    className="w-16 rounded border border-slate-200 px-1 py-0.5 text-right text-xs"
                    aria-label="Day offset"
                  />
                  <input
                    value={s.title}
                    onChange={(e) => setDraft(draft.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                    className="flex-1 rounded border border-slate-200 px-2 py-0.5 text-xs"
                    aria-label="Step title"
                  />
                  <button type="button" onClick={() => setDraft(draft.filter((_, j) => j !== i))} className="px-1 text-xs text-slate-400 hover:text-red-600" aria-label="Remove step">
                    ✕
                  </button>
                </div>
              ))}
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setDraft([...draft, { offset_days: (draft.at(-1)?.offset_days ?? -7) + 7, title: "Call" }])
                  }
                  className="text-xs font-medium text-emerald-700"
                >
                  + Step
                </button>
                <button type="button" onClick={() => void saveSteps()} className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700">
                  Save steps
                </button>
                <button type="button" onClick={() => setDraft(null)} className="text-xs text-slate-500">
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
