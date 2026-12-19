import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { fmtMoney, inputCls } from "../components/ui";
import { NAV_LABELS } from "../lib/brand";

interface CompanyRow {
  id: string;
  name: string;
  website: string | null;
  city: string | null;
  state: string | null;
  employee_band: string | null;
  created_at: string;
  industry: { label: string } | null;
  people: { count: number }[];
  deals: {
    deleted_at: string | null;
    total_value: number | null;
    stage: { label: string; is_won: boolean; is_lost: boolean } | null;
  }[];
}

const SELECT = `id, name, website, city, state, employee_band, created_at,
  industry:lookup_values!companies_industry_id_fkey(label),
  people:contacts!contacts_company_id_fkey(count),
  deals:deals!deals_company_id_fkey(deleted_at, total_value,
    stage:pipeline_stages!deals_stage_id_fkey(label, is_won, is_lost))`;

/** Every live company, paged past PostgREST's 1000-row cap. */
async function fetchCompanies(): Promise<CompanyRow[]> {
  const out: CompanyRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("companies")
      .select(SELECT)
      .is("deleted_at", null)
      .is("people.deleted_at", null)
      .order("name")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data as unknown as CompanyRow[]));
    if (data.length < 1000) return out;
  }
}

/** Where a company stands, from its live deals: won beats open beats lost. */
function standing(c: CompanyRow): { label: string; cls: string } {
  const live = c.deals.filter((d) => !d.deleted_at);
  if (live.some((d) => d.stage?.is_won)) return { label: "Customer", cls: "bg-accent text-ink" };
  const open = live.filter((d) => !d.stage?.is_lost);
  if (open.length) return { label: open[0].stage?.label ?? "Open", cls: "bg-emerald-50 text-slate-800" };
  if (live.length) return { label: "Lost", cls: "bg-slate-100 text-slate-500" };
  return { label: "No deal", cls: "bg-slate-100 text-slate-400" };
}

export default function Companies() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<CompanyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [industry, setIndustry] = useState("");

  useEffect(() => {
    fetchCompanies().then(setRows, (e: Error) => setError(e.message));
  }, []);

  const industries = useMemo(
    () => [...new Set((rows ?? []).map((r) => r.industry?.label).filter(Boolean))].sort() as string[],
    [rows]
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rows ?? []).filter((r) => {
      if (industry && r.industry?.label !== industry) return false;
      if (!q) return true;
      return [r.name, r.website, r.city, r.state].filter(Boolean).join(" ").toLowerCase().includes(q);
    });
  }, [rows, search, industry]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.companies}</h1>
        <span className="text-sm text-slate-400">{shown.length.toLocaleString()} companies</span>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, website, city…"
          className={`${inputCls.replace("mt-1 w-full ", "")} w-64`}
        />
        {industries.length > 0 && (
          <select
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
            className={inputCls.replace("mt-1 w-full ", "")}
          >
            <option value="">All industries</option>
            {industries.map((i) => (
              <option key={i} value={i}>{i}</option>
            ))}
          </select>
        )}
        <span className="ml-auto text-xs text-slate-500">Add companies with + Quick Add or Deals → Import.</span>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {rows == null && !error && <p className="mt-6 text-sm text-slate-400">Loading…</p>}
      {rows != null && rows.length === 0 && (
        <p className="mt-6 text-sm text-slate-500">No companies yet. Use + Quick Add to capture your first lead.</p>
      )}

      {shown.length > 0 && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2">Company</th>
                <th className="px-3 py-2">Industry</th>
                <th className="px-3 py-2">Location</th>
                <th className="px-3 py-2">Size</th>
                <th className="px-3 py-2">People</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Total value</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const st = standing(r);
                const value = r.deals
                  .filter((d) => !d.deleted_at && !d.stage?.is_lost)
                  .reduce((n, d) => n + (d.total_value ?? 0), 0);
                return (
                  <tr
                    key={r.id}
                    onClick={() => navigate(`/companies/${r.id}`)}
                    className="cursor-pointer border-b border-slate-100 hover:bg-emerald-50/60"
                  >
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-900">{r.name}</span>
                      {r.website && <span className="block text-xs text-slate-500">{r.website}</span>}
                    </td>
                    <td className="px-3 py-2">{r.industry?.label ?? "—"}</td>
                    <td className="px-3 py-2">{[r.city, r.state].filter(Boolean).join(", ") || "—"}</td>
                    <td className="px-3 py-2">{r.employee_band ?? "—"}</td>
                    <td className="px-3 py-2">{r.people[0]?.count ?? 0}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
                    </td>
                    <td className="px-3 py-2 text-right">{value ? fmtMoney(value) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
