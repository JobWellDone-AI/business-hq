import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import type { Tables, TablesUpdate } from "../lib/database.types";
import {
  APPOINTMENT_STATUSES,
  APPOINTMENT_TYPES,
  DURATIONS,
  browserTimeZone,
  fetchBusy,
  fmtDateTime,
  fmtTime,
  partsInZone,
  syncAppointments,
  timeZoneOptions,
  tzLabel,
  zonedToUtc,
  type AppointmentRow,
  type AppointmentStatus,
  type AppointmentType,
  type BusyBlock,
} from "../lib/appointments";
import { Field, inputCls } from "./ui";
import { dealLabel } from "../lib/deals";

interface DealOption {
  id: string;
  company: { name: string; address: string | null; city: string | null; state: string | null } | null;
  primary_contact: { id: string; full_name: string; primary_phone: string | null } | null;
}

const COMPANY_FIELDS = "name, address, city, state";
const CONTACT_FIELDS = "id, full_name, primary_phone";
// two shapes: a filter on an embedded table only narrows the parent rows when the embed is !inner
const DEAL_SELECT = `id, company:companies!deals_company_id_fkey(${COMPANY_FIELDS}),
  primary_contact:contacts!deals_primary_contact_id_fkey(${CONTACT_FIELDS})`;
const BY_CONTACT = `id, company:companies!deals_company_id_fkey(${COMPANY_FIELDS}),
  primary_contact:contacts!deals_primary_contact_id_fkey!inner(${CONTACT_FIELDS})`;
const BY_COMPANY = `id, company:companies!deals_company_id_fkey!inner(${COMPANY_FIELDS}),
  primary_contact:contacts!deals_primary_contact_id_fkey(${CONTACT_FIELDS})`;

function dealOptionLabel(d: DealOption): string {
  const place = [d.company?.city, d.company?.state].filter(Boolean).join(", ");
  return `${dealLabel(d)}${place ? ` · ${place}` : ""}`;
}

interface Props {
  existing?: AppointmentRow;
  /** New appointment: wall-clock date/time in `defaultTz`. */
  defaults?: { date: string; time: string; dealId?: string };
  defaultTz: string;
  defaultAssignee: string;
  profiles: Tables<"profiles">[];
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}

export default function AppointmentForm({
  existing,
  defaults,
  defaultTz,
  defaultAssignee,
  profiles,
  userId,
  onClose,
  onSaved,
}: Props) {
  const initTz = existing?.time_zone ?? defaultTz;
  const initStart = existing ? partsInZone(new Date(existing.starts_at), initTz) : null;
  const initDuration = existing
    ? Math.round((Date.parse(existing.ends_at) - Date.parse(existing.starts_at)) / 60_000)
    : 30;

  const [title, setTitle] = useState(existing?.title ?? "");
  const [type, setType] = useState<AppointmentType>((existing?.appointment_type as AppointmentType) ?? "call");
  const [status, setStatus] = useState<AppointmentStatus>((existing?.status as AppointmentStatus) ?? "scheduled");
  const [date, setDate] = useState(initStart?.date ?? defaults?.date ?? partsInZone(new Date(), initTz).date);
  const [time, setTime] = useState(initStart?.time ?? defaults?.time ?? "09:00");
  const [duration, setDuration] = useState(initDuration);
  const [tz, setTz] = useState(initTz);
  const [assignedTo, setAssignedTo] = useState(existing?.assigned_to ?? defaultAssignee);
  const [dealId, setDealId] = useState(existing?.deal_id ?? defaults?.dealId ?? "");
  const [contactId, setContactId] = useState(existing?.contact_id ?? "");
  const [phone, setPhone] = useState(existing?.phone ?? "");
  const [location, setLocation] = useState(existing?.location ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");

  const [dealQuery, setDealQuery] = useState("");
  const [dealOptions, setDealOptions] = useState<DealOption[]>([]);
  const [selectedDeal, setSelectedDeal] = useState<DealOption | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assignee = profiles.find((p) => p.id === assignedTo);
  const startsAt = date && time ? zonedToUtc(date, time, tz) : null;
  const endsAt = startsAt ? new Date(startsAt.getTime() + duration * 60_000) : null;

  // Linked deal shown even when it isn't in the search results.
  useEffect(() => {
    if (!dealId || selectedDeal?.id === dealId) return;
    void supabase
      .from("deals")
      .select(DEAL_SELECT)
      .eq("id", dealId)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        const d = data as unknown as DealOption;
        setSelectedDeal(d);
        if (!existing) applyDeal(d);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId]);

  // Deal search: company or contact name, newest first.
  useEffect(() => {
    let live = true;
    const q = dealQuery.trim();
    const t = setTimeout(async () => {
      const base = (sel: string) => supabase.from("deals").select(sel).is("deleted_at", null);
      const like = `%${q.replace(/[%_]/g, "")}%`;
      const results = q
        ? await Promise.all([
            base(BY_COMPANY).ilike("company.name", like).order("updated_at", { ascending: false }).limit(25),
            base(BY_CONTACT).ilike("primary_contact.full_name", like).order("updated_at", { ascending: false }).limit(25),
          ])
        : [await base(DEAL_SELECT).order("updated_at", { ascending: false }).limit(25)];
      if (!live) return;
      const seen = new Set<string>();
      const merged: DealOption[] = [];
      for (const r of results) {
        for (const d of (r.data ?? []) as unknown as DealOption[]) {
          if (!seen.has(d.id)) {
            seen.add(d.id);
            merged.push(d);
          }
        }
      }
      setDealOptions(merged);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [dealQuery]);

  // Double-booking check: other appointments for this person + their Google busy time.
  const startMs = startsAt?.getTime() ?? 0;
  const endMs = endsAt?.getTime() ?? 0;
  useEffect(() => {
    if (!startMs || !assignedTo || status === "canceled") {
      setConflicts([]);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      const [{ data: overlap }, busy] = await Promise.all([
        supabase
          .from("appointments")
          .select("id, title, starts_at, ends_at")
          .is("deleted_at", null)
          .neq("status", "canceled")
          .eq("assigned_to", assignedTo)
          .lt("starts_at", new Date(endMs).toISOString())
          .gt("ends_at", new Date(startMs).toISOString()),
        assignee?.google_calendar_id
          ? fetchBusy(new Date(startMs), new Date(endMs), [assignedTo])
          : Promise.resolve(null),
      ]);
      if (!live) return;
      const others = (overlap ?? []).filter((a) => a.id !== existing?.id);
      const out = others.map((a) => `${a.title} (${fmtTime(a.starts_at, tz)}–${fmtTime(a.ends_at, tz)})`);
      // Our own synced events show up as Google busy time; don't count those twice.
      const ours = new Set(
        [...others, ...(existing ? [existing] : [])].map((a) => `${Date.parse(a.starts_at)}-${Date.parse(a.ends_at)}`)
      );
      for (const b of (busy?.[assignedTo] ?? []) as BusyBlock[]) {
        if (!ours.has(`${Date.parse(b.start)}-${Date.parse(b.end)}`)) {
          out.push(`Busy on Google Calendar ${fmtTime(b.start, tz)}–${fmtTime(b.end, tz)}`);
        }
      }
      setConflicts(out);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [startMs, endMs, assignedTo, status, tz, existing, assignee?.google_calendar_id]);

  function applyDeal(d: DealOption) {
    setSelectedDeal(d);
    setDealId(d.id);
    if (d.primary_contact) {
      setContactId(d.primary_contact.id);
      if (!phone && d.primary_contact.primary_phone) setPhone(d.primary_contact.primary_phone);
      if (!title.trim()) {
        const label = APPOINTMENT_TYPES.find((t) => t.value === type)?.label ?? "Call";
        setTitle(`${label} — ${d.primary_contact.full_name}`);
      }
    }
    if (!location && type === "site_visit") {
      setLocation([d.company?.address, d.company?.city, d.company?.state].filter(Boolean).join(", "));
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!startsAt || !endsAt) return;
    setSaving(true);
    setError(null);
    const payload: TablesUpdate<"appointments"> = {
      title: title.trim(),
      appointment_type: type,
      status,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      time_zone: tz,
      assigned_to: assignedTo,
      deal_id: dealId || null,
      contact_id: dealId ? contactId || null : null,
      phone: phone.trim() || null,
      location: location.trim() || null,
      notes: notes.trim() || null,
      updated_by: userId,
    };
    const { data, error } = existing
      ? await supabase.from("appointments").update(payload).eq("id", existing.id).select("id").single()
      : await supabase
          .from("appointments")
          .insert({
            ...payload,
            title: title.trim(),
            starts_at: startsAt.toISOString(),
            ends_at: endsAt.toISOString(),
            assigned_to: assignedTo,
            created_by: userId,
          })
          .select("id")
          .single();
    if (error) {
      setSaving(false);
      setError(error.message);
      return;
    }
    await syncAppointments(data.id);
    setSaving(false);
    onSaved();
  }

  async function handleDelete() {
    if (!existing) return;
    setSaving(true);
    const { error } = await supabase
      .from("appointments")
      .update({ deleted_at: new Date().toISOString(), updated_by: userId })
      .eq("id", existing.id);
    if (error) {
      setSaving(false);
      setError(error.message);
      return;
    }
    await syncAppointments(existing.id);
    setSaving(false);
    onSaved();
  }

  const myTz = browserTimeZone();
  const durationOptions = DURATIONS.includes(duration) ? DURATIONS : [...DURATIONS, duration].sort((a, b) => a - b);
  const fmtDur = (m: number) => (m < 60 ? `${m} min` : `${m / 60} hr${m > 60 ? "s" : ""}`.replace(".5 hrs", "½ hrs"));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 py-12" onClick={onClose}>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{existing ? "Edit appointment" : "New appointment"}</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div className="mt-4 grid grid-cols-6 gap-3">
          <Field label="Title *" className="col-span-6">
            <input
              required
              autoFocus={!existing}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Call with Jane Smith about her quote"
              className={inputCls}
            />
          </Field>
          <Field label="Type" className="col-span-2">
            <select value={type} onChange={(e) => setType(e.target.value as AppointmentType)} className={inputCls}>
              {APPOINTMENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </Field>
          <Field label="On whose calendar" className="col-span-2">
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={inputCls}>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.full_name}</option>
              ))}
            </select>
          </Field>
          <Field label="Status" className="col-span-2">
            <select value={status} onChange={(e) => setStatus(e.target.value as AppointmentStatus)} className={inputCls}>
              {APPOINTMENT_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </Field>

          <Field label="Date *" className="col-span-2">
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Start time *" className="col-span-1">
            <input type="time" required step={300} value={time} onChange={(e) => setTime(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Length" className="col-span-1">
            <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} className={inputCls}>
              {durationOptions.map((m) => (
                <option key={m} value={m}>{fmtDur(m)}</option>
              ))}
            </select>
          </Field>
          <Field label="Time zone" className="col-span-2">
            <select value={tz} onChange={(e) => setTz(e.target.value)} className={inputCls}>
              {timeZoneOptions(tz, assignee?.time_zone).map((z) => (
                <option key={z.value} value={z.value}>{z.label}</option>
              ))}
            </select>
          </Field>
          {startsAt && (assignee?.time_zone !== tz || myTz !== tz) && (
            <div className="col-span-6 -mt-1 space-y-0.5 text-xs text-slate-500">
              {assignee && assignee.time_zone !== tz && (
                <p>= {fmtDateTime(startsAt, assignee.time_zone)} for {assignee.full_name} ({tzLabel(assignee.time_zone)})</p>
              )}
              {myTz !== tz && myTz !== assignee?.time_zone && (
                <p>= {fmtDateTime(startsAt, myTz)} your time ({tzLabel(myTz)})</p>
              )}
            </div>
          )}
          {conflicts.length > 0 && (
            <div className="col-span-6 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <p className="font-semibold">⚠ {assignee?.full_name ?? "They"} already has something then:</p>
              <ul className="mt-0.5 list-disc pl-4">
                {conflicts.map((c, i) => <li key={i}>{c}</li>)}
              </ul>
            </div>
          )}

          <Field label="Linked deal" className="col-span-6">
            {selectedDeal && dealId ? (
              <div className="mt-1 flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm">
                <span className="flex flex-wrap items-center gap-1">
                  {dealOptionLabel(selectedDeal)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setDealId("");
                    setContactId("");
                    setSelectedDeal(null);
                  }}
                  className="text-xs text-slate-500 hover:text-red-600"
                >
                  Remove
                </button>
              </div>
            ) : (
              <>
                <input
                  value={dealQuery}
                  onChange={(e) => setDealQuery(e.target.value)}
                  placeholder="Search company or contact name…"
                  className={inputCls}
                />
                <select
                  value=""
                  onChange={(e) => {
                    const d = dealOptions.find((o) => o.id === e.target.value);
                    if (d) applyDeal(d);
                  }}
                  className={inputCls}
                >
                  <option value="">{dealOptions.length ? `— pick a deal (${dealOptions.length}) —` : "— no matching deals —"}</option>
                  {dealOptions.map((d) => (
                    <option key={d.id} value={d.id}>{dealOptionLabel(d)}</option>
                  ))}
                </select>
              </>
            )}
          </Field>

          <Field label="Phone to call" className="col-span-2">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Location / meeting link" className="col-span-4">
            <input value={location} onChange={(e) => setLocation(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Notes (shows in the Google event)" className="col-span-6">
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </Field>
        </div>

        {existing && <SyncStatus row={existing} assignee={profiles.find((p) => p.id === existing.assigned_to)} />}

        {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        <div className="mt-4 flex items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {saving ? "Saving…" : existing ? "Save appointment" : "Book appointment"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </button>
          {existing && (
            <button
              type="button"
              disabled={saving}
              onClick={() => (confirmDelete ? void handleDelete() : setConfirmDelete(true))}
              className={`ml-auto rounded-md px-3 py-1.5 text-sm font-medium ${
                confirmDelete ? "bg-red-600 text-white hover:bg-red-700" : "text-red-600 hover:bg-red-50"
              }`}
            >
              {confirmDelete ? "Click again to delete" : "Delete"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function SyncStatus({ row, assignee }: { row: AppointmentRow; assignee?: Tables<"profiles"> }) {
  const [retrying, setRetrying] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const s = row.google_sync_status;

  const text =
    s === "synced"
      ? `✓ On ${assignee?.full_name ?? "their"}'s Google Calendar${row.google_synced_at ? ` (updated ${new Date(row.google_synced_at).toLocaleString()})` : ""}`
      : s === "skipped" || !assignee?.google_calendar_id
        ? `Not on Google Calendar — ${assignee?.full_name ?? "this person"} hasn't connected one (Settings → Google Calendar).`
        : s === "error"
          ? `Google Calendar sync failed: ${row.google_sync_error ?? "unknown error"}`
          : "Waiting to copy to Google Calendar…";

  return (
    <div
      className={`mt-4 flex items-center justify-between gap-3 rounded-md px-3 py-2 text-xs ${
        s === "synced" ? "bg-emerald-50 text-emerald-800" : s === "error" ? "bg-red-50 text-red-700" : "bg-slate-50 text-slate-600"
      }`}
    >
      <span>{msg ?? text}</span>
      {(s === "error" || s === "pending") && assignee?.google_calendar_id && (
        <button
          type="button"
          disabled={retrying}
          onClick={async () => {
            setRetrying(true);
            const err = await syncAppointments(row.id);
            setRetrying(false);
            setMsg(err ? `Retry failed: ${err}` : "Retried — reopen to see the result.");
          }}
          className="shrink-0 rounded border border-current px-2 py-0.5 font-medium"
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      )}
    </div>
  );
}
