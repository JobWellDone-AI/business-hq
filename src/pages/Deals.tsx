import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { supabase } from "../lib/supabase";
import { fetchDealsList, nextTask, type DealListRow } from "../lib/deals";
import { NAV_LABELS, USE_COMPANIES } from "../lib/brand";
import { downloadLeadSheetCsv } from "../lib/leadSheet";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { TagChip } from "../components/TagPicker";
import { useAuth } from "../contexts/AuthContext";
import { daysSinceTs, fmtMoney, inputCls } from "../components/ui";
import DealBadges from "../components/DealBadges";
import FilterBuilder from "../components/FilterBuilder";
import PipelineManager from "../components/PipelineManager";
import PipelinePicker from "../components/PipelinePicker";
import { useSavedViews } from "../hooks/useSavedViews";
import {
  DEAL_FIELDS,
  EMPTY_FILTERS,
  countConditions,
  customFieldDefs,
  matchesFilters,
  type ViewFilters,
} from "../lib/filters";
import { resolveCardFields } from "../lib/cardFields";
import KanbanView from "./deals-views/KanbanView";
import CalendarView from "./deals-views/CalendarView";

type DealsViewMode = "list" | "kanban" | "calendar";

const col = createColumnHelper<DealListRow>();

const CHANNEL_LABELS: Record<string, string> = {
  call: "📞 Call",
  sms: "💬 Text",
  email: "✉️ Email",
  voicemail: "🎙 VM",
  inbound: "📥 Inbound form",
};

const columns = [
  ...(USE_COMPANIES
    ? [
        col.accessor((r) => r.company?.name ?? "", {
          id: "company",
          header: "Company",
          cell: (c) => <span className="font-semibold text-slate-900">{c.getValue() || "—"}</span>,
        }),
      ]
    : []),
  col.accessor((r) => r.primary_contact?.full_name ?? "", {
    id: "contact",
    header: "Contact",
    cell: (c) => (
      <span className="text-slate-900">
        {c.getValue() || "—"}
        {c.row.original.primary_contact?.job_title && (
          <span className="block text-xs text-slate-500">{c.row.original.primary_contact.job_title}</span>
        )}
      </span>
    ),
  }),
  col.accessor((r) => r.primary_contact?.primary_phone ?? "", {
    id: "phone",
    header: "Phone",
    cell: (c) =>
      c.getValue() ? (
        <a href={`tel:${c.getValue()}`} onClick={(e) => e.stopPropagation()} className="text-emerald-700 hover:underline">
          {c.getValue()}
        </a>
      ) : (
        "—"
      ),
  }),
  col.accessor((r) => r.company?.industry?.label ?? "", { id: "industry", header: "Industry" }),
  col.accessor((r) => [r.company?.city, r.company?.state].filter(Boolean).join(", "), { id: "location", header: "Location" }),
  col.accessor((r) => r.campaign ?? "", {
    id: "campaign",
    header: "Campaign",
    cell: (c) => <span className="text-xs text-slate-500">{c.getValue() || "—"}</span>,
  }),
  col.accessor((r) => r.stage?.label ?? "", {
    id: "stage",
    header: "Stage",
    cell: (c) =>
      c.getValue() ? (
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
          {c.getValue()}
        </span>
      ) : (
        "—"
      ),
  }),
  col.accessor((r) => r.deal_tags.map((t) => t.tag?.label).join(", "), {
    id: "tags",
    header: "Tags",
    cell: (c) => (
      <span className="flex gap-1">
        {c.row.original.deal_tags.map((t) => t.tag && <TagChip key={t.tag.id} tag={t.tag} />)}
      </span>
    ),
  }),
  col.accessor((r) => r.service?.label ?? "", {
    id: "service",
    header: "Service",
  }),
  col.accessor((r) => r.lead_temperature?.label ?? "", {
    id: "temperature",
    header: "Temp",
  }),
  col.accessor((r) => r.one_time_amount, {
    id: "one_time_amount",
    header: "One-time",
    cell: (c) => fmtMoney(c.getValue()),
  }),
  col.accessor((r) => r.monthly_amount, {
    id: "monthly_amount",
    header: "Monthly",
    cell: (c) => fmtMoney(c.getValue()),
  }),
  col.accessor((r) => r.total_value, {
    id: "total_value",
    header: "Contract Value",
    cell: (c) => <span className="font-semibold text-slate-900">{fmtMoney(c.getValue())}</span>,
  }),
  // Only owner contact: a logged call/text/email/voicemail or an inbound form lead — see migration 0017
  col.accessor((r) => r.last_activity_at ?? undefined, {
    id: "last_activity",
    header: "Last Activity",
    cell: (c) => {
      const at = c.getValue();
      if (!at) return <span className="text-slate-400">None logged</span>;
      const d = daysSinceTs(at) ?? 0;
      const channel = c.row.original.last_activity_channel;
      return (
        <span className="whitespace-nowrap" title={new Date(at).toLocaleString()}>
          {CHANNEL_LABELS[channel ?? ""] ?? channel}{" "}
          <span className="text-slate-500">
            {new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </span>{" "}
          <span className={d > 14 ? "font-medium text-red-600" : "text-slate-500"}>
            ({d === 0 ? "today" : `${d}d`})
          </span>
        </span>
      );
    },
    sortUndefined: "last",
  }),
  col.accessor((r) => nextTask(r.tasks)?.title ?? "", {
    id: "next_task",
    header: "Next Task",
    cell: (c) => {
      const t = nextTask(c.row.original.tasks);
      if (!t) return <span className="text-slate-400">—</span>;
      return (
        <span>
          {t.title}
          {t.due_date && (
            <span className="ml-1 text-xs text-slate-400">({t.due_date})</span>
          )}
        </span>
      );
    },
  }),
  col.accessor((r) => r.badges?.days_in_stage ?? null, {
    id: "days_in_stage",
    header: "In Stage",
    cell: (c) => (c.getValue() == null ? "—" : `${c.getValue()}d`),
    sortUndefined: "last",
  }),
  col.display({
    id: "badges",
    header: "Flags",
    cell: (c) => <DealBadges badges={c.row.original.badges} isParked={c.row.original.is_parked} />,
  }),
];

export default function Deals() {
  const navigate = useNavigate();
  const { session, profile } = useAuth();
  const canEditPipelines = profile?.role === "owner" || profile?.role === "admin";
  const { lookups } = useLookups();
  const pipes = usePipelines();
  const [rows, setRows] = useState<DealListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [view, setViewState] = useState<DealsViewMode>(
    () => (localStorage.getItem("dealsView") as DealsViewMode) || "list"
  );
  const setView = (v: DealsViewMode) => {
    localStorage.setItem("dealsView", v);
    setViewState(v);
  };

  const [pipelineChoice, setPipelineChoice] = useState<string | null>(() =>
    localStorage.getItem("dealsPipeline")
  );
  // fall back to the default pipeline if the remembered one is gone/archived
  const pipelineId =
    pipes.pipelines.find((p) => p.id === pipelineChoice)?.id ?? pipes.defaultPipeline?.id ?? null;
  const setPipeline = (id: string) => {
    localStorage.setItem("dealsPipeline", id);
    setPipelineChoice(id);
    setStageFilter("");
  };
  const stages = pipes.stagesOf(pipelineId);
  const pipelineCardFields = pipes.pipelines.find((p) => p.id === pipelineId)?.card_fields;
  const cardFields = useMemo(() => resolveCardFields(pipelineCardFields), [pipelineCardFields]);
  const [tagFilter, setTagFilter] = useState("");

  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [serviceFilter, setServiceFilter] = useState("");
  const [tempFilter, setTempFilter] = useState("");
  const [industryFilter, setIndustryFilter] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [sorting, setSorting] = useState<SortingState>([]);

  // ---- saved views (smart lists) + advanced filters ----
  const saved = useSavedViews("deal");
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState<ViewFilters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [pipelinesOpen, setPipelinesOpen] = useState(false);
  const [newPipelineMode, setNewPipelineMode] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [customDefs, setCustomDefs] = useState<{ key: string; label: string; field_type: string }[]>([]);
  const activeView = saved.views.find((v) => v.id === activeViewId) ?? null;
  const viewDirty =
    activeView != null && JSON.stringify(activeView.filters) !== JSON.stringify(advanced);

  useEffect(() => {
    void supabase
      .from("field_definitions")
      .select("key, label, field_type")
      .eq("entity", "deal")
      .eq("is_archived", false)
      .order("sort_order")
      .then(({ data }) => setCustomDefs(data ?? []));
  }, []);

  const filterFields = useMemo(() => [...DEAL_FIELDS, ...customFieldDefs(customDefs)], [customDefs]);

  function openView(id: string | null) {
    setActiveViewId(id);
    const v = saved.views.find((x) => x.id === id);
    setAdvanced(v?.filters ?? EMPTY_FILTERS);
    if (v?.pipeline_id) setPipeline(v.pipeline_id);
  }

  async function saveView(asNew: boolean) {
    setError(null);
    try {
      const name = asNew ? naming?.trim() : activeView?.name;
      if (!name) return;
      const id = await saved.save(
        { id: asNew ? undefined : activeView?.id, name, filters: advanced, pipeline_id: pipelineId },
        session?.user.id
      );
      setActiveViewId(id);
      setNaming(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deleteView() {
    if (!activeView) return;
    setError(null);
    try {
      await saved.remove(activeView.id, session?.user.id);
      openView(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function load() {
    try {
      setRows(await fetchDealsList());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleStageChange(dealId: string, stageId: string) {
    setError(null);
    // optimistic: move the card now, reconcile (badges, history-driven days) after
    const stage = pipes.allStages.find((s) => s.id === stageId);
    setRows((rs) =>
      rs.map((r) =>
        r.id === dealId
          ? {
              ...r,
              stage_id: stageId,
              pipeline_id: pipelineId,
              stage: stage ? { id: stage.id, label: stage.label, is_won: stage.is_won, is_lost: stage.is_lost } : r.stage,
              badges: r.badges ? { ...r.badges, days_in_stage: 0 } : r.badges,
            }
          : r
      )
    );
    const { error } = await supabase
      .from("deals")
      .update({ pipeline_id: pipelineId, stage_id: stageId, updated_by: session?.user.id })
      .eq("id", dealId);
    if (error) setError(error.message);
    await load();
  }

  const industries = useMemo(
    () => [...new Set(rows.map((r) => r.company?.industry?.label).filter(Boolean))].sort() as string[],
    [rows]
  );
  const states = useMemo(
    () => [...new Set(rows.map((r) => r.company?.state).filter(Boolean))].sort() as string[],
    [rows]
  );

  const pipelineCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows) {
      const id = r.pipeline_id ?? pipes.defaultPipeline?.id;
      if (id) c[id] = (c[id] ?? 0) + 1;
    }
    return c;
  }, [rows, pipes.defaultPipeline]);

  const pipelineRows = useMemo(
    () => rows.filter((r) => (r.pipeline_id ?? pipes.defaultPipeline?.id) === pipelineId),
    [rows, pipelineId, pipes.defaultPipeline]
  );

  const tagOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) for (const t of r.deal_tags) if (t.tag) m.set(t.tag.id, t.tag.label);
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const isDefault = pipelineId === pipes.defaultPipeline?.id;
    return rows.filter((r) => {
      // deals with no pipeline yet show on the default board
      if (r.pipeline_id ? r.pipeline_id !== pipelineId : !isDefault) return false;
      if (stageFilter && r.stage_id !== stageFilter) return false;
      if (tagFilter && !r.deal_tags.some((t) => t.tag?.id === tagFilter)) return false;
      if (serviceFilter && r.service_id !== serviceFilter) return false;
      if (tempFilter && r.lead_temperature_id !== tempFilter) return false;
      if (industryFilter && r.company?.industry?.label !== industryFilter) return false;
      if (stateFilter && r.company?.state !== stateFilter) return false;
      if (q) {
        const hay = [r.company?.name, r.company?.website, r.primary_contact?.full_name, r.primary_contact?.primary_phone, r.company?.city, r.campaign]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return matchesFilters(r, advanced, filterFields);
    });
  }, [rows, search, pipelineId, pipes.defaultPipeline, stageFilter, tagFilter, serviceFilter, tempFilter, industryFilter, stateFilter, advanced, filterFields]);

  const refOptions = useMemo(
    () => ({
      stage: stages.map((s) => ({ id: s.id, label: s.label })),
      service: lookups.service.map((o) => ({ id: o.id, label: o.label })),
      temperature: lookups.lead_temperature.map((o) => ({ id: o.id, label: o.label })),
      tag: tagOptions.map(([id, label]) => ({ id, label })),
    }),
    [stages, lookups, tagOptions]
  );

  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  async function handleNewDeal() {
    setCreating(true);
    setError(null);
    const entry = pipes.entryStage(pipelineId);
    const { data, error } = await supabase
      .from("deals")
      .insert({
        pipeline_id: pipelineId,
        stage_id: entry?.id ?? null,
        created_by: session?.user.id,
        updated_by: session?.user.id,
      })
      .select("id")
      .single();
    setCreating(false);
    if (error) {
      setError(error.message);
      return;
    }
    navigate(`/deals/${data.id}`);
  }

  async function handleExportLeadSheet() {
    setExporting(true);
    setError(null);
    try {
      await downloadLeadSheetCsv();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  // inputCls carries w-full/mt-1, which beat a later w-auto; strip them for inline controls
  const compactCls = inputCls.replace("w-full", "").replace("mt-1", "mt-0");
  const selectCls = `${compactCls} w-auto`;

  return (
    // the board fills the rest of the screen (header h-14 + main py-8) and scrolls inside itself
    <div className={view === "kanban" ? "flex h-[calc(100dvh-7.5rem-1px)] flex-col" : undefined}>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.deals}</h1>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void handleExportLeadSheet()}
            disabled={exporting}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          >
            {exporting ? "Exporting…" : "Export Lead Sheet"}
          </button>
          <button
            type="button"
            onClick={() => navigate("/deals/import")}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            Import CSV
          </button>
          <button
            type="button"
            onClick={() => void handleNewDeal()}
            disabled={creating}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {creating ? "Creating…" : "+ New Deal"}
          </button>
        </div>
      </div>

      {/* GHL-style pipeline bar: each pipeline is its own board / list / calendar */}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <PipelinePicker
          pipelines={pipes.pipelines}
          value={pipelineId}
          counts={pipelineCounts}
          onChange={setPipeline}
          onNewPipeline={
            canEditPipelines
              ? () => {
                  setNewPipelineMode(true);
                  setPipelinesOpen(true);
                }
              : undefined
          }
        />
        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
          {loading ? "Loading…" : `${pipelineRows.length.toLocaleString()} deals`}
        </span>
        <button
          type="button"
          onClick={() => {
            setNewPipelineMode(false);
            setPipelinesOpen(true);
          }}
          disabled={!canEditPipelines}
          title={canEditPipelines ? "Create pipelines, rename them, add / remove / reorder stages" : "Only the owner or an admin can edit pipelines"}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          ✎ Edit pipelines
        </button>
        <div className="ml-auto flex rounded-md border border-slate-300">
          {(["list", "kanban", "calendar"] as DealsViewMode[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-3 py-1.5 text-sm capitalize first:rounded-l-md last:rounded-r-md ${
                view === v
                  ? "bg-emerald-600 font-medium text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      {saved.available && view !== "calendar" && (
        <div className="mt-4 flex flex-wrap items-center gap-1 border-b border-slate-200">
          {[{ id: null as string | null, name: "All deals" }, ...saved.views].map((v) => (
            <button
              key={v.id ?? "all"}
              type="button"
              onClick={() => openView(v.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
                activeViewId === v.id
                  ? "border-emerald-600 text-emerald-700"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              {v.name}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-2 pb-1">
            {naming != null ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveView(true);
                }}
                className="flex items-center gap-1"
              >
                <input
                  autoFocus
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  placeholder="View name"
                  className={`${compactCls} w-40`}
                />
                <button type="submit" className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white">
                  Save
                </button>
                <button type="button" onClick={() => setNaming(null)} className="px-1 text-xs text-slate-500">
                  Cancel
                </button>
              </form>
            ) : (
              <>
                {viewDirty && (
                  <button
                    type="button"
                    onClick={() => void saveView(false)}
                    className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
                  >
                    Update “{activeView?.name}”
                  </button>
                )}
                {countConditions(advanced) > 0 && (
                  <button
                    type="button"
                    onClick={() => setNaming("")}
                    className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
                  >
                    + Save as view
                  </button>
                )}
                {activeView && (
                  <button
                    type="button"
                    onClick={() => void deleteView()}
                    className="text-xs text-slate-400 hover:text-red-600"
                  >
                    Delete view
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {pipelinesOpen && session && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-slate-900/20"
          onClick={() => {
            setPipelinesOpen(false);
            void pipes.reload();
          }}
        >
          <aside
            className="h-full w-full max-w-3xl overflow-y-auto bg-white px-6 pb-10 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            aria-label="Manage pipelines"
          >
            <div className="sticky top-0 flex justify-end bg-white pt-4">
              <button
                type="button"
                onClick={() => {
                  setPipelinesOpen(false);
                  void pipes.reload();
                }}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
              >
                Done
              </button>
            </div>
            <PipelineManager
              userId={session.user.id}
              initialPipelineId={pipelineId}
              startWithNewPipeline={newPipelineMode}
              onPipelineCreated={(id) => {
                setNewPipelineMode(false);
                setPipeline(id);
              }}
            />
          </aside>
        </div>
      )}

      <FilterBuilder
        open={filtersOpen}
        value={advanced}
        fields={filterFields}
        refOptions={refOptions}
        onApply={setAdvanced}
        onClose={() => setFiltersOpen(false)}
      />

      {view !== "calendar" && (
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setFiltersOpen(true)}
          className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
            countConditions(advanced) > 0
              ? "border-emerald-300 bg-emerald-50 text-emerald-700"
              : "border-slate-300 text-slate-600 hover:bg-slate-100"
          }`}
        >
          Filters{countConditions(advanced) > 0 && ` (${countConditions(advanced)})`}
        </button>
        <span className="text-sm text-slate-400">{filtered.length.toLocaleString()} deals</span>
        <input
          type="search"
          placeholder="Search company, contact, phone, city, campaign…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`${compactCls} w-64`}
        />
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} className={selectCls}>
          <option value="">All stages</option>
          {stages.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
        {tagOptions.length > 0 && (
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} className={selectCls}>
            <option value="">All tags</option>
            {tagOptions.map(([id, label]) => (
              <option key={id} value={id}>{label}</option>
            ))}
          </select>
        )}
        <select value={serviceFilter} onChange={(e) => setServiceFilter(e.target.value)} className={selectCls}>
          <option value="">All services</option>
          {lookups.service.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
        <select value={tempFilter} onChange={(e) => setTempFilter(e.target.value)} className={selectCls}>
          <option value="">All temps</option>
          {lookups.lead_temperature.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
        <select value={industryFilter} onChange={(e) => setIndustryFilter(e.target.value)} className={selectCls}>
          <option value="">All industries</option>
          {industries.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} className={selectCls}>
          <option value="">All states</option>
          {states.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>
      )}

      {error && (
        <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      {view === "kanban" && loading && (
        <p className="mt-6 text-sm text-slate-400">Loading deals…</p>
      )}

      {view === "kanban" && !loading && (
        <KanbanView
          rows={filtered}
          stages={stages}
          fields={cardFields}
          onStageChange={handleStageChange}
        />
      )}

      {view === "calendar" && <CalendarView rows={pipelineRows} />}

      {view === "list" && (
      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-slate-200">
                {hg.headers.map((h) => (
                  <th
                    key={h.id}
                    onClick={h.column.getToggleSortingHandler()}
                    className="cursor-pointer select-none whitespace-nowrap px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-700"
                  >
                    {flexRender(h.column.columnDef.header, h.getContext())}
                    {{ asc: " ↑", desc: " ↓" }[h.column.getIsSorted() as string] ?? ""}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">
                  Loading…
                </td>
              </tr>
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">
                  No deals yet — click “+ New Deal” to create your first one.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={() => navigate(`/deals/${row.original.id}`)}
                  className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-emerald-50/40"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="whitespace-nowrap px-3 py-2.5">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}
