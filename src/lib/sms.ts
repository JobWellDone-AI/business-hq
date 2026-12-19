import { supabase } from "./supabase";
import type { Tables } from "./database.types";

// Texting (migration 0020): queue_sms() stores the text, the twilio-sms Edge
// Function sends it. Sequences (later) use the same queue with a future
// scheduled_for and the cron worker instead of the immediate send below.

export type SmsMessage = Tables<"sms_messages">;
export type SmsTemplate = Tables<"sms_templates">;

export const MERGE_FIELDS = [
  ["{first_name}", "Contact's first name"],
  ["{full_name}", "Contact's full name"],
  ["{company}", "Company name"],
  ["{city}", "Company city"],
  ["{service}", "Service"],
  ["{my_name}", "Your first name"],
] as const;

export interface MergeContext {
  contactName?: string | null;
  company?: string | null;
  city?: string | null;
  service?: string | null;
  /** Not a merge field: the company's state, for the lead-local time warning. */
  state?: string | null;
  myName?: string | null;
}

/** Fill {merge} fields. Unknown or empty fields are left visible so they get noticed. */
export function fillTemplate(body: string, c: MergeContext): string {
  const first = (c.contactName ?? "").trim().split(/\s+/)[0] ?? "";
  const values: Record<string, string> = {
    "{first_name}": first,
    "{full_name}": (c.contactName ?? "").trim(),
    "{company}": (c.company ?? "").trim(),
    "{city}": (c.city ?? "").trim(),
    "{service}": (c.service ?? "").trim(),
    "{my_name}": (c.myName ?? "").trim().split(/\s+/)[0] ?? "",
  };
  return body.replace(/\{[a-z_]+\}/g, (m) => values[m] || m);
}

/** GSM-7 texts split at 160/153 chars, anything with emoji/unicode at 70/67. */
export function segmentCount(text: string): number {
  if (!text) return 0;
  // eslint-disable-next-line no-control-regex
  const gsm = /^[\n\r\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¡ÄÖÑÜ§¿äöñüà€]*$/.test(text);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

export async function sendText(args: {
  dealId: string;
  phoneId: string;
  body: string;
  templateId?: string | null;
}): Promise<void> {
  const { data, error } = await supabase.rpc("queue_sms", {
    p_deal: args.dealId,
    p_phone: args.phoneId,
    p_body: args.body,
    p_template: args.templateId ?? null,
  });
  if (error) throw new Error(error.message);
  const id = (data as { id: string }).id;
  const { error: sendError } = await supabase.functions.invoke("twilio-sms", { body: { id } });
  if (sendError) {
    const ctx = (sendError as { context?: Response }).context;
    const body = await ctx?.json?.().catch(() => null);
    throw new Error(body?.error ?? sendError.message);
  }
}

export async function fetchThread(dealId: string): Promise<SmsMessage[]> {
  const { data, error } = await supabase
    .from("sms_messages")
    .select("*")
    .eq("deal_id", dealId)
    .order("created_at")
    .limit(500);
  if (error) throw new Error(error.message);
  return data;
}

export async function fetchTemplates(): Promise<SmsTemplate[]> {
  const { data, error } = await supabase
    .from("sms_templates")
    .select("*")
    .order("sort_order")
    .order("name");
  if (error) throw new Error(error.message);
  return data;
}
