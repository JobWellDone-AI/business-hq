// Saved-view filters for the Deals page (GHL "smart lists").
// Same shape as saved_views.filters in 0006: groups are OR'd, the conditions
// inside a group are AND'd. An empty group list matches everything.
// Pure functions only, so they can be exercised without React or Supabase.
import type { DealListRow } from "./deals";
import { daysSince, daysSinceTs } from "../components/ui";

export type FilterOp =
  | "eq"
  | "neq"
  | "contains"
  | "gt"
  | "lt"
  | "empty"
  | "not_empty"
  | "has"
  | "not_has"
  | "is_true"
  | "is_false"
  | "before"
  | "after";

export interface FilterCondition {
  field: string;
  op: FilterOp;
  value?: string | number | null;
}

export interface ViewFilters {
  groups: FilterCondition[][];
}

export const EMPTY_FILTERS: ViewFilters = { groups: [] };

type Kind = "text" | "number" | "ref" | "tag" | "flag" | "date";

export interface FieldDef {
  key: string;
  label: string;
  kind: Kind;
  get: (r: DealListRow) => unknown;
}

const OPS: Record<Kind, FilterOp[]> = {
  text: ["eq", "neq", "contains", "empty", "not_empty"],
  number: ["eq", "gt", "lt", "empty", "not_empty"],
  ref: ["eq", "neq", "empty", "not_empty"],
  tag: ["has", "not_has"],
  flag: ["is_true", "is_false"],
  date: ["before", "after", "eq", "empty", "not_empty"],
};

export const OP_LABELS: Record<FilterOp, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  gt: "greater than",
  lt: "less than",
  empty: "is empty",
  not_empty: "is not empty",
  has: "has",
  not_has: "doesn't have",
  is_true: "is yes",
  is_false: "is no",
  before: "is before",
  after: "is after",
};

export const NO_VALUE_OPS: FilterOp[] = ["empty", "not_empty", "is_true", "is_false"];

/** Local calendar date (YYYY-MM-DD) of a timestamp, like daysSinceTs counts. */
const localDate = (ts: string | null | undefined) => (ts ? new Date(ts).toLocaleDateString("en-CA") : null);

/**
 * Newest owner contact we know of: logged in the CRM (last_activity_at, 0017) or the
 * imported/hand-kept last_contact_date. Migrated deals often only have the latter.
 */
export function lastOwnerContact(r: Pick<DealListRow, "last_activity_at" | "last_contact_date">): string | null {
  const logged = localDate(r.last_activity_at);
  const imported = r.last_contact_date;
  if (logged && imported) return logged > imported ? logged : imported;
  return logged ?? imported;
}

/** Last owner contact, or the date added for a lead nobody has talked to yet. */
const quietSince = (r: DealListRow) => lastOwnerContact(r) ?? localDate(r.created_at);

/** Built-in deal fields. Custom fields are added at runtime via customFieldDefs(). */
export const DEAL_FIELDS: FieldDef[] = [
  { key: "company", label: "Company", kind: "text", get: (r) => r.company?.name },
  { key: "contact", label: "Contact name", kind: "text", get: (r) => r.primary_contact?.full_name },
  { key: "city", label: "City", kind: "text", get: (r) => r.company?.city },
  { key: "state", label: "State", kind: "text", get: (r) => r.company?.state },
  { key: "industry", label: "Industry", kind: "text", get: (r) => r.company?.industry?.label },
  { key: "campaign", label: "Campaign / list", kind: "text", get: (r) => r.campaign },
  { key: "phone", label: "Contact phone", kind: "text", get: (r) => r.primary_contact?.primary_phone },
  { key: "stage", label: "Stage", kind: "ref", get: (r) => r.stage_id },
  { key: "service", label: "Service", kind: "ref", get: (r) => r.service_id },
  { key: "temperature", label: "Temperature", kind: "ref", get: (r) => r.lead_temperature_id },
  { key: "tag", label: "Tag", kind: "tag", get: (r) => r.deal_tags.map((t) => t.tag?.id).filter(Boolean) },
  { key: "one_time_amount", label: "One-time amount", kind: "number", get: (r) => r.one_time_amount },
  { key: "monthly_amount", label: "Monthly amount", kind: "number", get: (r) => r.monthly_amount },
  { key: "total_value", label: "Total value", kind: "number", get: (r) => r.total_value },
  { key: "budget", label: "Budget", kind: "number", get: (r) => r.budget },
  { key: "days_since_contact", label: "Days since contact", kind: "number", get: (r) => daysSince(r.last_contact_date) },
  { key: "days_since_activity", label: "Days since last activity", kind: "number", get: (r) => daysSinceTs(r.last_activity_at) },
  { key: "days_since_owner_contact", label: "Days since owner contact (or since added)", kind: "number", get: (r) => daysSince(quietSince(r)) },
  { key: "owner_contact_date", label: "Last owner contact (or date added)", kind: "date", get: quietSince },
  { key: "created_date", label: "Date added", kind: "date", get: (r) => localDate(r.created_at) },
  { key: "lead_age", label: "Lead age (days)", kind: "number", get: (r) => daysSinceTs(r.created_at) },
  { key: "has_proposal", label: "Has received a proposal", kind: "flag", get: (r) => (r.proposals?.length ?? 0) > 0 },
  { key: "days_in_stage", label: "Days in stage", kind: "number", get: (r) => r.badges?.days_in_stage },
  { key: "needs_next_step", label: "Needs a next step", kind: "flag", get: (r) => r.badges?.needs_next_step },
  { key: "is_stale", label: "Stale (14+ days, no touch)", kind: "flag", get: (r) => r.badges?.is_stale },
  { key: "has_overdue_task", label: "Has overdue task", kind: "flag", get: (r) => r.badges?.has_overdue_task },
  { key: "is_parked", label: "Parked", kind: "flag", get: (r) => r.is_parked },
];

export function customFieldDefs(
  defs: { key: string; label: string; field_type: string }[]
): FieldDef[] {
  return defs.map((d) => ({
    key: `custom:${d.key}`,
    label: d.label,
    kind: d.field_type === "number" ? "number" : d.field_type === "bool" ? "flag" : "text",
    get: (r: DealListRow) => (r.custom_fields as Record<string, unknown> | null)?.[d.key],
  }));
}

export function opsFor(field: FieldDef | undefined): FilterOp[] {
  return field ? OPS[field.kind] : [];
}

const isEmpty = (v: unknown) =>
  v == null || v === "" || (Array.isArray(v) && v.length === 0);

export function matchesCondition(row: DealListRow, c: FilterCondition, fields: FieldDef[]): boolean {
  const f = fields.find((x) => x.key === c.field);
  if (!f) return true; // unknown field (e.g. a deleted custom field) never hides rows
  const v = f.get(row);
  const want = c.value;

  switch (c.op) {
    case "empty":
      return isEmpty(v);
    case "not_empty":
      return !isEmpty(v);
    case "is_true":
      return v === true;
    case "is_false":
      return v !== true;
    case "has":
      return Array.isArray(v) && v.includes(want);
    case "not_has":
      return !(Array.isArray(v) && v.includes(want));
    case "gt":
    case "lt": {
      if (v == null || v === "" || want == null || want === "") return false;
      const a = Number(v);
      const b = Number(want);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return c.op === "gt" ? a > b : a < b;
    }
    case "before":
    case "after": {
      if (v == null || v === "" || want == null || want === "") return false;
      return c.op === "before" ? String(v) < String(want) : String(v) > String(want);
    }
    case "contains":
      return String(v ?? "").toLowerCase().includes(String(want ?? "").toLowerCase());
    case "eq":
    case "neq": {
      const same =
        f.kind === "number"
          ? v != null && v !== "" && Number(v) === Number(want)
          : String(v ?? "").toLowerCase() === String(want ?? "").toLowerCase();
      return c.op === "eq" ? same : !same;
    }
  }
}

export function matchesFilters(row: DealListRow, filters: ViewFilters, fields: FieldDef[]): boolean {
  const groups = filters.groups.filter((g) => g.length > 0);
  if (groups.length === 0) return true;
  return groups.some((g) => g.every((c) => matchesCondition(row, c, fields)));
}

/** Number of conditions, for the "Filters (n)" button label. */
export function countConditions(filters: ViewFilters): number {
  return filters.groups.reduce((n, g) => n + g.length, 0);
}

/** Parses saved_views.filters defensively — rows may predate a shape change. */
export function parseFilters(raw: unknown): ViewFilters {
  if (raw && typeof raw === "object" && Array.isArray((raw as ViewFilters).groups)) {
    return {
      groups: (raw as ViewFilters).groups
        .filter(Array.isArray)
        .map((g) => g.filter((c) => c && typeof c.field === "string" && typeof c.op === "string")),
    };
  }
  return EMPTY_FILTERS;
}
