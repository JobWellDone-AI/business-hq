import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";

export type Pipeline = Tables<"pipelines">;
export type PipelineStage = Tables<"pipeline_stages">;

export interface PipelineData {
  /** Active pipelines, sorted. */
  pipelines: Pipeline[];
  /** Every stage incl. archived (archived ones still label existing deals). */
  allStages: PipelineStage[];
  defaultPipeline: Pipeline | null;
  /** Active stages of one pipeline, in board order. */
  stagesOf: (pipelineId: string | null | undefined) => PipelineStage[];
  /** The stage a brand-new deal lands in: "New Lead" if present, else the first. */
  entryStage: (pipelineId: string | null | undefined) => PipelineStage | null;
}

export async function fetchPipelineData(): Promise<{
  pipelines: Pipeline[];
  stages: PipelineStage[];
}> {
  const [p, s] = await Promise.all([
    supabase.from("pipelines").select("*").order("sort_order").order("name"),
    supabase.from("pipeline_stages").select("*").order("sort_order"),
  ]);
  const err = p.error ?? s.error;
  if (err) throw new Error(err.message);
  return { pipelines: p.data ?? [], stages: s.data ?? [] };
}

export function buildPipelineData(
  pipelines: Pipeline[],
  stages: PipelineStage[]
): PipelineData {
  const active = pipelines.filter((p) => !p.is_archived);
  const stagesOf = (id: string | null | undefined) =>
    stages.filter((s) => s.pipeline_id === id && !s.is_archived);
  return {
    pipelines: active,
    allStages: stages,
    defaultPipeline: active.find((p) => p.is_default) ?? active[0] ?? null,
    stagesOf,
    entryStage: (id) => {
      const list = stagesOf(id);
      return list.find((s) => s.label.toLowerCase() === "new lead") ?? list[0] ?? null;
    },
  };
}

export function usePipelines() {
  const [raw, setRaw] = useState<{ pipelines: Pipeline[]; stages: PipelineStage[] }>({
    pipelines: [],
    stages: [],
  });
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      setRaw(await fetchPipelineData());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const data = useMemo(() => buildPipelineData(raw.pipelines, raw.stages), [raw]);
  return { ...data, loading, reload };
}
