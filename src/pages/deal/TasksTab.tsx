import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { Field, LookupSelect, inputCls } from "../../components/ui";
import type { TabProps } from "./DealDetail";

interface TaskRow extends Tables<"tasks"> {
  task_type: { label: string } | null;
  priority: { label: string } | null;
}

export default function TasksTab({ deal, lookups, userId, reload }: TabProps) {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [profiles, setProfiles] = useState<Tables<"profiles">[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [typeId, setTypeId] = useState<string | null>(null);
  const [priorityId, setPriorityId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [assignedTo, setAssignedTo] = useState("");

  async function load() {
    const [t, p] = await Promise.all([
      supabase
        .from("tasks")
        .select(
          `*, task_type:lookup_values!tasks_task_type_id_fkey(label),
           priority:lookup_values!tasks_priority_id_fkey(label)`
        )
        .eq("deal_id", deal.id)
        .is("deleted_at", null)
        .order("completed")
        .order("due_date", { ascending: true, nullsFirst: false }),
      supabase.from("profiles").select("*").eq("is_active", true).order("full_name"),
    ]);
    if (t.error) setError(t.error.message);
    else setTasks(t.data as unknown as TaskRow[]);
    if (p.data) setProfiles(p.data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id]);

  async function addTask(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { error } = await supabase.from("tasks").insert({
      deal_id: deal.id,
      title,
      task_type_id: typeId,
      priority_id: priorityId,
      due_date: dueDate || null,
      assigned_to: assignedTo || null,
      created_by: userId,
      updated_by: userId,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setTitle("");
    setTypeId(null);
    setPriorityId(null);
    setDueDate("");
    setAssignedTo("");
    await load();
    await reload(); // sidebar Next Task
  }

  async function toggleComplete(t: TaskRow) {
    const completed = !t.completed;
    const { error } = await supabase
      .from("tasks")
      .update({
        completed,
        completed_at: completed ? new Date().toISOString() : null,
        updated_by: userId,
      })
      .eq("id", t.id);
    if (error) setError(error.message);
    await load();
    await reload();
  }

  async function softDelete(t: TaskRow) {
    const { error } = await supabase
      .from("tasks")
      .update({ deleted_at: new Date().toISOString(), updated_by: userId })
      .eq("id", t.id);
    if (error) setError(error.message);
    await load();
    await reload();
  }

  const profileName = (id: string | null) =>
    profiles.find((p) => p.id === id)?.full_name ?? null;

  return (
    <div className="max-w-3xl space-y-5">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <form onSubmit={(e) => void addTask(e)} className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Task" className="col-span-2">
            <input required value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} placeholder="Call contact about counter…" />
          </Field>
          <Field label="Type">
            <LookupSelect value={typeId} onChange={setTypeId} options={lookups.task_type} />
          </Field>
          <Field label="Priority">
            <LookupSelect value={priorityId} onChange={setPriorityId} options={lookups.priority} />
          </Field>
          <Field label="Due date">
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Assign to">
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={inputCls}>
              <option value="">— unassigned —</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.full_name}</option>
              ))}
            </select>
          </Field>
        </div>
        <button type="submit" className="mt-3 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700">
          Add task
        </button>
      </form>

      {tasks.length === 0 ? (
        <p className="text-sm text-slate-400">No tasks for this deal.</p>
      ) : (
        <ul className="space-y-2">
          {tasks.map((t) => (
            <li
              key={t.id}
              className={`flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm ${t.completed ? "opacity-60" : ""}`}
            >
              <input
                type="checkbox"
                checked={t.completed}
                onChange={() => void toggleComplete(t)}
                className="h-4 w-4 accent-emerald-600"
              />
              <div className="min-w-0 flex-1">
                <p className={`font-medium ${t.completed ? "line-through" : ""}`}>{t.title}</p>
                <p className="text-xs text-slate-500">
                  {[
                    t.task_type?.label,
                    t.priority?.label,
                    t.due_date && `due ${t.due_date}`,
                    profileName(t.assigned_to) && `→ ${profileName(t.assigned_to)}`,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "no details"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void softDelete(t)}
                className="text-xs text-red-600 hover:underline"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
