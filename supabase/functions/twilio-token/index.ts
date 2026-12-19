// Supabase Edge Function: twilio-token
// Gives a signed-in, active team member a short-lived Twilio Voice access
// token so the browser can place calls (phone add-on) and, while
// clocked in, receive callbacks to their number (0020). Outgoing calls go
// through the CRM's TwiML App; twilio-voice decides what is actually dialed.
//
// Deploy (see supabase/functions/README.md). Verify JWT off: the session is
// checked below (getUser + profiles.is_active).
//   supabase secrets set TWILIO_ACCOUNT_SID=AC… TWILIO_API_KEY_SID=SK… \
//     TWILIO_API_KEY_SECRET=… TWILIO_TWIML_APP_SID=AP…
//   supabase functions deploy twilio-token --no-verify-jwt
//
// Called by the app with the user's session (supabase.functions.invoke):
//   {} → { token, identity, ttl } or 503 when Twilio isn't configured
import { createClient } from "jsr:@supabase/supabase-js@2";

const ACCOUNT_SID = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
const API_KEY_SID = Deno.env.get("TWILIO_API_KEY_SID") ?? "";
const API_KEY_SECRET = Deno.env.get("TWILIO_API_KEY_SECRET") ?? "";
const TWIML_APP_SID = Deno.env.get("TWILIO_TWIML_APP_SID") ?? "";
const TTL = 3600;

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

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

/** Twilio access token: a JWT signed (HS256) with the API key secret. */
async function accessToken(identity: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64urlJson({ typ: "JWT", alg: "HS256", cty: "twilio-fpa;v=1" })}.${b64urlJson({
    jti: `${API_KEY_SID}-${now}`,
    iss: API_KEY_SID,
    sub: ACCOUNT_SID,
    iat: now,
    exp: now + TTL,
    grants: {
      identity,
      // incoming: callbacks to a clocked-in teammate ring their browser (0020)
      voice: { incoming: { allow: true }, outgoing: { application_sid: TWIML_APP_SID } },
    },
  })}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(API_KEY_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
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

  if (!ACCOUNT_SID || !API_KEY_SID || !API_KEY_SECRET || !TWIML_APP_SID) {
    return json(503, { error: "Twilio is not configured (TWILIO_* secrets missing)" });
  }

  // Twilio client identities allow letters, digits and underscores only:
  // u_ + the user id without dashes. twilio-voice turns it back into the id.
  const identity = `u_${auth.user.id.replace(/-/g, "")}`;
  return json(200, { token: await accessToken(identity), identity, ttl: TTL });
});
