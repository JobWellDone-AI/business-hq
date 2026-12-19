import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";
import { useAuth } from "../contexts/AuthContext";
import { fetchCalendarInfo, syncAppointments, timeZoneOptions } from "../lib/appointments";
import { inputCls } from "./ui";

const compactCls = inputCls.replace("w-full", "").replace("mt-1", "mt-0");

/** Settings → Google Calendar: each person's time zone and the Google Calendar their appointments copy to. */
export default function GoogleCalendarSettings() {
  const { profile: me, refreshProfile } = useAuth();
  const canEditOthers = me?.role === "owner" || me?.role === "admin";
  const [team, setTeam] = useState<Tables<"profiles">[]>([]);
  const [info, setInfo] = useState<{ configured: boolean; service_account_email: string | null } | { error: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadTeam() {
    const { data, error } = await supabase.from("profiles").select("*").eq("is_active", true).order("full_name");
    if (error) setError(error.message);
    else setTeam(data);
  }

  useEffect(() => {
    void loadTeam();
    void fetchCalendarInfo().then(setInfo);
  }, []);

  const saEmail = info && "service_account_email" in info ? info.service_account_email : null;

  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Google Calendar & time zones</h2>
      <p className="mt-1 text-sm text-slate-500">
        Appointments booked on the Calendar page are copied to the person's Google Calendar, and their
        Google busy time shows on the Calendar page so nobody double-books them.
      </p>

      <div className="mt-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
        {info == null ? (
          <p className="text-slate-400">Checking the Google connection…</p>
        ) : "error" in info ? (
          <p className="text-amber-700">
            The <code>calendar-sync</code> function isn't reachable yet ({info.error}). Appointments still work
            in the CRM; they'll copy to Google once it's deployed.
          </p>
        ) : !info.configured ? (
          <p className="text-amber-700">
            <code>calendar-sync</code> is deployed but the Google service-account key
            (<code>GOOGLE_SERVICE_ACCOUNT_JSON</code>) isn't set.
          </p>
        ) : (
          <>
            <p className="font-medium text-slate-700">To connect a Google Calendar (once per person):</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-slate-600">
              <li>
                Open <a href="https://calendar.google.com/calendar/r/settings" target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline">Google Calendar settings</a>
                {" "}→ your calendar under "Settings for my calendars" → <em>Share with specific people</em>.
              </li>
              <li>
                Add{" "}
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(saEmail ?? "")}
                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-800 hover:bg-slate-200"
                  title="Copy"
                >
                  {saEmail} ⧉
                </button>{" "}
                with <em>Make changes to events</em>.
              </li>
              <li>Enter that calendar's address (usually your Gmail address) below and Save.</li>
            </ol>
          </>
        )}
      </div>

      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2.5">Person</th>
              <th className="px-3 py-2.5">Time zone</th>
              <th className="px-3 py-2.5">Google Calendar (address)</th>
              <th className="px-3 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {team.map((p) => (
              <PersonRow
                key={p.id}
                person={p}
                editable={canEditOthers || p.id === me?.id}
                onSaved={async () => {
                  await loadTeam();
                  if (p.id === me?.id) await refreshProfile();
                }}
                onError={setError}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PersonRow({
  person,
  editable,
  onSaved,
  onError,
}: {
  person: Tables<"profiles">;
  editable: boolean;
  onSaved: () => Promise<void>;
  onError: (msg: string | null) => void;
}) {
  const [tz, setTz] = useState(person.time_zone);
  const [calendarId, setCalendarId] = useState(person.google_calendar_id ?? "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dirty = tz !== person.time_zone || calendarId.trim() !== (person.google_calendar_id ?? "");

  async function save() {
    setSaving(true);
    onError(null);
    setNotice(null);
    const newCal = calendarId.trim() || null;
    const { error } = await supabase
      .from("profiles")
      .update({ time_zone: tz, google_calendar_id: newCal })
      .eq("id", person.id);
    if (error) {
      setSaving(false);
      onError(error.message);
      return;
    }
    if (newCal !== person.google_calendar_id) {
      // Re-queue this person's upcoming appointments so they land on (or leave) the new calendar.
      await supabase
        .from("appointments")
        .update({ google_sync_status: "pending" })
        .eq("assigned_to", person.id)
        .is("deleted_at", null)
        .gte("ends_at", new Date().toISOString());
      const err = await syncAppointments();
      setNotice(err ? `Saved; Google sync failed: ${err}` : newCal ? "Saved — upcoming appointments copied" : "Saved");
    }
    setSaving(false);
    await onSaved();
  }

  return (
    <tr className="border-b border-slate-100 last:border-0">
      <td className="px-3 py-2.5 font-medium">{person.full_name}</td>
      <td className="px-3 py-2.5">
        <select value={tz} disabled={!editable} onChange={(e) => setTz(e.target.value)} className={compactCls}>
          {timeZoneOptions(tz).map((z) => (
            <option key={z.value} value={z.value}>{z.label}</option>
          ))}
        </select>
      </td>
      <td className="px-3 py-2.5">
        <input
          type="email"
          value={calendarId}
          disabled={!editable}
          onChange={(e) => setCalendarId(e.target.value)}
          placeholder="not connected"
          className={`${compactCls} w-72`}
        />
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-right">
        {notice && <span className="mr-2 text-xs text-slate-500">{notice}</span>}
        {editable && (
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={() => void save()}
            className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      </td>
    </tr>
  );
}
