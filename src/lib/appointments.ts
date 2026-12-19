import { supabase } from "./supabase";
import { DEAL_LABEL_FIELDS, type DealLabelRef } from "./deals";
import type { Tables } from "./database.types";

export type AppointmentType = "call" | "site_visit" | "meeting" | "closing" | "other";
export type AppointmentStatus = "scheduled" | "completed" | "canceled" | "no_show";

// Stored values come from the 0014 check constraint; the labels are free to change.
export const APPOINTMENT_TYPES: { value: AppointmentType; label: string; cls: string }[] = [
  { value: "call", label: "Phone call", cls: "border-emerald-300 bg-emerald-50 text-emerald-900" },
  { value: "closing", label: "Consultation", cls: "border-violet-300 bg-violet-50 text-violet-900" },
  { value: "meeting", label: "Video meeting", cls: "border-blue-300 bg-blue-50 text-blue-900" },
  { value: "site_visit", label: "On-site visit", cls: "border-amber-300 bg-amber-50 text-amber-900" },
  { value: "other", label: "Other", cls: "border-slate-300 bg-slate-50 text-slate-800" },
];

export const APPOINTMENT_STATUSES: { value: AppointmentStatus; label: string }[] = [
  { value: "scheduled", label: "Scheduled" },
  { value: "completed", label: "Completed" },
  { value: "no_show", label: "No-show" },
  { value: "canceled", label: "Canceled" },
];

export const DURATIONS = [15, 30, 45, 60, 90, 120, 180];

export const TIME_ZONES: { value: string; label: string }[] = [
  { value: "America/New_York", label: "Eastern (ET)" },
  { value: "America/Chicago", label: "Central (CT)" },
  { value: "America/Denver", label: "Mountain (MT)" },
  { value: "America/Phoenix", label: "Arizona (MST)" },
  { value: "America/Los_Angeles", label: "Pacific (PT)" },
  { value: "Asia/Manila", label: "Philippines (PHT)" },
];

export function tzLabel(tz: string): string {
  return TIME_ZONES.find((z) => z.value === tz)?.label ?? tz;
}

/** The time zones to proposal: the fixed list plus the browser's own and any extra in use. */
export function timeZoneOptions(...extra: (string | null | undefined)[]) {
  const out = [...TIME_ZONES];
  for (const tz of [browserTimeZone(), ...extra]) {
    if (tz && !out.some((z) => z.value === tz)) out.push({ value: tz, label: tz });
  }
  return out;
}

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export interface AppointmentRow extends Tables<"appointments"> {
  deal: DealLabelRef | null;
  contact: { id: string; full_name: string } | null;
}

export const APPOINTMENT_SELECT = `*,
  deal:deals!appointments_deal_id_fkey(${DEAL_LABEL_FIELDS}),
  contact:contacts!appointments_contact_id_fkey(id, full_name)`;

// ---------- Time-zone math (no library: Intl does the zone rules) ----------

const partsFmt = new Map<string, Intl.DateTimeFormat>();
function fmtFor(tz: string) {
  let f = partsFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFmt.set(tz, f);
  }
  return f;
}

/** Wall-clock date/time of an instant in a zone. */
export function partsInZone(d: Date, tz: string): { date: string; time: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const { type, value } of fmtFor(tz).formatToParts(d)) p[type] = value;
  const hour = p.hour === "24" ? "00" : p.hour;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${hour}:${p.minute}`,
    minutes: Number(hour) * 60 + Number(p.minute),
  };
}

/** Zone offset (ms, local minus UTC) at an instant. */
function offsetAt(ms: number, tz: string): number {
  const p: Record<string, string> = {};
  for (const { type, value } of fmtFor(tz).formatToParts(new Date(ms))) p[type] = value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, p.hour === "24" ? 0 : +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock date ("2026-11-03") and time ("14:00") mean in a zone. */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let ms = wall - offsetAt(wall, tz);
  // second pass lands on the right side of a DST change
  ms = wall - offsetAt(ms, tz);
  return new Date(ms);
}

/** Calendar arithmetic on "yyyy-mm-dd" strings (zone-free). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function fmtTime(d: Date | string, tz: string): string {
  return new Date(d).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}

export function fmtDateTime(d: Date | string, tz: string): string {
  return new Date(d).toLocaleString("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/** Side-by-side lanes for overlapping items in one day column. */
export function layoutLanes<T extends { start: number; end: number }>(items: T[]) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { item: T; lane: number; lanes: number }[] = [];
  let cluster: { item: T; lane: number; lanes: number }[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    for (const c of cluster) c.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
  };
  for (const item of sorted) {
    if (item.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((e) => e <= item.start);
    if (lane === -1) lane = laneEnds.push(item.end) - 1;
    else laneEnds[lane] = item.end;
    cluster.push({ item, lane, lanes: 0 });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  flush();
  return out;
}

// ---------- Google Calendar (calendar-sync Edge Function) ----------

export interface BusyBlock {
  start: string;
  end: string;
}

/** Push one appointment (or every pending one) to Google. Never throws: sync state lives on the row. */
export async function syncAppointments(appointmentId?: string): Promise<string | null> {
  const { error } = await supabase.functions.invoke("calendar-sync", {
    body: { action: "sync", appointment_id: appointmentId },
  });
  return error ? error.message : null;
}

export async function fetchBusy(
  timeMin: Date,
  timeMax: Date,
  profileIds?: string[]
): Promise<Record<string, BusyBlock[]> | null> {
  const { data, error } = await supabase.functions.invoke("calendar-sync", {
    body: {
      action: "busy",
      time_min: timeMin.toISOString(),
      time_max: timeMax.toISOString(),
      profile_ids: profileIds,
    },
  });
  if (error || !data?.busy) return null;
  return data.busy as Record<string, BusyBlock[]>;
}

export async function fetchCalendarInfo(): Promise<
  { configured: boolean; service_account_email: string | null } | { error: string }
> {
  const { data, error } = await supabase.functions.invoke("calendar-sync", { body: { action: "info" } });
  if (error) return { error: error.message };
  return data;
}
