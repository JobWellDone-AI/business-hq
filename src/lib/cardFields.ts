import type { Json } from "./database.types";

/** Data points a Kanban deal card can show. The company name (else the contact's) is always the card title.
 *  `pipelines.card_fields` stores overrides only (key -> on/off), so a field added
 *  here later shows up with its default on every pipeline. */
export const CARD_FIELDS = [
  { key: "days_in_stage", label: "Days in stage", group: "Contact", default: true },
  { key: "contact_name", label: "Contact person", group: "Contact", default: true },
  { key: "phone", label: "Phone", group: "Contact", default: true },
  { key: "email", label: "Email", group: "Contact", default: true },

  { key: "last_contact", label: "Days since last contact", group: "Contact", default: false },
  { key: "industry", label: "Industry", group: "Company", default: true },
  { key: "location", label: "City / state", group: "Company", default: false },
  { key: "campaign", label: "Campaign / list", group: "Company", default: false },
  { key: "service", label: "Service", group: "Deal", default: true },
  { key: "fees", label: "One-time + monthly", group: "Deal", default: true },
  { key: "total_value", label: "Total value", group: "Deal", default: false },
  { key: "temperature", label: "Lead temperature", group: "Deal", default: false },
  { key: "next_task", label: "Next task", group: "Deal", default: true },
  { key: "badges", label: "Flags (overdue, stale…)", group: "Deal", default: true },
  { key: "tags", label: "Tags", group: "Deal", default: true },
  { key: "stage_select", label: "Move-to-stage dropdown", group: "Deal", default: true },
] as const;

export type CardFieldKey = (typeof CARD_FIELDS)[number]["key"];
export type CardFieldSet = Record<CardFieldKey, boolean>;

/** Resolve a pipeline's stored overrides into a full on/off map. */
export function resolveCardFields(stored: Json | null | undefined): CardFieldSet {
  const o = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  return Object.fromEntries(
    CARD_FIELDS.map((f) => [f.key, typeof o[f.key] === "boolean" ? (o[f.key] as boolean) : f.default])
  ) as CardFieldSet;
}

/** Store only what differs from the defaults ('{}' = all defaults). */
export function cardFieldOverrides(set: CardFieldSet): Record<string, boolean> {
  return Object.fromEntries(CARD_FIELDS.filter((f) => set[f.key] !== f.default).map((f) => [f.key, set[f.key]]));
}
