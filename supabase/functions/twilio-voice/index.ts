// Supabase Edge Function: twilio-voice
// Twilio's webhook for every call to or from the CRM (phone add-on). Twilio posts
// form data here and gets TwiML back. Two webhooks in the Twilio console point
// at this one URL:
//   - the TwiML App's Voice URL: a call placed from the browser (From =
//     client:u_<user id>) → dial the lead from TWILIO_CALLER_ID
//   - each phone number's "A call comes in": a lead calling back. If the
//     number belongs to a teammate who is clocked in (call_route, 0020), ring
//     their CRM browser tab for 20 s; otherwise, or if they don't answer, ring
//     TWILIO_FORWARD_TO (the owner's cell), showing the lead's number
// Outbound calls go out from the caller's own profiles.twilio_number, else
// TWILIO_CALLER_ID.
// ?step=done is the Dial action and the dialed leg's status callback: both
// report how the call ended, and finish_call() keeps the first.
// ?step=browser is the action after ringing a browser: answered → done,
// otherwise → forward to the owner.
// The database work is in migration 0020_phone_addon.sql (start_call / finish_call).
//
// Deploy (see supabase/functions/README.md):
//   supabase secrets set TWILIO_AUTH_TOKEN=… TWILIO_CALLER_ID=+1… TWILIO_FORWARD_TO=+1…
//   supabase functions deploy twilio-voice --no-verify-jwt
// --no-verify-jwt is required: Twilio has no Supabase session. Every request
// is checked against Twilio's X-Twilio-Signature instead.
import { createClient } from "jsr:@supabase/supabase-js@2";

const AUTH_TOKEN = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
const CALLER_ID = Deno.env.get("TWILIO_CALLER_ID") ?? "";
const FORWARD_TO = Deno.env.get("TWILIO_FORWARD_TO") ?? "";
// The URL exactly as entered in the Twilio console (the signature covers it).
const PUBLIC_URL = (
  Deno.env.get("TWILIO_WEBHOOK_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/twilio-voice`
).replace(/\/$/, "");

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function twiml(body = "") {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, {
    headers: { "content-type": "text/xml" },
  });
}

const say = (text: string) => twiml(`<Say>${esc(text)}</Say><Hangup/>`);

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

/** client:u_<32 hex> → the user's uuid. */
function userFromClient(from: string): string | null {
  const m = from.match(/^client:u_([0-9a-f]{32})$/i);
  if (!m) return null;
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const uuidOrNull = (v: string | null) =>
  v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null;

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as Record<string, string | null>;
}

const done = `${PUBLIC_URL}?step=done`;

/** <Dial> that reports back to ?step=done from both the action and the dialed leg. */
function dial(callerId: string, number: string, timeout: number) {
  return twiml(
    `<Dial callerId="${esc(callerId)}" answerOnBridge="true" timeout="${timeout}" action="${esc(done)}">` +
      `<Number statusCallbackEvent="completed" statusCallback="${esc(done)}">${esc(number)}</Number></Dial>`,
  );
}

async function handle(p: URLSearchParams, step: string | null): Promise<Response> {
  if (step === "done") {
    // Dial action: CallSid = our call, DialCallStatus/Duration = the dialed leg.
    // Status callback: ParentCallSid = our call, CallStatus/CallDuration.
    const parent = p.get("ParentCallSid") ?? p.get("CallSid");
    const status = p.get("DialCallStatus") ?? p.get("CallStatus");
    const duration = Number(p.get("DialCallDuration") ?? p.get("CallDuration") ?? 0) || 0;
    if (parent && status) {
      await rpc("finish_call", { p_call_sid: parent, p_status: status, p_duration: duration });
    }
    return twiml();
  }

  if (step === "browser") {
    // A callback rang a teammate's browser (see below). Answered: done.
    // Anything else (no answer, busy, declined, tab closed): ring the owner's
    // phone instead, so the lead never hits a dead end.
    const parent = p.get("CallSid") ?? "";
    if (p.get("DialCallStatus") === "completed") {
      const duration = Number(p.get("DialCallDuration") ?? 0) || 0;
      await rpc("finish_call", { p_call_sid: parent, p_status: "completed", p_duration: duration });
      return twiml();
    }
    return forwardToOwner(p.get("From") ?? "");
  }

  const callSid = p.get("CallSid") ?? "";
  const from = p.get("From") ?? "";

  if (from.startsWith("client:")) {
    // Placed from the app. The token only goes to active members, but it
    // lives an hour: check again so deactivating someone stops calls at once.
    const userId = userFromClient(from);
    if (!userId) return say("This caller is not recognized.");
    const { data: me } = await admin.from("profiles").select("is_active, twilio_number")
      .eq("id", userId).maybeSingle();
    if (!me?.is_active) return say("Your account is not active.");
    // Each teammate calls from their own number (0020); the main number otherwise.
    const callerId = me.twilio_number || CALLER_ID;
    if (!callerId) return say("Calling is not set up yet. The caller ID number is missing.");

    const r = await rpc("start_call", {
      p_call_sid: callSid,
      p_direction: "outbound",
      p_from: callerId,
      p_to: p.get("To") ?? "",
      p_user: userId,
      p_deal: uuidOrNull(p.get("deal_id")),
      p_phone: uuidOrNull(p.get("phone_id")),
      p_context: p.get("context") === "session" ? "session" : "deal",
    });
    if (r.blocked) return say(`Call not placed. ${r.blocked}.`);
    return dial(callerId, r.to!, 30);
  }

  // A call to one of our numbers. Whose number is it, and are they on the clock?
  const route = (await rpc("call_route", { p_to: p.get("To") ?? "" })) as unknown as {
    user_id: string | null;
    ring_browser: boolean;
  };
  const r = await rpc("start_call", {
    p_call_sid: callSid,
    p_direction: "inbound",
    p_from: from,
    p_to: p.get("To") ?? "",
    p_user: route.user_id,
  });

  if (route.user_id && route.ring_browser) {
    let label = from;
    if (r.deal_id) {
      const { data: d } = await admin.from("deals").select("primary_contact:contacts!deals_primary_contact_id_fkey(full_name)")
        .eq("id", r.deal_id).maybeSingle();
      const name = (d?.primary_contact as { full_name?: string } | null)?.full_name;
      if (name) label = name;
    }
    const identity = `u_${route.user_id.replace(/-/g, "")}`;
    return twiml(
      `<Dial callerId="${esc(from)}" timeout="20" action="${esc(`${PUBLIC_URL}?step=browser`)}">` +
        `<Client><Identity>${identity}</Identity>` +
        `<Parameter name="label" value="${esc(label)}"/>` +
        (r.deal_id ? `<Parameter name="deal_id" value="${esc(r.deal_id)}"/>` : "") +
        `</Client></Dial>`,
    );
  }
  return forwardToOwner(from);
}

/** Ring the owner's phone (TWILIO_FORWARD_TO), showing the caller's number. */
function forwardToOwner(from: string) {
  if (!FORWARD_TO) return say("Sorry, no one is available to take your call. Please try again later.");
  return dial(from || CALLER_ID, FORWARD_TO, 25);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  if (!AUTH_TOKEN) return new Response("TWILIO_AUTH_TOKEN is not configured", { status: 503 });

  const search = new URL(req.url).search;
  const params = new URLSearchParams(await req.text());
  if (!(await validSignature(PUBLIC_URL + search, params, req.headers.get("x-twilio-signature") ?? ""))) {
    return new Response("bad signature", { status: 403 });
  }

  try {
    return await handle(params, new URL(req.url).searchParams.get("step"));
  } catch (e) {
    console.error(e);
    // Twilio speaks this to the caller instead of a generic application error.
    return say("Sorry, something went wrong placing this call.");
  }
});
