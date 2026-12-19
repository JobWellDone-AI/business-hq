import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { DEAL_LABEL_FIELDS, dealLabel, dealPlace, type DealLabelRef } from "../../lib/deals";
import type { Json, Tables } from "../../lib/database.types";
import { TRIGGERS } from "../../lib/automationRegistry";
import { ErrorNote, chip, fmtTime, small } from "./ui";

type Run = Tables<"automation_runs"> & {
  rule: { name: string } | null;
  deal: DealLabelRef | null;
  steps: Tables<"automation_run_steps">[];
};
type Inbound = Tables<"inbound_events">;

const triggerLabel = (k: string) => TRIGGERS.find((t) => t.key === k)?.label ?? (k === "backfill" ? "Backfill" : k);

/** Run log (what automations did) and inbound log (what inbound forms sent). */
export default function ActivityTab() {
  const [view, setView] = useState<"runs" | "inbound">("runs");
  return (
    <div className="mt-6">
      <div className="flex gap-1">
        {(
          [
            ["runs", "Automation runs"],
            ["inbound", "Incoming leads"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setView(k)}
            className={`rounded-md px-3 py-1 text-sm ${view === k ? "bg-slate-800 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {view === "runs" ? <Runs /> : <InboundLog />}
    </div>
  );
}

function Runs() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let q = supabase
      .from("automation_runs")
      .select(
        `*, rule:automation_rules!automation_runs_rule_id_fkey(name),
         deal:deals!automation_runs_deal_id_fkey(${DEAL_LABEL_FIELDS}),
         steps:automation_run_steps(*)`
      )
      .order("started_at", { ascending: false })
      .limit(200);
    if (status) q = q.eq("status", status);
    void q.then(({ data, error }) => {
      if (error) setError(error.message);
      else setRuns(data as unknown as Run[]);
    });
  }, [status]);

  return (
    <div className="mt-3">
      <div className="flex items-center gap-2">
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${small} w-40`}>
          <option value="">All statuses</option>
          <option value="done">Done</option>
          <option value="failed">Failed</option>
        </select>
        <span className="text-xs text-slate-400">Latest 200 runs · click a row for its steps</span>
      </div>
      <ErrorNote error={error} />
      <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">When</th>
              <th className="px-3 py-2">Automation</th>
              <th className="px-3 py-2">Deal</th>
              <th className="px-3 py-2">Because</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Steps</th>
            </tr>
          </thead>
          <tbody>
            {runs.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">No runs yet.</td></tr>
            )}
            {runs.map((r) => {
              const ev = (r.trigger_event ?? {}) as Record<string, Json>;
              const because = ev.backfill ? "Backfill" : ev.manual ? "Run by hand" : triggerLabel(r.trigger_type);
              const waiting = r.steps.some((s) => s.action_type === "wait");
              return (
                <Fragment key={r.id}>
                  <tr className="cursor-pointer border-b border-slate-100 hover:bg-slate-50" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{fmtTime(r.started_at)}</td>
                    <td className="px-3 py-2">{r.rule?.name ?? "—"}</td>
                    <td className="px-3 py-2">
                      {r.deal ? (
                        <Link to={`/deals/${r.deal.id}`} onClick={(e) => e.stopPropagation()} className="text-emerald-700 hover:underline">
                          {dealLabel(r.deal)}
                          <span className="ml-1 text-xs text-slate-400">{dealPlace(r.deal)}</span>
                        </Link>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">
                      {because}
                      {typeof ev.tag === "string" && <span className="text-slate-400"> · “{ev.tag}”</span>}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${chip[r.status] ?? ""}`}>{r.status}</span>
                      {waiting && <span className="ml-1 text-xs text-amber-700">has a wait</span>}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">{r.steps.length}</td>
                  </tr>
                  {open === r.id && (
                    <tr className="border-b border-slate-100 bg-slate-50">
                      <td colSpan={6} className="px-6 py-2">
                        <ol className="space-y-1 text-xs">
                          {[...r.steps].sort((a, b) => a.step_no - b.step_no).map((s) => {
                            const res = (s.result ?? {}) as Record<string, Json>;
                            return (
                              <li key={s.id}>
                                <span className={`mr-2 rounded px-1.5 py-0.5 font-medium ${chip[s.status] ?? ""}`}>{s.status}</span>
                                <b>{s.action_type}</b>
                                {s.action_type === "wait" && res.resumes_at && <span className="ml-2 text-amber-700">resumes {fmtTime(String(res.resumes_at))}</span>}
                                {res.error ? <span className="ml-2 text-red-700">{String(res.error)}</span> : <code className="ml-2 text-slate-400">{JSON.stringify(res)}</code>}
                              </li>
                            );
                          })}
                        </ol>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InboundLog() {
  const [rows, setRows] = useState<Inbound[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    void supabase
      .from("inbound_events")
      .select("*")
      .order("received_at", { ascending: false })
      .limit(200)
      .then(({ data, error }) => {
        if (error) setError(`${error.message} — has migration 0007 been applied?`);
        else setRows(data);
      });
  }, []);

  return (
    <div className="mt-3">
      <p className="text-sm text-slate-500">
        Every lead posted to the ingest endpoint (website forms, Typeform, Zapier), including failures, with the tags it carried and
        where routing put it. Setup: <code className="text-xs">supabase/functions/README.md</code>.
      </p>
      <ErrorNote error={error} />
      <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white text-sm">
        {rows.length === 0 && !error && <li className="px-4 py-6 text-slate-400">Nothing received yet.</li>}
        {rows.map((r) => {
          const res = (r.result ?? {}) as { deal_id?: string; created_deal?: boolean; tags?: string[]; route?: string | null };
          const p = (r.payload ?? {}) as Record<string, Json>;
          const name = String(p.full_name ?? [p.first_name, p.last_name].filter(Boolean).join(" ") ?? "");
          return (
            <li key={r.id} className="px-4 py-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="w-40 shrink-0 text-xs text-slate-500">{fmtTime(r.received_at)}</span>
                <span className="min-w-32 flex-1 truncate">{name || "(no name)"}</span>
                <span className="flex flex-wrap gap-1">
                  {(res.tags ?? []).map((t) => <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{t}</span>)}
                </span>
                {res.route !== undefined && (
                  <span className={`text-xs ${res.route && res.route !== "fallback" ? "text-emerald-700" : "text-slate-400"}`}>
                    {res.route === "fallback" ? "→ fallback" : res.route ? `→ routed by “${res.route}”` : "→ default pipeline"}
                  </span>
                )}
                {r.error ? (
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">failed</span>
                ) : res.deal_id ? (
                  <Link to={`/deals/${res.deal_id}`} className="text-xs text-emerald-700 hover:underline">
                    {res.created_deal ? "new deal" : "existing deal"} →
                  </Link>
                ) : null}
                <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="text-xs text-slate-400 hover:text-slate-700">
                  {open === r.id ? "hide" : "payload"}
                </button>
              </div>
              {r.error && <p className="mt-1 text-xs text-red-600">{r.error}</p>}
              {open === r.id && (
                <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-xs text-slate-600">
                  {JSON.stringify({ payload: r.payload, result: r.result }, null, 2)}
                </pre>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
