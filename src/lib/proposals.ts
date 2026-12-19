// Recording a proposal: proposals row + the deal's setup/monthly/term + a linked "proposal" activity.
// Shared by the Proposals tab and the follow-up session's Proposal Made button.
import { supabase } from "./supabase";
import { formatMoney } from "./money";

export interface ProposalTerms {
  oneTimeAmount: number | null;
  monthlyAmount: number | null;
  termMonths: number | null;
}

/** "$2,500 one-time + $500/mo × 12" (parts that are empty are left out). */
export function describeTerms(t: ProposalTerms): string {
  const money = formatMoney;
  const parts: string[] = [];
  if (t.oneTimeAmount != null) parts.push(`${money(t.oneTimeAmount)} one-time`);
  if (t.monthlyAmount != null) parts.push(`${money(t.monthlyAmount)}/mo${t.termMonths ? ` × ${t.termMonths}` : ""}`);
  return parts.join(" + ") || "No price";
}

export async function recordProposal(args: ProposalTerms & {
  dealId: string;
  contactId: string | null;
  userId: string;
  /** Proposals-row note. */
  notes?: string | null;
  documentUrl?: string | null;
  /** Activity summary; defaults to "Proposal: <terms>". */
  summary?: string;
  /** Activity details. */
  details?: string | null;
}): Promise<string | null> {
  const today = new Date().toISOString().slice(0, 10);
  const [o, d] = await Promise.all([
    supabase
      .from("proposals")
      .insert({
        deal_id: args.dealId,
        one_time_amount: args.oneTimeAmount,
        monthly_amount: args.monthlyAmount,
        term_months: args.termMonths,
        document_url: args.documentUrl ?? null,
        proposal_date: today,
        proposal_status: "sent",
        notes: args.notes ?? null,
        created_by: args.userId,
      })
      .select("id")
      .single(),
    supabase
      .from("deals")
      .update({
        one_time_amount: args.oneTimeAmount,
        monthly_amount: args.monthlyAmount,
        term_months: args.termMonths,
        updated_by: args.userId,
      })
      .eq("id", args.dealId),
  ]);
  // proposal_id links the two so deleting either one deletes both (0012)
  const a = o.data
    ? await supabase.from("activities").insert({
        deal_id: args.dealId,
        contact_id: args.contactId,
        user_id: args.userId,
        activity_type: "proposal",
        channel: "system",
        summary: args.summary ?? `Proposal: ${describeTerms(args)}`,
        details: args.details ?? null,
        proposal_id: o.data.id,
      })
    : null;
  const err = o.error ?? d.error ?? a?.error;
  return err ? err.message : null;
}
