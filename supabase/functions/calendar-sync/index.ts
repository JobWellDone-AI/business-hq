// Supabase Edge Function: calendar-sync
// Copies CRM appointments (migration 0014) to Google Calendar and
// reads Google free/busy so the Calendar page can show when someone is booked.
//
// Google access is a service account: each person shares their Google
// Calendar with the service account's email ("Make changes to events") and
// enters their calendar id (their Gmail address) in Settings. No OAuth screen,
// no tokens to refresh.
//
// Deploy (see supabase/functions/README.md):
//   supabase secrets set GOOGLE_SERVICE_ACCOUNT_JSON="$(cat key.json)"
//   supabase secrets set APP_URL=https://<the vercel app>   (optional: deal links in events)
//   supabase functions deploy calendar-sync
//
// Called by the app with the user's session (supabase.functions.invoke):
//   { action: "info" }                               → { configured, service_account_email }
//   { action: "sync", appointment_id? }              → sync one, or every pending/error row
//   { action: "busy", time_min, time_max, profile_ids? } → { busy: { <profile_id>: [{start,end}] } }
import { createClient } from "jsr:@supabase/supabase-js@2";

const SA_JSON = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON") ?? "";
const APP_URL = (Deno.env.get("APP_URL") ?? "").replace(/\/$/, "");
const GCAL = "https://www.googleapis.com/calendar/v3";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

function serviceAccount(): ServiceAccount | null {
  if (!SA_JSON) return null;
  try {
    const sa = JSON.parse(SA_JSON);
    return sa.client_email && sa.private_key ? sa : null;
  } catch {
    return null;
  }
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

let cachedToken: { token: string; exp: number } | null = null;

/** OAuth access token for the service account (signed JWT → token endpoint). */
async function googleToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;

  const unsigned = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/calendar",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)),
  );

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(sig)}`,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Google sign-in failed: ${body.error_description ?? body.error ?? res.status}`);
  cachedToken = { token: body.access_token, exp: now + (body.expires_in ?? 3600) };
  return cachedToken.token;
}

async function gcal(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${GCAL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, ok: res.ok, data };
}

function googleError(r: { status: number; data: { error?: { message?: string } } | null }, calendarId: string) {
  const msg = r.data?.error?.message ?? `HTTP ${r.status}`;
  if (r.status === 404 || r.status === 403) {
    return `${msg} — is ${calendarId} shared with the service account ("Make changes to events")?`;
  }
  return msg;
}

const TYPE_LABELS: Record<string, string> = {
  call: "Call",
  site_visit: "Site visit",
  meeting: "Meeting",
  closing: "Closing",
  other: "Appointment",
};

interface AppointmentRow {
  id: string;
  title: string;
  appointment_type: string;
  status: string;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  phone: string | null;
  location: string | null;
  notes: string | null;
  deal_id: string | null;
  deleted_at: string | null;
  google_event_id: string | null;
  google_calendar_id: string | null;
  created_by: string | null;
  assignee: { google_calendar_id: string | null } | null;
  deal: { company: { name: string; website: string | null; city: string | null; state: string | null } | null } | null;
  contact: { full_name: string } | null;
}

const SELECT = `id, title, appointment_type, status, starts_at, ends_at, time_zone, phone, location,
  notes, deal_id, deleted_at, google_event_id, google_calendar_id, created_by,
  assignee:profiles!appointments_assigned_to_fkey(google_calendar_id),
  deal:deals!appointments_deal_id_fkey(company:companies!deals_company_id_fkey(name, website, city, state)),
  contact:contacts!appointments_contact_id_fkey(full_name)`;

function eventBody(a: AppointmentRow, bookedBy: string | null) {
  const lines: string[] = [];
  if (a.contact) lines.push(`Contact: ${a.contact.full_name}`);
  if (a.phone) lines.push(`Phone: ${a.phone}`);
  if (a.deal) {
    const c = a.deal.company;
    if (c) {
      const place = [c.city, c.state].filter(Boolean).join(", ");
      lines.push(`Company: ${[c.name, place, c.website].filter(Boolean).join(" · ")}`);
    }
    if (APP_URL) lines.push(`${APP_URL}/#/deals/${a.deal_id}`);
  }
  if (a.notes) lines.push("", a.notes);
  lines.push("", `Booked${bookedBy ? ` by ${bookedBy}` : ""} in the CRM`);

  return {
    summary: a.status === "completed" ? `✓ ${a.title}` : a.title,
    description: lines.join("\n"),
    location: a.location ?? undefined,
    start: { dateTime: a.starts_at, timeZone: a.time_zone },
    end: { dateTime: a.ends_at, timeZone: a.time_zone },
    status: "confirmed",
    extendedProperties: { private: { crm_appointment_id: a.id, crm_type: TYPE_LABELS[a.appointment_type] ?? "" } },
  };
}

/** Bring one appointment's Google event in line with the row. Returns the new sync status. */
async function syncOne(token: string, a: AppointmentRow, bookedBy: string | null): Promise<{ status: string; error?: string }> {
  // Event id = the appointment uuid without dashes (valid base32hex), so retries never duplicate.
  const eventId = a.id.replace(/-/g, "");
  const live = !a.deleted_at && a.status !== "canceled";
  const target = live ? a.assignee?.google_calendar_id ?? null : null;
  let patch: Record<string, unknown> = {};

  // Remove from the calendar it's on if it was deleted/canceled or moved to someone else.
  if (a.google_calendar_id && a.google_calendar_id !== target) {
    const r = await gcal(token, "DELETE", `/calendars/${encodeURIComponent(a.google_calendar_id)}/events/${eventId}`);
    if (!r.ok && r.status !== 404 && r.status !== 410) {
      return { status: "error", error: googleError(r, a.google_calendar_id) };
    }
    patch = { google_event_id: null, google_calendar_id: null };
  }

  if (!target) {
    const status = live ? "skipped" : "synced"; // skipped = the person has no Google Calendar set
    await admin.from("appointments").update({ ...patch, google_sync_status: status, google_sync_error: null, google_synced_at: new Date().toISOString() }).eq("id", a.id);
    return { status };
  }

  const cal = encodeURIComponent(target);
  const body = eventBody(a, bookedBy);
  let r = await gcal(token, "PUT", `/calendars/${cal}/events/${eventId}`, body);
  if (r.status === 404) r = await gcal(token, "POST", `/calendars/${cal}/events`, { ...body, id: eventId });
  if (!r.ok) {
    const error = googleError(r, target);
    await admin.from("appointments").update({ ...patch, google_sync_status: "error", google_sync_error: error }).eq("id", a.id);
    return { status: "error", error };
  }
  await admin.from("appointments").update({
    google_event_id: eventId,
    google_calendar_id: target,
    google_sync_status: "synced",
    google_sync_error: null,
    google_synced_at: new Date().toISOString(),
  }).eq("id", a.id);
  return { status: "synced" };
}

async function handleSync(sa: ServiceAccount, appointmentId: unknown) {
  let q = admin.from("appointments").select(SELECT);
  q = typeof appointmentId === "string"
    ? q.eq("id", appointmentId)
    : q.in("google_sync_status", ["pending", "error"]).order("updated_at").limit(50);
  const { data, error } = await q;
  if (error) return json(500, { error: error.message });

  const rows = (data ?? []) as unknown as AppointmentRow[];
  // created_by points at auth.users, so names come from profiles separately
  const bookerIds = [...new Set(rows.map((a) => a.created_by).filter(Boolean))] as string[];
  const { data: bookers } = bookerIds.length
    ? await admin.from("profiles").select("id, full_name").in("id", bookerIds)
    : { data: [] };
  const nameOf = new Map((bookers ?? []).map((p) => [p.id, p.full_name as string]));

  const token = await googleToken(sa);
  const results: Record<string, { status: string; error?: string }> = {};
  for (const a of rows) {
    try {
      results[a.id] = await syncOne(token, a, a.created_by ? nameOf.get(a.created_by) ?? null : null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await admin.from("appointments").update({ google_sync_status: "error", google_sync_error: msg }).eq("id", a.id);
      results[a.id] = { status: "error", error: msg };
    }
  }
  return json(200, { results });
}

async function handleBusy(sa: ServiceAccount, body: Record<string, unknown>) {
  const timeMin = String(body.time_min ?? "");
  const timeMax = String(body.time_max ?? "");
  if (!timeMin || !timeMax) return json(400, { error: "time_min and time_max are required" });

  let q = admin.from("profiles").select("id, google_calendar_id").not("google_calendar_id", "is", null);
  if (Array.isArray(body.profile_ids) && body.profile_ids.length) q = q.in("id", body.profile_ids as string[]);
  const { data: people, error } = await q;
  if (error) return json(500, { error: error.message });
  if (!people?.length) return json(200, { busy: {} });

  const token = await googleToken(sa);
  const r = await gcal(token, "POST", "/freeBusy", {
    timeMin,
    timeMax,
    items: people.map((p) => ({ id: p.google_calendar_id })),
  });
  if (!r.ok) return json(502, { error: r.data?.error?.message ?? `HTTP ${r.status}` });

  const busy: Record<string, { start: string; end: string }[]> = {};
  const errors: Record<string, string> = {};
  for (const p of people) {
    const cal = r.data?.calendars?.[p.google_calendar_id!];
    if (cal?.errors?.length) errors[p.id] = cal.errors.map((e: { reason: string }) => e.reason).join(", ");
    else busy[p.id] = cal?.busy ?? [];
  }
  return json(200, { busy, errors });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    // echo what the browser asks for: supabase-js adds headers between versions
    const asked = req.headers.get("access-control-request-headers");
    return new Response("ok", { headers: asked ? { ...CORS, "access-control-allow-headers": asked } : CORS });
  }
  if (req.method !== "POST") return json(405, { error: "POST only" });

  // The anon key is also a valid JWT; require a signed-in, active team member.
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await admin.auth.getUser(jwt);
  if (!auth?.user) return json(401, { error: "sign in required" });
  const { data: me } = await admin.from("profiles").select("is_active").eq("id", auth.user.id).maybeSingle();
  if (!me?.is_active) return json(403, { error: "inactive user" });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "body must be JSON" });
  }

  const sa = serviceAccount();
  if (body.action === "info") {
    return json(200, { configured: !!sa, service_account_email: sa?.client_email ?? null });
  }
  if (!sa) return json(503, { error: "GOOGLE_SERVICE_ACCOUNT_JSON is not configured" });

  try {
    if (body.action === "sync") return await handleSync(sa, body.appointment_id);
    if (body.action === "busy") return await handleBusy(sa, body);
  } catch (e) {
    return json(502, { error: e instanceof Error ? e.message : String(e) });
  }
  return json(400, { error: "unknown action" });
});
