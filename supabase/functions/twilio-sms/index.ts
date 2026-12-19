// Supabase Edge Function: twilio-sms
// Texting through Twilio (phone add-on, migration 0020). One function,
// three callers:
//   - the app (signed-in user, JSON {id}): send a text it just queued with
//     queue_sms(). The cron worker (service-role key, JSON {due: true}) sends
//     every queued text whose time has come — that is how sequences will run.
//   - Twilio, ?step=inbound (the Messaging Service's incoming-message URL):
//     a text to one of our numbers → receive_sms() logs it on the deal,
//     notifies the number's owner, handles STOP.
//   - Twilio, ?step=status (each message's StatusCallback): delivered /
//     undelivered / failed → sms_status_update().
//
// Deploy (see supabase/functions/README.md):
//   supabase secrets set TWILIO_MESSAGING_SERVICE_SID=MG…
//   (uses TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID/SECRET, TWILIO_AUTH_TOKEN too)
//   supabase functions deploy twilio-sms --no-verify-jwt
// --no-verify-jwt: Twilio has no Supabase session. App requests are checked
// with getUser() + profiles.is_active; Twilio's with X-Twilio-Signature.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ACCOUNT_SID = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
const API_KEY_SID = Deno.env.get("TWILIO_API_KEY_SID") ?? "";
const API_KEY_SECRET = Deno.env.get("TWILIO_API_KEY_SECRET") ?? "";
const AUTH_TOKEN = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
const MESSAGING_SERVICE_SID = Deno.env.get("TWILIO_MESSAGING_SERVICE_SID") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// The URL exactly as entered in the Twilio console (the signature covers it).
const PUBLIC_URL = (
  Deno.env.get("TWILIO_SMS_WEBHOOK_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/twilio-sms`
).replace(/\/$/, "");

const admin = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE_KEY, {
  auth: { persistSession: false },
});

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

const emptyTwiml = () =>
  new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', {
    headers: { "content-type": "text/xml" },
  });

/** Constant-time string compare, so a key can't be guessed by timing. */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Twilio's signature: base64(HMAC-SHA1(auth token, url + sorted key+value pairs)). */
async function validSignature(url: string, params: URLSearchParams, signature: string) {
  const keys = [...new Set(params.keys())].sort();
  let data = url;
  for (const k of keys) for (const v of params.getAll(k)) data += k + v;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(AUTH_TOKEN),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  const expected = btoa(String.fromCharCode(...sig));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

async function rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

interface QueuedSms {
  id: string;
  from_number: string;
  to_number: string;
  body: string;
}

/** Send one claimed message through Twilio and record the outcome. */
async function send(m: QueuedSms): Promise<{ id: string; ok: boolean; error?: string }> {
  const form = new URLSearchParams({
    To: m.to_number,
    From: m.from_number,
    Body: m.body,
    StatusCallback: `${PUBLIC_URL}?step=status`,
  });
  // The Messaging Service ties the text to the approved A2P campaign; From
  // picks the sender's own number inside it.
  if (MESSAGING_SERVICE_SID) form.set("MessagingServiceSid", MESSAGING_SERVICE_SID);
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${API_KEY_SID}:${API_KEY_SECRET}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.sid) {
      const code = Number(out.code) || res.status;
      const message = out.message ?? `Twilio returned ${res.status}`;
      await rpc("mark_sms_failed", { p_id: m.id, p_code: code, p_message: message });
      return { id: m.id, ok: false, error: `${message} (${code})` };
    }
    await rpc("mark_sms_sent", { p_id: m.id, p_sid: out.sid, p_segments: Number(out.num_segments) || null });
    return { id: m.id, ok: true };
  } catch (e) {
    // Network error: leave it 'sending'; claim_sms() retries it after 10 minutes.
    console.error("send failed", m.id, e);
    return { id: m.id, ok: false, error: String(e) };
  }
}

async function fromApp(req: Request): Promise<Response> {
  if (!ACCOUNT_SID || !API_KEY_SID || !API_KEY_SECRET) {
    return json(503, { error: "Texting is not configured (TWILIO_* secrets missing)" });
  }
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const body = await req.json().catch(() => ({}));

  // Cron worker: the service-role key may send everything that is due.
  if (SERVICE_KEY && safeEqual(jwt, SERVICE_KEY) && body.due) {
    const batch = await rpc<QueuedSms[]>("claim_sms", { p_id: null, p_limit: 50 });
    const results = [];
    for (const m of batch) results.push(await send(m));
    return json(200, { sent: results.filter((r) => r.ok).length, results });
  }

  const { data: auth } = await admin.auth.getUser(jwt);
  if (!auth?.user) return json(401, { error: "sign in required" });
  const { data: me } = await admin.from("profiles").select("is_active").eq("id", auth.user.id).maybeSingle();
  if (!me?.is_active) return json(403, { error: "inactive user" });
  if (typeof body.id !== "string") return json(400, { error: "id required" });

  // Only the sender may push their own queued text out.
  const { data: own } = await admin.from("sms_messages").select("user_id").eq("id", body.id).maybeSingle();
  if (!own || own.user_id !== auth.user.id) return json(404, { error: "message not found" });

  const claimed = await rpc<QueuedSms[]>("claim_sms", { p_id: body.id, p_limit: 1 });
  if (claimed.length === 0) return json(200, { ok: true, note: "already sent or scheduled for later" });
  const r = await send(claimed[0]);
  return r.ok ? json(200, { ok: true }) : json(502, { error: r.error });
}

async function fromTwilio(req: Request, step: string | null): Promise<Response> {
  if (!AUTH_TOKEN) return new Response("TWILIO_AUTH_TOKEN is not configured", { status: 503 });
  const search = new URL(req.url).search;
  const p = new URLSearchParams(await req.text());
  if (!(await validSignature(PUBLIC_URL + search, p, req.headers.get("x-twilio-signature") ?? ""))) {
    return new Response("bad signature", { status: 403 });
  }

  if (step === "status") {
    const sid = p.get("MessageSid") ?? "";
    const status = p.get("MessageStatus") ?? "";
    if (sid && status) {
      await rpc("sms_status_update", {
        p_sid: sid,
        p_status: status,
        p_code: p.get("ErrorCode") ? Number(p.get("ErrorCode")) : null,
        p_message: p.get("ErrorMessage"),
      });
    }
    return new Response("ok");
  }

  // step=inbound (or no step: the Messaging Service's incoming URL)
  await rpc("receive_sms", {
    p_sid: p.get("MessageSid") ?? p.get("SmsSid") ?? "",
    p_from: p.get("From") ?? "",
    p_to: p.get("To") ?? "",
    p_body: p.get("Body") ?? "",
    p_segments: Number(p.get("NumSegments")) || null,
  });
  // No auto-reply; Twilio already answers STOP/HELP for the campaign.
  return emptyTwiml();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    const asked = req.headers.get("access-control-request-headers");
    return new Response("ok", { headers: asked ? { ...CORS, "access-control-allow-headers": asked } : CORS });
  }
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  try {
    if (req.headers.has("x-twilio-signature")) {
      return await fromTwilio(req, new URL(req.url).searchParams.get("step"));
    }
    return await fromApp(req);
  } catch (e) {
    console.error(e);
    return json(500, { error: String(e instanceof Error ? e.message : e) });
  }
});
