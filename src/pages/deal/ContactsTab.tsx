import { Fragment, useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { Field, inputCls } from "../../components/ui";
import type { TabProps } from "./DealDetail";
import ContactPanel from "./ContactPanel";

type Contact = Tables<"contacts">;

interface CoOwnerRow {
  deal_id: string;
  contact_id: string;
  role: string | null;
  contact: Pick<Contact, "id" | "full_name" | "primary_phone" | "email"> | null;
}

export default function ContactsTab({ deal, userId, reload }: TabProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [coOwners, setCoOwners] = useState<CoOwnerRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [newCoOwnerId, setNewCoOwnerId] = useState("");
  const [newRole, setNewRole] = useState("");

  const [showNewContact, setShowNewContact] = useState(false);
  const [nsName, setNsName] = useState("");
  const [nsPhone, setNsPhone] = useState("");
  const [nsEmail, setNsEmail] = useState("");

  const [editingCoOwnerId, setEditingCoOwnerId] = useState<string | null>(null);

  async function loadAll() {
    const [s, co] = await Promise.all([
      supabase.from("contacts").select("*").is("deleted_at", null).order("full_name"),
      supabase
        .from("deal_contacts")
        .select("deal_id, contact_id, role, contact:contacts(id, full_name, primary_phone, email)")
        .eq("deal_id", deal.id),
    ]);
    if (s.data) setContacts(s.data);
    if (co.data) setCoOwners(co.data as unknown as CoOwnerRow[]);
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id]);

  async function setPrimaryContact(contactId: string | null) {
    setError(null);
    const { error } = await supabase
      .from("deals")
      .update({ primary_contact_id: contactId, updated_by: userId })
      .eq("id", deal.id);
    if (error) setError(error.message);
    await reload();
  }

  async function createContact(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { data, error } = await supabase
      .from("contacts")
      .insert({
        full_name: nsName,
        primary_phone: nsPhone || null,
        email: nsEmail || null,
        created_by: userId,
        updated_by: userId,
      })
      .select("id")
      .single();
    if (error) {
      setError(error.message);
      return;
    }
    setShowNewContact(false);
    setNsName("");
    setNsPhone("");
    setNsEmail("");
    await loadAll();
    // If the deal has no primary contact yet, the new one becomes it
    if (!deal.primary_contact_id) await setPrimaryContact(data.id);
  }

  async function addCoOwner(e: FormEvent) {
    e.preventDefault();
    if (!newCoOwnerId) return;
    setError(null);
    const { error } = await supabase.from("deal_contacts").insert({
      deal_id: deal.id,
      contact_id: newCoOwnerId,
      role: newRole || null,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setNewCoOwnerId("");
    await loadAll();
  }

  async function removeCoOwner(contactId: string) {
    setError(null);
    const { error } = await supabase
      .from("deal_contacts")
      .delete()
      .eq("deal_id", deal.id)
      .eq("contact_id", contactId);
    if (error) setError(error.message);
    await loadAll();
  }

  async function updateRole(contactId: string, role: string) {
    const { error } = await supabase
      .from("deal_contacts")
      .update({ role: role || null })
      .eq("deal_id", deal.id)
      .eq("contact_id", contactId);
    if (error) setError(error.message);
    await loadAll();
  }

  const coOwnerChoices = contacts.filter(
    (s) =>
      s.id !== deal.primary_contact_id &&
      !coOwners.some((c) => c.contact_id === s.id)
  );

  return (
    <div className="max-w-2xl space-y-6">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <section>
        <h3 className="text-sm font-semibold text-slate-700">Main contact</h3>
        <div className="mt-2 flex items-end gap-2">
          <Field label="Contact" className="flex-1">
            <select
              value={deal.primary_contact_id ?? ""}
              onChange={(e) => void setPrimaryContact(e.target.value || null)}
              className={inputCls}
            >
              <option value="">— none —</option>
              {contacts.map((s) => (
                <option key={s.id} value={s.id}>{s.full_name}</option>
              ))}
            </select>
          </Field>
          <button
            type="button"
            onClick={() => setShowNewContact((v) => !v)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            + New contact
          </button>
        </div>

        {deal.primary_contact && (
          <div className="mt-3">
            <ContactPanel
              contact={deal.primary_contact}
              userId={userId}
              dealId={deal.id}
              dealState={deal.company?.state}
              onChanged={async () => {
                await Promise.all([loadAll(), reload()]);
              }}
            />
          </div>
        )}

        {showNewContact && (
          <form onSubmit={(e) => void createContact(e)} className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
            <div className="grid grid-cols-3 gap-3">
              <Field label="Full name">
                <input required value={nsName} onChange={(e) => setNsName(e.target.value)} className={inputCls} placeholder="First and last, e.g. Jane Smith" />
              </Field>
              <Field label="Phone">
                <input value={nsPhone} onChange={(e) => setNsPhone(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Email">
                <input type="email" value={nsEmail} onChange={(e) => setNsEmail(e.target.value)} className={inputCls} />
              </Field>
            </div>
            <button type="submit" className="mt-3 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Create contact
            </button>
          </form>
        )}
      </section>

      <section>
        <h3 className="text-sm font-semibold text-slate-700">
          Other people on this deal
        </h3>
        {coOwners.length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">None added.</p>
        ) : (
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Role on Title</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {coOwners.map((c) => (
                <Fragment key={c.contact_id}>
                  <tr className="border-b border-slate-100">
                    <td className="py-2 pr-4">
                      <span className="font-medium">{c.contact?.full_name}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingCoOwnerId(editingCoOwnerId === c.contact_id ? null : c.contact_id)
                        }
                        className="ml-2 text-xs text-emerald-700 hover:underline"
                      >
                        {editingCoOwnerId === c.contact_id ? "Close" : "Details"}
                      </button>
                    </td>
                    <td className="py-2 pr-4">
                      <input
                        defaultValue={c.role ?? ""}
                        onBlur={(e) => void updateRole(c.contact_id, e.target.value)}
                        placeholder="e.g. decision-maker, champion"
                        className={`${inputCls} mt-0`}
                      />
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void removeCoOwner(c.contact_id)}
                        className="text-sm text-red-600 hover:underline"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                  {editingCoOwnerId === c.contact_id && (
                    <tr className="border-b border-slate-100">
                      <td colSpan={3} className="py-2">
                        {(() => {
                          const full = contacts.find((x) => x.id === c.contact_id);
                          return full ? (
                            <ContactPanel contact={full} userId={userId} onChanged={loadAll} dealId={deal.id} dealState={deal.company?.state} />
                          ) : null;
                        })()}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}

        <form onSubmit={(e) => void addCoOwner(e)} className="mt-3 flex items-end gap-2">
          <Field label="Add person" className="flex-1">
            <select value={newCoOwnerId} onChange={(e) => setNewCoOwnerId(e.target.value)} className={inputCls}>
              <option value="">— choose contact —</option>
              {coOwnerChoices.map((s) => (
                <option key={s.id} value={s.id}>{s.full_name}</option>
              ))}
            </select>
          </Field>
          <Field label="Role on this deal">
            <input value={newRole} onChange={(e) => setNewRole(e.target.value)} className={inputCls} />
          </Field>
          <button
            type="submit"
            disabled={!newCoOwnerId}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Add
          </button>
        </form>
        <p className="mt-2 text-xs text-slate-400">
          Create the person under “+ New contact” first if they’re not in the list.
        </p>
      </section>
    </div>
  );
}
