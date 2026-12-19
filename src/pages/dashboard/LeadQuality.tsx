import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { SEED } from "../../lib/seedNames";

interface Week {
  week_start: string;
  entered: number;
  new_leads: number;
}

const fmtWeek = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * Lead quality: deals marked "Not a fit" (Sales) each week next to new leads that
 * week (kpi_stage_weekly, migration 0013). Counts come from stage history, so
 * a deal counts in the week it was moved to Not a fit.
 */
export default function LeadQuality() {
  const [weeks, setWeeks] = useState<Week[] | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    void (async () => {
      const { data: stage } = await supabase
        .from("pipeline_stages")
        .select("id, pipelines!inner(name)")
        .eq("label", SEED.stages.notAFit)
        .eq("pipelines.name", SEED.salesPipeline)
        .maybeSingle();
      if (!stage) return setMissing(true);
      const { data, error } = await supabase.rpc("kpi_stage_weekly", { p_stage: stage.id, p_weeks: 8 });
      if (error) setMissing(true);
      else setWeeks((data ?? []).map((w) => ({ ...w, entered: Number(w.entered), new_leads: Number(w.new_leads) })));
    })();
  }, []);

  if (missing) return null;

  const total = weeks?.reduce((a, w) => ({ nd: a.nd + w.entered, leads: a.leads + w.new_leads }), { nd: 0, leads: 0 });
  const pct = (nd: number, leads: number) => (leads > 0 ? `${Math.round((100 * nd) / leads)}%` : "—");

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-slate-700">Lead quality: Not-a-fit rate</h2>
        <span className="text-xs text-slate-400">last 8 weeks</span>
      </div>
      <p className="mt-0.5 text-xs text-slate-500">
        Leads moved to <i>Not a fit</i> ÷ new leads that week. Lower is better: it's how many leads on the call list weren't real prospects.
      </p>
      {weeks == null ? (
        <p className="mt-3 text-sm text-slate-400">Loading…</p>
      ) : (
        <table className="mt-3 w-full text-right text-sm tabular-nums">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 text-left font-medium">Week of</th>
              <th className="py-1 font-medium">New leads</th>
              <th className="py-1 font-medium">Not a fit</th>
              <th className="py-1 font-medium">Rate</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((w, i) => (
              <tr key={w.week_start} className={`border-t border-slate-100 ${i === weeks.length - 1 ? "font-medium" : ""}`}>
                <td className="py-1 text-left text-slate-600">{fmtWeek(w.week_start)}{i === weeks.length - 1 && " (this week)"}</td>
                <td className="py-1">{w.new_leads}</td>
                <td className="py-1">{w.entered}</td>
                <td className="py-1">{pct(w.entered, w.new_leads)}</td>
              </tr>
            ))}
            {total && (
              <tr className="border-t border-slate-300 font-semibold">
                <td className="py-1 text-left">8 weeks</td>
                <td className="py-1">{total.leads}</td>
                <td className="py-1">{total.nd}</td>
                <td className="py-1">{pct(total.nd, total.leads)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
