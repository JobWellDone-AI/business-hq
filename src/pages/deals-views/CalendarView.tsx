import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { dealLabel, type DealListRow } from "../../lib/deals";
import { describeTerms } from "../../lib/proposals";

type CalMode = "month" | "week";

interface CalEvent {
  date: string; // yyyy-mm-dd
  type: "task" | "close" | "proposal";
  label: string;
  dealId: string | null;
  overdue?: boolean;
}

interface TaskLite {
  id: string;
  title: string;
  due_date: string | null;
  completed: boolean;
  deal_id: string | null;
}
interface ProposalLite {
  id: string;
  one_time_amount: number | null;
  monthly_amount: number | null;
  term_months: number | null;
  proposal_date: string;
  proposal_status: string | null;
  deal_id: string | null;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const todayStr = () => iso(new Date());

const EVENT_STYLES: Record<CalEvent["type"], string> = {
  task: "bg-emerald-50 text-emerald-800",
  close: "bg-blue-50 text-blue-800",
  proposal: "bg-amber-50 text-amber-800",
};

export default function CalendarView({ rows }: { rows: DealListRow[] }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<CalMode>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [proposals, setProposals] = useState<ProposalLite[]>([]);

  useEffect(() => {
    void Promise.all([
      supabase
        .from("tasks")
        .select("id, title, due_date, completed, deal_id")
        .is("deleted_at", null)
        .eq("completed", false)
        .not("due_date", "is", null),
      supabase.from("proposals").select("id, one_time_amount, monthly_amount, term_months, proposal_date, proposal_status, deal_id"),
    ]).then(([t, o]) => {
      if (t.data) setTasks(t.data as TaskLite[]);
      if (o.data) setProposals(o.data as ProposalLite[]);
    });
  }, []);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalEvent[]>();
    const push = (e: CalEvent) => {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    };
    const today = todayStr();
    const labelByDeal = new Map(rows.map((r) => [r.id, dealLabel(r)]));

    for (const t of tasks) {
      push({
        date: t.due_date!,
        type: "task",
        label: t.title,
        dealId: t.deal_id,
        overdue: t.due_date! < today,
      });
    }
    for (const r of rows) {
      if (r.expected_close_date) {
        push({
          date: r.expected_close_date,
          type: "close",
          label: `Expected close — ${dealLabel(r)}`,
          dealId: r.id,
        });
      }
    }
    for (const o of proposals) {
      push({
        date: o.proposal_date,
        type: "proposal",
        label: `Proposal ${describeTerms({ oneTimeAmount: o.one_time_amount, monthlyAmount: o.monthly_amount, termMonths: o.term_months })}${o.deal_id ? ` — ${labelByDeal.get(o.deal_id) ?? ""}` : ""}`,
        dealId: o.deal_id,
      });
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.type.localeCompare(b.type));
    }
    return map;
  }, [tasks, proposals, rows]);

  const days: { date: string; inScope: boolean }[] = useMemo(() => {
    if (mode === "week") {
      const start = new Date(anchor);
      start.setDate(start.getDate() - start.getDay());
      return Array.from({ length: 7 }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return { date: iso(d), inScope: true };
      });
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const gridStart = new Date(first);
    gridStart.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      return { date: iso(d), inScope: d.getMonth() === anchor.getMonth() };
    });
  }, [anchor, mode]);

  function shift(dir: -1 | 1) {
    const d = new Date(anchor);
    if (mode === "month") d.setMonth(d.getMonth() + dir);
    else d.setDate(d.getDate() + 7 * dir);
    setAnchor(d);
  }

  const title =
    mode === "month"
      ? anchor.toLocaleDateString("en-US", { month: "long", year: "numeric" })
      : `Week of ${days[0] ? new Date(days[0].date + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}`;

  const today = todayStr();
  const maxChips = mode === "month" ? 3 : 12;

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => shift(-1)} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">←</button>
          <button type="button" onClick={() => setAnchor(new Date())} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">Today</button>
          <button type="button" onClick={() => shift(1)} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100">→</button>
          <h2 className="ml-2 text-sm font-semibold text-slate-700">{title}</h2>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex gap-3 text-xs text-slate-500">
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500" />Tasks</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-blue-500" />Expected closes</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-500" />Proposals</span>
          </div>
          <div className="flex rounded-md border border-slate-300">
            {(["month", "week"] as CalMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-3 py-1 text-sm capitalize first:rounded-l-md last:rounded-r-md ${
                  mode === m ? "bg-emerald-600 font-medium text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-7 overflow-hidden rounded-lg border border-slate-200 bg-white">
        {DOW.map((d) => (
          <div key={d} className="border-b border-slate-200 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            {d}
          </div>
        ))}
        {days.map(({ date, inScope }) => {
          const events = eventsByDay.get(date) ?? [];
          const isToday = date === today;
          return (
            <div
              key={date}
              className={`border-b border-r border-slate-100 p-1.5 ${
                mode === "month" ? "min-h-24" : "min-h-64"
              } ${inScope ? "" : "bg-slate-50/60"}`}
            >
              <p
                className={`text-xs font-medium ${
                  isToday
                    ? "inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white"
                    : inScope
                      ? "text-slate-600"
                      : "text-slate-300"
                }`}
              >
                {Number(date.slice(8))}
              </p>
              <div className="mt-1 space-y-1">
                {events.slice(0, maxChips).map((e, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => e.dealId && navigate(`/deals/${e.dealId}`)}
                    title={e.label}
                    className={`block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] font-medium ${
                      e.overdue ? "bg-red-50 text-red-700" : EVENT_STYLES[e.type]
                    }`}
                  >
                    {e.overdue && "⚠ "}
                    {e.label}
                  </button>
                ))}
                {events.length > maxChips && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode("week");
                      setAnchor(new Date(date + "T00:00:00"));
                    }}
                    className="block w-full truncate px-1.5 text-left text-[11px] text-slate-400 hover:text-slate-600"
                  >
                    +{events.length - maxChips} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
