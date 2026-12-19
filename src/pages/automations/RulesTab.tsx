import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../contexts/AuthContext";
import {
  TEMPLATES, TRIGGERS, TRIGGER_CATEGORIES, blankRule, describeRule, fieldsFor, namesFrom, type Rule,
} from "../../lib/automationRegistry";
import type { AutomationOptions } from "../../hooks/useAutomationOptions";
import RuleEditor from "./RuleEditor";
import DealSearch from "./DealSearch";
import { ErrorNote, fmtTime } from "./ui";

type Counts = Record<string, { total: number; failed: number; last: string | null }>;

export default function RulesTab({ o, seed, onSeedUsed }: { o: AutomationOptions; seed: Partial<Rule> | null; onSeedUsed: () => void }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const [rules, setRules] = useState<Rule[]>([]);
  const [counts, setCounts] = useState<Counts>({});
  const [editing, setEditing] = useState<Partial<Rule> | null>(null);
  const [backfill, setBackfill] = useState<{ rule: Rule; count: number } | null>(null);
  const [runHand, setRunHand] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fields = useMemo(() => fieldsFor(o), [o]);
  const names = useMemo(() => namesFrom(o), [o]);

  async function load() {
    const [r, runs] = await Promise.all([
      supabase.from("automation_rules").select("*").order("sort_order").order("created_at"),
      supabase.from("automation_runs").select("rule_id, status, started_at").order("started_at", { ascending: false }).limit(5000),
    ]);
    if (r.error) return setError(`${r.error.message} — has migration 0006 been applied?`);
    setRules(r.data);
    const c: Counts = {};
    for (const x of runs.data ?? []) {
      if (!x.rule_id) continue;
      const e = (c[x.rule_id] ??= { total: 0, failed: 0, last: null });
      e.total++;
      if (x.status === "failed") e.failed++;
      e.last ??= x.started_at;
    }
    setCounts(c);
  }
  useEffect(() => {
    void load();
  }, []);

  // "Create automation" from the Health tab
  useEffect(() => {
    if (seed) {
      setEditing(seed);
      onSeedUsed();
    }
  }, [seed, onSeedUsed]);

  async function proposalBackfill(rule: Rule) {
    const { data } = await supabase.rpc("count_rule_backfill", { p_rule: rule.id });
    if (data && Number(data) > 0) setBackfill({ rule, count: Number(data) });
  }

  async function toggle(r: Rule) {
    setError(null);
    const { error } = await supabase.from("automation_rules").update({ is_active: !r.is_active, updated_by: userId }).eq("id", r.id);
    if (error) return setError(error.message);
    await load();
    if (!r.is_active) await proposalBackfill({ ...r, is_active: true });
  }

  async function runOnDeal(rule: Rule, dealId: string, name: string) {
    const { data, error } = await supabase.rpc("run_rule_on_deals", { p_rule: rule.id, p_deals: [dealId] });
    if (error) return setError(error.message);
    const ran = Number((data as { ran?: number }).ran ?? 0);
    setNotice(ran ? `Ran “${rule.name}” on ${name}.` : `“${rule.name}” didn't run on ${name}: its filters don't match.`);
    setRunHand(null);
    await load();
  }

  if (editing) {
    return (
      <RuleEditor
        key={editing.id ?? "new"}
        initial={editing}
        o={o}
        userId={userId}
        onCancel={() => setEditing(null)}
        onSaved={(rule, activated) => {
          setEditing(null);
          void load();
          if (activated) void proposalBackfill(rule);
        }}
      />
    );
  }

  const byCat = TRIGGER_CATEGORIES.map((cat) => ({
    cat,
    rules: rules.filter((r) => (TRIGGERS.find((t) => t.key === r.trigger_type)?.category ?? "Manual") === cat),
  })).filter((g) => g.rules.length);

  return (
    <div className="mt-6 max-w-5xl">
      <p className="text-sm text-slate-500">
        When something happens to a deal, check the filters, then run the steps. New inbound leads are placed by{" "}
        <b>Lead routing</b> first; automations react after that.
      </p>
      <ErrorNote error={error} />
      {notice && <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      {backfill && <BackfillPrompt rule={backfill.rule} count={backfill.count} onDone={(msg) => { setBackfill(null); setNotice(msg); void load(); }} />}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setEditing({ ...blankRule(), sort_order: (rules.at(-1)?.sort_order ?? 0) + 10 })}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          + New automation
        </button>
        <select
          value=""
          onChange={(e) => {
            const t = TEMPLATES[Number(e.target.value)];
            if (t) setEditing({ ...t.build(o), sort_order: (rules.at(-1)?.sort_order ?? 0) + 10 });
          }}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
          aria-label="Start from a template"
        >
          <option value="">Start from a template…</option>
          {TEMPLATES.map((t, i) => <option key={t.name} value={i}>{t.name}: {t.blurb}</option>)}
        </select>
      </div>

      {rules.length === 0 && <p className="mt-6 text-sm text-slate-400">No automations yet.</p>}
      {byCat.map((g) => (
        <section key={g.cat} className="mt-6">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{g.cat}</h2>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {g.rules.map((r) => {
              const c = counts[r.id];
              const s = describeRule(r, fields, names);
              return (
                <li key={r.id} className="px-4 py-3">
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => void toggle(r)}
                      className={`mt-0.5 h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors ${r.is_active ? "bg-emerald-500" : "bg-slate-300"}`}
                      aria-label={r.is_active ? "Turn off" : "Turn on"}
                      title={r.is_active ? "On" : "Off"}
                    >
                      <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${r.is_active ? "translate-x-4" : ""}`} />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-slate-900">{r.name}</p>
                      <p className="mt-0.5 text-sm text-slate-600">
                        <b className="text-slate-500">When</b> {s.when}
                        {s.onlyIf.length > 0 && <>, <b className="text-slate-500">only if</b> {s.onlyIf.join(" and ")}</>}
                        , <b className="text-slate-500">then</b> {s.then.join(" → ") || "nothing"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right text-xs text-slate-400">
                      <p>
                        {c?.total ?? 0} runs{c?.failed ? <span className="text-red-600"> · {c.failed} failed</span> : null}
                      </p>
                      <p>{c?.last ? `last ${fmtTime(c.last)}` : "never run"}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-0.5 text-xs">
                      <button type="button" onClick={() => setEditing(r)} className="text-emerald-700 hover:underline">Edit</button>
                      <button
                        type="button"
                        onClick={() => setEditing({ ...r, id: undefined, name: `${r.name} (copy)`, is_active: false, sort_order: r.sort_order + 1 })}
                        className="text-slate-500 hover:underline"
                      >
                        Duplicate
                      </button>
                      <button type="button" onClick={() => setRunHand(runHand === r.id ? null : r.id)} className="text-slate-500 hover:underline">
                        Run on a deal
                      </button>
                    </div>
                  </div>
                  {runHand === r.id && (
                    <div className="ml-12 mt-2 flex items-center gap-2 text-xs text-slate-500">
                      Run now on: <DealSearch onPick={(d) => void runOnDeal(r, d.id, d.name)} />
                      <span>(ignores once-per-deal; filters still apply)</span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Turned a rule on: proposal to run it on deals that already match, in batches. */
function BackfillPrompt({ rule, count, onDone }: { rule: Rule; count: number; onDone: (msg: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    let total = 0;
    for (let guard = 0; guard < 100; guard++) {
      const { data, error } = await supabase.rpc("run_rule_on_matches", { p_rule: rule.id, p_limit: 100 });
      if (error) {
        setError(error.message);
        setBusy(false);
        return;
      }
      const res = data as { ran: number; remaining: number };
      total += res.ran;
      setDone(total);
      if (res.remaining === 0 || res.ran === 0) break;
    }
    onDone(`“${rule.name}” ran on ${total} existing deal${total === 1 ? "" : "s"}.`);
  }

  return (
    <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
      <p className="font-medium text-amber-900">
        “{rule.name}” is on. {count.toLocaleString()} active deal{count === 1 ? "" : "s"} already match it.
      </p>
      <p className="mt-0.5 text-amber-800">Turning it on only affects what happens from now on. Run it on the existing ones too?</p>
      <ErrorNote error={error} />
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={busy} onClick={() => onDone(null)} className="rounded-md border border-amber-400 bg-white px-3 py-1.5 text-amber-900 hover:bg-amber-100 disabled:opacity-50">
          Only new from now
        </button>
        <button type="button" disabled={busy} onClick={() => void run()} className="rounded-md bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50">
          {busy ? `Running… ${done} / ${count}` : `Also run on the ${count.toLocaleString()} existing`}
        </button>
      </div>
    </div>
  );
}
