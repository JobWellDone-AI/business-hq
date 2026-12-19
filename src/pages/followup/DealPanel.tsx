import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { fmtMoney, inputCls, parseMoney } from "../../components/ui";
import { describeTerms, recordProposal } from "../../lib/proposals";
import { CURRENCY_SYMBOL } from "../../lib/money";
import { DEFAULT_TERM_MONTHS } from "../../lib/brand";

export interface DealMoney {
  one_time_amount: number | null;
  monthly_amount: number | null;
  term_months: number | null;
  total_value: number | null;
}

const moneyCls = inputCls.replace("mt-1", "mt-0").replace("w-full", "w-28") + " text-right";
const str = (n: number | null) => (n == null ? "" : String(n));

/**
 * Follow-up card's Deal widget. One-time amount, monthly amount and term are editable on
 * the call: Save writes them to the deal; Proposal made also records the proposal
 * (Proposals tab row + activity), then the next step is a disposition.
 */
export default function DealPanel({
  dealId,
  contactId,
  userId,
  money,
  statusNotes,
  onSaved,
}: {
  dealId: string;
  contactId: string | null;
  userId: string;
  money: DealMoney;
  statusNotes: string | null;
  /** New money values after a save; `proposalMade` (its total value) when a proposal was recorded. */
  onSaved: (patch: Partial<DealMoney>, proposalMade: number | null) => void;
}) {
  const [setup, setSetup] = useState(str(money.one_time_amount));
  const [monthly, setMonthly] = useState(str(money.monthly_amount));
  const [term, setTerm] = useState(str(money.term_months ?? DEFAULT_TERM_MONTHS));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);

  useEffect(() => {
    setSetup(str(money.one_time_amount));
    setMonthly(str(money.monthly_amount));
    setTerm(str(money.term_months ?? 12));
    setError(null);
    setMade(null);
    // only on a new card; local edits shouldn't be overwritten by our own save
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId]);

  const oneTimeNum = parseMoney(setup);
  const monthlyNum = parseMoney(monthly);
  const termNum = term.trim() === "" ? null : Number(term);
  const dirty = oneTimeNum !== money.one_time_amount || monthlyNum !== money.monthly_amount || termNum !== money.term_months;
  const value = oneTimeNum == null && monthlyNum == null ? null : (oneTimeNum ?? 0) + (monthlyNum ?? 0) * (termNum ?? 0);
  const patch = { one_time_amount: oneTimeNum, monthly_amount: monthlyNum, term_months: termNum, total_value: value };

  async function save() {
    setBusy(true);
    setError(null);
    const { error } = await supabase
      .from("deals")
      .update({ one_time_amount: oneTimeNum, monthly_amount: monthlyNum, term_months: termNum, updated_by: userId })
      .eq("id", dealId);
    setBusy(false);
    if (error) setError(error.message);
    else onSaved(patch, null);
  }

  async function proposalMade() {
    if (oneTimeNum == null && monthlyNum == null) {
      setError("Enter a one-time or monthly amount first");
      return;
    }
    setBusy(true);
    setError(null);
    const terms = { oneTimeAmount: oneTimeNum, monthlyAmount: monthlyNum, termMonths: termNum };
    const err = await recordProposal({
      dealId,
      contactId,
      userId,
      ...terms,
      summary: `Proposal: ${describeTerms(terms)} (follow-up call)`,
    });
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    setMade(describeTerms(terms));
    onSaved(patch, value);
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Deal</h3>
      <div className="mt-2 space-y-1.5">
        <label className="flex items-center justify-between gap-2">
          <span className="text-slate-500">One-time</span>
          <input
            inputMode="decimal"
            value={setup}
            onChange={(e) => {
              setSetup(e.target.value);
              setMade(null);
            }}
            placeholder={CURRENCY_SYMBOL}
            className={moneyCls}
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          <span className="text-slate-500">Monthly</span>
          <input
            inputMode="decimal"
            value={monthly}
            onChange={(e) => {
              setMonthly(e.target.value);
              setMade(null);
            }}
            placeholder="$ / mo"
            className={moneyCls}
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          <span className="text-slate-500">Term (months)</span>
          <input inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value)} className={moneyCls} />
        </label>
        <div className="flex justify-between pt-1">
          <span className="text-slate-500">Total value</span>
          <span className="font-medium">{fmtMoney(value)}</span>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={busy || (oneTimeNum == null && monthlyNum == null)}
          onClick={() => void proposalMade()}
          className="rounded-full border-2 border-ink bg-accent px-3 py-1 text-xs font-bold text-ink hover:bg-emerald-200 disabled:opacity-50"
          title="Record this proposal on the deal (Proposals tab + activity)"
        >
          Proposal made
        </button>
        <button
          type="button"
          disabled={busy || !dirty}
          onClick={() => void save()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
        >
          Save
        </button>
      </div>
      {made != null && (
        <p className="mt-2 rounded bg-emerald-50 px-2 py-1 text-xs text-slate-800">
          ✓ Proposal {made} recorded. Now pick a disposition to set the follow-up.
        </p>
      )}
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

      {statusNotes && <p className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-600">{statusNotes}</p>}
      <Link to={`/deals/${dealId}`} className="mt-3 inline-block text-xs font-medium text-slate-900 underline hover:text-spark">
        Open deal (O) →
      </Link>
    </div>
  );
}
