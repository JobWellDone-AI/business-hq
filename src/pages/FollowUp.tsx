import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Json, Tables } from "../lib/database.types";
import { useAuth } from "../contexts/AuthContext";
import { daysSince, inputCls } from "../components/ui";
import { STATUS_CHIP, formatPhone, sortChannels, type ContactPhone } from "../lib/contacts";
import { fetchDealsList, nextTask, type DealListRow } from "../lib/deals";
import FilterBuilder from "../components/FilterBuilder";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { useSavedViews } from "../hooks/useSavedViews";
import {
  DEAL_FIELDS,
  EMPTY_FILTERS,
  countConditions,
  customFieldDefs,
  lastOwnerContact,
  type ViewFilters,
} from "../lib/filters";
import {
  SORT_LABELS,
  buildSession,
  endSession,
  failedSteps,
  fetchDispositions,
  linkCallActivity,
  fetchQueue,
  logDisposition,
  snapshotDeal,
  startSession,
  undoDisposition,
  type Disposition,
  type DispositionSnapshot,
  type QueueTask,
  type SessionCard,
  type SessionSort,
  type SessionSource,
} from "../lib/followup";
import DealPanel, { type DealMoney } from "./followup/DealPanel";
import CallButton from "../components/CallButton";
import TextThread from "../components/TextThread";
import { useDialer } from "../contexts/DialerContext";
import TaskPanel from "./followup/TaskPanel";
import StagePicker, { type DealPlacement } from "./followup/StagePicker";
import { IN_APP_PHONE, NAV_LABELS } from "../lib/brand";

type Activity = Tables<"activities">;

/** A disposition logged on a card, kept so going Back can replace it. */
interface Logged {
  disposition: Disposition;
  result: Json;
  snapshot: DispositionSnapshot;
  notes: string;
  phoneId: string | null;
}

/** A card already left this session (logged or skipped), for Back/Forward. */
interface Visit {
  card: SessionCard;
  logged: Logged | null;
}

const ICON: Record<string, string> = { call: "📞", sms: "💬", text: "💬", voicemail: "🎙", email: "✉️", note: "📝", proposal: "💵" };

/** In-app call from the session card (phone add-on): the disposition logs it. */
function callTarget(deal: SessionCard["deal"], p: ContactPhone) {
  return {
    to: p.phone_e164 ?? p.raw,
    label: deal.primary_contact?.full_name ?? undefined,
    dealId: deal.id,
    phoneId: p.id,
    state: deal.company?.state,
    context: "session" as const,
  };
}

// inline controls: inputCls without its full-width/top-margin (as on Deals)
const compactCls = inputCls.replace("w-full", "").replace("mt-1", "mt-0");

/**
 * Follow-up session : one card at a time, from the due queue or
 * from every open lead, narrowed by pipeline + filters. Filters and saved views
 * are the Deals page's (shared with the team).
 * Keyboard: digits = disposition hotkeys, N = notes, S = skip, B = back,
 * O = open deal, C = call the selected phone (opens this device's phone app;
 * with the phone add-on it calls in the app, H hangs up and T shows the texts),
 * Esc leaves the notes box.
 * Back revisits earlier cards; picking a disposition there replaces the one
 * logged before (proposals, prices, notes and tasks set on the card stay).
 */
export default function FollowUp() {
  const { session } = useAuth();
  const userId = session?.user.id ?? "";
  const dialer = useDialer();
  const [showTexts, setShowTexts] = useState(false);
  const pipes = usePipelines();
  const { lookups } = useLookups();
  const saved = useSavedViews("deal");

  const [queue, setQueue] = useState<QueueTask[] | null>(null);
  const [deals, setDeals] = useState<DealListRow[]>([]);
  const [done, setDone] = useState<Set<string>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [dispositions, setDispositions] = useState<Disposition[]>([]);
  const [mineOnly, setMineOnly] = useState(() => localStorage.getItem("followupMine") === "1");
  const [source, setSourceState] = useState<SessionSource>(() =>
    localStorage.getItem("followupSource") === "all" ? "all" : "due"
  );
  const [sort, setSortState] = useState<SessionSort>(() => {
    const v = localStorage.getItem("followupSort");
    return v && v in SORT_LABELS ? (v as SessionSort) : "plan";
  });
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [filters, setFilters] = useState<ViewFilters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [customDefs, setCustomDefs] = useState<{ key: string; label: string; field_type: string }[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [stats, setStats] = useState({ dialed: 0, contacts: 0, conversations: 0 });
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [phones, setPhones] = useState<ContactPhone[]>([]);
  const [phoneId, setPhoneId] = useState<string | null>(null);
  const [recent, setRecent] = useState<Activity[]>([]);
  const [notes, setNotes] = useState("");
  const notesRef = useRef<HTMLTextAreaElement>(null);

  const [trail, setTrail] = useState<Visit[]>([]);
  // index into trail while reviewing an earlier card; null = the live queue
  const [cursor, setCursor] = useState<number | null>(null);
  // money edited on a card this session, shown without re-sorting the queue
  const [patches, setPatches] = useState<Record<string, Partial<DealMoney>>>({});
  // pipeline/stage moved on a card this session, same idea
  const [moves, setMoves] = useState<Record<string, DealPlacement>>({});
  const [proposalMade, setProposalMade] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const activeView = saved.views.find((v) => v.id === activeViewId) ?? null;
  const viewDirty =
    activeView != null &&
    (JSON.stringify(activeView.filters) !== JSON.stringify(filters) || activeView.pipeline_id !== pipelineId);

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

  const refOptions = useMemo(() => {
    // with no pipeline picked, every pipeline's stages, labelled "Pipeline › Stage"
    const stages = pipelineId
      ? pipes.stagesOf(pipelineId).map((s) => ({ id: s.id, label: s.label }))
      : pipes.pipelines.flatMap((p) => pipes.stagesOf(p.id).map((s) => ({ id: s.id, label: `${p.name} › ${s.label}` })));
    const tags = new Map<string, string>();
    for (const r of deals) for (const t of r.deal_tags) if (t.tag) tags.set(t.tag.id, t.tag.label);
    return {
      stage: stages,
      service: lookups.service.map((o) => ({ id: o.id, label: o.label })),
      temperature: lookups.lead_temperature.map((o) => ({ id: o.id, label: o.label })),
      tag: [...tags].sort((a, b) => a[1].localeCompare(b[1])).map(([id, label]) => ({ id, label })),
    };
  }, [pipes, pipelineId, lookups, deals]);

  const cards = useMemo(() => {
    if (queue == null) return null;
    return buildSession({
      source,
      queue,
      deals,
      pipelineId,
      defaultPipelineId: pipes.defaultPipeline?.id ?? null,
      filters,
      fields: filterFields,
      sort,
      tempOrder: new Map(lookups.lead_temperature.map((o) => [o.id, o.sort_order])),
    }).filter((c) => !done.has(c.deal.id));
  }, [queue, deals, source, pipelineId, pipes.defaultPipeline, filters, filterFields, sort, lookups, done]);

  const liveCard = cards?.[Math.min(index, Math.max(0, cards.length - 1))] ?? null;
  const visit = cursor != null ? (trail[cursor] ?? null) : null;
  const card = visit?.card ?? liveCard;

  const loadQueue = useCallback(async () => {
    setError(null);
    try {
      const [q, d, disp] = await Promise.all([
        // in "all" mode a lead's due task is attached whoever it is assigned to
        fetchQueue({ mineOnly: source === "due" && mineOnly, userId }),
        fetchDealsList(),
        fetchDispositions(),
      ]);
      setQueue(q);
      setDeals(d);
      setDispositions(disp);
      setDone(new Set());
      setIndex(0);
      setTrail([]);
      setCursor(null);
      setPatches({});
    } catch (e) {
      setError((e as Error).message);
    }
  }, [source, mineOnly, userId]);

  useEffect(() => {
    if (userId) void loadQueue();
  }, [loadQueue, userId]);

  const setSource = (v: SessionSource) => {
    localStorage.setItem("followupSource", v);
    setSourceState(v);
  };
  const setSort = (v: SessionSort) => {
    localStorage.setItem("followupSort", v);
    setSortState(v);
    setIndex(0);
  };
  const setPipeline = (id: string | null) => {
    setPipelineId(id);
    setIndex(0);
  };
  const applyFilters = (f: ViewFilters) => {
    setFilters(f);
    setIndex(0);
  };

  function openView(id: string | null) {
    setActiveViewId(id);
    const v = saved.views.find((x) => x.id === id);
    setFilters(v?.filters ?? EMPTY_FILTERS);
    setPipelineId(v?.pipeline_id ?? null);
    setIndex(0);
  }

  async function saveView(asNew: boolean) {
    setError(null);
    try {
      const name = asNew ? naming?.trim() : activeView?.name;
      if (!name) return;
      const id = await saved.save(
        { id: asNew ? undefined : activeView?.id, name, filters, pipeline_id: pipelineId },
        userId
      );
      setActiveViewId(id);
      setNaming(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // per-card detail: phones + last 5 activities. A card revisited with Back
  // gets its logged notes and phone back.
  const dealId = card?.deal.id ?? null;
  const contactId = card?.deal.primary_contact?.id ?? null;
  useEffect(() => {
    setNotes(visit?.logged?.notes ?? "");
    setProposalMade(null);
    if (!dealId) return;
    void (contactId
      ? supabase.from("contact_phones").select("*").eq("contact_id", contactId).is("deleted_at", null)
      : Promise.resolve({ data: [] as ContactPhone[] })
    ).then((p) => {
      const list = sortChannels((p.data ?? []) as ContactPhone[]);
      setPhones(list);
      setPhoneId(
        visit?.logged?.phoneId ??
          list.find((x) => x.status !== "wrong" && x.status !== "dnc" && x.status !== "disconnected")?.id ??
          list[0]?.id ??
          null
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, contactId, cursor]);

  useEffect(() => {
    if (!dealId) return;
    void supabase
      .from("activities")
      .select("*")
      .eq("deal_id", dealId)
      .order("activity_date", { ascending: false })
      .limit(5)
      .then(({ data }) => setRecent(data ?? []));
  }, [dealId, tick]);

  // end the session row when leaving the page
  useEffect(() => {
    return () => {
      if (sessionId) void endSession(sessionId);
    };
  }, [sessionId]);

  async function ensureSession(): Promise<string | null> {
    if (sessionId) return sessionId;
    try {
      // the full filter is kept so sessions can be compared by segment later
      const id = await startSession(userId, {
        source,
        mineOnly: source === "due" && mineOnly,
        pipelineId,
        viewId: activeViewId,
        viewName: activeView?.name ?? null,
        filters,
        sort,
      } as unknown as Json);
      setSessionId(id);
      return id;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }

  const counts = (d: Disposition, sign: 1 | -1) => (s: typeof stats) => ({
    dialed: s.dialed + sign,
    contacts: s.contacts + (d.counts_as_contact ? sign : 0),
    conversations: s.conversations + (d.counts_as_conversation ? sign : 0),
  });

  async function dispose(d: Disposition) {
    if (!card?.deal || busy) return;
    const target = card;
    const prev = visit?.logged ?? null;
    setBusy(true);
    setError(null);
    setWarning(null);
    try {
      const problems: string[] = [];
      // Back on a logged card: take the old disposition back first
      if (prev) {
        problems.push(
          ...(await undoDisposition({ dealId: target.deal.id, result: prev.result, snapshot: prev.snapshot, userId }))
        );
        setStats(counts(prev.disposition, -1));
      }
      const [sid, snapshot] = await Promise.all([ensureSession(), snapshotDeal(target.deal.id, phones)]);
      const result = await logDisposition({
        dealId: target.deal.id,
        dispositionId: d.id,
        taskId: target.task?.id ?? null,
        phoneId,
        sessionId: sid,
        notes,
      });
      problems.push(...failedSteps(result));
      // in-app calls on this card: hang the talk time on the disposition
      const activityId = (result as { activity_id?: string } | null)?.activity_id;
      if (activityId && dialer.calledDeals.has(target.deal.id)) {
        await linkCallActivity(target.deal.id, activityId).catch((e: Error) =>
          problems.push(`call not linked: ${e.message}`)
        );
      }
      setStats(counts(d, 1));
      const logged: Logged = { disposition: d, result, snapshot, notes, phoneId };
      if (cursor != null) {
        setTrail((t) => t.map((v, i) => (i === cursor ? { ...v, logged } : v)));
        setCursor(cursor + 1 < trail.length ? cursor + 1 : null);
      } else {
        setTrail((t) => [...t, { card: target, logged }]);
      }
      // drop this deal from the live list; its next task is due tomorrow or later
      setDone((s) => new Set(s).add(target.deal.id));
      setTick((n) => n + 1);
      if (problems.length)
        setWarning(`${prev ? `Replaced “${prev.disposition.label}” with “${d.label}”` : "Logged"}, but: ${problems.join("; ")}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function skip() {
    if (!cards || !card) return;
    setWarning(null);
    if (cursor != null) {
      forward();
      return;
    }
    setTrail((t) => [...t, { card, logged: null }]);
    setIndex((i) => (i + 1 < cards.length ? i + 1 : 0));
  }

  function back() {
    const at = cursor ?? trail.length;
    if (at === 0) return;
    setWarning(null);
    setCursor(at - 1);
  }

  function forward() {
    if (cursor == null) return;
    setCursor(cursor + 1 < trail.length ? cursor + 1 : null);
  }

  function savedMoney(patch: Partial<DealMoney>, proposal: number | null) {
    if (!card) return;
    const id = card.deal.id;
    setPatches((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
    if (proposal != null) setProposalMade(id);
    setTick((n) => n + 1);
  }

  function movedStage(next: DealPlacement) {
    if (!card) return;
    const id = card.deal.id;
    setMoves((m) => ({ ...m, [id]: next }));
    // on a logged card, replacing its disposition must not put the old stage back
    if (cursor != null)
      setTrail((t) =>
        t.map((v, i) =>
          i === cursor && v.logged
            ? { ...v, logged: { ...v.logged, snapshot: { ...v.logged.snapshot, deal: { ...v.logged.snapshot.deal, ...next } } } }
            : v
        )
      );
    // stage rules may have added tasks
    setTick((n) => n + 1);
  }

  // hotkeys
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement;
      // radio buttons (phone picker) must not swallow hotkeys; text fields must
      const typing =
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        (t instanceof HTMLInputElement && !["radio", "checkbox", "button"].includes(t.type));
      if (typing) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (filtersOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const d = dispositions.find((x) => x.hotkey && x.hotkey.toLowerCase() === e.key.toLowerCase());
      if (d) {
        e.preventDefault();
        void dispose(d);
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        notesRef.current?.focus();
      } else if (e.key === "s" || e.key === "S") {
        skip();
      } else if (e.key === "b" || e.key === "B") {
        back();
      } else if ((e.key === "o" || e.key === "O") && card?.deal) {
        window.open(`#/deals/${card.deal.id}`, "_blank");
      } else if ((e.key === "c" || e.key === "C") && card?.deal && !dialer.busy) {
        const p = phones.find((x) => x.id === phoneId);
        if (p && !["dnc", "wrong", "disconnected"].includes(p.status)) {
          e.preventDefault();
          if (IN_APP_PHONE) void dialer.start(callTarget(card.deal, p));
          else window.location.href = `tel:${p.phone_e164 ?? p.raw}`;
        }
      } else if ((e.key === "h" || e.key === "H") && dialer.busy) {
        dialer.hangUp();
      } else if (IN_APP_PHONE && (e.key === "t" || e.key === "T")) {
        setShowTexts((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const deal = card?.deal ?? null;
  const since = daysSince(deal ? lastOwnerContact(deal) : null);
  const position = cards && liveCard ? cards.indexOf(liveCard) + 1 : 0;
  const money: DealMoney | null = deal
    ? {
        one_time_amount: deal.one_time_amount,
        monthly_amount: deal.monthly_amount,
        term_months: deal.term_months,
        total_value: deal.total_value,
        ...patches[deal.id],
      }
    : null;
  const placement: DealPlacement | null = deal
    ? (moves[deal.id] ?? { pipeline_id: deal.pipeline_id, stage_id: deal.stage_id })
    : null;
  const upcoming = deal && !card?.task ? nextTask(deal.tasks) : null;
  const narrowed = pipelineId != null || countConditions(filters) > 0;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.followUp}</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            {cards == null
              ? "Loading queue…"
              : `${cards.length} ${source === "due" ? "due" : "open leads"} · ${
                  cursor != null ? `reviewing earlier card ${cursor + 1} of ${trail.length}` : `card ${position} of ${cards.length}`
                }`}
          </p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <span className="text-slate-500">
            This session: <b className="text-slate-800">{stats.dialed}</b> logged ·{" "}
            <b className="text-slate-800">{stats.contacts}</b> contacts ·{" "}
            <b className="text-slate-800">{stats.conversations}</b> conversations
          </span>
          <button type="button" onClick={() => void loadQueue()} className="rounded-md border border-slate-300 px-3 py-1.5 text-slate-600 hover:bg-slate-100">
            Refresh
          </button>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
        <div className="flex overflow-hidden rounded-md border border-slate-300" role="group" aria-label="Who to call">
          {(
            [
              ["due", "Due today"],
              ["all", "All open leads"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => setSource(v)}
              className={`px-3 py-1 ${source === v ? "bg-emerald-600 font-semibold text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          value={pipelineId ?? ""}
          onChange={(e) => setPipeline(e.target.value || null)}
          className={compactCls}
          aria-label="Pipeline"
        >
          <option value="">All pipelines</option>
          {pipes.pipelines.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        {saved.available && (
          <select
            value={activeViewId ?? ""}
            onChange={(e) => openView(e.target.value || null)}
            className={compactCls}
            aria-label="Saved view"
          >
            <option value="">No saved view</option>
            {saved.views.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => setFiltersOpen(true)}
          className={`rounded-md border px-3 py-1 font-medium ${
            countConditions(filters) > 0
              ? "border-emerald-300 bg-emerald-50 text-emerald-700"
              : "border-slate-300 text-slate-600 hover:bg-slate-100"
          }`}
        >
          Filters{countConditions(filters) > 0 && ` (${countConditions(filters)})`}
        </button>
        <select value={sort} onChange={(e) => setSort(e.target.value as SessionSort)} className={compactCls} aria-label="Sort">
          {Object.entries(SORT_LABELS).map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </select>
        {source === "due" && (
          <label className="flex items-center gap-1.5 text-slate-600">
            <input
              type="checkbox"
              checked={mineOnly}
              onChange={(e) => {
                localStorage.setItem("followupMine", e.target.checked ? "1" : "0");
                setMineOnly(e.target.checked);
              }}
            />
            My tasks only
          </label>
        )}
        <div className="ml-auto flex items-center gap-2">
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
                <button type="button" onClick={() => void saveView(false)} className="text-xs font-medium text-emerald-700 hover:text-emerald-800">
                  Update “{activeView?.name}”
                </button>
              )}
              {saved.available && countConditions(filters) > 0 && (
                <button type="button" onClick={() => setNaming("")} className="text-xs font-medium text-emerald-700 hover:text-emerald-800">
                  + Save as view
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <FilterBuilder
        open={filtersOpen}
        value={filters}
        fields={filterFields}
        refOptions={refOptions}
        onApply={applyFilters}
        onClose={() => setFiltersOpen(false)}
      />

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {warning && <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{warning}</p>}

      {visit && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <span>
            ← Back on an earlier card.{" "}
            {visit.logged ? (
              <>
                You logged <b>{visit.logged.disposition.label}</b>. Pick a disposition to replace it (proposals, prices, notes and
                tasks you set stay).
              </>
            ) : (
              "You skipped this one."
            )}
          </span>
          <button type="button" onClick={() => setCursor(null)} className="ml-auto font-medium text-sky-700 hover:underline">
            Return to queue →
          </button>
        </div>
      )}

      {cards != null && cards.length === 0 && !visit && (
        <div className="mt-10 rounded-lg border border-slate-200 bg-white p-10 text-center">
          {source === "due" && !narrowed ? (
            <>
              <p className="text-lg font-semibold text-emerald-700">Queue clear 🎉</p>
              <p className="mt-1 text-sm text-slate-500">
                No follow-ups due today. Deals without any next step are listed on the Dashboard.
              </p>
            </>
          ) : (
            <>
              <p className="text-lg font-semibold text-slate-700">Nothing matches</p>
              <p className="mt-1 text-sm text-slate-500">
                {source === "due"
                  ? "No follow-ups due today match this pipeline and these filters. Try “All open leads”."
                  : "No open leads match this pipeline and these filters."}
              </p>
            </>
          )}
        </div>
      )}

      {card && deal && (
        <div className="mt-6 grid gap-4 md:grid-cols-[1fr_18rem] xl:grid-cols-[1fr_18rem_19rem]">
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Link to={`/deals/${deal.id}`} className="text-xl font-semibold text-slate-900 hover:text-spark">
                  {deal.company?.name ?? deal.primary_contact?.full_name ?? "Unnamed deal"}
                </Link>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-sm text-slate-500">
                  {[
                    deal.company && deal.primary_contact
                      ? [deal.primary_contact.full_name, deal.primary_contact.job_title].filter(Boolean).join(", ")
                      : null,
                    deal.company?.industry?.label,
                    [deal.company?.city, deal.company?.state].filter(Boolean).join(", "),
                    deal.service?.label,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="text-right text-xs text-slate-500">
                <StagePicker dealId={deal.id} userId={userId} pipes={pipes} value={placement!} onSaved={movedStage} />
                {deal.lead_temperature && <p>{deal.lead_temperature.label}</p>}
                <p>{since == null ? "Never contacted" : `Last touch ${since}d ago`}</p>
              </div>
            </div>

            {card.task ? (
              <div className="mt-4 rounded-md bg-slate-50 px-3 py-2 text-sm">
                <p className="font-medium text-slate-800">
                  ☐ {card.task.title}
                  {card.task.source === "cadence" && card.task.cadence_step_no != null && (
                    <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700">
                      cadence step {card.task.cadence_step_no}
                    </span>
                  )}
                </p>
                <p className="text-xs text-slate-500">Due {card.task.due_date ?? "—"}</p>
              </div>
            ) : (
              <div className="mt-4 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-500">
                No follow-up due.{" "}
                {upcoming ? `Next task: ${upcoming.title} (due ${upcoming.due_date ?? "—"}).` : "No open task."}
              </div>
            )}

            <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Phones</h3>
            <ul className="mt-1 space-y-1">
              {phones.length === 0 && <li className="text-sm text-slate-400">No phone numbers on file.</li>}
              {phones.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="phone"
                    checked={phoneId === p.id}
                    onChange={() => setPhoneId(p.id)}
                    aria-label={`Use ${formatPhone(p)}`}
                  />
                  <a href={`tel:${p.phone_e164 ?? p.raw}`} className="font-medium text-emerald-700 hover:underline">
                    {formatPhone(p)}
                  </a>
                  <CallButton target={callTarget(deal, p)} status={p.status} onCall={() => setPhoneId(p.id)} />
                  <span className="text-xs text-slate-400">{p.label}</span>
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${STATUS_CHIP[p.status] ?? ""}`}>
                    {p.status}
                  </span>
                </li>
              ))}
            </ul>

            {IN_APP_PHONE && (
            <button
              type="button"
              onClick={() => setShowTexts((v) => !v)}
              className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-800"
            >
              {showTexts ? "▾" : "▸"} Texts <span className="font-normal normal-case text-slate-400">(T)</span>
            </button>
            )}
            {IN_APP_PHONE && showTexts && (
              <div className="mt-1">
                <TextThread
                  key={deal.id}
                  dealId={deal.id}
                  phones={phones}
                  selectedPhoneId={phoneId}
                  compact
                  merge={{
                    contactName: deal.primary_contact?.full_name,
                    company: deal.company?.name,
                    city: deal.company?.city,
                    service: deal.service?.label,
                    state: deal.company?.state,
                  }}
                />
              </div>
            )}

            <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Notes <span className="font-normal normal-case text-slate-400">(N to focus, Esc to leave)</span>
              <textarea
                ref={notesRef}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm font-normal text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </label>

            {proposalMade === deal.id && (
              <p className="mt-4 text-xs font-medium text-emerald-700">Proposal recorded. Pick the disposition that sets its follow-up:</p>
            )}
            <div className={`${proposalMade === deal.id ? "mt-1.5" : "mt-4"} flex flex-wrap gap-2`}>
              {dispositions.map((d) => {
                const was = visit?.logged?.disposition.id === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void dispose(d)}
                    className={`rounded-md border px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 ${
                      was ? "bg-sky-50 ring-2 ring-sky-400" : ""
                    }`}
                    style={d.color ? { borderColor: d.color } : undefined}
                    title={was ? "Logged last time" : undefined}
                  >
                    {d.hotkey && <kbd className="mr-1.5 rounded bg-slate-100 px-1 text-xs text-slate-500">{d.hotkey}</kbd>}
                    {d.label}
                    {was && <span className="ml-1.5 text-xs text-sky-700">(logged)</span>}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={back}
                disabled={(cursor ?? trail.length) === 0}
                className="rounded-md px-3 py-2 text-sm text-slate-500 hover:bg-slate-100 disabled:opacity-40"
              >
                <kbd className="mr-1.5 rounded bg-slate-100 px-1 text-xs">B</kbd>← Back
              </button>
              <button type="button" onClick={skip} className="ml-auto rounded-md px-3 py-2 text-sm text-slate-500 hover:bg-slate-100">
                <kbd className="mr-1.5 rounded bg-slate-100 px-1 text-xs">S</kbd>
                {cursor != null ? "Next →" : "Skip"}
              </button>
            </div>
          </section>

          <aside className="space-y-4">
            <DealPanel
              dealId={deal.id}
              contactId={deal.primary_contact_id}
              userId={userId}
              money={money!}
              statusNotes={deal.status_notes}
              onSaved={savedMoney}
            />
            <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Last 5 activities</h3>
              {recent.length === 0 ? (
                <p className="mt-2 text-slate-400">None yet.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {recent.map((a) => (
                    <li key={a.id} className="text-xs">
                      <span className="mr-1">{ICON[a.channel ?? a.activity_type] ?? "•"}</span>
                      <span className="font-medium text-slate-800">{a.summary ?? a.activity_type}</span>
                      <span className="ml-1 text-slate-400">{a.activity_date.slice(0, 10)}</span>
                      {a.details && <p className="mt-0.5 text-slate-500">{a.details}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>

          <aside className="md:col-span-2 xl:col-span-1">
            <TaskPanel
              dealId={deal.id}
              contactId={deal.primary_contact_id}
              userId={userId}
              taskTypes={lookups.task_type}
              refreshKey={tick}
            />
          </aside>
        </div>
      )}
    </div>
  );
}
