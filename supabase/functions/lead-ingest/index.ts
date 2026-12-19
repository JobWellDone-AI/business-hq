// Supabase Edge Function: lead-ingest
// The single front door for leads from form tools, Zapier, Make, etc.
// All logic lives in the SQL function ingest_lead() (migration 0019); this
// function only authenticates the caller and forwards the body.
//
// Deploy (see supabase/functions/README.md):
//   supabase functions deploy lead-ingest --no-verify-jwt
//   supabase secrets set INGEST_SECRET=<long random string>
//
// Call:
//   POST https://<project-ref>.supabase.co/functions/v1/lead-ingest
//   Header  x-ingest-secret: <INGEST_SECRET>
//   Body    JSON (or application/x-www-form-urlencoded) — keys documented in 0019 and README.md.
import { createClient } from "jsr:@supabase/supabase-js@2";

const SECRET = Deno.env.get("INGEST_SECRET") ?? "";
const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Constant-time string compare so the secret can't be guessed by timing. */
function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Zapier sends either JSON or form fields; form arrays arrive as repeated keys. */
async function readBody(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return await req.json();
  const form = new URLSearchParams(await req.text());
  const out: Record<string, unknown> = {};
  for (const key of new Set(form.keys())) {
    const all = form.getAll(key);
    out[key] = all.length > 1 ? all : all[0];
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!SECRET) return json(500, { error: "INGEST_SECRET is not configured" });
  if (!safeEqual(req.headers.get("x-ingest-secret") ?? "", SECRET)) {
    return json(401, { error: "bad secret" });
  }

  let payload: Record<string, unknown>;
  try {
    payload = await readBody(req);
  } catch {
    return json(400, { error: "body must be JSON or form-encoded" });
  }

  const { data, error } = await supabase.rpc("ingest_lead", { p_payload: payload });
  if (error) {
    // record failures too, so no lead is silently lost
    await supabase.from("inbound_events").insert({
      source: String(payload.source ?? "website").toLowerCase(),
      payload,
      payload_hash: `error:${crypto.randomUUID()}`,
      error: error.message,
    });
    return json(422, { error: error.message });
  }
  return json(200, data);
});
