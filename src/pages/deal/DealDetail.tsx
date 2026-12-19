import { useCallback, useEffect, useState } from "react";
import { IN_APP_PHONE, USE_COMPANIES } from "../../lib/brand";
import { Link, useParams } from "react-router-dom";
import { fetchDealDetail, nextTask, type DealDetailRow } from "../../lib/deals";
import { useLookups, type Lookups } from "../../hooks/useLookups";
import { useAuth } from "../../contexts/AuthContext";
import { daysSince, fmtMoney } from "../../components/ui";
import OverviewTab from "./OverviewTab";
import { describeTerms } from "../../lib/proposals";
import ContactsTab from "./ContactsTab";
import TasksTab from "./TasksTab";
import ActivitiesTab from "./ActivitiesTab";
import ProposalsTab from "./ProposalsTab";
import DocumentsTab from "./DocumentsTab";
import TextsTab from "./TextsTab";
import CadenceStatus from "./CadenceStatus";

const ALL_TABS = [
  "Overview",
  "People",
  "Texts",
  "Tasks",
  "Activities",
  "Proposals",
  "Documents",
] as const;
export type TabName = (typeof ALL_TABS)[number];
/** Texts needs the phone add-on (IN_APP_PHONE in brand.ts). */
const TABS = ALL_TABS.filter((t) => t !== "Texts" || IN_APP_PHONE);

export interface TabProps {
  deal: DealDetailRow;
  lookups: Lookups;
  userId: string;
  reload: () => Promise<void>;
}

export default function DealDetail() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const { lookups } = useLookups();
  const [deal, setDeal] = useState<DealDetailRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabName>("Overview");

  const reload = useCallback(async () => {
    if (!id) return;
    try {
      setDeal(await fetchDealDetail(id));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (error) {
    return (
      <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
    );
  }
  if (!deal || !session) {
    return <p className="text-sm text-slate-400">Loading…</p>;
  }

  const tabProps: TabProps = { deal, lookups, userId: session.user.id, reload };
  const next = nextTask(deal.tasks);
  const contactDays = daysSince(deal.last_contact_date);

  return (
    <div>
      <div className="flex items-baseline gap-3">
        <Link to="/deals" className="text-sm text-emerald-700 hover:underline">
          ← Deals
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">
          {deal.company?.name ?? deal.primary_contact?.full_name ?? "Unnamed deal"}
          {deal.company && deal.primary_contact && (
            <span className="ml-2 text-lg font-normal text-slate-500">
              {deal.primary_contact.full_name}
              {deal.primary_contact.job_title && `, ${deal.primary_contact.job_title}`}
            </span>
          )}
        </h1>
        {deal.stage && (
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
            {deal.pipeline && !deal.pipeline.is_default && `${deal.pipeline.name} · `}
            {deal.stage.label}
          </span>
        )}
        <CadenceStatus dealId={deal.id} refresh={deal} />
        <Link
          to={`/calendar?deal=${deal.id}`}
          className="ml-auto self-center rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100"
        >
          📅 Book appointment
        </Link>
      </div>

      <div className="mt-6 flex gap-6">
        <div className="min-w-0 flex-1">
          <nav className="flex flex-wrap gap-1 border-b border-slate-200">
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
                  tab === t
                    ? "border-emerald-600 text-emerald-700"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {t}
              </button>
            ))}
          </nav>

          <div className="py-5">
            {tab === "Overview" && <OverviewTab {...tabProps} />}
            {tab === "People" && <ContactsTab {...tabProps} />}
            {tab === "Texts" && <TextsTab {...tabProps} />}
            {tab === "Tasks" && <TasksTab {...tabProps} />}
            {tab === "Activities" && <ActivitiesTab {...tabProps} />}
            {tab === "Proposals" && <ProposalsTab {...tabProps} />}
            {tab === "Documents" && <DocumentsTab {...tabProps} />}
          </div>
        </div>

        <aside className="w-64 shrink-0 space-y-4">
          <SidebarCard label="Next Task">
            {next ? (
              <>
                <p className="font-medium">{next.title}</p>
                {next.due_date && (
                  <p className="text-xs text-slate-500">due {next.due_date}</p>
                )}
              </>
            ) : (
              <p className="text-slate-400">None</p>
            )}
          </SidebarCard>
          <SidebarCard label="Days Since Last Contact">
            {contactDays == null ? (
              <p className="text-slate-400">Never contacted</p>
            ) : (
              <p className={`text-xl font-bold ${contactDays > 14 ? "text-red-600" : "text-slate-900"}`}>
                {contactDays}d
              </p>
            )}
          </SidebarCard>
          <SidebarCard label="Expected Close">
            <p>{deal.expected_close_date ?? <span className="text-slate-400">—</span>}</p>
          </SidebarCard>
          <SidebarCard label="Contract Value">
            <p className="text-xl font-bold text-slate-900">{fmtMoney(deal.total_value)}</p>
            {(deal.one_time_amount != null || deal.monthly_amount != null) && (
              <p className="text-xs text-slate-500">
                {describeTerms({ oneTimeAmount: deal.one_time_amount, monthlyAmount: deal.monthly_amount, termMonths: deal.term_months })}
              </p>
            )}
          </SidebarCard>
          {USE_COMPANIES && (
            <SidebarCard label="Company">
              {deal.company ? (
                <>
                  <Link to={`/companies/${deal.company.id}`} className="font-semibold underline hover:text-spark">
                    {deal.company.name}
                  </Link>
                  <p className="text-xs text-slate-500">
                    {[deal.company.industry?.label, [deal.company.city, deal.company.state].filter(Boolean).join(", ")]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </>
              ) : (
                <p className="text-slate-400">None linked</p>
              )}
            </SidebarCard>
          )}
        </aside>
      </div>
    </div>
  );
}

function SidebarCard({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </p>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}
