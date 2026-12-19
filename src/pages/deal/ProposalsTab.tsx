import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { Field, fmtMoney, inputCls, parseMoney } from "../../components/ui";
import type { TabProps } from "./DealDetail";
import { describeTerms } from "../../lib/proposals";
import { CURRENCY_SYMBOL } from "../../lib/money";
import { DEFAULT_TERM_MONTHS } from "../../lib/brand";

const PROPOSAL_STATUSES = ["sent", "declined", "countered", "accepted"] as const;

const STATUS_STYLES: Record<string, string> = {
  sent: "bg-slate-100 text-slate-600",
  declined: "bg-red-50 text-red-700",
  countered: "bg-amber-50 text-amber-700",
  accepted: "bg-emerald-50 text-emerald-700",
};

export default function ProposalsTab({ deal, userId, reload }: TabProps) {
  const [proposals, setProposals] = useState<Tables<"proposals">[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [setup, setSetup] = useState("");
  const [monthly, setMonthly] = useState("");
  const [term, setTerm] = useState(String(DEFAULT_TERM_MONTHS));
  const [docUrl, setDocUrl] = useState("");
  const [proposalDate, setProposalDate] = useState(new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState("sent");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    const { data, error } = await supabase
      .from("proposals")
      .select("*")
      .eq("deal_id", deal.id)
      .order("proposal_date", { ascending: false });
    if (error) setError(error.message);
    else setProposals(data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id]);

  async function addProposal(e: FormEvent) {
    e.preventDefault();
    // A double click would otherwise record the proposal twice
    if (saving) return;
    setSaving(true);
    try {
      await saveProposal();
    } finally {
      setSaving(false);
    }
  }

  async function saveProposal() {
    const oneTimeAmount = parseMoney(setup);
    const monthlyAmount = parseMoney(monthly);
    const termMonths = term.trim() === "" ? null : Number(term);
    if (oneTimeAmount == null && monthlyAmount == null) {
      setError("Enter a one-time amount, a monthly amount, or both");
      return;
    }
    setError(null);
    const { data, error } = await supabase
      .from("proposals")
      .insert({
        deal_id: deal.id,
        one_time_amount: oneTimeAmount,
        monthly_amount: monthlyAmount,
        term_months: termMonths,
        document_url: docUrl.trim() || null,
        proposal_date: proposalDate,
        proposal_status: status,
        notes: notes || null,
        created_by: userId,
      })
      .select("id")
      .single();
    if (error) {
      setError(error.message);
      return;
    }
    // Mirror it on the Activities tab, linked so deleting either deletes both
    const act = await supabase.from("activities").insert({
      deal_id: deal.id,
      contact_id: deal.primary_contact_id,
      user_id: userId,
      activity_type: "proposal",
      channel: "system",
      summary: `Proposal: ${describeTerms({ oneTimeAmount, monthlyAmount, termMonths })} (${status})`,
      details: notes || null,
      // A back-dated proposal sits at its own date in the timeline
      activity_date: proposalDate === new Date().toISOString().slice(0, 10) ? undefined : `${proposalDate}T12:00:00`,
      proposal_id: data.id,
    });
    if (act.error) setError(act.error.message);
    // The newest proposal sets the deal's price
    const upd = await supabase
      .from("deals")
      .update({ one_time_amount: oneTimeAmount, monthly_amount: monthlyAmount, term_months: termMonths, updated_by: userId })
      .eq("id", deal.id);
    if (upd.error) setError(upd.error.message);
    setSetup("");
    setMonthly("");
    setDocUrl("");
    setNotes("");
    await load();
    await reload();
  }

  async function setProposalStatus(id: string, proposal_status: string) {
    const { error } = await supabase.from("proposals").update({ proposal_status }).eq("id", id);
    if (error) setError(error.message);
    await load();
  }

  async function removeProposal(o: Tables<"proposals">) {
    if (!confirm(`Delete the ${describeTerms({ oneTimeAmount: o.one_time_amount, monthlyAmount: o.monthly_amount, termMonths: o.term_months })} proposal from ${o.proposal_date}? Its activity is deleted too.`)) return;
    setError(null);
    const { data, error } = await supabase.from("proposals").delete().eq("id", o.id).select("id");
    if (error || !data.length) {
      setError(error?.message ?? "Proposal was not deleted (is migration 0011 applied?)");
      return;
    }
    // The database deletes the linked activity and falls the deal's price back to the latest proposal (0022)
    await load();
    await reload();
  }

  return (
    <div className="max-w-3xl space-y-5">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <form onSubmit={(e) => void addProposal(e)} className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="grid grid-cols-5 gap-3">
          <Field label="One-time amount">
            <input inputMode="decimal" value={setup} onChange={(e) => setSetup(e.target.value)} className={inputCls} placeholder={CURRENCY_SYMBOL} />
          </Field>
          <Field label="Monthly amount">
            <input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} className={inputCls} placeholder="$ / month" />
          </Field>
          <Field label="Term (months)">
            <input type="number" min={0} value={term} onChange={(e) => setTerm(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Date">
            <input type="date" value={proposalDate} onChange={(e) => setProposalDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
              {PROPOSAL_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Proposal link (Google Doc, PDF…)" className="col-span-2">
            <input type="url" value={docUrl} onChange={(e) => setDocUrl(e.target.value)} className={inputCls} placeholder="https://" />
          </Field>
          <Field label="Notes" className="col-span-3">
            <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <button type="submit" disabled={saving} className="mt-3 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          {saving ? "Saving…" : "Record proposal"}
        </button>
      </form>

      {proposals.length === 0 ? (
        <p className="text-sm text-slate-400">No proposals recorded.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-4">Date</th>
              <th className="py-2 pr-4">Terms</th>
              <th className="py-2 pr-4">Value</th>
              <th className="py-2 pr-4">Status</th>
              <th className="py-2 pr-4">Notes</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {proposals.map((o) => (
              <tr key={o.id} className="border-b border-slate-100">
                <td className="py-2 pr-4 whitespace-nowrap">{o.proposal_date}</td>
                <td className="py-2 pr-4 font-medium">
                  {describeTerms({ oneTimeAmount: o.one_time_amount, monthlyAmount: o.monthly_amount, termMonths: o.term_months })}
                  {o.document_url && (
                    <a href={o.document_url} target="_blank" rel="noreferrer" className="ml-2 text-xs font-normal underline">
                      doc
                    </a>
                  )}
                </td>
                <td className="py-2 pr-4">
                  {fmtMoney((o.one_time_amount ?? 0) + (o.monthly_amount ?? 0) * (o.term_months ?? 0))}
                </td>
                <td className="py-2 pr-4">
                  <select
                    value={o.proposal_status ?? "sent"}
                    onChange={(e) => void setProposalStatus(o.id, e.target.value)}
                    className={`rounded-full border-0 px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[o.proposal_status ?? "sent"]}`}
                  >
                    {PROPOSAL_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </td>
                <td className="py-2 pr-4 text-slate-600">{o.notes}</td>
                <td className="py-2 text-right">
                  <button type="button" onClick={() => void removeProposal(o)} className="text-xs text-red-600 hover:underline">
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
