import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import type { Database, Tables } from "../../lib/database.types";
import { useAuth } from "../../contexts/AuthContext";
import { CadenceManager } from "../../components/FollowUpSettings";
import { parseActions } from "../../lib/actions";
import type { AutomationOptions } from "../../hooks/useAutomationOptions";
import { ErrorNote, small } from "./ui";

type Cadence = Tables<"cadences">;
type Stats = Database["public"]["Views"]["cadence_stats"]["Row"];

/** Cadence editor + who's on each cadence, what starts it, and what stops it. */
export default function CadencesTab({ o }: { o: AutomationOptions }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const [cadences, setCadences] = useState<Cadence[]>([]);
  const [stats, setStats] = useState<Stats[]>([]);
  const [starters, setStarters] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [c, s, rules, routes, disps] = await Promise.all([
      supabase.from("cadences").select("*").eq("is_archived", false).order("name"),
      supabase.from("cadence_stats").select("*"),
      supabase.from("automation_rules").select("name, actions, is_active"),
      supabase.from("lead_routes").select("tag, is_fallback, cadence_id, is_active"),
      supabase.from("dispositions").select("label, actions").eq("is_archived", false),
    ]);
    if (c.error) return setError(c.error.message);
    setCadences(c.data);
    setStats(s.data ?? []);
    const def = c.data.find((x) => x.is_default)?.id;
    const by: Record<string, string[]> = {};
    const add = (id: string | undefined | null, who: string) => id && (by[id] ??= []).push(who);
    for (const r of routes.data ?? []) if (r.is_active) add(r.cadence_id, `Lead routing: ${r.is_fallback ? "no routing tag" : `“${r.tag}”`}`);
    for (const r of rules.data ?? [])
      for (const a of parseActions(r.actions)) if (a.type === "enroll_cadence") add(String(a.cadence_id ?? def ?? ""), `Automation: ${r.name}${r.is_active ? "" : " (off)"}`);
    for (const d of disps.data ?? [])
      for (const a of parseActions(d.actions)) if (a.type === "enroll_cadence") add(String(a.cadence_id ?? def ?? ""), `Call outcome: ${d.label}`);
    setStarters(by);
  }
  useEffect(() => {
    void load();
  }, []);

  async function patch(id: string, p: Partial<Cadence>) {
    setError(null);
    const { error } = await supabase.from("cadences").update({ ...p, updated_by: userId }).eq("id", id);
    if (error) setError(error.message);
    await load();
    o.reload();
  }

  return (
    <div className="mt-6 max-w-5xl">
      <ErrorNote error={error} />
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Cadence</th>
              <th className="px-3 py-2 text-right">On it now</th>
              <th className="px-3 py-2 text-right">Finished</th>
              <th className="px-3 py-2 text-right">Stopped early</th>
              <th className="px-3 py-2">Started by</th>
              <th className="px-3 py-2">Stops when</th>
            </tr>
          </thead>
          <tbody>
            {cadences.map((c) => {
              const s = stats.find((x) => x.cadence_id === c.id);
              return (
                <tr key={c.id} className="border-b border-slate-100 align-top last:border-0">
                  <td className="px-3 py-2 font-medium">
                    {c.name}
                    {c.is_default && <span className="ml-1 text-xs text-slate-400">★ default</span>}
                    <p className="text-xs font-normal text-slate-400">{s?.steps ?? 0} steps</p>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{s?.active ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{s?.completed ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{s?.exited ?? 0}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {(starters[c.id] ?? []).length ? (starters[c.id] ?? []).map((x) => <p key={x}>{x}</p>) : <span className="text-slate-400">nothing yet</span>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={c.exit_on_outcome} onChange={(e) => void patch(c.id, { exit_on_outcome: e.target.checked })} />
                      deal is won, lost or committed
                    </label>
                    <label className="mt-1 flex items-center gap-1.5">
                      or it gets a tag:
                      <input
                        defaultValue={c.exit_tags.join(", ")}
                        onBlur={(e) => {
                          const tags = e.target.value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
                          if (tags.join(",") !== c.exit_tags.join(",")) void patch(c.id, { exit_tags: tags });
                        }}
                        placeholder="not interested"
                        className={`${small} w-44 py-0.5 text-xs`}
                      />
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        A deal is on one cadence at a time: starting a new one replaces the current one and removes its open call task.
      </p>
      {userId && <CadenceManager userId={userId} />}
    </div>
  );
}
