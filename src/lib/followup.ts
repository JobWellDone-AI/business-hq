// Follow-up engine client: queue, dispositions, sessions (migration 0006).
// The heavy lifting (activity + task completion + actions + next step) is one
// RPC, log_disposition(), so a card is always all-or-nothing.
import { supabase } from "./supabase";
import type { Json, Tables } from "./database.types";
import type { DealListRow } from "./deals";
import { lastOwnerContact, matchesFilters, type FieldDef, type ViewFilters } from "./filters";

export type Disposition = Tables<"dispositions">;
export type Cadence = Tables<"cadences">;
export type CadenceStep = Tables<"cadence_steps">;

export interface QueueTask {
  id: string;
  title: string;
  due_date: string | null;
  source: string;
  cadence_step_no: number | null;
  assigned_to: string | null;
  priority: { label: string; sort_order: number } | null;
  deal: {
    id: string;
    one_time_amount: number | null;
    monthly_amount: number | null;
    total_value: number | null;
    last_contact_date: string | null;
    status_notes: string | null;
    is_parked: boolean;
    deleted_at: string | null;
    stage: { label: string; is_won: boolean; is_lost: boolean } | null;
    lead_temperature: { label: string; sort_order: number } | null;
    primary_contact: { id: string; full_name: string } | null;
    company: { id: string; name: string; state: string | null } | null;
  } | null;
}

const QUEUE_SELECT = `id, title, due_date, source, cadence_step_no, assigned_to,
  priority:lookup_values!tasks_priority_id_fkey(label, sort_order),
  deal:deals!tasks_deal_id_fkey(id, one_time_amount, monthly_amount, total_value, last_contact_date, status_notes,
    is_parked, deleted_at,
    stage:pipeline_stages!deals_stage_id_fkey(label, is_won, is_lost),
    lead_temperature:lookup_values!deals_lead_temperature_id_fkey(label, sort_order),
    primary_contact:contacts!deals_primary_contact_id_fkey(id, full_name),
    company:companies!deals_company_id_fkey(id, name, state))`;

/** Plan order: priority, then temperature, then oldest due. Lower sort_order = more urgent. */
export function compareQueue(a: QueueTask, b: QueueTask): number {
  const p = (a.priority?.sort_order ?? 999) - (b.priority?.sort_order ?? 999);
  if (p) return p;
  const t = (a.deal?.lead_temperature?.sort_order ?? 999) - (b.deal?.lead_temperature?.sort_order ?? 999);
  if (t) return t;
  return (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999");
}

/** Open deal tasks due today or earlier, one card per deal (earliest task wins). */
export async function fetchQueue(opts: { mineOnly: boolean; userId: string }): Promise<QueueTask[]> {
  const today = new Date().toISOString().slice(0, 10);
  const rows: QueueTask[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase
      .from("tasks")
      .select(QUEUE_SELECT)
      .eq("completed", false)
      .is("deleted_at", null)
      .not("deal_id", "is", null)
      .lte("due_date", today)
      .order("due_date")
      .order("id")
      .range(from, from + 999);
    if (opts.mineOnly) q = q.eq("assigned_to", opts.userId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    rows.push(...(data as unknown as QueueTask[]));
    if (data.length < 1000) break;
  }
  const seen = new Set<string>();
  return rows
    .filter((t) => t.deal && !t.deal.deleted_at && !t.deal.is_parked)
    .sort(compareQueue)
    .filter((t) => (seen.has(t.deal!.id) ? false : (seen.add(t.deal!.id), true)));
}

/** Who is in a session: the due queue, or every open lead the filters match. */
export type SessionSource = "due" | "all";
export type SessionSort = "plan" | "quiet" | "newest" | "value";

export const SORT_LABELS: Record<SessionSort, string> = {
  plan: "Plan order",
  quiet: "Longest since contact",
  newest: "Newest leads",
  value: "Biggest total value",
};

/** One session card: the deal, plus its due task when it has one. */
export interface SessionCard {
  deal: DealListRow;
  task: QueueTask | null;
}

/**
 * Cards for a session. "due" = the task queue narrowed to deals matching the
 * pipeline + filters; "all" = every open deal (not won/lost/parked) that matches,
 * carrying its due task if it has one so a disposition still completes it.
 * Plan order keeps the queue's order (priority, temperature, due), then the
 * task-less deals by temperature and longest quiet.
 */
export function buildSession(args: {
  source: SessionSource;
  queue: QueueTask[];
  deals: DealListRow[];
  pipelineId: string | null;
  defaultPipelineId: string | null;
  filters: ViewFilters;
  fields: FieldDef[];
  sort: SessionSort;
  tempOrder: Map<string, number>;
}): SessionCard[] {
  const { queue, deals, pipelineId, defaultPipelineId, filters, fields, tempOrder } = args;
  // deals with no pipeline yet belong to the default one, like the Deals page
  const keep = (d: DealListRow) =>
    (pipelineId == null || (d.pipeline_id ?? defaultPipelineId) === pipelineId) && matchesFilters(d, filters, fields);
  const byId = new Map(deals.map((d) => [d.id, d]));
  const rank = new Map(queue.map((t, i) => [t.deal!.id, i]));

  let cards: SessionCard[];
  if (args.source === "due") {
    cards = [];
    for (const t of queue) {
      const d = byId.get(t.deal!.id);
      if (d && keep(d)) cards.push({ deal: d, task: t });
    }
  } else {
    const due = new Map(queue.map((t) => [t.deal!.id, t]));
    cards = deals
      .filter((d) => !d.deleted_at && !d.is_parked && !d.stage?.is_won && !d.stage?.is_lost && keep(d))
      .map((d) => ({ deal: d, task: due.get(d.id) ?? null }));
  }

  const quiet = (c: SessionCard) => lastOwnerContact(c.deal) ?? c.deal.created_at.slice(0, 10);
  const byQuiet = (a: SessionCard, b: SessionCard) => quiet(a).localeCompare(quiet(b));
  const temp = (c: SessionCard) => tempOrder.get(c.deal.lead_temperature_id ?? "") ?? 999;
  const cmp: Record<SessionSort, (a: SessionCard, b: SessionCard) => number> = {
    plan: (a, b) =>
      (rank.get(a.deal.id) ?? Infinity) - (rank.get(b.deal.id) ?? Infinity) || temp(a) - temp(b) || byQuiet(a, b),
    quiet: byQuiet,
    newest: (a, b) => b.deal.created_at.localeCompare(a.deal.created_at),
    value: (a, b) => (b.deal.total_value ?? -Infinity) - (a.deal.total_value ?? -Infinity) || byQuiet(a, b),
  };
  return cards.sort(cmp[args.sort]);
}

export async function fetchDispositions(includeArchived = false): Promise<Disposition[]> {
  let q = supabase.from("dispositions").select("*").order("sort_order").order("label");
  if (!includeArchived) q = q.eq("is_archived", false);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}

export async function startSession(userId: string, filter: Json): Promise<string> {
  const { data, error } = await supabase
    .from("follow_up_sessions")
    .insert({ user_id: userId, filter })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

export async function endSession(id: string) {
  await supabase.from("follow_up_sessions").update({ ended_at: new Date().toISOString() }).eq("id", id);
}

export async function logDisposition(args: {
  dealId: string;
  dispositionId: string;
  taskId?: string | null;
  phoneId?: string | null;
  sessionId?: string | null;
  notes?: string | null;
}): Promise<Json> {
  const { data, error } = await supabase.rpc("log_disposition", {
    p_deal: args.dealId,
    p_disposition: args.dispositionId,
    p_task: args.taskId ?? null,
    p_phone: args.phoneId ?? null,
    p_session: args.sessionId ?? null,
    p_notes: args.notes?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Attach this user's recent in-app calls on the deal to the disposition's
 * activity (migration 0019), so the timeline shows one entry with talk time.
 */
export async function linkCallActivity(dealId: string, activityId: string): Promise<number> {
  const { data, error } = await supabase.rpc("link_call_activity", { p_deal: dealId, p_activity: activityId });
  if (error) throw new Error(error.message);
  return data;
}

/** Steps whose action failed inside the RPC (it never throws for those). */
export function failedSteps(result: Json): string[] {
  const steps = (result as { steps?: { type: string; status: string; result?: { error?: string } }[] })?.steps ?? [];
  return steps.filter((s) => s.status === "failed").map((s) => `${s.type}: ${s.result?.error ?? "failed"}`);
}

/**
 * What a disposition can change, captured just before logging it so going
 * Back in a session can replace that disposition with another one.
 */
export interface DispositionSnapshot {
  deal: Pick<
    Tables<"deals">,
    | "stage_id"
    | "pipeline_id"
    | "is_parked"
    | "parked_until"
    | "parked_reason"
    | "lead_temperature_id"
    | "service_id"
    | "custom_fields"
  >;
  tagIds: string[];
  openTaskIds: string[];
  enrollments: Pick<Tables<"cadence_enrollments">, "id" | "status" | "current_step_no" | "ended_at" | "exit_reason">[];
  phones: { id: string; status: string }[];
}

export async function snapshotDeal(
  dealId: string,
  phones: { id: string; status: string }[]
): Promise<DispositionSnapshot> {
  const [d, tg, t, e] = await Promise.all([
    supabase
      .from("deals")
      .select("stage_id, pipeline_id, is_parked, parked_until, parked_reason, lead_temperature_id, service_id, custom_fields")
      .eq("id", dealId)
      .single(),
    supabase.from("deal_tags").select("tag_id").eq("deal_id", dealId),
    supabase.from("tasks").select("id").eq("deal_id", dealId).eq("completed", false).is("deleted_at", null),
    supabase
      .from("cadence_enrollments")
      .select("id, status, current_step_no, ended_at, exit_reason")
      .eq("deal_id", dealId)
      .in("status", ["active", "paused"]),
  ]);
  const error = d.error ?? tg.error ?? t.error ?? e.error;
  if (error) throw new Error(error.message);
  return {
    deal: d.data!,
    tagIds: tg.data!.map((x) => x.tag_id),
    openTaskIds: t.data!.map((x) => x.id),
    enrollments: e.data!,
    phones: phones.map((p) => ({ id: p.id, status: p.status })),
  };
}

/**
 * Take back a logged disposition: delete its call activity, remove the tasks
 * it created, reopen the tasks it closed, and put the deal, tags, cadence and
 * phone back as they were. Proposals, price edits, notes and hand-added tasks stay.
 * Returns what couldn't be put back (e.g. a queued SMS).
 */
export async function undoDisposition(args: {
  dealId: string;
  result: Json;
  snapshot: DispositionSnapshot;
  userId: string;
}): Promise<string[]> {
  const { dealId, snapshot: snap, userId } = args;
  const out = args.result as {
    activity_id?: string;
    steps?: { type: string; status: string; result?: Record<string, Json> }[];
  };
  const steps = (out.steps ?? []).filter((s) => s.status === "done");
  const problems: string[] = [];
  const check = (label: string, r: { error: { message: string } | null }) => {
    if (r.error) problems.push(`${label}: ${r.error.message}`);
  };
  const now = new Date().toISOString();

  if (out.activity_id) check("call activity", await supabase.from("activities").delete().eq("id", out.activity_id));

  const createdTasks = steps.map((s) => s.result?.task_id).filter((id): id is string => typeof id === "string");
  if (createdTasks.length)
    check("created tasks", await supabase.from("tasks").update({ deleted_at: now, updated_by: userId }).in("id", createdTasks));
  if (snap.openTaskIds.length)
    check(
      "reopen tasks",
      await supabase
        .from("tasks")
        .update({ completed: false, completed_at: null, updated_by: userId })
        .in("id", snap.openTaskIds)
        .eq("completed", true)
    );

  for (const e of snap.enrollments)
    check(
      "cadence",
      await supabase
        .from("cadence_enrollments")
        .update({ status: e.status, current_step_no: e.current_step_no, ended_at: e.ended_at, exit_reason: e.exit_reason })
        .eq("id", e.id)
    );

  if (steps.some((s) => ["move_stage", "park", "set_field"].includes(s.type)))
    check("deal", await supabase.from("deals").update({ ...snap.deal, updated_by: userId }).eq("id", dealId));

  for (const s of steps) {
    const r = s.result ?? {};
    if (s.type === "add_tag" && typeof r.tag_id === "string" && !snap.tagIds.includes(r.tag_id)) {
      check("tag", await supabase.from("deal_tags").delete().eq("deal_id", dealId).eq("tag_id", r.tag_id));
    } else if (s.type === "remove_tag") {
      const { data } = await supabase.from("deal_tags").select("tag_id").eq("deal_id", dealId);
      const have = new Set((data ?? []).map((x) => x.tag_id));
      const missing = snap.tagIds.filter((id) => !have.has(id));
      if (missing.length)
        check(
          "tag",
          await supabase.from("deal_tags").insert(missing.map((tag_id) => ({ deal_id: dealId, tag_id, created_by: userId })))
        );
    } else if (s.type === "mark_phone" && typeof r.phone_id === "string") {
      const prev = snap.phones.find((p) => p.id === r.phone_id);
      if (prev)
        check("phone", await supabase.from("contact_phones").update({ status: prev.status, updated_by: userId }).eq("id", prev.id));
    } else if (s.type === "webhook" || s.type === "enroll_cadence") {
      problems.push(`${s.type} was not undone`);
    }
  }
  return problems;
}
