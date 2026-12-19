// Contact channels (phones/emails), tags and custom fields shared by the
// contact and deal screens, the importer and the lead-sheet export.
import { supabase } from "./supabase";
import type { Json, Tables } from "./database.types";

export type ContactPhone = Tables<"contact_phones">;
export type ContactEmail = Tables<"contact_emails">;
export type Tag = Tables<"tags">;
export type FieldDefinition = Tables<"field_definitions">;

export const PHONE_STATUSES = ["unknown", "good", "wrong", "dnc", "disconnected"] as const;
export const PHONE_LABELS = ["mobile", "landline", "other"] as const;
export const EMAIL_STATUSES = ["unknown", "good", "bounced", "unsubscribed"] as const;
export const EMAIL_LABELS = ["personal", "work", "other"] as const;

export const STATUS_CHIP: Record<string, string> = {
  unknown: "bg-slate-100 text-slate-600",
  good: "bg-emerald-100 text-emerald-800",
  wrong: "bg-amber-100 text-amber-800",
  dnc: "bg-red-100 text-red-800",
  disconnected: "bg-slate-200 text-slate-500",
  bounced: "bg-amber-100 text-amber-800",
  unsubscribed: "bg-red-100 text-red-800",
};

/** Same rules as the SQL normalize_phone_e164() in migration 0005. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/\D/g, "");
  if (d.length === 10 && d[0] >= "2") return `+1${d}`;
  if (d.length === 11 && d[0] === "1") return `+${d}`;
  if (raw.trim().startsWith("+") && d.length >= 8 && d.length <= 15 && d[0] !== "0")
    return `+${d}`;
  return null;
}

/** +16155551234 → (615) 555-1234; anything else is shown as typed. */
export function formatPhone(p: Pick<ContactPhone, "phone_e164" | "raw">): string {
  const e = p.phone_e164;
  if (e && e.startsWith("+1") && e.length === 12)
    return `(${e.slice(2, 5)}) ${e.slice(5, 8)}-${e.slice(8)}`;
  return p.raw;
}

/** Primary first, then oldest first — the order used everywhere phones are listed. */
export function sortChannels<T extends { is_primary: boolean; created_at: string }>(
  rows: T[]
): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.is_primary) - Number(a.is_primary) ||
      a.created_at.localeCompare(b.created_at)
  );
}

/** Split a multi-value CSV cell ("a; b, c" or newline-separated). */
export function splitList(raw: string): string[] {
  return raw
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Keep the legacy contacts.primary_phone / secondary_phone / email columns in
 *  step with the channel tables until migration that drops them. Old desktop
 *  builds and anything not yet switched over still read those columns. */
export async function syncLegacyContactColumns(contactId: string, userId: string) {
  const [p, e] = await Promise.all([
    supabase
      .from("contact_phones")
      .select("raw, is_primary, created_at")
      .eq("contact_id", contactId)
      .is("deleted_at", null),
    supabase
      .from("contact_emails")
      .select("email, is_primary, created_at")
      .eq("contact_id", contactId)
      .is("deleted_at", null),
  ]);
  const err = p.error ?? e.error;
  if (err) throw new Error(err.message);
  const phones = sortChannels(p.data ?? []);
  const emails = sortChannels(e.data ?? []);
  const { error } = await supabase
    .from("contacts")
    .update({
      primary_phone: phones[0]?.raw ?? null,
      secondary_phone: phones[1]?.raw ?? null,
      email: emails[0]?.email ?? null,
      updated_by: userId,
    })
    .eq("id", contactId);
  if (error) throw new Error(error.message);
}

// ---------- custom fields ----------

export type CustomValues = Record<string, Json | undefined>;

export async function fetchFieldDefinitions(
  entity?: "company" | "contact" | "deal"
): Promise<FieldDefinition[]> {
  let q = supabase.from("field_definitions").select("*").order("sort_order").order("label");
  if (entity) q = q.eq("entity", entity);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

export function fieldOptions(def: FieldDefinition): string[] {
  return Array.isArray(def.options) ? def.options.map(String) : [];
}

/** Custom value → one CSV cell (multiselect joined with "; "). */
export function customToCell(def: FieldDefinition, v: Json | undefined): string {
  if (v == null || v === "") return "";
  if (def.field_type === "multiselect" && Array.isArray(v)) return v.map(String).join("; ");
  if (def.field_type === "bool") return v === true ? "Yes" : v === false ? "No" : "";
  return String(v);
}

/** One CSV cell → custom value, or undefined to leave the field unset. */
export function cellToCustom(
  def: FieldDefinition,
  raw: string,
  parseDate: (s: string) => string | null
): Json | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  switch (def.field_type) {
    case "number": {
      const n = Number(s.replace(/[$,\s]/g, ""));
      return Number.isFinite(n) ? n : s;
    }
    case "bool":
      return /^(y|yes|true|1|x)$/i.test(s) ? true : /^(n|no|false|0)$/i.test(s) ? false : undefined;
    case "date":
      return parseDate(s) ?? s;
    case "multiselect":
      return splitList(s);
    default:
      return s;
  }
}

/** Column header a custom field gets in the lead sheet. */
export function customHeader(def: Pick<FieldDefinition, "entity" | "label">): string {
  return `${def.entity === "contact" ? "Contact" : def.entity === "company" ? "Company" : "Deal"}: ${def.label}`;
}

/** A mailto: link that opens a message to this one address (a "?bcc=…" typed into the address stays inert). */
export function mailtoHref(email: string): string {
  return `mailto:${encodeURIComponent(email.trim()).replace(/%40/g, "@")}`;
}
