import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { fetchTemplates, MERGE_FIELDS, type SmsTemplate } from "../lib/sms";
import { inputCls } from "./ui";

/** Settings → Text templates (0020). Merge fields are filled in when a template is picked. */
export default function TextTemplateManager({ userId }: { userId: string }) {
  const [rows, setRows] = useState<SmsTemplate[]>([]);
  const [editing, setEditing] = useState<SmsTemplate | null>(null);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setRows(await fetchTemplates());
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function edit(t: SmsTemplate | null) {
    setEditing(t);
    setName(t?.name ?? "");
    setBody(t?.body ?? "");
    setError(null);
  }

  async function save() {
    setError(null);
    if (!name.trim() || !body.trim()) return setError("Name and text are both required.");
    const { error } = editing
      ? await supabase
          .from("sms_templates")
          .update({ name: name.trim(), body: body.trim(), updated_by: userId })
          .eq("id", editing.id)
      : await supabase
          .from("sms_templates")
          .insert({ name: name.trim(), body: body.trim(), created_by: userId, sort_order: rows.length });
    if (error) return setError(error.message);
    edit(null);
    await load();
  }

  async function toggle(t: SmsTemplate) {
    const { error } = await supabase
      .from("sms_templates")
      .update({ is_active: !t.is_active, updated_by: userId })
      .eq("id", t.id);
    if (error) setError(error.message);
    await load();
  }

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Text templates</h2>
      <p className="mt-1 text-sm text-slate-500">
        Pick one in a deal's text box to fill it in. Fields:{" "}
        {MERGE_FIELDS.map(([f, label]) => (
          <code key={f} title={label} className="mr-1 rounded bg-slate-100 px-1 text-xs">
            {f}
          </code>
        ))}
      </p>

      <ul className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200">
        {rows.length === 0 && <li className="px-3 py-2 text-sm text-slate-400">No templates yet.</li>}
        {rows.map((t) => (
          <li key={t.id} className="flex items-start gap-3 px-3 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <p className={`font-medium ${t.is_active ? "" : "text-slate-400 line-through"}`}>{t.name}</p>
              <p className="truncate text-slate-500">{t.body}</p>
            </div>
            <button type="button" onClick={() => edit(t)} className="text-xs text-emerald-700 hover:underline">
              Edit
            </button>
            <button type="button" onClick={() => void toggle(t)} className="text-xs text-slate-500 hover:underline">
              {t.is_active ? "Hide" : "Show"}
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 space-y-2 rounded-md border border-slate-200 p-3">
        <p className="text-sm font-medium">{editing ? `Edit “${editing.name}”` : "New template"}</p>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. First follow-up" className={inputCls} />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={3}
          placeholder="Hi {first_name}, this is {my_name}. Following up on your quote…"
          className={inputCls}
        />
        {error && <p className="text-xs text-red-700">{error}</p>}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void save()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            {editing ? "Save" : "Add template"}
          </button>
          {editing && (
            <button type="button" onClick={() => edit(null)} className="text-sm text-slate-500 hover:underline">
              Cancel
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
