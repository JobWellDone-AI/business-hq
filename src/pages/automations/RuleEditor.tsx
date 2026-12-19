import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import type { Json } from "../../lib/database.types";
import ActionsEditor from "../../components/ActionsEditor";
import { parseActions, type Action } from "../../lib/actions";
import {
  DATE_FIELDS, PROPOSAL_STATUSES, TRIGGERS, TRIGGER_CATEGORIES, TIME_BASED,
  describeCondition, describeRule, fieldsFor, namesFrom, normalizeTagCfg, parseConditions,
  type CondItem, type Cfg, type Rule,
} from "../../lib/automationRegistry";
import type { AutomationOptions } from "../../hooks/useAutomationOptions";
import TagMatchInput from "./TagMatchInput";
import ConditionsEditor from "./ConditionsEditor";
import DealSearch, { type DealHit } from "./DealSearch";
import { ErrorNote, SectionLabel, small } from "./ui";
import { inputCls } from "../../components/ui";

export default function RuleEditor({
  initial,
  o,
  userId,
  onCancel,
  onSaved,
}: {
  initial: Partial<Rule>;
  o: AutomationOptions;
  userId: string | undefined;
  onCancel: () => void;
  /** activated = the rule is on now and wasn't before (proposal a backfill). */
  onSaved: (rule: Rule, activated: boolean) => void;
}) {
  const [r, setR] = useState<Partial<Rule>>(() =>
    initial.trigger_type === "tag_added" || initial.trigger_type === "tag_removed"
      ? { ...initial, trigger_config: normalizeTagCfg((initial.trigger_config ?? {}) as Cfg) }
      : initial
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cfg = (r.trigger_config ?? {}) as Cfg;
  const conds = parseConditions(r.conditions ?? []);
  const actions = parseActions(r.actions ?? []);
  const fields = useMemo(() => fieldsFor(o), [o]);
  const names = useMemo(() => namesFrom(o), [o]);
  const trig = TRIGGERS.find((t) => t.key === r.trigger_type);

  const setCfg = (patch: Record<string, Json | undefined>) => {
    const next: Cfg = { ...cfg };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "" || v === null) delete next[k];
      else next[k] = v;
    }
    setR({ ...r, trigger_config: next });
  };

  // live "N deals match" for the filters
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const condKey = JSON.stringify(conds);
  useEffect(() => {
    if (conds.length === 0) {
      setMatchCount(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void supabase.rpc("count_matching_deals", { p_conditions: conds as unknown as Json }).then(({ data, error }) => {
        if (alive) setMatchCount(error ? null : (data as number));
      });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condKey]);

  async function save() {
    if (!r.name?.trim()) return setError("Give the automation a name.");
    if ((r.trigger_type === "tag_added" || r.trigger_type === "tag_removed") && cfg.match && cfg.match !== "any" && !String(cfg.tag ?? "").trim())
      return setError("Pick the tag this automation listens for.");
    if (actions.length === 0) return setError("Add at least one step.");
    if (actions.some((a) => a.type === "move_stage" && !a.stage_id && !a.stage)) return setError("Choose a stage for “Move to stage”.");
    setError(null);
    setSaving(true);
    const row = {
      name: r.name.trim(),
      trigger_type: r.trigger_type ?? "tag_added",
      trigger_config: cfg,
      conditions: conds as unknown as Json,
      actions: actions as unknown as Json,
      allow_reentry: r.allow_reentry ?? false,
      is_active: r.is_active ?? false,
      updated_by: userId,
    };
    const res = r.id
      ? await supabase.from("automation_rules").update(row).eq("id", r.id).select().single()
      : await supabase.from("automation_rules").insert({ ...row, created_by: userId, sort_order: r.sort_order ?? 1000 }).select().single();
    setSaving(false);
    if (res.error) return setError(res.error.message);
    onSaved(res.data, row.is_active && !initial.is_active);
  }

  const sentence = describeRule({ trigger_type: r.trigger_type ?? "", trigger_config: cfg, conditions: conds as unknown as Json, actions: actions as unknown as Json }, fields, names);

  return (
    <div className="mt-4 space-y-6 rounded-lg border border-slate-200 bg-white p-5">
      <input
        value={r.name ?? ""}
        onChange={(e) => setR({ ...r, name: e.target.value })}
        placeholder="Name this automation, e.g. Proposal sent → follow up in 3 days"
        className={`${inputCls} mt-0 text-base font-medium`}
      />

      <section>
        <SectionLabel>1 · When</SectionLabel>
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <select
            value={r.trigger_type}
            onChange={(e) => setR({ ...r, trigger_type: e.target.value, trigger_config: e.target.value.startsWith("tag_") ? { match: "exact", tag: "" } : {} })}
            className={`${small} w-56`}
            aria-label="Trigger"
          >
            {TRIGGER_CATEGORIES.map((c) => (
              <optgroup key={c} label={c}>
                {TRIGGERS.filter((t) => t.category === c).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </optgroup>
            ))}
          </select>
          <TriggerOptions type={r.trigger_type ?? ""} cfg={cfg} setCfg={setCfg} replaceCfg={(c) => setR({ ...r, trigger_config: c })} o={o} />
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          {trig?.hint}
          {TIME_BASED.has(r.trigger_type ?? "") && " Time-based triggers run with the daily maintenance job."}
        </p>
      </section>

      <section>
        <SectionLabel>2 · Only if</SectionLabel>
        <div className="mt-2">
          <ConditionsEditor value={conds} onChange={(c: CondItem[]) => setR({ ...r, conditions: c as unknown as Json })} o={o} />
        </div>
        {matchCount != null && (
          <p className="ml-11 mt-1.5 text-xs text-slate-500">
            <b className="text-slate-700">{matchCount.toLocaleString()}</b> active deal{matchCount === 1 ? "" : "s"} match these filters right now.
          </p>
        )}
      </section>

      <section>
        <SectionLabel>3 · Then</SectionLabel>
        <p className="mt-0.5 text-xs text-slate-400">Steps run top to bottom. A wait pauses here and picks up later, if the filters still match.</p>
        <div className="mt-2">
          <ActionsEditor value={actions} onChange={(a: Action[]) => setR({ ...r, actions: a as unknown as Json })} forRule options={o} />
        </div>
      </section>

      <div className="rounded-md bg-slate-50 px-4 py-3 text-sm text-slate-700">
        <b>When</b> {sentence.when}
        {sentence.onlyIf.length > 0 && <>, <b>only if</b> {sentence.onlyIf.join(" and ")}</>}
        , <b>then</b> {sentence.then.join(" → ") || "…"}.
        <span className="text-slate-500"> {r.allow_reentry ? "Can run again on the same deal." : "Runs once per deal."}</span>
      </div>

      <TestOnDeal conds={conds} actions={actions} ruleId={r.id} o={o} />

      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-4 border-t border-slate-100 pt-4 text-sm">
        <label className="flex items-center gap-1.5 text-slate-700">
          <input type="checkbox" checked={r.is_active ?? false} onChange={(e) => setR({ ...r, is_active: e.target.checked })} />
          On
        </label>
        <label className="flex items-center gap-1.5 text-slate-600" title="Off: the automation runs at most once per deal">
          <input type="checkbox" checked={r.allow_reentry ?? false} onChange={(e) => setR({ ...r, allow_reentry: e.target.checked })} />
          Can run again on the same deal
        </label>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={onCancel} className="rounded-md border border-slate-300 px-3 py-1.5 text-slate-600 hover:bg-slate-100">
            Cancel
          </button>
          <button type="button" disabled={saving} onClick={() => void save()} className="rounded-md bg-emerald-600 px-4 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function TriggerOptions({
  type, cfg, setCfg, replaceCfg, o,
}: {
  type: string;
  cfg: Cfg;
  setCfg: (p: Record<string, Json | undefined>) => void;
  replaceCfg: (c: Cfg) => void;
  o: AutomationOptions;
}) {
  const days = (label: string, def: number) => (
    <label className="flex items-center gap-1 text-sm text-slate-600">
      {label}
      <input type="number" min={1} value={Number(cfg.days ?? def)} onChange={(e) => setCfg({ days: Number(e.target.value) })} className={`${small} w-20`} />
      days
    </label>
  );
  const stageSelect = (key: string, anyLabel: string) => (
    <select value={String(cfg[key] ?? "")} onChange={(e) => setCfg({ [key]: e.target.value })} className={`${small} w-64`} aria-label={anyLabel}>
      <option value="">{anyLabel}</option>
      {o.pipelines.map((p) => (
        <optgroup key={p.id} label={p.label}>
          {o.stages.filter((s) => s.pipelineId === p.id).map((s) => <option key={s.id} value={s.id}>{s.stage}</option>)}
        </optgroup>
      ))}
    </select>
  );

  switch (type) {
    case "tag_added":
    case "tag_removed":
      return <TagMatchInput cfg={cfg} onChange={replaceCfg} tags={o.tags} />;
    case "deal_created":
      return (
        <select value={String(cfg.pipeline_id ?? "")} onChange={(e) => setCfg({ pipeline_id: e.target.value })} className={`${small} w-56`} aria-label="Pipeline">
          <option value="">in any pipeline</option>
          {o.pipelines.map((p) => <option key={p.id} value={p.id}>in {p.label}</option>)}
        </select>
      );
    case "stage_changed": {
      const mode = cfg.to_pipeline_id ? "pipeline" : "stage";
      return (
        <span className="flex flex-wrap items-center gap-1.5">
          <select
            value={mode}
            onChange={(e) => replaceCfg(e.target.value === "pipeline" ? { to_pipeline_id: o.pipelines[0]?.id ?? "" } : {})}
            className={`${small} w-40`}
            aria-label="Stage trigger mode"
          >
            <option value="stage">moves to a stage</option>
            <option value="pipeline">enters a pipeline</option>
          </select>
          {mode === "pipeline" ? (
            <select value={String(cfg.to_pipeline_id ?? "")} onChange={(e) => setCfg({ to_pipeline_id: e.target.value })} className={`${small} w-56`} aria-label="Pipeline">
              {o.pipelines.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          ) : (
            <>
              {stageSelect("to_stage_id", "to any stage")}
              {stageSelect("from_stage_id", "from any stage")}
            </>
          )}
        </span>
      );
    }
    case "time_in_stage":
      return <span className="flex flex-wrap items-center gap-1.5">{stageSelect("stage_id", "in any stage")}{days("for", 7)}</span>;
    case "deal_stale":
      return days("no touch for", 14);
    case "task_overdue":
      return days("overdue by", 7);
    case "proposal_no_reply":
      return days("no reply for", 7);
    case "inbound_lead":
      return (
        <span className="flex flex-wrap items-center gap-1 text-sm text-slate-600">
          from source
          <input
            value={String(cfg.source ?? "")}
            onChange={(e) => setCfg(e.target.value.trim() ? { source: e.target.value } : {})}
            className={`${small} w-40`}
            placeholder="any (e.g. Website)"
            aria-label="Source"
          />
        </span>
      );
    case "proposal_sent":
      return (
        <span className="flex flex-wrap items-center gap-1 text-sm text-slate-600">
          of at least $
          <input type="number" min={0} value={cfg.min_amount == null ? "" : Number(cfg.min_amount)} onChange={(e) => setCfg({ min_amount: e.target.value === "" ? undefined : Number(e.target.value) })} className={`${small} w-28`} placeholder="any" />
          and at most $
          <input type="number" min={0} value={cfg.max_amount == null ? "" : Number(cfg.max_amount)} onChange={(e) => setCfg({ max_amount: e.target.value === "" ? undefined : Number(e.target.value) })} className={`${small} w-28`} placeholder="any" />
        </span>
      );
    case "proposal_status_changed":
      return (
        <select value={String(cfg.to_status ?? "")} onChange={(e) => setCfg({ to_status: e.target.value })} className={`${small} w-44`} aria-label="Status">
          <option value="">to any status</option>
          {PROPOSAL_STATUSES.map((s) => <option key={s} value={s}>to {s}</option>)}
        </select>
      );
    case "disposition_logged":
      return (
        <select value={String(cfg.disposition_id ?? "")} onChange={(e) => setCfg({ disposition_id: e.target.value })} className={`${small} w-56`} aria-label="Call outcome">
          <option value="">any outcome</option>
          {o.dispositions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      );
    case "cadence_finished":
      return (
        <span className="flex flex-wrap items-center gap-2">
          <select value={String(cfg.cadence_id ?? "")} onChange={(e) => setCfg({ cadence_id: e.target.value })} className={`${small} w-56`} aria-label="Cadence">
            <option value="">any cadence</option>
            {o.cadences.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <label className="flex items-center gap-1 text-sm text-slate-600">
            <input type="checkbox" checked={!!cfg.no_contact} onChange={(e) => setCfg({ no_contact: e.target.checked || undefined })} />
            only if nobody was reached
          </label>
        </span>
      );
    case "task_completed":
      return (
        <input value={String(cfg.title_contains ?? "")} onChange={(e) => setCfg({ title_contains: e.target.value })} placeholder="title contains… (optional)" className={`${small} w-56`} />
      );
    case "date_reached": {
      const off = Number(cfg.offset_days ?? 0);
      return (
        <span className="flex flex-wrap items-center gap-1.5 text-sm text-slate-600">
          <input type="number" min={0} value={Math.abs(off)} onChange={(e) => setCfg({ offset_days: (off > 0 ? 1 : -1) * Number(e.target.value) || undefined })} className={`${small} w-16`} aria-label="Days" />
          days
          <select value={off > 0 ? "after" : "before"} onChange={(e) => setCfg({ offset_days: (e.target.value === "after" ? 1 : -1) * Math.abs(off) || undefined })} className={`${small} w-24`} aria-label="Before or after">
            <option value="before">before</option>
            <option value="after">after</option>
          </select>
          <select value={String(cfg.field ?? "expected_close_date")} onChange={(e) => setCfg({ field: e.target.value })} className={`${small} w-48`} aria-label="Date field">
            {DATE_FIELDS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            {o.customFields.filter((f) => f.field_type === "date").map((f) => <option key={f.key} value={`custom:${f.key}`}>{f.label}</option>)}
          </select>
        </span>
      );
    }
    default:
      return null;
  }
}

/** Dry run against one deal: each filter ✓/✗, and the steps it would take. Writes nothing. */
function TestOnDeal({ conds, actions, ruleId, o }: { conds: CondItem[]; actions: Action[]; ruleId?: string; o: AutomationOptions }) {
  const [deal, setDeal] = useState<DealHit | null>(null);
  const [result, setResult] = useState<{ checks: { condition: CondItem; ok: boolean }[]; alreadyRan: boolean } | null>(null);
  const fields = useMemo(() => fieldsFor(o), [o]);
  const names = useMemo(() => namesFrom(o), [o]);

  useEffect(() => {
    if (!deal) return;
    let alive = true;
    void Promise.all([
      supabase.rpc("explain_conditions", { p_deal: deal.id, p_conditions: conds as unknown as Json }),
      ruleId
        ? supabase.from("automation_runs").select("id", { count: "exact", head: true }).eq("rule_id", ruleId).eq("deal_id", deal.id).eq("status", "done")
        : Promise.resolve({ count: 0 }),
    ]).then(([ex, runs]) => {
      if (!alive) return;
      setResult({
        checks: (ex.data as { condition: CondItem; ok: boolean }[] | null) ?? [],
        alreadyRan: (runs.count ?? 0) > 0,
      });
    });
    return () => {
      alive = false;
    };
  }, [deal, JSON.stringify(conds), ruleId]); // eslint-disable-line react-hooks/exhaustive-deps

  const allOk = result?.checks.every((c) => c.ok) ?? false;

  return (
    <details className="rounded-md border border-slate-200 px-4 py-2 text-sm">
      <summary className="cursor-pointer font-medium text-slate-700">Test on a deal</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <DealSearch onPick={setDeal} />
        {deal && <span className="text-slate-600">{deal.name} <span className="text-xs text-slate-400">{deal.where}</span></span>}
      </div>
      {deal && result && (
        <div className="mt-3 space-y-1">
          {result.checks.length === 0 && <p className="text-xs text-slate-500">No filters: the trigger alone decides.</p>}
          {result.checks.map((c, i) => (
            <p key={i} className={c.ok ? "text-emerald-700" : "text-red-700"}>
              {c.ok ? "✓" : "✗"} {describeCondition(c.condition, fields, names)}
            </p>
          ))}
          <p className="pt-1 font-medium">
            {!allOk
              ? "Would not run on this deal: a filter doesn't match."
              : result.alreadyRan
                ? "Filters match, but it already ran on this deal (runs once per deal)."
                : `Would run: ${actions.length} step${actions.length === 1 ? "" : "s"}.`}
          </p>
          <p className="text-xs text-slate-400">Dry run: nothing was changed. The trigger itself (e.g. the tag arriving) still has to happen.</p>
        </div>
      )}
    </details>
  );
}
