import { useEffect, useMemo, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { fetchPipelineData, type Pipeline, type PipelineStage } from "../hooks/usePipelines";
import { CARD_FIELDS, cardFieldOverrides, resolveCardFields, type CardFieldSet } from "../lib/cardFields";
import { inputCls } from "./ui";

const FLAGS: { key: "is_won" | "is_lost" | "is_contract"; label: string; hint: string }[] = [
  { key: "is_contract", label: "Committed", hint: "Counts as committed (agreement signed) for KPIs" },
  { key: "is_won", label: "Won", hint: "Closed / won — deal leaves the active pipeline" },
  { key: "is_lost", label: "Lost", hint: "Dead / lost — deal leaves the active pipeline" },
];

/** Pipelines and their stages. Stages in the default pipeline also keep the
 *  legacy pipeline_stage dropdown values in step (renames + adds), so older
 *  desktop builds still read the right stage until those columns are dropped. */
export default function PipelineManager({
  userId,
  initialPipelineId = null,
  startWithNewPipeline = false,
  onPipelineCreated,
}: {
  userId: string;
  /** Pipeline to open on (e.g. the one shown on the Deals board). */
  initialPipelineId?: string | null;
  /** Focus the "new pipeline" box on open ("+ New pipeline" in the picker). */
  startWithNewPipeline?: boolean;
  onPipelineCreated?: (id: string) => void;
}) {
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [selected, setSelected] = useState<string | null>(initialPipelineId);
  const [newPipeline, setNewPipeline] = useState("");
  const [newStage, setNewStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragStage, setDragStage] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  // rows are only draggable while the ⋮⋮ handle is held, so the rename box stays selectable
  const [armed, setArmed] = useState<string | null>(null);
  const [displayOpen, setDisplayOpen] = useState(false);

  async function load() {
    try {
      const d = await fetchPipelineData();
      setPipelines(d.pipelines);
      setStages(d.stages);
      setSelected((cur) => cur ?? d.pipelines.find((p) => p.is_default)?.id ?? d.pipelines[0]?.id ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const pipeline = pipelines.find((p) => p.id === selected) ?? null;
  const active = useMemo(
    () => stages.filter((s) => s.pipeline_id === selected && !s.is_archived),
    [stages, selected]
  );
  const archived = useMemo(
    () => stages.filter((s) => s.pipeline_id === selected && s.is_archived),
    [stages, selected]
  );

  const cardFields = useMemo(() => resolveCardFields(pipeline?.card_fields), [pipeline]);

  const friendly = (msg: string) =>
    msg.includes("duplicate key")
      ? "That name is already used here (it may be archived — check below)."
      : msg.includes("card_fields")
        ? "Card display needs migration 0010 (supabase/migrations/0010_pipeline_card_fields.sql) applied first."
        : msg;

  async function run(op: PromiseLike<{ error: { message: string } | null }>) {
    setError(null);
    const { error } = await op;
    if (error) setError(friendly(error.message));
    await load();
  }

  async function addPipeline(e: FormEvent) {
    e.preventDefault();
    const name = newPipeline.trim();
    if (!name) return;
    const maxOrder = Math.max(0, ...pipelines.map((p) => p.sort_order));
    setError(null);
    const { data, error } = await supabase
      .from("pipelines")
      .insert({ name, sort_order: maxOrder + 10, created_by: userId, updated_by: userId })
      .select("id")
      .single();
    if (error) {
      setError(friendly(error.message));
      return;
    }
    // every pipeline starts with an entry stage so new deals have somewhere to land
    await supabase.from("pipeline_stages").insert({
      pipeline_id: data.id,
      label: "New Lead",
      sort_order: 10,
      created_by: userId,
      updated_by: userId,
    });
    setNewPipeline("");
    setSelected(data.id);
    await load();
    onPipelineCreated?.(data.id);
  }

  async function renamePipeline(name: string) {
    const trimmed = name.trim();
    if (!pipeline || !trimmed || trimmed === pipeline.name) return;
    await run(supabase.from("pipelines").update({ name: trimmed, updated_by: userId }).eq("id", pipeline.id));
  }

  async function makeDefault() {
    if (!pipeline) return;
    setError(null);
    // one-default is a unique index: clear the old one first
    const { error } = await supabase
      .from("pipelines")
      .update({ is_default: false, updated_by: userId })
      .eq("is_default", true);
    if (error) {
      setError(error.message);
      return;
    }
    await run(supabase.from("pipelines").update({ is_default: true, updated_by: userId }).eq("id", pipeline.id));
  }

  async function archivePipeline(is_archived: boolean, id = pipeline?.id) {
    if (!id) return;
    if (is_archived && pipelines.find((p) => p.id === id)?.is_default) {
      setError("Make another pipeline the default before archiving this one.");
      return;
    }
    await run(supabase.from("pipelines").update({ is_archived, updated_by: userId }).eq("id", id));
    if (is_archived) setSelected(pipelines.find((p) => p.is_default)?.id ?? null);
  }

  async function addStage(e: FormEvent) {
    e.preventDefault();
    const label = newStage.trim();
    if (!label || !pipeline) return;
    const maxOrder = Math.max(0, ...active.map((s) => s.sort_order));
    await run(
      supabase.from("pipeline_stages").insert({
        pipeline_id: pipeline.id,
        label,
        sort_order: maxOrder + 10,
        created_by: userId,
        updated_by: userId,
      })
    );
    if (pipeline.is_default) {
      // legacy mirror; a duplicate (label already there) is fine
      await supabase.from("lookup_values").insert({ category: "pipeline_stage", label, sort_order: maxOrder + 10 });
    }
    setNewStage("");
  }

  async function renameStage(s: PipelineStage, label: string) {
    const trimmed = label.trim();
    if (!trimmed || trimmed === s.label) return;
    await run(supabase.from("pipeline_stages").update({ label: trimmed, updated_by: userId }).eq("id", s.id));
    if (pipeline?.is_default) {
      await supabase
        .from("lookup_values")
        .update({ label: trimmed })
        .eq("category", "pipeline_stage")
        .eq("label", s.label);
    }
  }

  async function moveStage(index: number, dir: -1 | 1) {
    const a = active[index];
    const b = active[index + dir];
    if (!a || !b) return;
    setError(null);
    const [ra, rb] = await Promise.all([
      supabase.from("pipeline_stages").update({ sort_order: b.sort_order }).eq("id", a.id),
      supabase.from("pipeline_stages").update({ sort_order: a.sort_order }).eq("id", b.id),
    ]);
    const err = ra.error ?? rb.error;
    if (err) setError(err.message);
    await load();
  }

  async function dropStage(targetId: string) {
    const from = active.findIndex((s) => s.id === dragStage);
    const to = active.findIndex((s) => s.id === targetId);
    setDragStage(null);
    setOverStage(null);
    if (from < 0 || to < 0 || from === to) return;
    const order = [...active];
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    setError(null);
    // optimistic so the row lands where it was dropped
    setStages((all) => all.map((s) => {
      const i = order.findIndex((o) => o.id === s.id);
      return i < 0 ? s : { ...s, sort_order: (i + 1) * 10 };
    }));
    const results = await Promise.all(
      order.map((s, i) =>
        supabase.from("pipeline_stages").update({ sort_order: (i + 1) * 10, updated_by: userId }).eq("id", s.id)
      )
    );
    const err = results.find((r) => r.error)?.error;
    if (err) setError(err.message);
    await load();
  }

  async function saveCardFields(next: CardFieldSet) {
    if (!pipeline) return;
    const card_fields = cardFieldOverrides(next);
    // optimistic so the checkbox flips immediately
    setPipelines((ps) => ps.map((p) => (p.id === pipeline.id ? { ...p, card_fields } : p)));
    await run(supabase.from("pipelines").update({ card_fields, updated_by: userId }).eq("id", pipeline.id));
  }

  const allCardFields = (on: boolean) =>
    Object.fromEntries(CARD_FIELDS.map((f) => [f.key, on])) as CardFieldSet;

  function toggleFlag(s: PipelineStage, key: (typeof FLAGS)[number]["key"]) {
    const patch: Partial<PipelineStage> = { [key]: !s[key] };
    // won and lost are mutually exclusive (DB check)
    if (key === "is_won" && !s.is_won) patch.is_lost = false;
    if (key === "is_lost" && !s.is_lost) patch.is_won = false;
    return run(supabase.from("pipeline_stages").update({ ...patch, updated_by: userId }).eq("id", s.id));
  }

  const archivedPipelines = pipelines.filter((p) => p.is_archived);

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold">Pipelines &amp; stages</h2>
      <p className="mt-1 text-sm text-slate-500">
        Each pipeline is its own Kanban board. Drag stages (⋮⋮) to reorder the board's columns. New and
        unrouted leads land in the default pipeline.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-1">
        {pipelines
          .filter((p) => !p.is_archived)
          .map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelected(p.id)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                selected === p.id ? "bg-emerald-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
              }`}
            >
              {p.name}
              {p.is_default && <span className="ml-1 opacity-70">★</span>}
            </button>
          ))}
        <form onSubmit={(e) => void addPipeline(e)} className="ml-2 flex gap-1">
          <input
            autoFocus={startWithNewPipeline}
            value={newPipeline}
            onChange={(e) => setNewPipeline(e.target.value)}
            placeholder="New pipeline name…"
            className={`${inputCls} mt-0 w-48 ${startWithNewPipeline ? "ring-2 ring-emerald-400" : ""}`}
          />
          <button type="submit" disabled={!newPipeline.trim()} className="rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            Add
          </button>
        </form>
      </div>

      {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {pipeline && (
        <>
          <div className="mt-3 flex items-center gap-3">
            <input
              key={pipeline.id + pipeline.name}
              defaultValue={pipeline.name}
              onBlur={(e) => void renamePipeline(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputCls} mt-0 w-64 font-medium`}
            />
            {pipeline.is_default ? (
              <span className="text-xs text-slate-500">★ Default pipeline</span>
            ) : (
              <>
                <button type="button" onClick={() => void makeDefault()} className="text-xs text-emerald-700 hover:underline">
                  Make default
                </button>
                <button
                  type="button"
                  onClick={() => void archivePipeline(true)}
                  title="Hides the pipeline and its board. Deals in it are kept; restore it under Archived pipelines."
                  className="text-xs text-slate-400 hover:text-red-600"
                >
                  Archive (delete) pipeline
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setDisplayOpen((o) => !o)}
              aria-expanded={displayOpen}
              className={`ml-auto rounded-md border px-3 py-1.5 text-sm font-medium ${
                displayOpen ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-slate-300 text-slate-600 hover:bg-slate-100"
              }`}
            >
              ▤ Card display
            </button>
          </div>

          {displayOpen && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm text-slate-600">
                  What the deal cards on the <span className="font-medium">{pipeline.name}</span> board show. The
                  contact's name is always shown.
                </p>
                <div className="flex shrink-0 gap-3 text-xs">
                  <button type="button" onClick={() => void saveCardFields(allCardFields(true))} className="text-emerald-700 hover:underline">
                    Show all
                  </button>
                  <button type="button" onClick={() => void saveCardFields(allCardFields(false))} className="text-emerald-700 hover:underline">
                    Hide all
                  </button>
                  <button type="button" onClick={() => void saveCardFields(resolveCardFields({}))} className="text-slate-500 hover:underline">
                    Reset to default
                  </button>
                </div>
              </div>
              <div className="mt-3 grid gap-4 sm:grid-cols-3">
                {[...new Set(CARD_FIELDS.map((f) => f.group))].map((group) => (
                  <fieldset key={group}>
                    <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">{group}</legend>
                    {CARD_FIELDS.filter((f) => f.group === group).map((f) => (
                      <label key={f.key} className="mt-1.5 flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                        <input
                          type="checkbox"
                          checked={cardFields[f.key]}
                          onChange={(e) => void saveCardFields({ ...cardFields, [f.key]: e.target.checked })}
                          className="accent-emerald-600"
                        />
                        {f.label}
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
            </div>
          )}

          <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {active.map((s, i) => (
              <li
                key={s.id}
                draggable={armed === s.id}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  setDragStage(s.id);
                }}
                onDragOver={(e) => {
                  if (!dragStage) return;
                  e.preventDefault();
                  setOverStage(s.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  void dropStage(s.id);
                }}
                onDragEnd={() => {
                  setDragStage(null);
                  setOverStage(null);
                  setArmed(null);
                }}
                className={`flex items-center gap-2 px-3 py-2 ${
                  overStage === s.id && dragStage !== s.id ? "bg-emerald-50 ring-1 ring-emerald-300" : ""
                } ${dragStage === s.id ? "opacity-50" : ""}`}
              >
                <span
                  onMouseDown={() => setArmed(s.id)}
                  onMouseUp={() => setArmed(null)}
                  className="cursor-grab select-none text-slate-300 hover:text-slate-500"
                  title="Drag to reorder"
                  aria-hidden
                >
                  ⋮⋮
                </span>
                <div className="flex flex-col">
                  <button type="button" onClick={() => void moveStage(i, -1)} disabled={i === 0} className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move up">
                    ▲
                  </button>
                  <button type="button" onClick={() => void moveStage(i, 1)} disabled={i === active.length - 1} className="text-xs leading-none text-slate-400 hover:text-slate-700 disabled:opacity-25" aria-label="Move down">
                    ▼
                  </button>
                </div>
                <input
                  key={s.label}
                  defaultValue={s.label}
                  onBlur={(e) => void renameStage(s, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                  className={`${inputCls} mt-0 flex-1 border-transparent hover:border-slate-300`}
                />
                <label className="flex items-center gap-0.5 text-xs text-slate-400" title="Win probability — weights pipeline value on the board and dashboard">
                  <input
                    key={`p${s.id}${s.probability ?? ""}`}
                    type="number"
                    min={0}
                    max={100}
                    defaultValue={s.probability ?? ""}
                    onBlur={(e) => {
                      const v = e.target.value === "" ? null : Math.min(100, Math.max(0, Number(e.target.value)));
                      if (v === s.probability) return;
                      void run(supabase.from("pipeline_stages").update({ probability: v, updated_by: userId }).eq("id", s.id));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                    placeholder="—"
                    className="w-12 rounded border border-slate-200 px-1 py-0.5 text-right text-xs text-slate-700"
                    aria-label={`${s.label} probability`}
                  />
                  %
                </label>
                {FLAGS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    title={f.hint}
                    onClick={() => void toggleFlag(s, f.key)}
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      s[f.key] ? "bg-emerald-100 text-emerald-800" : "bg-slate-50 text-slate-300 hover:text-slate-500"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void run(supabase.from("pipeline_stages").update({ is_archived: true, updated_by: userId }).eq("id", s.id))}
                  title="Removes the column from the board. Deals already in it keep the stage; restore it under Removed stages."
                  className="text-xs text-slate-400 hover:text-red-600"
                >
                  Remove
                </button>
              </li>
            ))}
            {active.length === 0 && <li className="px-3 py-4 text-sm text-slate-400">No stages — add one below.</li>}
          </ul>

          <form onSubmit={(e) => void addStage(e)} className="mt-3 flex gap-2">
            <input value={newStage} onChange={(e) => setNewStage(e.target.value)} placeholder="New stage…" className={`${inputCls} mt-0 flex-1`} />
            <button type="submit" disabled={!newStage.trim()} className="rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
              Add
            </button>
          </form>

          {archived.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-medium text-slate-500">Removed stages ({archived.length})</summary>
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
                {archived.map((s) => (
                  <li key={s.id} className="flex items-center justify-between px-3 py-2 text-sm text-slate-400">
                    <span className="line-through">{s.label}</span>
                    <button
                      type="button"
                      onClick={() => void run(supabase.from("pipeline_stages").update({ is_archived: false, updated_by: userId }).eq("id", s.id))}
                      className="text-xs text-emerald-700 hover:underline"
                    >
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {archivedPipelines.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-500">Archived pipelines ({archivedPipelines.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
            {archivedPipelines.map((p) => (
              <li key={p.id} className="flex items-center justify-between px-3 py-2 text-sm text-slate-400">
                <span className="line-through">{p.name}</span>
                <button type="button" onClick={() => void archivePipeline(false, p.id)} className="text-xs text-emerald-700 hover:underline">
                  Unarchive
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
