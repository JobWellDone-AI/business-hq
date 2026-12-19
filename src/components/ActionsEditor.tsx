import { useId } from "react";
import { ACTION_GROUPS, ACTION_TYPES, fmtHour, type Action } from "../lib/actions";
import { useAutomationOptions, type AutomationOptions } from "../hooks/useAutomationOptions";
import { inputCls } from "./ui";

// inputCls is full-width; inline controls strip that (see compactCls in Deals.tsx)
const small = inputCls.replace("w-full", "").replace("mt-1", "mt-0");

const DEFAULTS: Record<string, Action> = {
  create_task: { type: "create_task", title: "Follow up", offset_days: 1 },
  enroll_cadence: { type: "enroll_cadence" },
  advance_cadence: { type: "advance_cadence" },
  end_cadence: { type: "end_cadence", reason: "" },
  park: { type: "park", days: 90, reason: "" },
  move_stage: { type: "move_stage", stage_id: "" },
  add_tag: { type: "add_tag", tag: "" },
  remove_tag: { type: "remove_tag", tag: "" },
  set_field: { type: "set_field", field: "lead_temperature", value: "" },
  notify: { type: "notify", title: "" },
  mark_phone: { type: "mark_phone", status: "wrong" },
  wait: { type: "wait", days: 1 },
};

/**
 * Editor for the action list shared by dispositions and automation rules
 * (executed by apply_actions(), migrations 0006 + 0013). Each action is a
 * small JSON object; this renders the right inputs per type. `forRule`
 * enables rule-only steps (wait).
 */
export default function ActionsEditor({
  value,
  onChange,
  forRule = false,
  options,
}: {
  value: Action[];
  onChange: (v: Action[]) => void;
  forRule?: boolean;
  /** Pass the page's options to avoid a second load. */
  options?: AutomationOptions;
}) {
  const own = useAutomationOptions();
  const o = options ?? own;
  const tagList = useId();
  const set = (i: number, patch: Partial<Action>) =>
    onChange(value.map((a, j) => (j === i ? ({ ...a, ...patch } as Action) : a)));
  const types = ACTION_TYPES.filter((t) => forRule || !t.ruleOnly);

  return (
    <div className="space-y-2">
      <datalist id={tagList}>
        {o.tags.map((t) => <option key={t.label} value={t.label} />)}
      </datalist>
      {value.length === 0 && <p className="text-xs text-slate-400">No steps yet.</p>}
      {value.map((a, i) => (
        <div
          key={i}
          className={`flex flex-wrap items-center gap-1.5 rounded-md p-2 ${a.type === "wait" ? "border border-dashed border-amber-300 bg-amber-50" : "bg-slate-50"}`}
        >
          <span className="w-5 text-xs font-semibold text-slate-400">{i + 1}.</span>
          <select
            value={a.type}
            onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...DEFAULTS[e.target.value] } : x)))}
            className={`${small} w-44`}
            aria-label="Action type"
          >
            {ACTION_GROUPS.map((g) => {
              const opts = types.filter((t) => t.group === g);
              return opts.length ? (
                <optgroup key={g} label={g}>
                  {opts.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                </optgroup>
              ) : null;
            })}
          </select>

          {a.type === "create_task" && (
            <>
              <input
                value={String(a.title ?? "")}
                onChange={(e) => set(i, { title: e.target.value })}
                placeholder="Task title"
                className={`${small} w-48`}
              />
              <span className="text-xs text-slate-500">due in</span>
              <input
                type="number"
                min={0}
                value={Number(a.offset_days ?? 0)}
                onChange={(e) => set(i, { offset_days: Number(e.target.value) })}
                className={`${small} w-16`}
                aria-label="Offset days"
              />
              <span className="text-xs text-slate-500">days from</span>
              <select
                value={String(a.anchor ?? "now")}
                onChange={(e) => set(i, { anchor: e.target.value })}
                className={`${small} w-32`}
                aria-label="Anchor"
              >
                <option value="now">now</option>
                <option value="lead_created">lead created</option>
                <option value="enrolled_at">cadence start</option>
              </select>
              <select
                value={String(a.task_type ?? "")}
                onChange={(e) => set(i, { task_type: e.target.value || undefined })}
                className={`${small} w-32`}
                aria-label="Task type"
              >
                <option value="">(no type)</option>
                {o.taskTypes.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <span className="text-xs text-slate-500">for</span>
              <select
                value={String(a.assign_to ?? "")}
                onChange={(e) => set(i, { assign_to: e.target.value || undefined })}
                className={`${small} w-40`}
                aria-label="Assign to"
              >
                <option value="">whoever triggered it</option>
                <option value="round_robin">next team member (round-robin)</option>
                {o.users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
              </select>
            </>
          )}

          {a.type === "enroll_cadence" && (
            <select
              value={String(a.cadence_id ?? "")}
              onChange={(e) => set(i, { cadence_id: e.target.value || undefined })}
              className={`${small} w-56`}
              aria-label="Cadence"
            >
              <option value="">Default cadence</option>
              {o.cadences.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}

          {a.type === "end_cadence" && (
            <input
              value={String(a.reason ?? "")}
              onChange={(e) => set(i, { reason: e.target.value })}
              placeholder="Reason (optional)"
              className={`${small} w-48`}
            />
          )}

          {a.type === "move_stage" && (
            <select
              // seeded actions may name the stage ({pipeline, stage}) instead of an id
              value={String(a.stage_id || o.stages.find((s) => s.label.toLowerCase() === `${a.pipeline} › ${a.stage}`.toLowerCase())?.id || "")}
              onChange={(e) => set(i, { stage_id: e.target.value, pipeline: undefined, stage: undefined })}
              className={`${small} w-72`}
              aria-label="Stage"
            >
              <option value="">Choose stage…</option>
              {o.pipelines.map((p) => (
                <optgroup key={p.id} label={p.label}>
                  {o.stages.filter((s) => s.pipelineId === p.id).map((s) => (
                    <option key={s.id} value={s.id}>{s.stage}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}

          {(a.type === "add_tag" || a.type === "remove_tag") && (
            <input
              value={String(a.tag ?? "")}
              onChange={(e) => set(i, { tag: e.target.value })}
              placeholder="Tag name"
              list={tagList}
              className={`${small} w-48`}
            />
          )}

          {a.type === "mark_phone" && (
            <select
              value={String(a.status ?? "wrong")}
              onChange={(e) => set(i, { status: e.target.value })}
              className={`${small} w-36`}
              aria-label="Phone status"
            >
              {["good", "wrong", "dnc", "disconnected"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          )}

          {a.type === "park" && (
            <>
              <input
                type="number"
                min={1}
                value={Number(a.days ?? 90)}
                onChange={(e) => set(i, { days: Number(e.target.value) })}
                className={`${small} w-20`}
                aria-label="Days"
              />
              <span className="text-xs text-slate-500">days ·</span>
              <input
                value={String(a.reason ?? "")}
                onChange={(e) => set(i, { reason: e.target.value })}
                placeholder="Reason"
                className={`${small} w-40`}
              />
            </>
          )}

          {a.type === "set_field" && (
            <>
              <select
                value={String(a.field ?? "lead_temperature")}
                onChange={(e) => set(i, { field: e.target.value, value: "" })}
                className={`${small} w-44`}
                aria-label="Field"
              >
                <option value="lead_temperature">Lead temperature</option>
                <option value="service">Service</option>
                {o.customFields.map((f) => <option key={f.key} value={`custom:${f.key}`}>{f.label}</option>)}
              </select>
              <span className="text-xs text-slate-500">=</span>
              {a.field === "lead_temperature" || a.field === "service" ? (
                <select
                  value={String(a.value ?? "")}
                  onChange={(e) => set(i, { value: e.target.value })}
                  className={`${small} w-32`}
                  aria-label="Value"
                >
                  <option value="">Choose…</option>
                  {(a.field === "service" ? o.services : o.temperatures).map((t) => <option key={t.id} value={t.label}>{t.label}</option>)}
                </select>
              ) : (
                <input
                  value={String(a.value ?? "")}
                  onChange={(e) => set(i, { value: e.target.value })}
                  placeholder="Value"
                  className={`${small} w-32`}
                />
              )}
            </>
          )}

          {a.type === "notify" && (
            <>
              <input
                value={String(a.title ?? "")}
                onChange={(e) => set(i, { title: e.target.value })}
                placeholder="Message, e.g. New hot lead"
                className={`${small} w-56`}
              />
              <span className="text-xs text-slate-500">to</span>
              <select
                value={String(a.user_id ?? "")}
                onChange={(e) => set(i, { user_id: e.target.value || undefined })}
                className={`${small} w-36`}
                aria-label="Notify who"
              >
                <option value="">everyone</option>
                {o.users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
              </select>
            </>
          )}

          {a.type === "wait" && (
            <>
              <input
                type="number"
                min={0}
                value={Number(a.days ?? 0)}
                onChange={(e) => set(i, { days: Number(e.target.value) })}
                className={`${small} w-16`}
                aria-label="Days"
              />
              <span className="text-xs text-slate-500">days</span>
              <input
                type="number"
                min={0}
                max={23}
                value={Number(a.hours ?? 0)}
                onChange={(e) => set(i, { hours: Number(e.target.value) || undefined })}
                className={`${small} w-16`}
                aria-label="Hours"
              />
              <span className="text-xs text-slate-500">hours, then at</span>
              <select
                value={a.at_hour == null ? "" : String(a.at_hour)}
                onChange={(e) => set(i, { at_hour: e.target.value === "" ? undefined : Number(e.target.value) })}
                className={`${small} w-28`}
                aria-label="Time of day"
              >
                <option value="">any time</option>
                {Array.from({ length: 13 }, (_, k) => k + 7).map((h) => <option key={h} value={h}>{fmtHour(h)} ET</option>)}
              </select>
              <label className="flex items-center gap-1 text-xs text-slate-600">
                <input type="checkbox" checked={!!a.weekdays_only} onChange={(e) => set(i, { weekdays_only: e.target.checked || undefined })} />
                weekdays only
              </label>
            </>
          )}

          <span className="ml-auto flex gap-1">
            <button
              type="button"
              disabled={i === 0}
              onClick={() => onChange(value.map((x, j) => (j === i - 1 ? value[i] : j === i ? value[i - 1] : x)))}
              className="px-1 text-xs text-slate-400 hover:text-slate-700 disabled:opacity-25"
              aria-label="Move up"
            >
              ▲
            </button>
            <button
              type="button"
              disabled={i === value.length - 1}
              onClick={() => onChange(value.map((x, j) => (j === i + 1 ? value[i] : j === i ? value[i + 1] : x)))}
              className="px-1 text-xs text-slate-400 hover:text-slate-700 disabled:opacity-25"
              aria-label="Move down"
            >
              ▼
            </button>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="px-1 text-xs text-slate-400 hover:text-red-600"
              aria-label="Remove action"
            >
              ✕
            </button>
          </span>
        </div>
      ))}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => onChange([...value, { ...DEFAULTS.create_task }])}
          className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
        >
          + Add step
        </button>
        {forRule && (
          <button
            type="button"
            onClick={() => onChange([...value, { ...DEFAULTS.wait }])}
            className="text-xs font-medium text-amber-700 hover:text-amber-800"
          >
            + Add wait
          </button>
        )}
      </div>
    </div>
  );
}
