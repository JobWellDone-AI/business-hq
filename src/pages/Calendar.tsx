import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";
import { useAuth } from "../contexts/AuthContext";
import AppointmentForm from "../components/AppointmentForm";
import {
  APPOINTMENT_SELECT,
  APPOINTMENT_TYPES,
  addDays,
  browserTimeZone,
  dayOfWeek,
  fetchBusy,
  fmtTime,
  layoutLanes,
  partsInZone,
  syncAppointments,
  timeZoneOptions,
  tzLabel,
  zonedToUtc,
  type AppointmentRow,
  type BusyBlock,
} from "../lib/appointments";
import { NAV_LABELS } from "../lib/brand";

type CalMode = "week" | "month";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_PX = 48;
const BUSY_STRIPES =
  "repeating-linear-gradient(135deg, #f1f5f9 0 6px, #e2e8f0 6px 12px)"; // slate-100 / slate-200

const typeCls = (t: string) => APPOINTMENT_TYPES.find((x) => x.value === t)?.cls ?? APPOINTMENT_TYPES.find((x) => x.value === "other")!.cls;

const syncIcon = (a: AppointmentRow) =>
  a.google_sync_status === "synced" ? "" : a.google_sync_status === "error" ? " ⚠" : a.google_sync_status === "pending" ? " ⋯" : "";

/** Part of [start, end) that falls on `date` (in tz), as minutes from midnight; null if none. */
function segmentOn(date: string, start: Date, end: Date, tz: string): { start: number; end: number } | null {
  const s = partsInZone(start, tz);
  const e = partsInZone(end, tz);
  if (s.date > date || e.date < date || (e.date === date && e.minutes === 0 && s.date < date)) return null;
  const from = s.date === date ? s.minutes : 0;
  const to = e.date === date ? e.minutes : 1440;
  return to > from ? { start: from, end: to } : null;
}

export default function Calendar() {
  const { session, profile } = useAuth();
  const userId = session?.user.id ?? "";
  const [params, setParams] = useSearchParams();

  const [profiles, setProfiles] = useState<Tables<"profiles">[]>([]);
  const [mode, setMode] = useState<CalMode>(() => (localStorage.getItem("calendarMode") as CalMode) || "week");
  const [person, setPerson] = useState<string | null>(() => localStorage.getItem("calendarPerson"));
  const [tzOverride, setTzOverride] = useState<string | null>(() => localStorage.getItem("calendarTz"));
  const [anchor, setAnchor] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<AppointmentRow[]>([]);
  const [busy, setBusy] = useState<BusyBlock[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [editor, setEditor] = useState<
    { existing?: AppointmentRow; date?: string; time?: string; dealId?: string } | null
  >(null);
  const [now, setNow] = useState(() => new Date());
  const pendingSynced = useRef(false);

  useEffect(() => {
    void supabase
      .from("profiles")
      .select("*")
      .eq("is_active", true)
      .order("full_name")
      .then(({ data }) => setProfiles(data ?? []));
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  const owner = profiles.find((p) => p.role === "owner") ?? profile;
  // Default view: the owner's calendar (that's who the VAs book for), in the owner's zone.
  const personId = person === "" ? "" : person && profiles.some((p) => p.id === person) ? person : owner?.id ?? "";
  const selected = profiles.find((p) => p.id === personId);
  const tz = tzOverride ?? selected?.time_zone ?? owner?.time_zone ?? "America/New_York";
  const today = partsInZone(now, tz).date;
  const anchorDate = anchor ?? today;

  // Deal page "Book appointment" link: /calendar?deal=<id>
  useEffect(() => {
    const dealId = params.get("deal");
    if (dealId && profiles.length) {
      setEditor({ dealId });
      setParams({}, { replace: true });
    }
  }, [params, profiles.length, setParams]);

  const days = useMemo(() => {
    if (mode === "week") {
      const start = addDays(anchorDate, -dayOfWeek(anchorDate));
      return Array.from({ length: 7 }, (_, i) => ({ date: addDays(start, i), inScope: true }));
    }
    const first = `${anchorDate.slice(0, 7)}-01`;
    const gridStart = addDays(first, -dayOfWeek(first));
    return Array.from({ length: 42 }, (_, i) => {
      const date = addDays(gridStart, i);
      return { date, inScope: date.slice(0, 7) === first.slice(0, 7) };
    });
  }, [anchorDate, mode]);

  const rangeStart = zonedToUtc(days[0].date, "00:00", tz).toISOString();
  const rangeEnd = zonedToUtc(addDays(days[days.length - 1].date, 1), "00:00", tz).toISOString();

  async function load() {
    let q = supabase
      .from("appointments")
      .select(APPOINTMENT_SELECT)
      .is("deleted_at", null)
      .lt("starts_at", rangeEnd)
      .gt("ends_at", rangeStart)
      .order("starts_at");
    if (personId) q = q.eq("assigned_to", personId);
    const { data, error } = await q;
    if (error) setError(error.message);
    else setAppointments(data as unknown as AppointmentRow[]);
    setLoading(false);

    // Anything left unsynced (e.g. the tab closed mid-save) gets pushed once per visit.
    if (!pendingSynced.current && data?.some((a) => a.google_sync_status === "pending")) {
      pendingSynced.current = true;
      if (!(await syncAppointments())) void load();
    }
  }

  useEffect(() => {
    if (!profiles.length) return;
    void load();
    setBusy([]);
    if (selected?.google_calendar_id) {
      void fetchBusy(new Date(rangeStart), new Date(rangeEnd), [selected.id]).then((b) => setBusy(b?.[selected.id] ?? []));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeStart, rangeEnd, personId, profiles.length]);

  // Google busy time that isn't one of our own synced appointments.
  const foreignBusy = useMemo(() => {
    const ours = new Set(appointments.map((a) => `${Date.parse(a.starts_at)}-${Date.parse(a.ends_at)}`));
    return busy.filter((b) => !ours.has(`${Date.parse(b.start)}-${Date.parse(b.end)}`));
  }, [busy, appointments]);

  const unsynced = appointments.filter(
    (a) => a.google_sync_status === "pending" || a.google_sync_status === "error"
  ).length;

  function shift(dir: -1 | 1) {
    if (mode === "week") setAnchor(addDays(anchorDate, 7 * dir));
    else {
      const [y, m] = anchorDate.split("-").map(Number);
      const d = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchor(d.toISOString().slice(0, 10));
    }
  }

  const title =
    mode === "month"
      ? new Date(`${anchorDate.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
      : `${fmtDay(days[0].date)} – ${fmtDay(days[6].date)}, ${days[6].date.slice(0, 4)}`;

  const defaultAssignee = personId || owner?.id || userId;
  const myTz = browserTimeZone();

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.calendar}</h1>
        <div className="flex items-center gap-2">
          {unsynced > 0 && (
            <button
              type="button"
              disabled={syncing}
              onClick={async () => {
                setSyncing(true);
                const err = await syncAppointments();
                setSyncing(false);
                if (err) setError(`Google sync: ${err}`);
                await load();
              }}
              className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-800 hover:bg-amber-100"
              title="Appointments not yet on Google Calendar"
            >
              {syncing ? "Syncing…" : `${unsynced} not on Google yet · Sync now`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditor({ date: anchorDate === today ? today : anchorDate, time: "09:00" })}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            + New Appointment
          </button>
        </div>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => shift(-1)} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">←</button>
          <button type="button" onClick={() => setAnchor(null)} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">Today</button>
          <button type="button" onClick={() => shift(1)} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">→</button>
          <h2 className="ml-2 text-sm font-semibold text-slate-700">{title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={personId}
            onChange={(e) => {
              setPerson(e.target.value);
              localStorage.setItem("calendarPerson", e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
          >
            <option value="">Everyone</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.full_name}'s calendar</option>
            ))}
          </select>
          <select
            value={tz}
            onChange={(e) => {
              setTzOverride(e.target.value);
              localStorage.setItem("calendarTz", e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
            title="Times on this page are shown in this zone"
          >
            {timeZoneOptions(tz, owner?.time_zone).map((z) => (
              <option key={z.value} value={z.value}>Times in {z.label}</option>
            ))}
          </select>
          <div className="flex rounded-md border border-slate-300">
            {(["week", "month"] as CalMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  localStorage.setItem("calendarMode", m);
                }}
                className={`px-3 py-1 text-sm capitalize first:rounded-l-md last:rounded-r-md ${
                  mode === m ? "bg-emerald-600 font-medium text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="mt-2 text-xs text-slate-500">
        All times in <strong>{tzLabel(tz)}</strong>
        {myTz !== tz && <> · your computer is on {tzLabel(myTz)}</>}
        {selected && !selected.google_calendar_id && (
          <> · {selected.full_name} hasn't connected Google Calendar (<Link to="/settings" className="text-emerald-700 hover:underline">Settings</Link>)</>
        )}
        {selected?.google_calendar_id && <> · grey blocks = busy on {selected.full_name}'s Google Calendar</>}
        {" · click an empty slot to book"}
      </p>

      {loading ? (
        <p className="mt-8 text-center text-sm text-slate-400">Loading…</p>
      ) : mode === "week" ? (
        <WeekGrid
          days={days.map((d) => d.date)}
          today={today}
          now={now}
          tz={tz}
          appointments={appointments}
          busy={foreignBusy}
          showWho={!personId}
          profiles={profiles}
          onSlot={(date, time) => setEditor({ date, time })}
          onOpen={(a) => setEditor({ existing: a })}
        />
      ) : (
        <MonthGrid
          days={days}
          today={today}
          tz={tz}
          appointments={appointments}
          onDay={(date) => setEditor({ date, time: "09:00" })}
          onOpen={(a) => setEditor({ existing: a })}
          onMore={(date) => {
            setMode("week");
            setAnchor(date);
          }}
        />
      )}

      {editor && (
        <AppointmentForm
          existing={editor.existing}
          defaults={editor.date ? { date: editor.date, time: editor.time ?? "09:00" } : editor.dealId ? { date: today, time: "09:00", dealId: editor.dealId } : undefined}
          defaultTz={tz}
          defaultAssignee={defaultAssignee}
          profiles={profiles}
          userId={userId}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

const fmtDay = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

interface WeekProps {
  days: string[];
  today: string;
  now: Date;
  tz: string;
  appointments: AppointmentRow[];
  busy: BusyBlock[];
  showWho: boolean;
  profiles: Tables<"profiles">[];
  onSlot: (date: string, time: string) => void;
  onOpen: (a: AppointmentRow) => void;
}

function WeekGrid({ days, today, now, tz, appointments, busy, showWho, profiles, onSlot, onOpen }: WeekProps) {
  const perDay = days.map((date) => ({
    date,
    appts: layoutLanes(
      appointments.flatMap((a) => {
        const seg = segmentOn(date, new Date(a.starts_at), new Date(a.ends_at), tz);
        return seg ? [{ ...seg, a }] : [];
      })
    ),
    busy: busy.flatMap((b) => {
      const seg = segmentOn(date, new Date(b.start), new Date(b.end), tz);
      return seg ? [seg] : [];
    }),
  }));

  // 7am–9pm, stretched to fit anything earlier or later.
  let firstHour = 7;
  let lastHour = 21;
  for (const d of perDay) {
    for (const { item } of d.appts) {
      firstHour = Math.min(firstHour, Math.floor(item.start / 60));
      lastHour = Math.max(lastHour, Math.ceil(item.end / 60));
    }
  }
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const height = hours.length * HOUR_PX;
  const y = (min: number) => ((min - firstHour * 60) / 60) * HOUR_PX;
  const nowParts = partsInZone(now, tz);
  const firstName = (id: string) => profiles.find((p) => p.id === id)?.full_name.split(" ")[0] ?? "";

  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <div className="grid min-w-[760px]" style={{ gridTemplateColumns: "56px repeat(7, minmax(0, 1fr))" }}>
        <div className="border-b border-slate-200" />
        {days.map((date, i) => (
          <div key={date} className="border-b border-l border-slate-200 px-2 py-1.5 text-center">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{DOW[i]}</p>
            <p
              className={`mx-auto mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold ${
                date === today ? "bg-emerald-600 text-white" : "text-slate-700"
              }`}
            >
              {Number(date.slice(8))}
            </p>
          </div>
        ))}

        <div className="relative" style={{ height }}>
          {hours.map((h) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-slate-400" style={{ top: y(h * 60) }}>
              {h === firstHour ? "" : `${h % 12 || 12}${h < 12 ? "am" : "pm"}`}
            </span>
          ))}
        </div>

        {perDay.map(({ date, appts, busy: dayBusy }) => (
          <div
            key={date}
            className="relative cursor-pointer border-l border-slate-200"
            style={{ height }}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const min = firstHour * 60 + ((e.clientY - rect.top) / HOUR_PX) * 60;
              const slot = Math.max(0, Math.min(23 * 60 + 30, Math.floor(min / 30) * 30));
              onSlot(date, `${String(Math.floor(slot / 60)).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}`);
            }}
          >
            {hours.map((h) => (
              <div key={h} className="absolute inset-x-0 border-t border-slate-100" style={{ top: y(h * 60) }} />
            ))}
            {dayBusy.map((b, i) => (
              <div
                key={i}
                className="absolute inset-x-0 px-1 text-[10px] text-slate-500"
                style={{ top: y(b.start), height: Math.max(12, y(b.end) - y(b.start)), backgroundImage: BUSY_STRIPES }}
                title="Busy on Google Calendar"
              >
                Busy
              </div>
            ))}
            {appts.map(({ item: { start, end, a }, lane, lanes }) => (
              <button
                key={a.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(a);
                }}
                title={`${a.title}\n${fmtTime(a.starts_at, tz)}–${fmtTime(a.ends_at, tz)}`}
                className={`absolute overflow-hidden rounded border-l-4 px-1.5 py-0.5 text-left text-[11px] leading-tight shadow-sm hover:z-10 hover:shadow ${typeCls(a.appointment_type)} ${
                  a.status === "canceled" ? "line-through opacity-50" : a.status !== "scheduled" ? "opacity-70" : ""
                }`}
                style={{
                  top: y(start) + 1,
                  height: Math.max(20, y(end) - y(start) - 2),
                  left: `calc(${(lane / lanes) * 100}% + 2px)`,
                  width: `calc(${100 / lanes}% - 4px)`,
                }}
              >
                <span className="font-semibold">{fmtTime(a.starts_at, tz)}</span>
                {syncIcon(a)} {a.title}
                {showWho && <span className="block text-[10px] opacity-70">{firstName(a.assigned_to)}</span>}
              </button>
            ))}
            {date === today && nowParts.minutes >= firstHour * 60 && nowParts.minutes <= lastHour * 60 && (
              <div className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-red-500" style={{ top: y(nowParts.minutes) }} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

interface MonthProps {
  days: { date: string; inScope: boolean }[];
  today: string;
  tz: string;
  appointments: AppointmentRow[];
  onDay: (date: string) => void;
  onOpen: (a: AppointmentRow) => void;
  onMore: (date: string) => void;
}

function MonthGrid({ days, today, tz, appointments, onDay, onOpen, onMore }: MonthProps) {
  const byDay = useMemo(() => {
    const map = new Map<string, AppointmentRow[]>();
    for (const a of appointments) {
      const date = partsInZone(new Date(a.starts_at), tz).date;
      map.set(date, [...(map.get(date) ?? []), a]);
    }
    return map;
  }, [appointments, tz]);
  const maxChips = 3;

  return (
    <div className="mt-3 grid grid-cols-7 overflow-hidden rounded-lg border border-slate-200 bg-white">
      {DOW.map((d) => (
        <div key={d} className="border-b border-slate-200 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
          {d}
        </div>
      ))}
      {days.map(({ date, inScope }) => {
        const list = byDay.get(date) ?? [];
        return (
          <div
            key={date}
            onClick={() => onDay(date)}
            className={`min-h-24 cursor-pointer border-b border-r border-slate-100 p-1.5 hover:bg-emerald-50/30 ${inScope ? "" : "bg-slate-50/60"}`}
          >
            <p
              className={`text-xs font-medium ${
                date === today
                  ? "inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white"
                  : inScope
                    ? "text-slate-600"
                    : "text-slate-300"
              }`}
            >
              {Number(date.slice(8))}
            </p>
            <div className="mt-1 space-y-1">
              {list.slice(0, maxChips).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(a);
                  }}
                  title={a.title}
                  className={`block w-full truncate rounded border-l-2 px-1.5 py-0.5 text-left text-[11px] font-medium ${typeCls(a.appointment_type)} ${
                    a.status === "canceled" ? "line-through opacity-50" : ""
                  }`}
                >
                  {fmtTime(a.starts_at, tz).replace(":00", "").replace(" ", "").toLowerCase()}
                  {syncIcon(a)} {a.title}
                </button>
              ))}
              {list.length > maxChips && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMore(date);
                  }}
                  className="block w-full truncate px-1.5 text-left text-[11px] text-slate-400 hover:text-slate-600"
                >
                  +{list.length - maxChips} more
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
