import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { fmtMoney } from "../components/ui";
import { DEAL_LABEL_FIELDS, dealLabel, dealPlace, type DealLabelRef } from "../lib/deals";
import { ColumnChart, HBarChart, LineChart } from "../components/charts";
import PipelineHealth from "./dashboard/PipelineHealth";
import LeadQuality from "./dashboard/LeadQuality";
import { SEED } from "../lib/seedNames";

interface DealLite {
  id: string;
  created_at: string;
  stage_id: string | null;
  expected_close_date: string | null;
  total_value: number | null;
  monthly_amount: number | null;
}
interface TaskLite {
  id: string;
  title: string;
  due_date: string | null;
  completed: boolean;
  completed_at: string | null;
  assigned_to: string | null;
  task_type_id: string | null;
  deal: DealLabelRef | null;
}
interface ActivityLite extends Tables<"activities"> {
  deal: DealLabelRef | null;
}

/** Every live deal, paged past PostgREST's 1000-row response cap. */
async function fetchAllDeals(): Promise<{ data: DealLite[]; error: { message: string } | null }> {
  const data: DealLite[] = [];
  for (let from = 0; ; from += 1000) {
    const { data: page, error } = await supabase
      .from("deals")
      .select("id, created_at, stage_id, expected_close_date, total_value, monthly_amount")
      .is("deleted_at", null)
      .order("id")
      .range(from, from + 999);
    if (error) return { data, error };
    data.push(...page);
    if (page.length < 1000) return { data, error: null };
  }
}

const todayStr = () => new Date().toISOString().slice(0, 10);
const daysAgoStr = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function lastNDays(n: number): string[] {
  return Array.from({ length: n }, (_, i) => daysAgoStr(n - 1 - i));
}

const TYPE_ICONS: Record<string, string> = {
  call: "📞",
  text: "💬",
  voicemail: "🎙",
  email: "✉️",
  proposal: "💵",
  note: "📝",
  status_change: "🔀",
};

export default function Dashboard() {
  const { lookups } = useLookups();
  const pipes = usePipelines();
  const navigate = useNavigate();
  const [deals, setDeals] = useState<DealLite[]>([]);
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [activities, setActivities] = useState<ActivityLite[]>([]);
  const [profiles, setProfiles] = useState<Tables<"profiles">[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      fetchAllDeals(),
      supabase
        .from("tasks")
        .select(
          `id, title, due_date, completed, completed_at, assigned_to, task_type_id,
           deal:deals!tasks_deal_id_fkey(${DEAL_LABEL_FIELDS})`
        )
        .is("deleted_at", null),
      supabase
        .from("activities")
        .select(
          `*, deal:deals!activities_deal_id_fkey(${DEAL_LABEL_FIELDS})`
        )
        .order("activity_date", { ascending: false })
        .limit(15),
      supabase.from("profiles").select("*"),
    ]).then(([d, t, a, p]) => {
      const firstErr = d.error ?? t.error ?? a.error ?? p.error;
      if (firstErr) setError(firstErr.message);
      if (d.data) setDeals(d.data as DealLite[]);
      if (t.data) setTasks(t.data as unknown as TaskLite[]);
      if (a.data) setActivities(a.data as unknown as ActivityLite[]);
      if (p.data) setProfiles(p.data);
      setLoading(false);
    });
  }, []);

  // stage roles come from the Won/Lost flags, across every pipeline
  const stageSets = useMemo(() => {
    const won = new Set<string>();
    const lost = new Set<string>();
    const proposalToMake = new Set<string>();
    for (const s of pipes.allStages) {
      if (s.is_won) won.add(s.id);
      if (s.is_lost) lost.add(s.id);
      // qualified, but no proposal yet: the seed "Qualified" stage (src/lib/seedNames.ts)
      if (s.label === SEED.stages.qualified) proposalToMake.add(s.id);
    }
    return { won, lost, proposalToMake };
  }, [pipes.allStages]);

  const followUpTypeId = useMemo(
    () =>
      lookups.task_type.find((t) => t.label === SEED.taskTypes.followUp)?.id ?? null,
    [lookups]
  );

  const computed = useMemo(() => {
    const today = todayStr();
    const sevenAgo = daysAgoStr(7);
    const monthStart = today.slice(0, 8) + "01";
    const monthEnd = new Date(
      new Date().getFullYear(),
      new Date().getMonth() + 1,
      0
    )
      .toISOString()
      .slice(0, 10);

    const open = tasks.filter((t) => !t.completed);
    const dueToday = open.filter((t) => t.due_date === today);
    const overdue = open
      .filter((t) => t.due_date && t.due_date < today)
      .sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1));
    const overdue7 = overdue.filter((t) => t.due_date! < sevenAgo);

    const isLost = (d: DealLite) => !!d.stage_id && stageSets.lost.has(d.stage_id);
    const isWon = (d: DealLite) => !!d.stage_id && stageSets.won.has(d.stage_id);

    const proposalsToMake = deals.filter(
      (d) => !!d.stage_id && stageSets.proposalToMake.has(d.stage_id)
    ).length;
    const closingsThisMonth = deals.filter(
      (d) =>
        d.expected_close_date &&
        d.expected_close_date >= monthStart &&
        d.expected_close_date <= monthEnd &&
        !isLost(d)
    ).length;

    // pipeline counts in board order (default pipeline)
    const byStage = pipes.stagesOf(pipes.defaultPipeline?.id).map((s) => ({
      label: s.label,
      value: deals.filter((d) => d.stage_id === s.id).length,
    }));

    // money rollups: total_value = one-time + monthly × term (generated column)
    let pipelineValue = 0;
    let wonValue = 0;
    let wonMonthly = 0;
    for (const d of deals) {
      if (isLost(d)) continue;
      if (isWon(d)) {
        wonValue += d.total_value ?? 0;
        wonMonthly += d.monthly_amount ?? 0;
      } else pipelineValue += d.total_value ?? 0;
    }

    // new leads per day, last 30 days
    const days30 = lastNDays(30);
    const createdCounts = new Map<string, number>(days30.map((d) => [d, 0]));
    for (const d of deals) {
      const day = d.created_at.slice(0, 10);
      if (createdCounts.has(day))
        createdCounts.set(day, createdCounts.get(day)! + 1);
    }
    const newLeadsByDay = days30.map((date) => ({
      date,
      value: createdCounts.get(date) ?? 0,
    }));

    // follow-ups completed per day, last 14 days
    const days14 = lastNDays(14);
    const doneCounts = new Map<string, number>(days14.map((d) => [d, 0]));
    for (const t of tasks) {
      if (!t.completed || !t.completed_at) continue;
      if (followUpTypeId && t.task_type_id !== followUpTypeId) continue;
      const day = t.completed_at.slice(0, 10);
      if (doneCounts.has(day)) doneCounts.set(day, doneCounts.get(day)! + 1);
    }
    const completedByDay = days14.map((date) => ({
      date,
      value: doneCounts.get(date) ?? 0,
    }));

    return {
      dueToday,
      overdue,
      overdue7,
      proposalsToMake,
      closingsThisMonth,
      byStage,
      pipelineValue,
      wonValue,
      wonMonthly,
      newLeadsByDay,
      completedByDay,
    };
  }, [deals, tasks, pipes, stageSets, followUpTypeId]);

  const profileName = (id: string | null) =>
    profiles.find((p) => p.id === id)?.full_name ?? "—";

  if (loading) {
    return <p className="text-sm text-slate-400">Loading dashboard…</p>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {/* Today's priorities */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard
          label="Follow-ups due today"
          value={computed.dueToday.length}
          onClick={() => navigate("/tasks")}
          accent={computed.dueToday.length > 0}
        />
        <KpiCard
          label="Overdue > 7 days"
          value={computed.overdue7.length}
          onClick={() => navigate("/tasks")}
          danger={computed.overdue7.length > 0}
        />
        <KpiCard
          label="Proposals to make"
          value={computed.proposalsToMake}
          onClick={() => navigate("/deals")}
          accent={computed.proposalsToMake > 0}
        />
        <KpiCard
          label="Expected to close this month"
          value={computed.closingsThisMonth}
          onClick={() => navigate("/deals")}
        />
      </section>

      {/* Money rollups from each deal's total value (one-time + monthly × term) */}
      <section className="grid grid-cols-3 gap-4 lg:max-w-2xl">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Open pipeline value</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{fmtMoney(computed.pipelineValue)}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Won total value</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{fmtMoney(computed.wonValue)}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Monthly recurring (won)</p>
          <p className="mt-1 text-xl font-semibold text-spark">{fmtMoney(computed.wonMonthly)}</p>
        </div>
      </section>

      {/* Charts */}
      <section className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Deals by stage">
          <HBarChart data={computed.byStage} />
        </ChartCard>
        <ChartCard title="New leads by day" subtitle="last 30 days">
          <LineChart data={computed.newLeadsByDay} />
        </ChartCard>
        <ChartCard title="Follow-ups completed" subtitle="last 14 days">
          <ColumnChart data={computed.completedByDay} />
        </ChartCard>
      </section>

      <PipelineHealth profiles={profiles} />

      <div className="lg:max-w-xl">
        <LeadQuality />
      </div>

      {/* Overdue tasks + activity feed */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-slate-700">
              Overdue tasks
            </h2>
            <Link to="/tasks" className="text-xs text-emerald-700 hover:underline">
              All tasks →
            </Link>
          </div>
          {computed.overdue.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">Nothing overdue. 🎉</p>
          ) : (
            <table className="mt-2 w-full text-left text-sm">
              <tbody>
                {computed.overdue.slice(0, 8).map((t) => (
                  <tr key={t.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3">
                      <p className="font-medium">{t.title}</p>
                      {t.deal && (
                        <Link
                          to={`/deals/${t.deal.id}`}
                          className="text-xs text-emerald-700 hover:underline"
                        >
                          {dealLabel(t.deal)}
                          {dealPlace(t.deal) && ` · ${dealPlace(t.deal)}`}
                        </Link>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs font-semibold text-red-600">
                      {t.due_date}
                    </td>
                    <td className="whitespace-nowrap py-2 text-xs text-slate-500">
                      {profileName(t.assigned_to)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-slate-700">
            Recent activity
          </h2>
          {activities.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No activity logged yet.
            </p>
          ) : (
            <ul className="mt-2 space-y-2.5">
              {activities.map((a) => (
                <li key={a.id} className="flex gap-2.5 text-sm">
                  <span className="mt-0.5 text-xs">
                    {TYPE_ICONS[a.activity_type] ?? "•"}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate">
                      <span className="font-medium">
                        {a.summary ?? a.activity_type}
                      </span>
                      {a.deal && (
                        <>
                          {" — "}
                          <Link
                            to={`/deals/${a.deal.id}`}
                            className="text-emerald-700 hover:underline"
                          >
                            {dealLabel(a.deal)}
                          </Link>
                        </>
                      )}
                    </p>
                    <p className="text-xs text-slate-400">
                      {new Date(a.activity_date).toLocaleString()} ·{" "}
                      {profileName(a.user_id)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function KpiCard({
  label,
  value,
  onClick,
  accent = false,
  danger = false,
}: {
  label: string;
  value: number;
  onClick?: () => void;
  accent?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg border p-4 text-left transition-colors ${
        danger
          ? "border-red-200 bg-red-50 hover:bg-red-100"
          : accent
            ? "border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
            : "border-slate-200 bg-white hover:bg-slate-50"
      }`}
    >
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p
        className={`mt-1 text-3xl font-semibold ${
          danger ? "text-red-700" : "text-slate-900"
        }`}
      >
        {value}
      </p>
    </button>
  );
}

function ChartCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-700">
        {title}
        {subtitle && (
          <span className="ml-1.5 text-xs font-normal text-slate-400">
            {subtitle}
          </span>
        )}
      </h2>
      <div className="mt-3">{children}</div>
    </div>
  );
}
