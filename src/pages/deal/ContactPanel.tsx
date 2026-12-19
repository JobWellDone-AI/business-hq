import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { fetchFieldDefinitions, type CustomValues, type FieldDefinition } from "../../lib/contacts";
import ContactChannels from "../../components/ContactChannels";
import CustomFieldsEditor from "../../components/CustomFieldsEditor";
import TagPicker from "../../components/TagPicker";
import { Field, inputCls } from "../../components/ui";
import { CONTACT_ROLES } from "../../lib/companies";

type Contact = Tables<"contacts">;

/** Full card for one person: name, title, role, LinkedIn, every phone and email,
 *  tags and contact custom fields. */
export default function ContactPanel({
  contact,
  userId,
  onChanged,
  dealId,
  dealState,
}: {
  contact: Contact;
  userId: string;
  onChanged: () => Promise<void> | void;
  /** The deal being viewed: in-app calls are logged on it. */
  dealId?: string;
  /** The company's state, for the 8am–9pm lead-local call warning. */
  dealState?: string | null;
}) {
  const [name, setName] = useState(contact.full_name);
  const [title, setTitle] = useState(contact.job_title ?? "");
  const [role, setRole] = useState(contact.contact_role ?? "");
  const [linkedin, setLinkedin] = useState(contact.linkedin_url ?? "");
  const [custom, setCustom] = useState<CustomValues>((contact.custom_fields as CustomValues) ?? {});
  const [defs, setDefs] = useState<FieldDefinition[]>([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(contact.full_name);
    setTitle(contact.job_title ?? "");
    setRole(contact.contact_role ?? "");
    setLinkedin(contact.linkedin_url ?? "");
    setCustom((contact.custom_fields as CustomValues) ?? {});
    setDirty(false);
    // only on switching contact: a reload after a phone edit must not wipe unsaved typing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact.id]);

  useEffect(() => {
    fetchFieldDefinitions("contact").then(setDefs, () => setDefs([]));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { error } = await supabase
      .from("contacts")
      .update({
        full_name: name.trim() || contact.full_name,
        job_title: title.trim() || null,
        contact_role: role || null,
        linkedin_url: linkedin.trim() || null,
        custom_fields: custom,
        updated_by: userId,
      })
      .eq("id", contact.id);
    if (error) {
      setError(error.message);
      return;
    }
    setDirty(false);
    await onChanged();
  }

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Full name">
            <input required value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} className={inputCls} />
          </Field>
          <Field label="Job title">
            <input value={title} onChange={(e) => { setTitle(e.target.value); setDirty(true); }} className={inputCls} placeholder="e.g. Owner, Office manager" />
          </Field>
          <Field label="Role in the decision">
            <select value={role} onChange={(e) => { setRole(e.target.value); setDirty(true); }} className={inputCls}>
              <option value="">—</option>
              {CONTACT_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <Field label="LinkedIn" className="col-span-3">
            <div className="mt-1 flex items-center gap-2">
              <input value={linkedin} onChange={(e) => { setLinkedin(e.target.value); setDirty(true); }} className={inputCls.replace("mt-1 ", "")} placeholder="https://linkedin.com/in/…" />
              {linkedin.trim() && (
                <a href={linkedin.trim()} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-medium text-slate-700 underline">Open</a>
              )}
            </div>
          </Field>
        </div>
        <CustomFieldsEditor defs={defs} values={custom} onChange={(v) => { setCustom(v); setDirty(true); }} />
        {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {dirty && (
          <button type="submit" className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700">
            Save contact
          </button>
        )}
      </form>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Tags</p>
        <div className="mt-1">
          <TagPicker entity="contact" recordId={contact.id} userId={userId} />
        </div>
      </div>

      <ContactChannels
        contactId={contact.id}
        userId={userId}
        onChanged={() => void onChanged()}
        callFor={dealId ? { dealId, label: contact.full_name, state: dealState } : undefined}
      />
    </div>
  );
}
