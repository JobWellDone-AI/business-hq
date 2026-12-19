import { useState } from "react";
import { supabase } from "../../lib/supabase";
import { inputCls } from "../../components/ui";
import type { PipelineData } from "../../hooks/usePipelines";

export interface DealPlacement {
  pipeline_id: string | null;
  stage_id: string | null;
}

const selectCls = inputCls.replace("w-full", "w-44").replace("mt-1", "mt-0") + " text-xs";

/**
 * Follow-up card's pipeline + stage, saved as soon as one changes (stage
 * automations fire like a move on the deal page). Switching pipeline drops the
 * deal into that board's entry stage, as on the Overview tab.
 */
export default function StagePicker({
  dealId,
  userId,
  pipes,
  value,
  onSaved,
}: {
  dealId: string;
  userId: string;
  pipes: PipelineData;
  value: DealPlacement;
  onSaved: (next: DealPlacement) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pipelineId = value.pipeline_id ?? pipes.defaultPipeline?.id ?? null;
  const stages = pipes.stagesOf(pipelineId);

  async function save(next: DealPlacement) {
    setBusy(true);
    setError(null);
    const { error } = await supabase
      .from("deals")
      .update({ ...next, updated_by: userId })
      .eq("id", dealId);
    setBusy(false);
    if (error) setError(error.message);
    else onSaved(next);
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <select
        value={pipelineId ?? ""}
        disabled={busy}
        onChange={(e) => {
          e.currentTarget.blur();
          const id = e.target.value || null;
          void save({ pipeline_id: id, stage_id: pipes.entryStage(id)?.id ?? null });
        }}
        className={selectCls}
        aria-label="Pipeline"
      >
        {pipes.pipelines.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
      <select
        value={value.stage_id ?? ""}
        disabled={busy}
        onChange={(e) => {
          e.currentTarget.blur();
          // a stage implies its pipeline (covers deals that had none yet)
          const id = e.target.value || null;
          void save({ stage_id: id, pipeline_id: pipes.allStages.find((s) => s.id === id)?.pipeline_id ?? pipelineId });
        }}
        className={`${selectCls} font-medium text-emerald-700`}
        aria-label="Stage"
      >
        <option value="">—</option>
        {/* keep an archived current stage visible */}
        {value.stage_id && !stages.some((s) => s.id === value.stage_id) && (
          <option value={value.stage_id}>
            {pipes.allStages.find((s) => s.id === value.stage_id)?.label ?? "(archived)"}
          </option>
        )}
        {stages.map((s) => (
          <option key={s.id} value={s.id}>{s.label}</option>
        ))}
      </select>
      {error && <p className="max-w-44 text-right text-xs text-red-600">{error}</p>}
    </div>
  );
}
