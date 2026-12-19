import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import {
  EMAIL_LABELS,
  EMAIL_STATUSES,
  PHONE_LABELS,
  PHONE_STATUSES,
  STATUS_CHIP,
  formatPhone,
  normalizePhone,
  sortChannels,
  syncLegacyContactColumns,
  type ContactEmail,
  type ContactPhone,
  mailtoHref,
} from "../lib/contacts";
import { inputCls } from "./ui";
import CallButton from "./CallButton";

const chipSelect =
  "rounded-full border-0 px-2 py-0.5 text-xs font-medium focus:ring-1 focus:ring-emerald-500";
const miniSelect =
  "rounded border border-slate-200 bg-white px-1 py-0.5 text-xs text-slate-600";

/** All phones and emails for one contact, each with label/status, primary
 *  flag and add/remove. Removal is a soft delete. */
export default function ContactChannels({
  contactId,
  userId,
  onChanged,
  callFor,
}: {
  contactId: string;
  userId: string;
  onChanged?: () => void;
  /** Shows 📞 Call (in-app, Twilio): calls are logged on this deal. */
  callFor?: { dealId: string; label?: string; state?: string | null };
}) {
  const [phones, setPhones] = useState<ContactPhone[]>([]);
  const [emails, setEmails] = useState<ContactEmail[]>([]);
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [p, e] = await Promise.all([
      supabase.from("contact_phones").select("*").eq("contact_id", contactId).is("deleted_at", null),
      supabase.from("contact_emails").select("*").eq("contact_id", contactId).is("deleted_at", null),
    ]);
    const err = p.error ?? e.error;
    if (err) setError(err.message);
    setPhones(sortChannels(p.data ?? []));
    setEmails(sortChannels(e.data ?? []));
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);

  function friendly(msg: string) {
    return msg.includes("duplicate key") ? "That one is already on this contact." : msg;
  }

  /** Run writes, then re-sync the legacy columns and reload. */
  async function apply(writes: PromiseLike<{ error: { message: string } | null }>[]) {
    setError(null);
    for (const w of writes) {
      const { error } = await w;
      if (error) {
        setError(friendly(error.message));
        break;
      }
    }
    try {
      await syncLegacyContactColumns(contactId, userId);
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
    onChanged?.();
  }

  // ---- phones ----
  async function addPhone(e: FormEvent) {
    e.preventDefault();
    const raw = newPhone.trim();
    if (!raw) return;
    await apply([
      supabase.from("contact_phones").insert({
        contact_id: contactId,
        raw,
        phone_e164: normalizePhone(raw),
        is_primary: phones.length === 0,
        source: "manual",
        created_by: userId,
        updated_by: userId,
      }),
    ]);
    setNewPhone("");
  }

  const updatePhone = (id: string, patch: Partial<ContactPhone>) =>
    apply([supabase.from("contact_phones").update({ ...patch, updated_by: userId }).eq("id", id)]);

  const makePrimaryPhone = (id: string) =>
    apply([
      // clear first: one-primary-per-contact is a unique index
      supabase
        .from("contact_phones")
        .update({ is_primary: false, updated_by: userId })
        .eq("contact_id", contactId)
        .eq("is_primary", true)
        .is("deleted_at", null),
      supabase.from("contact_phones").update({ is_primary: true, updated_by: userId }).eq("id", id),
    ]);

  function removePhone(p: ContactPhone) {
    const next = phones.find((x) => x.id !== p.id);
    const writes = [
      supabase
        .from("contact_phones")
        .update({ deleted_at: new Date().toISOString(), is_primary: false, updated_by: userId })
        .eq("id", p.id),
    ];
    if (p.is_primary && next)
      writes.push(
        supabase.from("contact_phones").update({ is_primary: true, updated_by: userId }).eq("id", next.id)
      );
    return apply(writes);
  }

  // ---- emails ----
  async function addEmail(e: FormEvent) {
    e.preventDefault();
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    await apply([
      supabase.from("contact_emails").insert({
        contact_id: contactId,
        email,
        is_primary: emails.length === 0,
        source: "manual",
        created_by: userId,
        updated_by: userId,
      }),
    ]);
    setNewEmail("");
  }

  const updateEmail = (id: string, patch: Partial<ContactEmail>) =>
    apply([supabase.from("contact_emails").update({ ...patch, updated_by: userId }).eq("id", id)]);

  const makePrimaryEmail = (id: string) =>
    apply([
      supabase
        .from("contact_emails")
        .update({ is_primary: false, updated_by: userId })
        .eq("contact_id", contactId)
        .eq("is_primary", true)
        .is("deleted_at", null),
      supabase.from("contact_emails").update({ is_primary: true, updated_by: userId }).eq("id", id),
    ]);

  function removeEmail(m: ContactEmail) {
    const next = emails.find((x) => x.id !== m.id);
    const writes = [
      supabase
        .from("contact_emails")
        .update({ deleted_at: new Date().toISOString(), is_primary: false, updated_by: userId })
        .eq("id", m.id),
    ];
    if (m.is_primary && next)
      writes.push(
        supabase.from("contact_emails").update({ is_primary: true, updated_by: userId }).eq("id", next.id)
      );
    return apply(writes);
  }

  return (
    <div className="space-y-3">
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Phones</p>
        <ul className="mt-1 divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
          {phones.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm">
              <a
                href={`tel:${p.phone_e164 ?? p.raw}`}
                className={`font-medium ${p.status === "dnc" || p.status === "wrong" || p.status === "disconnected" ? "text-slate-400 line-through" : "text-emerald-700 hover:underline"}`}
              >
                {formatPhone(p)}
              </a>
              {callFor && (
                <CallButton
                  status={p.status}
                  target={{
                    to: p.phone_e164 ?? p.raw,
                    label: callFor.label,
                    dealId: callFor.dealId,
                    phoneId: p.id,
                    state: callFor.state,
                    context: "deal",
                  }}
                />
              )}
              {!p.phone_e164 && (
                <span className="text-xs text-amber-600" title="Couldn't read this as a US/E.164 number">
                  unrecognized
                </span>
              )}
              {p.is_primary ? (
                <span className="text-xs font-semibold text-slate-500">★ primary</span>
              ) : (
                <button type="button" onClick={() => void makePrimaryPhone(p.id)} className="text-xs text-slate-400 hover:text-emerald-700">
                  make primary
                </button>
              )}
              <span className="ml-auto flex items-center gap-2">
                <select value={p.label} onChange={(e) => void updatePhone(p.id, { label: e.target.value })} className={miniSelect}>
                  {PHONE_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
                <select
                  value={p.status}
                  onChange={(e) => void updatePhone(p.id, { status: e.target.value })}
                  className={`${chipSelect} ${STATUS_CHIP[p.status] ?? ""}`}
                >
                  {PHONE_STATUSES.map((s) => <option key={s} value={s}>{s === "dnc" ? "DNC" : s}</option>)}
                </select>
                <button type="button" onClick={() => void removePhone(p)} className="text-xs text-slate-400 hover:text-red-600" aria-label="Remove phone">
                  ✕
                </button>
              </span>
            </li>
          ))}
          {phones.length === 0 && <li className="px-2 py-1.5 text-sm text-slate-400">No phones.</li>}
        </ul>
        <form onSubmit={(e) => void addPhone(e)} className="mt-1.5 flex gap-2">
          <input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="Add phone…" className={`${inputCls} mt-0 flex-1`} />
          <button type="submit" disabled={!newPhone.trim()} className="rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            Add
          </button>
        </form>
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Emails</p>
        <ul className="mt-1 divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
          {emails.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm">
              <a href={mailtoHref(m.email)} className="font-medium text-emerald-700 hover:underline">
                {m.email}
              </a>
              {m.is_primary ? (
                <span className="text-xs font-semibold text-slate-500">★ primary</span>
              ) : (
                <button type="button" onClick={() => void makePrimaryEmail(m.id)} className="text-xs text-slate-400 hover:text-emerald-700">
                  make primary
                </button>
              )}
              <span className="ml-auto flex items-center gap-2">
                <select value={m.label} onChange={(e) => void updateEmail(m.id, { label: e.target.value })} className={miniSelect}>
                  {EMAIL_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
                <select
                  value={m.status}
                  onChange={(e) => void updateEmail(m.id, { status: e.target.value })}
                  className={`${chipSelect} ${STATUS_CHIP[m.status] ?? ""}`}
                >
                  {EMAIL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <button type="button" onClick={() => void removeEmail(m)} className="text-xs text-slate-400 hover:text-red-600" aria-label="Remove email">
                  ✕
                </button>
              </span>
            </li>
          ))}
          {emails.length === 0 && <li className="px-2 py-1.5 text-sm text-slate-400">No emails.</li>}
        </ul>
        <form onSubmit={(e) => void addEmail(e)} className="mt-1.5 flex gap-2">
          <input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="Add email…" className={`${inputCls} mt-0 flex-1`} />
          <button type="submit" disabled={!newEmail.trim()} className="rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            Add
          </button>
        </form>
      </div>
    </div>
  );
}
