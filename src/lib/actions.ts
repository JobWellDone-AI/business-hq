// Action lists shared by dispositions and automation rules, executed by
// apply_actions() (migrations 0006, 0013).
import type { Json } from "./database.types";

export interface Action {
  type: string;
  [k: string]: Json | undefined;
}

export const ACTION_TYPES: { type: string; label: string; group: string; ruleOnly?: boolean }[] = [
  { type: "enroll_cadence", label: "Start cadence", group: "Follow-up" },
  { type: "advance_cadence", label: "Next cadence step", group: "Follow-up" },
  { type: "end_cadence", label: "End cadence", group: "Follow-up" },
  { type: "park", label: "Park deal", group: "Follow-up" },
  { type: "move_stage", label: "Move to stage", group: "Pipeline" },
  { type: "add_tag", label: "Add tag", group: "Pipeline" },
  { type: "remove_tag", label: "Remove tag", group: "Pipeline" },
  { type: "set_field", label: "Set field", group: "Pipeline" },
  { type: "create_task", label: "Create task", group: "Tasks & people" },
  { type: "notify", label: "Notify", group: "Tasks & people" },
  { type: "mark_phone", label: "Mark phone used", group: "Tasks & people" },
  { type: "wait", label: "Wait", group: "Timing", ruleOnly: true },
];

export const ACTION_GROUPS = ["Follow-up", "Pipeline", "Tasks & people", "Timing"];

export function describeAction(a: Action): string {
  const label = ACTION_TYPES.find((t) => t.type === a.type)?.label ?? a.type;
  switch (a.type) {
    case "create_task":
      return `${label}: "${a.title ?? "Follow up"}" in ${a.offset_days ?? 0}d${a.assign_to === "round_robin" ? " (round-robin)" : ""}`;
    case "add_tag":
    case "remove_tag":
      return `${label}: ${a.tag ?? "?"}`;
    case "mark_phone":
      return `${label} as ${a.status ?? "?"}`;
    case "park":
      return `${label} ${a.days ?? 90}d`;
    case "set_field":
      return `${label}: ${a.field ?? "?"} = ${JSON.stringify(a.value ?? "")}`;
    case "notify":
      return `${label}: "${a.title ?? "Automation"}"`;
    case "wait": {
      const parts = [];
      if (Number(a.days ?? 0)) parts.push(`${a.days}d`);
      if (Number(a.hours ?? 0)) parts.push(`${a.hours}h`);
      let s = `Wait ${parts.join(" ") || "0d"}`;
      if (a.at_hour != null && a.at_hour !== "") s += `, then ${fmtHour(Number(a.at_hour))}`;
      if (a.weekdays_only) s += " (weekdays)";
      return s;
    }
    default:
      return label;
  }
}

export function fmtHour(h: number): string {
  const ampm = h >= 12 ? "pm" : "am";
  return `${h % 12 || 12}${ampm}`;
}

/** Parse a jsonb actions column defensively. */
export function parseActions(raw: Json): Action[] {
  return Array.isArray(raw)
    ? raw.filter((a): a is Action => !!a && typeof a === "object" && !Array.isArray(a) && typeof (a as Action).type === "string")
    : [];
}
