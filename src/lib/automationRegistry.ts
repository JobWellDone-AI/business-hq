// One description of every automation trigger, condition field and template.
// The builder, the rule list and the run log all render from here, so a new
// trigger is: a row in automation_trigger_types + its event source in SQL +
// an entry below. Conditions are evaluated by deal_matches() (migration 0013).
import type { Json, Tables } from "./database.types";
import { describeAction, parseActions, type Action } from "./actions";
import type { AutomationOptions } from "../hooks/useAutomationOptions";
import { SEED } from "./seedNames";
import { formatMoney } from "./money";

export type Rule = Tables<"automation_rules">;
export type Cfg = Record<string, Json>;

// ---------- triggers ----------

export const TRIGGER_CATEGORIES = ["Leads", "Pipeline", "Proposals", "Follow-up", "Dates", "Manual"] as const;

export interface TriggerDef {
  key: string;
  label: string;
  /** must be one of TRIGGER_CATEGORIES: rename both together */
  category: (typeof TRIGGER_CATEGORIES)[number];
  hint: string;
}

export const TRIGGERS: TriggerDef[] = [
  { key: "inbound_lead", label: "New inbound lead", category: "Leads", hint: "A lead arrives from a website form or webhook, after its tags are attached and it has been routed." },
  { key: "tag_added", label: "Tag added", category: "Leads", hint: "A tag is attached to a deal, by hand, by a rule, or from an inbound form." },
  { key: "tag_removed", label: "Tag removed", category: "Leads", hint: "A tag is taken off a deal." },
  { key: "deal_created", label: "Deal created", category: "Pipeline", hint: "Any new deal, from any source." },
  { key: "stage_changed", label: "Stage changed", category: "Pipeline", hint: "A deal moves to a stage, from a stage, or into a pipeline." },
  { key: "time_in_stage", label: "Time in stage", category: "Pipeline", hint: "A deal has sat in a stage for exactly N days (checked daily)." },
  { key: "deal_stale", label: "Deal stale", category: "Pipeline", hint: "No touch for N days (checked daily)." },
  { key: "proposal_sent", label: "Proposal sent", category: "Proposals", hint: "A proposal is added to a deal with status Sent." },
  { key: "proposal_status_changed", label: "Proposal status changed", category: "Proposals", hint: "A proposal becomes declined, countered or accepted." },
  { key: "proposal_no_reply", label: "No reply to proposal", category: "Proposals", hint: "The latest proposal is still Sent N days later (checked daily)." },
  { key: "disposition_logged", label: "Call outcome logged", category: "Follow-up", hint: "A disposition button is pressed in the follow-up session." },
  { key: "cadence_finished", label: "Cadence finished", category: "Follow-up", hint: "A deal reaches the end of a cadence." },
  { key: "task_completed", label: "Task completed", category: "Follow-up", hint: "A deal task is checked off." },
  { key: "task_overdue", label: "Task overdue", category: "Follow-up", hint: "A deal task is exactly N days past due (checked daily)." },
  { key: "date_reached", label: "Date reached", category: "Dates", hint: "A date on the deal arrives, e.g. 3 days before expected close (checked daily)." },
  { key: "manual", label: "Run by hand", category: "Manual", hint: "Runs only when you start it from the rule list on chosen deals." },
];

export const TIME_BASED = new Set(["time_in_stage", "deal_stale", "proposal_no_reply", "task_overdue", "date_reached"]);

export const DATE_FIELDS = [
  { key: "expected_close_date", label: "Expected close date" },
  { key: "signed_contract_date", label: "Contract signed date" },
  { key: "actual_close_date", label: "Actual close date" },
  { key: "parked_until", label: "Parked until" },
];

export const PROPOSAL_STATUSES = ["declined", "countered", "accepted"];

// ---------- tag matching ----------

export const TAG_MODES = [
  { key: "exact", label: "is exactly" },
  { key: "contains", label: "contains" },
  { key: "starts_with", label: "starts with" },
  { key: "any", label: "is any of" },
];

/** Same rules as tag_config_matches() in SQL; used for the live preview. */
export function tagMatches(label: string, cfg: Cfg): boolean {
  const l = label.toLowerCase().trim();
  const t = String(cfg.tag ?? "").toLowerCase().trim();
  switch (cfg.match) {
    case "any":
      return (Array.isArray(cfg.tags) ? cfg.tags : []).some((x) => String(x).toLowerCase().trim() === l);
    case "contains":
      return t !== "" && l.includes(t);
    case "starts_with":
      return t !== "" && l.startsWith(t);
    case "exact":
      return l === t;
    default:
      if (!("tag" in cfg)) return true;
      // legacy ILIKE pattern
      return new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "i").test(l);
  }
}

export function describeTagCfg(cfg: Cfg): string {
  if (cfg.match === "any") return `any of ${(Array.isArray(cfg.tags) ? cfg.tags : []).map((x) => `“${x}”`).join(", ") || "(none)"}`;
  if (cfg.match) return `${TAG_MODES.find((m) => m.key === cfg.match)?.label ?? cfg.match} “${cfg.tag ?? ""}”`;
  if (cfg.tag) {
    const t = String(cfg.tag);
    // read legacy patterns as words: %x% = contains, x% = starts with
    if (/^%[^%]+%$/.test(t)) return `contains “${t.slice(1, -1)}”`;
    if (/^[^%]+%$/.test(t)) return `starts with “${t.slice(0, -1)}”`;
    return `matches “${t}”`;
  }
  return "(any tag)";
}

/** Convert a legacy "%x%" pattern into a match mode for editing. */
export function normalizeTagCfg(cfg: Cfg): Cfg {
  if (cfg.match || !cfg.tag) return cfg;
  const t = String(cfg.tag);
  if (/^%[^%_]+%$/.test(t)) return { ...cfg, match: "contains", tag: t.slice(1, -1) };
  if (/^[^%_]+%$/.test(t)) return { ...cfg, match: "starts_with", tag: t.slice(0, -1) };
  if (!/[%_]/.test(t)) return { ...cfg, match: "exact" };
  return cfg;
}

// ---------- conditions ----------

export interface Condition {
  field: string;
  op: string;
  value: Json;
}
export interface AnyGroup {
  any: Condition[];
}
export type CondItem = Condition | AnyGroup;
export const isGroup = (c: CondItem): c is AnyGroup => "any" in c;

export type FieldKind = "tag" | "stage" | "pipeline" | "state" | "lookup" | "number" | "fact" | "custom";

export interface FieldDef {
  key: string;
  label: string;
  group: string;
  kind: FieldKind;
  ops: string[];
  unit?: string;
}

const NUM_OPS = ["gt", "gte", "lt", "lte", "eq", "between", "empty", "not_empty"];
const FACT_OPS = ["is_true", "is_false"];

export const BASE_FIELDS: FieldDef[] = [
  { key: "tag", label: "Tag", group: "Lead", kind: "tag", ops: ["has", "not_has", "contains", "starts_with", "any_of", "none_of"] },
  { key: "lead_source", label: "Lead source", group: "Lead", kind: "lookup", ops: ["eq", "neq", "empty", "not_empty"] },
  { key: "lead_temperature", label: "Lead temperature", group: "Lead", kind: "lookup", ops: ["eq", "neq", "empty", "not_empty"] },
  { key: "pipeline", label: "Pipeline", group: "Pipeline", kind: "pipeline", ops: ["eq", "neq"] },
  { key: "stage", label: "Stage", group: "Pipeline", kind: "stage", ops: ["eq", "neq"] },
  { key: "days_in_stage", label: "Days in stage", group: "Pipeline", kind: "number", ops: NUM_OPS, unit: "days" },
  { key: "days_since_contact", label: "Days since contact", group: "Pipeline", kind: "number", ops: NUM_OPS, unit: "days" },
  { key: "state", label: "State", group: "Company", kind: "state", ops: ["eq", "neq", "in", "empty", "not_empty"] },
  { key: "industry", label: "Industry", group: "Company", kind: "lookup", ops: ["eq", "neq", "empty", "not_empty"] },
  { key: "service", label: "Service", group: "Deal", kind: "lookup", ops: ["eq", "neq", "empty", "not_empty"] },
  { key: "one_time_amount", label: "One-time amount", group: "Money", kind: "number", ops: NUM_OPS, unit: "$" },
  { key: "monthly_amount", label: "Monthly amount", group: "Money", kind: "number", ops: NUM_OPS, unit: "$" },
  { key: "total_value", label: "Total value", group: "Money", kind: "number", ops: NUM_OPS, unit: "$" },
  { key: "budget", label: "Budget", group: "Money", kind: "number", ops: NUM_OPS, unit: "$" },
  { key: "in_cadence", label: "In a cadence", group: "Yes / no", kind: "fact", ops: FACT_OPS },
  { key: "has_open_task", label: "Has an open task", group: "Yes / no", kind: "fact", ops: FACT_OPS },
  { key: "is_parked", label: "Is parked", group: "Yes / no", kind: "fact", ops: FACT_OPS },
  { key: "has_proposal", label: "Has a proposal", group: "Yes / no", kind: "fact", ops: FACT_OPS },
  { key: "has_good_phone", label: "Has a working phone", group: "Yes / no", kind: "fact", ops: FACT_OPS },
  { key: "any_phone_dnc", label: "Has a DNC phone", group: "Yes / no", kind: "fact", ops: FACT_OPS },
];

export function fieldsFor(opts: Pick<AutomationOptions, "customFields">): FieldDef[] {
  return [
    ...BASE_FIELDS,
    ...opts.customFields.map<FieldDef>((f) => ({
      key: `custom:${f.key}`,
      label: f.label,
      group: "Custom fields",
      kind: "custom",
      ops: ["number", "date"].includes(f.field_type)
        ? ["eq", "gt", "lt", "empty", "not_empty"]
        : f.field_type === "bool"
          ? ["eq"]
          : ["eq", "neq", "contains", "empty", "not_empty"],
      unit: f.field_type,
    })),
  ];
}

export const OP_LABEL: Record<string, string> = {
  has: "has", not_has: "doesn't have", contains: "has a tag containing", starts_with: "has a tag starting with",
  any_of: "has any of", none_of: "has none of", matches: "matches pattern",
  eq: "is", neq: "is not", in: "is one of", empty: "is empty", not_empty: "is filled in",
  gt: "more than", gte: "at least", lt: "less than", lte: "at most", between: "between",
  is_true: "yes", is_false: "no",
};

/** Ops that take no value. */
export const NO_VALUE = new Set(["empty", "not_empty", "is_true", "is_false"]);

export function defaultValue(field: FieldDef | undefined, op: string): Json {
  if (!field || NO_VALUE.has(op)) return null;
  if (op === "between") return [0, 0];
  if (op === "in" || op === "any_of" || op === "none_of") return [];
  if (field.kind === "number") return 0;
  return "";
}

// ---------- sentences ----------

export interface Names {
  stage: (id: unknown) => string;
  pipeline: (id: unknown) => string;
  cadence: (id: unknown) => string;
  disposition: (id: unknown) => string;
  lookup: (id: unknown) => string;
}

export function namesFrom(o: AutomationOptions): Names {
  const find = (list: { id: string; label: string }[], fallback: string) => (id: unknown) =>
    list.find((x) => x.id === id)?.label ?? (id ? fallback : "any");
  return {
    stage: find(o.stages, "(missing stage)"),
    pipeline: find(o.pipelines, "(missing pipeline)"),
    cadence: (id) => (id ? o.cadences.find((x) => x.id === id)?.label ?? "(missing cadence)" : `default cadence`),
    disposition: find(o.dispositions, "(missing outcome)"),
    lookup: (id) => [...o.leadSources, ...o.temperatures, ...o.industries, ...o.services].find((x) => x.id === id)?.label ?? String(id ?? ""),
  };
}

const money = (n: unknown) => formatMoney(Number(n ?? 0));

export function describeTrigger(type: string, cfg: Cfg, n: Names): string {
  const t = TRIGGERS.find((x) => x.key === type)?.label ?? type;
  switch (type) {
    case "tag_added":
    case "tag_removed": {
      const verb = type === "tag_added" ? "added" : "removed";
      const d = describeTagCfg(cfg);
      return d === "(any tag)" ? `any tag is ${verb}` : `a tag that ${d.replace(/^any of/, "is any of")} is ${verb}`;
    }
    case "inbound_lead":
      return cfg.source ? `a new lead arrives from ${cfg.source}` : "a new lead arrives";
    case "deal_created":
      return cfg.pipeline_id ? `a deal is created in ${n.pipeline(cfg.pipeline_id)}` : "a deal is created";
    case "stage_changed":
      if (cfg.to_pipeline_id) return `a deal enters ${n.pipeline(cfg.to_pipeline_id)}`;
      return `a deal moves${cfg.from_stage_id ? ` from ${n.stage(cfg.from_stage_id)}` : ""} to ${cfg.to_stage_id ? n.stage(cfg.to_stage_id) : "any stage"}`;
    case "time_in_stage":
      return `a deal has been in ${cfg.stage_id ? n.stage(cfg.stage_id) : "its stage"} for ${cfg.days ?? 7} days`;
    case "deal_stale":
      return `a deal has had no touch for ${cfg.days ?? 14}+ days`;
    case "proposal_sent":
      return `a proposal is sent${cfg.min_amount != null ? ` of at least ${money(cfg.min_amount)}` : ""}${cfg.max_amount != null ? ` up to ${money(cfg.max_amount)}` : ""}`;
    case "proposal_status_changed":
      return cfg.to_status ? `a proposal is ${cfg.to_status}` : "a proposal's status changes";
    case "proposal_no_reply":
      return `a proposal has had no reply for ${cfg.days ?? 7} days`;
    case "disposition_logged":
      return cfg.disposition_id ? `a call is logged as “${n.disposition(cfg.disposition_id)}”` : "any call outcome is logged";
    case "cadence_finished":
      return `${cfg.cadence_id ? n.cadence(cfg.cadence_id) : "any cadence"} finishes${cfg.no_contact ? " with no contact made" : ""}`;
    case "task_completed":
      return cfg.title_contains ? `a task containing “${cfg.title_contains}” is completed` : "a task is completed";
    case "task_overdue":
      return `a task is ${cfg.days ?? 7} days overdue`;
    case "date_reached": {
      const f = DATE_FIELDS.find((d) => d.key === cfg.field)?.label ?? String(cfg.field ?? "expected close date").replace("custom:", "");
      const off = Number(cfg.offset_days ?? 0);
      return off === 0 ? `${f} arrives` : `${Math.abs(off)} days ${off < 0 ? "before" : "after"} ${f}`;
    }
    case "manual":
      return "you run it by hand";
    default:
      return t;
  }
}

export function describeCondition(c: CondItem, fields: FieldDef[], n: Names): string {
  if (isGroup(c)) return `(${c.any.map((x) => describeCondition(x, fields, n)).join(" or ")})`;
  const f = fields.find((x) => x.key === c.field);
  const label = f?.label ?? c.field;
  if (f?.kind === "fact") return `${c.op === "is_false" ? "not " : ""}${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  const op = OP_LABEL[c.op] ?? c.op;
  if (NO_VALUE.has(c.op)) return `${label} ${op}`;
  let v: string;
  const raw = c.value;
  if (Array.isArray(raw)) v = c.op === "between" ? `${fmtVal(raw[0], f)}–${fmtVal(raw[1], f)}` : raw.map((x) => String(x)).join(", ");
  else if (f?.kind === "stage") v = n.stage(raw);
  else if (f?.kind === "pipeline") v = n.pipeline(raw);
  else if (f?.kind === "lookup") v = n.lookup(raw);
  else v = fmtVal(raw, f);
  if (f?.kind === "tag") return `${c.op === "has" || c.op === "not_has" ? `${op} tag` : op} “${v}”`;
  return `${label} ${op} ${v}`;
}

function fmtVal(v: Json, f: FieldDef | undefined): string {
  if (f?.unit === "$") return money(v);
  if (f?.unit === "ac") return `${v} ac`;
  if (f?.unit === "days") return `${v} days`;
  return String(v ?? "");
}

export function parseConditions(raw: Json): CondItem[] {
  return Array.isArray(raw) ? (raw as unknown as CondItem[]) : [];
}

export function describeRule(r: Pick<Rule, "trigger_type" | "trigger_config" | "conditions" | "actions">, fields: FieldDef[], n: Names) {
  const conds = parseConditions(r.conditions);
  return {
    when: describeTrigger(r.trigger_type, (r.trigger_config ?? {}) as Cfg, n),
    onlyIf: conds.map((c) => describeCondition(c, fields, n)),
    then: parseActions(r.actions).map((a) => describeActionNamed(a, n)),
  };
}

export function describeActionNamed(a: Action, n: Names): string {
  if (a.type === "enroll_cadence") return `start ${n.cadence(a.cadence_id)}`;
  if (a.type === "move_stage") return `move to ${a.stage_id ? n.stage(a.stage_id) : `${a.pipeline} › ${a.stage}`}`;
  const s = describeAction(a);
  return s.charAt(0).toLowerCase() + s.slice(1);
}

// ---------- templates ----------

export interface Template {
  name: string;
  blurb: string;
  build: (o: AutomationOptions) => Partial<Rule>;
}

const stageId = (o: AutomationOptions, pipeline: string, stage: string) =>
  o.stages.find((s) => s.label.toLowerCase() === `${pipeline} › ${stage}`.toLowerCase())?.id ?? "";
const cadenceId = (o: AutomationOptions, name: string) => o.cadences.find((c) => c.label === name)?.id;
const dispositionId = (o: AutomationOptions, label: string) => o.dispositions.find((d) => d.label === label)?.id ?? "";

const rule = (name: string, trigger_type: string, trigger_config: Cfg, actions: Action[], conditions: CondItem[] = []): Partial<Rule> => ({
  name, trigger_type, trigger_config, actions: actions as unknown as Json, conditions: conditions as unknown as Json,
  is_active: false, allow_reentry: false,
});

export const TEMPLATES: Template[] = [
  {
    name: "Proposal sent → follow up in 3 days",
    blurb: "Every proposal gets a follow-up call task.",
    build: () => rule("Proposal sent → follow up in 3 days", "proposal_sent", {},
      [{ type: "create_task", title: "Follow up on proposal", offset_days: 3 }]),
  },
  {
    name: "No reply to proposal in 7 days → nudge",
    blurb: "Catches proposals that went quiet.",
    build: () => rule("No reply to proposal in 7 days → nudge", "proposal_no_reply", { days: 7 },
      [{ type: "create_task", title: "Nudge contact on proposal", offset_days: 0 }]),
  },
  {
    name: "Proposal countered → negotiate today",
    blurb: `Moves the deal to ${SEED.salesPipeline} › ${SEED.stages.negotiating} and makes a task for today.`,
    build: (o) => rule("Proposal countered → negotiate today", "proposal_status_changed", { to_status: "countered" }, [
      { type: "move_stage", stage_id: stageId(o, SEED.salesPipeline, SEED.stages.negotiating) },
      { type: "create_task", title: "Review their counter and reply", offset_days: 0 },
    ]),
  },
  {
    name: "Won → start the work",
    blurb: "The follow-up cadence ends automatically; this adds the first task for the new customer.",
    build: (o) => rule("Won → start the work", "stage_changed", { to_stage_id: stageId(o, SEED.salesPipeline, SEED.stages.won) },
      [{ type: "create_task", title: "Send invoice + schedule the start", offset_days: 1 }]),
  },
  {
    name: "Cadence finished with no contact → Drip",
    blurb: `A full cadence with no answer goes to ${SEED.salesPipeline} › ${SEED.stages.nurture} on the slow nurture cadence.`,
    build: (o) => rule("Standard follow-up finished cold → Drip", "cadence_finished",
      { cadence_id: cadenceId(o, SEED.cadences.standard) ?? "", no_contact: true }, [
        { type: "move_stage", stage_id: stageId(o, SEED.salesPipeline, SEED.stages.nurture) },
        { type: "enroll_cadence", cadence_id: cadenceId(o, SEED.cadences.drip) },
      ]),
  },
  {
    name: "Not ready → Drip nurture",
    blurb: `When a call is logged as ${SEED.dispositions.notReady}, keep in touch every ~2 months.`,
    build: (o) => rule("Talked – Not Ready → Drip nurture", "disposition_logged",
      { disposition_id: dispositionId(o, SEED.dispositions.notReady) }, [
        { type: "move_stage", stage_id: stageId(o, SEED.salesPipeline, SEED.stages.nurture) },
        { type: "enroll_cadence", cadence_id: cadenceId(o, SEED.cadences.drip) },
      ]),
  },
  {
    name: "No touch in 14 days → task",
    blurb: "Stale active deals get a re-engage task.",
    build: () => rule("No touch in 14 days → re-engage", "deal_stale", { days: 14 },
      [{ type: "create_task", title: "Re-engage contact", offset_days: 0 }], [{ field: "has_open_task", op: "is_false", value: null }]),
  },
  {
    name: "Qualified lead → notify me",
    blurb: `A notification whenever a deal reaches ${SEED.salesPipeline} › ${SEED.stages.qualified}.`,
    build: (o) => rule("Qualified lead → notify", "stage_changed", { to_stage_id: stageId(o, SEED.salesPipeline, SEED.stages.qualified) },
      [{ type: "notify", title: "New qualified lead" }]),
  },
];

export function blankRule(): Partial<Rule> {
  return rule("", "tag_added", { match: "exact", tag: "" }, []);
}
