import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import type { LookupValue } from "../../hooks/useLookups";
import { inputCls } from "../../components/ui";

type OpenTask = Pick<Tables<"tasks">, "id" | "title" | "due_date" | "assigned_to"> & {
  task_type: { label: string } | null;
};

// due-date shortcuts, in days from today
const QUICK_DUE: [string, number][] = [
  ["Tomorrow", 1],
  ["3 days", 3],
  ["1 week", 7],
  ["2 weeks", 14],
  ["30 days", 30],
];

function addDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Follow-up card's task widget: the deal's open tasks plus a quick "set a
 * task" form, so a next step can be scheduled without leaving the session.
 * Tasks set here are kept even if the card's disposition is changed later.
 */
export default function TaskPanel({
  dealId,
  contactId,
  userId,
  taskTypes,
  refreshKey,
  onChanged,
}: {
  dealId: string;
  contactId: string | null;
  userId: string;
  taskTypes: LookupValue[];
  /** Bump to reload (e.g. after a disposition created or closed tasks). */
  refreshKey: number;
  onChanged?: () => void;
}) {
  const [tasks, setTasks] = useState<OpenTask[]>([]);
  const [profiles, setProfiles] = useState<Pick<Tables<"profiles">, "id" | "full_name">[]>([]);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState(addDays(1));
  const [typeId, setTypeId] = useState("");
  const [assignedTo, setAssignedTo] = useState(userId);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function load() {
    const { data, error } = await supabase
      .from("tasks")
      .select("id, title, due_date, assigned_to, task_type:lookup_values!tasks_task_type_id_fkey(label)")
      .eq("deal_id", dealId)
      .eq("completed", false)
      .is("deleted_at", null)
      .order("due_date", { ascending: true, nullsFirst: false });
    if (error) setError(error.message);
    else setTasks(data as unknown as OpenTask[]);
  }

  useEffect(() => {
    void supabase
      .from("profiles")
      .select("id, full_name")
      .eq("is_active", true)
      .order("full_name")
      .then(({ data }) => setProfiles(data ?? []));
  }, []);

  useEffect(() => {
    setTitle("");
    setDue(addDays(1));
    setError(null);
    setSaved(false);
  }, [dealId]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, refreshKey]);

  useEffect(() => setAssignedTo(userId), [userId]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setError(null);
    const { error } = await supabase.from("tasks").insert({
      deal_id: dealId,
      contact_id: contactId,
      title: title.trim(),
      due_date: due || null,
      task_type_id: typeId || null,
      assigned_to: assignedTo || null,
      created_by: userId,
      updated_by: userId,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setTitle("");
    setSaved(true);
    await load();
    onChanged?.();
  }

  async function complete(t: OpenTask) {
    const { error } = await supabase
      .from("tasks")
      .update({ completed: true, completed_at: new Date().toISOString(), updated_by: userId })
      .eq("id", t.id);
    if (error) setError(error.message);
    await load();
    onChanged?.();
  }

  const name = (id: string | null) => profiles.find((p) => p.id === id)?.full_name ?? null;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Tasks</h3>

      {tasks.length === 0 ? (
        <p className="mt-2 text-xs text-slate-400">No open tasks.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {tasks.map((t) => (
            <li key={t.id} className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                checked={false}
                onChange={() => void complete(t)}
                className="mt-0.5 h-3.5 w-3.5 accent-emerald-600"
                aria-label={`Complete ${t.title}`}
              />
              <div className="min-w-0">
                <p className="font-medium text-slate-800">{t.title}</p>
                <p className={t.due_date && t.due_date < today ? "text-red-600" : "text-slate-500"}>
                  {[t.task_type?.label, t.due_date ? `due ${t.due_date}` : "no due date", name(t.assigned_to) && `→ ${name(t.assigned_to)}`]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(e) => void add(e)} className="mt-3 space-y-2 border-t border-slate-100 pt-3">
        <p className="text-xs font-semibold text-slate-600">Set a task</p>
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setSaved(false);
          }}
          placeholder="Call back about counter…"
          className={inputCls.replace("mt-1", "mt-0")}
          aria-label="Task"
        />
        <div className="flex flex-wrap gap-1">
          {QUICK_DUE.map(([label, n]) => (
            <button
              key={label}
              type="button"
              onClick={() => setDue(addDays(n))}
              className={`rounded border px-1.5 py-0.5 text-[11px] ${
                due === addDays(n) ? "border-emerald-400 bg-emerald-50 text-emerald-700" : "border-slate-300 text-slate-600 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={inputCls.replace("mt-1", "mt-0")} aria-label="Due date" />
        <div className="grid grid-cols-2 gap-2">
          <select value={typeId} onChange={(e) => setTypeId(e.target.value)} className={inputCls.replace("mt-1", "mt-0")} aria-label="Task type">
            <option value="">Type —</option>
            {taskTypes.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
          <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={inputCls.replace("mt-1", "mt-0")} aria-label="Assign to">
            <option value="">Unassigned</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.full_name}</option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={!title.trim()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Add task
          </button>
          {saved && <span className="text-xs text-emerald-700">✓ Task set</span>}
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </form>
    </div>
  );
}
