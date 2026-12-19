import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { DEAL_LABEL_FIELDS, dealLabel, type DealLabelRef } from "../lib/deals";
import type { Tables, TablesUpdate } from "../lib/database.types";
import { useAuth } from "../contexts/AuthContext";
import { useLookups } from "../hooks/useLookups";
import { Field, LookupSelect, inputCls } from "../components/ui";
import { NAV_LABELS } from "../lib/brand";

type Chip = "open" | "today" | "overdue" | "next7" | "completed";

const CHIPS: { key: Chip; label: string }[] = [
  { key: "open", label: "All Open" },
  { key: "today", label: "Due Today" },
  { key: "overdue", label: "Overdue" },
  { key: "next7", label: "Next 7 Days" },
  { key: "completed", label: "Completed" },
];

interface TaskRow extends Tables<"tasks"> {
  task_type: { label: string } | null;
  priority: { label: string } | null;
  deal: DealLabelRef | null;
  contact: { id: string; full_name: string } | null;
}

type DealOption = DealLabelRef;

type SortKey = "due_date" | "created_at" | "completed_at";
type SortDir = "asc" | "desc";

const SORT_KEYS: { key: SortKey; label: string }[] = [
  { key: "due_date", label: "Due date" },
  { key: "created_at", label: "Date created" },
  { key: "completed_at", label: "Date completed" },
];

const SORT_STORAGE = "crm.tasks.sort";

function loadSort(): { key: SortKey; dir: SortDir } {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_STORAGE) ?? "null");
    if (v && SORT_KEYS.some((k) => k.key === v.key) && (v.dir === "asc" || v.dir === "desc"))
      return v;
  } catch {
    /* storage unavailable — fall back to default */
  }
  return { key: "due_date", dir: "asc" };
}

const todayStr = () => new Date().toISOString().slice(0, 10);


export default function Tasks() {
  const { session } = useAuth();
  const { lookups } = useLookups();
  const userId = session?.user.id ?? "";

  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [profiles, setProfiles] = useState<Tables<"profiles">[]>([]);
  const [deals, setDeals] = useState<DealOption[]>([]);
  const [contacts, setContacts] = useState<{ id: string; full_name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [chip, setChip] = useState<Chip>("open");
  const [typeFilter, setTypeFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [sort, setSort] = useState(loadSort);

  useEffect(() => {
    try {
      localStorage.setItem(SORT_STORAGE, JSON.stringify(sort));
    } catch {
      /* ignore */
    }
  }, [sort]);

  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  async function load() {
    const [t, p, d, s] = await Promise.all([
      supabase
        .from("tasks")
        .select(
          `*, task_type:lookup_values!tasks_task_type_id_fkey(label),
           priority:lookup_values!tasks_priority_id_fkey(label),
           deal:deals!tasks_deal_id_fkey(${DEAL_LABEL_FIELDS}),
           contact:contacts!tasks_contact_id_fkey(id, full_name)`
        )
        .is("deleted_at", null)
        .order("due_date", { ascending: true, nullsFirst: false }),
      supabase.from("profiles").select("*").eq("is_active", true).order("full_name"),
      supabase
        .from("deals")
        .select(DEAL_LABEL_FIELDS)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false }),
      supabase
        .from("contacts")
        .select("id, full_name")
        .is("deleted_at", null)
        .order("full_name"),
    ]);
    if (t.error) setError(t.error.message);
    else setTasks(t.data as unknown as TaskRow[]);
    if (p.data) setProfiles(p.data);
    if (d.data) setDeals(d.data as unknown as DealOption[]);
    if (s.data) setContacts(s.data);
    setLoading(false);
  }

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    const today = todayStr();
    const in7 = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const rows = tasks.filter((t) => {
      switch (chip) {
        case "open":
          if (t.completed) return false;
          break;
        case "today":
          if (t.completed || t.due_date !== today) return false;
          break;
        case "overdue":
          if (t.completed || !t.due_date || t.due_date >= today) return false;
          break;
        case "next7":
          if (t.completed || !t.due_date || t.due_date < today || t.due_date > in7)
            return false;
          break;
        case "completed":
          if (!t.completed) return false;
          break;
      }
      if (typeFilter && t.task_type_id !== typeFilter) return false;
      if (priorityFilter && t.priority_id !== priorityFilter) return false;
      if (assigneeFilter && t.assigned_to !== assigneeFilter) return false;
      return true;
    });
    // Empty dates always sink to the bottom, whichever direction is chosen.
    const mult = sort.dir === "asc" ? 1 : -1;
    return rows.sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (!av && !bv) return 0;
      if (!av) return 1;
      if (!bv) return -1;
      return av < bv ? -mult : av > bv ? mult : 0;
    });
  }, [tasks, chip, typeFilter, priorityFilter, assigneeFilter, sort]);

  function sortBy(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }

  const counts = useMemo(() => {
    const today = todayStr();
    const in7 = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const open = tasks.filter((t) => !t.completed);
    return {
      open: open.length,
      today: open.filter((t) => t.due_date === today).length,
      overdue: open.filter((t) => t.due_date && t.due_date < today).length,
      next7: open.filter((t) => t.due_date && t.due_date >= today && t.due_date <= in7).length,
      completed: tasks.filter((t) => t.completed).length,
    };
  }, [tasks]);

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
  }

  async function softDelete(t: TaskRow) {
    const { error } = await supabase
      .from("tasks")
      .update({ deleted_at: new Date().toISOString(), updated_by: userId })
      .eq("id", t.id);
    if (error) setError(error.message);
    await load();
  }

  const profileName = (id: string | null) =>
    profiles.find((p) => p.id === id)?.full_name ?? null;
  const today = todayStr();

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.tasks}</h1>
        <button
          type="button"
          onClick={() => {
            setShowCreate((v) => !v);
            setEditingId(null);
          }}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          {showCreate ? "Close" : "+ New Task"}
        </button>
      </div>

      {error && (
        <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {showCreate && (
        <TaskForm
          lookups={lookups}
          profiles={profiles}
          deals={deals}
          contacts={contacts}
          userId={userId}
          onSaved={() => {
            setShowCreate(false);
            void load();
          }}
        />
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {CHIPS.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setChip(c.key)}
            className={`rounded-full px-3 py-1.5 text-sm font-medium ${
              chip === c.key
                ? c.key === "overdue"
                  ? "bg-red-600 text-white"
                  : "bg-emerald-600 text-white"
                : c.key === "overdue" && counts.overdue > 0
                  ? "bg-red-50 text-red-700 hover:bg-red-100"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
            }`}
          >
            {c.label} ({counts[c.key]})
          </button>
        ))}
        <span className="mx-1 text-slate-300">|</span>
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={`${inputCls} mt-0 w-auto`}>
          <option value="">All types</option>
          {lookups.task_type.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
        <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className={`${inputCls} mt-0 w-auto`}>
          <option value="">All priorities</option>
          {lookups.priority.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
        <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className={`${inputCls} mt-0 w-auto`}>
          <option value="">Everyone</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>{p.full_name}</option>
          ))}
        </select>
        <span className="mx-1 text-slate-300">|</span>
        <label className="text-sm text-slate-500">Sort</label>
        <select
          value={sort.key}
          onChange={(e) => setSort((s) => ({ ...s, key: e.target.value as SortKey }))}
          className={`${inputCls} mt-0 w-auto`}
        >
          {SORT_KEYS.map((k) => (
            <option key={k.key} value={k.key}>{k.label}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setSort((s) => ({ ...s, dir: s.dir === "asc" ? "desc" : "asc" }))}
          className="rounded-md bg-white px-3 py-1.5 text-sm font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
          title="Flip sort order"
        >
          {sort.dir === "asc" ? "↑ Oldest first" : "↓ Newest first"}
        </button>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th className="w-10 px-3 py-2.5" />
              <th className="px-3 py-2.5">Task</th>
              <th className="px-3 py-2.5">Linked To</th>
              <th className="px-3 py-2.5">Type</th>
              <th className="px-3 py-2.5">Priority</th>
              <th className="px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => sortBy("due_date")}
                  className="uppercase tracking-wide hover:text-slate-800"
                  title="Sort by due date"
                >
                  Due{sort.key === "due_date" ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                </button>
              </th>
              <th className="px-3 py-2.5">Assigned</th>
              <th className="px-3 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">Loading…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">Nothing here. 🎉</td></tr>
            ) : (
              filtered.map((t) => {
                const overdue = !t.completed && t.due_date && t.due_date < today;
                return editingId === t.id ? (
                  <tr key={t.id}>
                    <td colSpan={8} className="px-3 py-3">
                      <TaskForm
                        existing={t}
                        lookups={lookups}
                        profiles={profiles}
                        deals={deals}
                        contacts={contacts}
                        userId={userId}
                        onSaved={() => {
                          setEditingId(null);
                          void load();
                        }}
                        onCancel={() => setEditingId(null)}
                      />
                    </td>
                  </tr>
                ) : (
                  <tr key={t.id} className={`border-b border-slate-100 last:border-0 ${t.completed ? "opacity-50" : ""}`}>
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={t.completed}
                        onChange={() => void toggleComplete(t)}
                        className="h-4 w-4 accent-emerald-600"
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <p className={`font-medium ${t.completed ? "line-through" : ""}`}>{t.title}</p>
                      {t.notes && <p className="text-xs text-slate-400">{t.notes}</p>}
                      {t.completed && t.completed_at && (
                        <p className="text-xs text-slate-400">
                          done {new Date(t.completed_at).toLocaleDateString()}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {t.deal ? (
                        <Link to={`/deals/${t.deal.id}`} className="text-emerald-700 hover:underline">
                          {dealLabel(t.deal)}
                        </Link>
                      ) : t.contact ? (
                        <span className="text-slate-600">{t.contact.full_name}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{t.task_type?.label ?? "—"}</td>
                    <td className="px-3 py-2.5">
                      {t.priority?.label === "High" ? (
                        <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">High</span>
                      ) : (
                        (t.priority?.label ?? "—")
                      )}
                    </td>
                    <td className={`px-3 py-2.5 whitespace-nowrap ${overdue ? "font-semibold text-red-600" : ""}`}>
                      {t.due_date ?? "—"}
                      {overdue && " ⚠"}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{profileName(t.assigned_to) ?? "—"}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(t.id);
                          setShowCreate(false);
                        }}
                        className="text-xs text-emerald-700 hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void softDelete(t)}
                        className="ml-3 text-xs text-red-600 hover:underline"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface TaskFormProps {
  existing?: TaskRow;
  lookups: ReturnType<typeof useLookups>["lookups"];
  profiles: Tables<"profiles">[];
  deals: DealOption[];
  contacts: { id: string; full_name: string }[];
  userId: string;
  onSaved: () => void;
  onCancel?: () => void;
}

function TaskForm({
  existing,
  lookups,
  profiles,
  deals,
  contacts,
  userId,
  onSaved,
  onCancel,
}: TaskFormProps) {
  const [title, setTitle] = useState(existing?.title ?? "");
  const [typeId, setTypeId] = useState<string | null>(existing?.task_type_id ?? null);
  const [priorityId, setPriorityId] = useState<string | null>(existing?.priority_id ?? null);
  const [dueDate, setDueDate] = useState(existing?.due_date ?? "");
  const [assignedTo, setAssignedTo] = useState(existing?.assigned_to ?? "");
  const [dealId, setDealId] = useState(existing?.deal_id ?? "");
  const [contactId, setContactId] = useState(existing?.contact_id ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload: TablesUpdate<"tasks"> = {
      title: title.trim(),
      task_type_id: typeId,
      priority_id: priorityId,
      due_date: dueDate || null,
      assigned_to: assignedTo || null,
      deal_id: dealId || null,
      contact_id: contactId || null,
      notes: notes.trim() || null,
      updated_by: userId,
    };
    const q = existing
      ? supabase.from("tasks").update(payload).eq("id", existing.id)
      : supabase.from("tasks").insert({ ...payload, title: title.trim(), created_by: userId });
    const { error } = await q;
    setSaving(false);
    if (error) {
      setError(error.message);
      return;
    }
    onSaved();
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4"
    >
      <div className="grid grid-cols-3 gap-3">
        <Field label="Task *" className="col-span-3">
          <input required value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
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
          <select value={assignedTo ?? ""} onChange={(e) => setAssignedTo(e.target.value)} className={inputCls}>
            <option value="">— unassigned —</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.full_name}</option>
            ))}
          </select>
        </Field>
        <Field label="Linked deal">
          <select value={dealId ?? ""} onChange={(e) => setDealId(e.target.value)} className={inputCls}>
            <option value="">— none —</option>
            {deals.map((d) => (
              <option key={d.id} value={d.id}>{dealLabel(d)}</option>
            ))}
          </select>
        </Field>
        <Field label="Linked contact">
          <select value={contactId ?? ""} onChange={(e) => setContactId(e.target.value)} className={inputCls}>
            <option value="">— none —</option>
            {contacts.map((s) => (
              <option key={s.id} value={s.id}>{s.full_name}</option>
            ))}
          </select>
        </Field>
        <Field label="Notes" className="col-span-3">
          <input value={notes ?? ""} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
        </Field>
      </div>
      {error && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {saving ? "Saving…" : existing ? "Save task" : "Create task"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
