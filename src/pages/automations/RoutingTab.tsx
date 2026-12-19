import { useEffect, useId, useState } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { useAuth } from "../../contexts/AuthContext";
import type { AutomationOptions } from "../../hooks/useAutomationOptions";
import { ErrorNote, small } from "./ui";

type Route = Tables<"lead_routes">;
type Draft = Pick<Route, "match" | "tag" | "stage_id" | "cadence_id" | "record_proposal" | "is_fallback" | "is_active"> & { id?: string };

const MATCH = [
  { key: "exact", label: "is exactly" },
  { key: "contains", label: "contains" },
  { key: "starts_with", label: "starts with" },
];

// same as tag_matches_mode() in 0013
function tagHits(label: string, mode: string, pattern: string | null): boolean {
  const l = label.toLowerCase().trim();
  const p = (pattern ?? "").toLowerCase().trim();
  if (!p) return false;
  return mode === "contains" ? l.includes(p) : mode === "starts_with" ? l.startsWith(p) : l === p;
}

/** Inbound-lead tag → pipeline/stage, applied by ingest_lead() when a lead arrives. */
export default function RoutingTab({ o }: { o: AutomationOptions }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const tagList = useId();
  const [saved, setSaved] = useState<Route[]>([]);
  const [rows, setRows] = useState<Draft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tryTags, setTryTags] = useState("seminar, referral");

  async function load() {
    const { data, error } = await supabase.from("lead_routes").select("*").order("is_fallback").order("sort_order");
    if (error) return setError(`${error.message} — has migration 0013 been applied?`);
    setSaved(data);
    setRows(data.map(({ id, match, tag, stage_id, cadence_id, record_proposal, is_fallback, is_active }) => ({ id, match, tag, stage_id, cadence_id, record_proposal, is_fallback, is_active })));
    setDirty(false);
  }
  useEffect(() => {
    void load();
  }, []);

  const tagged = rows.filter((r) => !r.is_fallback);
  const fallback = rows.find((r) => r.is_fallback);
  const edit = (r: Draft, patch: Partial<Draft>) => {
    setRows(rows.map((x) => (x === r ? { ...x, ...patch } : x)));
    setDirty(true);
  };
  const move = (i: number, d: -1 | 1) => {
    const t = [...tagged];
    [t[i], t[i + d]] = [t[i + d], t[i]];
    setRows([...t, ...(fallback ? [fallback] : [])]);
    setDirty(true);
  };

  async function save() {
    setError(null);
    if (tagged.some((r) => !r.tag?.trim() || !r.stage_id) || (fallback && !fallback.stage_id))
      return setError("Every row needs a tag and a stage.");
    const ordered = [...tagged.map((r, i) => ({ ...r, sort_order: (i + 1) * 10 })), ...(fallback ? [{ ...fallback, sort_order: 1000 }] : [])];
    const keep = new Set(ordered.map((r) => r.id).filter(Boolean));
    const gone = saved.filter((s) => !keep.has(s.id)).map((s) => s.id);
    if (gone.length) {
      const del = await supabase.from("lead_routes").delete().in("id", gone);
      if (del.error) return setError(del.error.message);
    }
    for (const r of ordered) {
      const row = {
        sort_order: r.sort_order, match: r.match, tag: r.is_fallback ? null : r.tag?.trim().toLowerCase() ?? null,
        stage_id: r.stage_id, cadence_id: r.cadence_id || null, record_proposal: r.record_proposal || null,
        is_fallback: r.is_fallback, is_active: r.is_active, updated_by: userId,
      };
      const res = r.id
        ? await supabase.from("lead_routes").update(row).eq("id", r.id)
        : await supabase.from("lead_routes").insert({ ...row, created_by: userId });
      if (res.error) return setError(res.error.message);
    }
    await load();
  }

  // "where would this lead go?"
  const testTags = tryTags.split(",").map((t) => t.trim()).filter(Boolean);
  const hit = tagged.find((r) => r.is_active && testTags.some((t) => tagHits(t, r.match, r.tag))) ?? (fallback?.is_active ? fallback : undefined);
  const stageLabel = (id: string | null) => o.stages.find((s) => s.id === id)?.label ?? "(choose a stage)";

  const stageSelect = (r: Draft) => (
    <select value={r.stage_id ?? ""} onChange={(e) => edit(r, { stage_id: e.target.value })} className={`${small} w-64`} aria-label="Stage">
      <option value="">Choose stage…</option>
      {o.pipelines.map((p) => (
        <optgroup key={p.id} label={p.label}>
          {o.stages.filter((s) => s.pipelineId === p.id).map((s) => <option key={s.id} value={s.id}>{s.stage}{s.isLost ? " (lost)" : ""}</option>)}
        </optgroup>
      ))}
    </select>
  );
  const extras = (r: Draft) => (
    <>
      <select value={r.cadence_id ?? ""} onChange={(e) => edit(r, { cadence_id: e.target.value || null })} className={`${small} w-44`} aria-label="Cadence">
        <option value="">no cadence</option>
        {o.cadences.map((c) => <option key={c.id} value={c.id}>start {c.label}</option>)}
      </select>
      {!r.is_fallback && (
        <select value={r.record_proposal ?? ""} onChange={(e) => edit(r, { record_proposal: e.target.value || null })} className={`${small} w-40`} aria-label="Record proposal">
          <option value="">—</option>
          <option value="sent">record proposal (sent)</option>
          <option value="declined">record proposal (declined)</option>
        </select>
      )}
      <label className="flex items-center gap-1 text-xs text-slate-500">
        <input type="checkbox" checked={r.is_active} onChange={(e) => edit(r, { is_active: e.target.checked })} />
        on
      </label>
    </>
  );

  return (
    <div className="mt-6 max-w-5xl">
      <p className="text-sm text-slate-500">
        Where a new inbound lead lands, decided by its tags. The <b>first matching row wins</b>, so put the most
        specific tags on top. A repeat lead from the same contact only moves <i>forward</i> out of the fallback pipeline.
        It's never pulled back out of a later one. Automations run after routing.
      </p>
      <ErrorNote error={error} />
      <datalist id={tagList}>{o.tags.map((t) => <option key={t.label} value={t.label} />)}</datalist>

      <div className="mt-4 space-y-1.5 rounded-lg border border-slate-200 bg-white p-3">
        {tagged.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className={`flex flex-wrap items-center gap-1.5 rounded-md p-1.5 ${r.is_active ? "" : "opacity-50"}`}>
            <span className="w-5 text-right text-xs font-semibold text-slate-400">{i + 1}.</span>
            <span className="text-sm text-slate-600">Tag</span>
            <select value={r.match} onChange={(e) => edit(r, { match: e.target.value })} className={`${small} w-28`} aria-label="Match">
              {MATCH.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
            <input value={r.tag ?? ""} list={tagList} onChange={(e) => edit(r, { tag: e.target.value })} placeholder="tag" className={`${small} w-40`} />
            <span className="text-sm text-slate-600">→</span>
            {stageSelect(r)}
            {extras(r)}
            <span className="ml-auto flex gap-1">
              <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="px-1 text-xs text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move up">▲</button>
              <button type="button" disabled={i === tagged.length - 1} onClick={() => move(i, 1)} className="px-1 text-xs text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move down">▼</button>
              <button type="button" onClick={() => { setRows(rows.filter((x) => x !== r)); setDirty(true); }} className="px-1 text-xs text-slate-400 hover:text-red-600" aria-label="Remove row">✕</button>
            </span>
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            setRows([...tagged, { match: "exact", tag: "", stage_id: "", cadence_id: null, record_proposal: null, is_fallback: false, is_active: true }, ...(fallback ? [fallback] : [])]);
            setDirty(true);
          }}
          className="ml-7 text-xs font-medium text-emerald-700"
        >
          + Add a tag
        </button>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
          <span className="w-5" />
          <span className="text-sm font-medium text-slate-700">Otherwise (no routing tag) →</span>
          {fallback ? (
            <>
              {stageSelect(fallback)}
              {extras(fallback)}
            </>
          ) : (
            <button
              type="button"
              onClick={() => { setRows([...rows, { match: "exact", tag: null, stage_id: "", cadence_id: null, record_proposal: null, is_fallback: true, is_active: true }]); setDirty(true); }}
              className="text-xs font-medium text-emerald-700"
            >
              + Set a fallback stage (otherwise: the default pipeline's first stage)
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <button type="button" disabled={!dirty} onClick={() => void save()} className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">
          Save routing
        </button>
        {dirty && <button type="button" onClick={() => void load()} className="text-sm text-slate-500">Discard changes</button>}
      </div>

      <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4 text-sm">
        <p className="font-medium text-slate-700">Try it</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-slate-500">A lead tagged</span>
          <input value={tryTags} onChange={(e) => setTryTags(e.target.value)} className={`${small} w-80`} placeholder="tags, comma separated" />
          <span className="text-slate-500">lands in</span>
          <b className="text-slate-800">{hit ? stageLabel(hit.stage_id) : "the default pipeline"}</b>
          {hit?.cadence_id && <span className="text-slate-500">and starts {o.cadences.find((c) => c.id === hit.cadence_id)?.label}</span>}
        </div>
        <p className="mt-2 text-xs text-slate-400">
          Automations that used to move leads by tag (e.g. an Inbound-lead rule for “drip”) are no longer needed. Switch them off so the work isn't done twice.
        </p>
      </div>
    </div>
  );
}
