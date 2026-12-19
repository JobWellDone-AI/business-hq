import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import type { Database, Tables } from "../../lib/database.types";
import { usePipelines } from "../../hooks/usePipelines";
import { HBarChart } from "../../components/charts";

type Fn = Database["public"]["Functions"];
type Funnel = Fn["kpi_funnel"]["Returns"];
type LeadSource = Fn["kpi_lead_source"]["Returns"];
type Activity = Fn["kpi_activity"]["Returns"];

const RANGES = [7, 30, 90] as const;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));

interface Missing {
  deal_id: string;
  last_contact_date: string | null;
  deal: {
    company: { name: string; city: string | null; state: string | null } | null;
    primary_contact: { full_name: string } | null;
  } | null;
}

/** Dashboard v2 (GHL dashboards + forecast hygiene + agent report), from 0006 KPI functions. */
export default function PipelineHealth({ profiles }: { profiles: Tables<"profiles">[] }) {
  const pipes = usePipelines();
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [funnel, setFunnel] = useState<Funnel>([]);
  const [sources, setSources] = useState<LeadSource>([]);
  const [activity, setActivity] = useState<{ now: Activity; prev: Activity }>({ now: [], prev: [] });
  const [missing, setMissing] = useState<{ total: number; rows: Missing[] }>({ total: 0, rows: [] });
  const [hygiene, setHygiene] = useState<{ label: string; count: number }[]>([]);
  const [unavailable, setUnavailable] = useState(false);

  const pid = pipelineId ?? pipes.defaultPipeline?.id ?? null;
  const from = daysAgo(range - 1);
  const to = iso(new Date());
  const prevFrom = daysAgo(range * 2 - 1);
  const prevTo = daysAgo(range);

  useEffect(() => {
    if (!pid) return;
    void Promise.all([
      supabase.rpc("kpi_funnel", { p_pipeline: pid, p_from: from, p_to: to }),
      supabase.rpc("kpi_lead_source", { p_from: from, p_to: to }),
      supabase.rpc("kpi_activity", { p_from: from, p_to: to }),
      supabase.rpc("kpi_activity", { p_from: prevFrom, p_to: prevTo }),
    ]).then(([f, s, a, p]) => {
      if (f.error) {
        setUnavailable(true);
        return;
      }
      setFunnel(f.data ?? []);
      setSources(s.data ?? []);
      setActivity({ now: a.data ?? [], prev: p.data ?? [] });
    });
  }, [pid, from, to, prevFrom, prevTo]);

  // range-independent: next-step queue + hygiene (exact counts, no 1000-row cap)
  useEffect(() => {
    const count = (build: (q: ReturnType<typeof base>) => ReturnType<typeof base>) =>
      build(base()).then(({ count }) => count ?? 0);
    function base() {
      return supabase.from("deals").select("id", { count: "exact", head: true }).is("deleted_at", null);
    }
    void Promise.all([
      // two steps: PostgREST can't reliably embed a table from a view's PK column
      supabase
        .from("deals_missing_next_step")
        .select("deal_id, last_contact_date", { count: "exact" })
        .order("last_contact_date", { ascending: true, nullsFirst: true })
        .limit(8)
        .then(async (m) => {
          if (m.error || !m.data.length) return { ...m, rows: [] as Missing[] };
          const d = await supabase
            .from("deals")
            .select(
              "id, company:companies!deals_company_id_fkey(name, city, state), primary_contact:contacts!deals_primary_contact_id_fkey(full_name)"
            )
            .in("id", m.data.map((x) => x.deal_id));
          const byId = new Map((d.data ?? []).map((x) => [x.id, x]));
          return {
            ...m,
            rows: m.data.map((x) => ({
              ...x,
              deal: (byId.get(x.deal_id) ?? null) as unknown as Missing["deal"],
            })),
          };
        }),
      count((q) => q.is("company_id", null)),
      count((q) => q.is("service_id", null)),
      count((q) => q.is("total_value", null)),
      count((q) => q.is("primary_contact_id", null)),
      supabase.from("deal_badges").select("deal_id", { count: "exact", head: true }).eq("is_stale", true),
    ]).then(([m, company, service, value, contact, stale]) => {
      if (m.error) {
        setUnavailable(true);
        return;
      }
      setMissing({ total: m.count ?? 0, rows: m.rows });
      setHygiene([
        { label: "No next step", count: m.count ?? 0 },
        { label: "Stale (14+ days, no touch)", count: stale.count ?? 0 },
        { label: "No company linked", count: company },
        { label: "No service picked", count: service },
        { label: "No price yet (setup / monthly)", count: value },
        { label: "No contact attached", count: contact },
      ]);
    });
  }, []);

  const totals = useMemo(() => {
    const sum = (rows: Activity, k: keyof Activity[number]) =>
      rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
    return (["attempts", "contacts", "conversations", "talk_seconds"] as const).map((k) => ({
      key: k,
      now: sum(activity.now, k),
      prev: sum(activity.prev, k),
    }));
  }, [activity]);

  if (unavailable) {
    return (
      <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
        Pipeline health needs migration 0006 (follow-up engine) applied in Supabase.
      </p>
    );
  }

  const name = (id: string | null) => profiles.find((p) => p.id === id)?.full_name ?? "Unassigned / system";
  const label: Record<string, string> = {
    attempts: "Attempts",
    contacts: "Contacts (live human)",
    conversations: "Conversations",
    talk_seconds: "Talk time",
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">Pipeline health</h2>
        <div className="flex rounded-md border border-slate-300 text-sm">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-3 py-1 first:rounded-l-md last:rounded-r-md ${
                range === r ? "bg-emerald-600 font-medium text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {r}d
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400">vs previous {range} days</span>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {totals.map((t) => {
          const delta = t.prev ? Math.round(((t.now - t.prev) / t.prev) * 100) : null;
          const shown = t.key === "talk_seconds" ? `${Math.round(t.now / 60)}m` : t.now.toLocaleString();
          return (
            <div key={t.key} className="rounded-lg border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">{label[t.key]}</p>
              <p className="mt-1 text-2xl font-semibold text-slate-900">{shown}</p>
              <p className={`text-xs ${delta == null ? "text-slate-400" : delta >= 0 ? "text-emerald-700" : "text-red-600"}`}>
                {delta == null ? "no prior data" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta)}%`}
              </p>
            </div>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-700">
              Funnel <span className="text-xs font-normal text-slate-400">deals entering each stage</span>
            </h3>
            {pipes.pipelines.length > 1 && (
              <select
                value={pid ?? ""}
                onChange={(e) => setPipelineId(e.target.value)}
                className="rounded border border-slate-200 px-1.5 py-0.5 text-xs"
                aria-label="Pipeline"
              >
                {pipes.pipelines.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            )}
          </div>
          <div className="mt-3">
            <HBarChart data={funnel.map((f) => ({ label: f.label, value: Number(f.entered) }))} />
          </div>
          <table className="mt-3 w-full text-xs">
            <thead className="text-slate-400">
              <tr>
                <th className="py-1 text-left font-medium">Stage</th>
                <th className="py-1 text-right font-medium">From first</th>
                <th className="py-1 text-right font-medium">From previous</th>
              </tr>
            </thead>
            <tbody>
              {funnel.map((f) => (
                <tr key={f.stage_id} className="border-t border-slate-100">
                  <td className="py-1 text-slate-600">{f.label}</td>
                  <td className="py-1 text-right">{f.cumulative_pct == null ? "—" : `${f.cumulative_pct}%`}</td>
                  <td className="py-1 text-right">{f.step_pct == null ? "—" : `${f.step_pct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-700">Fix your data</h3>
            <ul className="mt-2 space-y-1 text-sm">
              {hygiene.map((h) => (
                <li key={h.label} className="flex justify-between">
                  <span className="text-slate-600">{h.label}</span>
                  <span className={`font-semibold ${h.count > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                    {h.count.toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-400">Build a saved view on Deals (Filters) to work any of these lists.</p>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex items-baseline justify-between">
              <h3 className="text-sm font-semibold text-slate-700">
                Needs a next step <span className="text-xs font-normal text-slate-400">{missing.total.toLocaleString()} deals</span>
              </h3>
              <Link to="/follow-up" className="text-xs text-emerald-700 hover:underline">Follow-Up →</Link>
            </div>
            {missing.rows.length === 0 ? (
              <p className="mt-2 text-sm text-slate-400">Every active deal has a next step. 🎉</p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm">
                {missing.rows.map((m) => (
                  <li key={m.deal_id} className="flex justify-between gap-2">
                    <Link to={`/deals/${m.deal_id}`} className="truncate text-emerald-700 hover:underline">
                      {m.deal?.company?.name ?? m.deal?.primary_contact?.full_name ?? "Deal"}
                      <span className="ml-1 text-xs text-slate-400">
                        {[m.deal?.company?.city, m.deal?.company?.state].filter(Boolean).join(", ")}
                      </span>
                    </Link>
                    <span className="shrink-0 text-xs text-slate-400">
                      {m.last_contact_date ? `last touch ${m.last_contact_date}` : "never touched"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-slate-700">
            Lead sources <span className="text-xs font-normal text-slate-400">deals created in range</span>
          </h3>
          <table className="mt-2 w-full text-sm">
            <thead className="text-xs text-slate-400">
              <tr>
                <th className="py-1 text-left font-medium">Source</th>
                <th className="py-1 text-right font-medium">Total</th>
                <th className="py-1 text-right font-medium">Open</th>
                <th className="py-1 text-right font-medium">Won</th>
                <th className="py-1 text-right font-medium">Lost</th>
                <th className="py-1 text-right font-medium">Win %</th>
              </tr>
            </thead>
            <tbody>
              {sources.length === 0 && (
                <tr><td colSpan={6} className="py-3 text-center text-slate-400">No new deals in range.</td></tr>
              )}
              {sources.map((s) => (
                <tr key={s.source} className="border-t border-slate-100">
                  <td className="py-1">{s.source}</td>
                  <td className="py-1 text-right font-medium">{s.total}</td>
                  <td className="py-1 text-right">{s.open}</td>
                  <td className="py-1 text-right text-emerald-700">{s.won}</td>
                  <td className="py-1 text-right text-slate-500">{s.lost}</td>
                  <td className="py-1 text-right">{s.win_pct == null ? "—" : `${s.win_pct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-slate-700">
            By person <span className="text-xs font-normal text-slate-400">logged touches in range</span>
          </h3>
          <table className="mt-2 w-full text-sm">
            <thead className="text-xs text-slate-400">
              <tr>
                <th className="py-1 text-left font-medium">Who</th>
                <th className="py-1 text-right font-medium">Attempts</th>
                <th className="py-1 text-right font-medium">Calls</th>
                <th className="py-1 text-right font-medium">Contacts</th>
                <th className="py-1 text-right font-medium">Convos</th>
              </tr>
            </thead>
            <tbody>
              {activity.now.length === 0 && (
                <tr><td colSpan={5} className="py-3 text-center text-slate-400">No touches logged in range.</td></tr>
              )}
              {activity.now.map((a) => (
                <tr key={a.user_id ?? "none"} className="border-t border-slate-100">
                  <td className="py-1">{name(a.user_id)}</td>
                  <td className="py-1 text-right font-medium">{a.attempts}</td>
                  <td className="py-1 text-right">{a.calls}</td>
                  <td className="py-1 text-right">{a.contacts}</td>
                  <td className="py-1 text-right">{a.conversations}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
