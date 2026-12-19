import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import type { Rule } from "../../lib/automationRegistry";
import { ErrorNote, fmtTime } from "./ui";

interface Health {
  new_tags: { label: string; deal_count: number; last_seen: string | null }[];
  unrouted_leads: number;
  failed_runs: { rule_id: string | null; name: string | null; count: number; last: string; error: string | null }[];
  silent_rules: { rule_id: string; name: string }[];
  missing_next_step: number;
  overdue_jobs: number;
}

/** What needs attention: from automation_health() (migration 0013). */
export default function HealthTab({ onCreate, onOpenTab }: { onCreate: (seed: Partial<Rule>) => void; onOpenTab: (tab: string) => void }) {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ran, setRan] = useState<number | null>(null);

  async function load() {
    const { data, error } = await supabase.rpc("automation_health");
    if (error) setError(`${error.message} — has migration 0013 been applied?`);
    else setH(data as unknown as Health);
  }
  useEffect(() => {
    void load();
  }, []);

  async function runJobs() {
    const { data, error } = await supabase.rpc("run_due_jobs", {});
    if (error) return setError(error.message);
    setRan(Number(data));
    await load();
  }

  if (!h) return <div className="mt-6"><ErrorNote error={error} />{!error && <p className="text-sm text-slate-400">Checking…</p>}</div>;

  const allClear = h.new_tags.length + h.failed_runs.length + h.silent_rules.length + h.overdue_jobs + h.unrouted_leads === 0;

  return (
    <div className="mt-6 max-w-4xl space-y-4">
      <ErrorNote error={error} />
      {allClear && <p className="rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800">Nothing needs attention.</p>}

      {h.new_tags.length > 0 && (
        <Card title="New tags no automation uses" note="Tags first seen in the last 30 days that no automation or routing row mentions.">
          <ul className="divide-y divide-slate-100">
            {h.new_tags.map((t) => (
              <li key={t.label} className="flex items-center gap-3 py-1.5">
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium">{t.label}</span>
                <span className="text-xs text-slate-500">on {t.deal_count} deal{t.deal_count === 1 ? "" : "s"}{t.last_seen && ` · last ${fmtTime(t.last_seen)}`}</span>
                <span className="ml-auto flex gap-3 text-xs">
                  <button type="button" onClick={() => onOpenTab("routing")} className="text-slate-600 hover:underline">Route it</button>
                  <button
                    type="button"
                    onClick={() => onCreate({ name: `Tag “${t.label}” → …`, trigger_type: "tag_added", trigger_config: { match: "exact", tag: t.label }, conditions: [], actions: [], is_active: false, allow_reentry: false })}
                    className="font-medium text-emerald-700 hover:underline"
                  >
                    Create automation
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {h.unrouted_leads > 0 && (
        <Card title={`${h.unrouted_leads} lead${h.unrouted_leads === 1 ? "" : "s"} in 30 days matched no route and no automation`} note="They landed in the fallback stage untouched. Check their tags in Activity → Incoming leads.">
          <button type="button" onClick={() => onOpenTab("activity")} className="text-sm text-emerald-700 hover:underline">Open incoming leads →</button>
        </Card>
      )}

      {h.failed_runs.length > 0 && (
        <Card title="Failed runs (last 7 days)">
          <ul className="space-y-1 text-sm">
            {h.failed_runs.map((f) => (
              <li key={f.rule_id ?? "none"}>
                <b>{f.name ?? "(deleted rule)"}</b>: {f.count} failed, last {fmtTime(f.last)}
                {f.error && <p className="text-xs text-red-700">{f.error}</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {h.silent_rules.length > 0 && (
        <Card title="On, but hasn't run in 30 days" note="Often a tag spelled differently from what the inbound form sends.">
          <ul className="list-inside list-disc text-sm">{h.silent_rules.map((r) => <li key={r.rule_id}>{r.name}</li>)}</ul>
        </Card>
      )}

      {h.overdue_jobs > 0 && (
        <Card
          title={`${h.overdue_jobs} paused step${h.overdue_jobs === 1 ? "" : "s"} overdue by more than a day`}
          note="Wait steps resume when run_due_jobs() runs. Schedule it with pg_cron (supabase/cron.sql) or run it now."
        >
          <button type="button" onClick={() => void runJobs()} className="rounded-md border border-slate-300 px-3 py-1 text-sm hover:bg-slate-100">Run due steps now</button>
          {ran != null && <span className="ml-2 text-sm text-slate-500">Ran {ran}.</span>}
        </Card>
      )}

      <Card title={`${h.missing_next_step} active deal${h.missing_next_step === 1 ? "" : "s"} with no next step`} note="No open task, not parked, not won or lost.">
        <Link to="/" className="text-sm text-emerald-700 hover:underline">See them on the Dashboard →</Link>
      </Card>
    </div>
  );
}

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <h3 className="font-medium text-slate-800">{title}</h3>
      {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
}
