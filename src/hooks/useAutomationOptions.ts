import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Json } from "../lib/database.types";

export interface Option {
  id: string;
  label: string;
}

export interface StageOption extends Option {
  pipelineId: string;
  stage: string;
  isWon: boolean;
  isLost: boolean;
}

export interface TagUse {
  label: string;
  deal_count: number;
  last_seen: string | null;
}

export interface CustomFieldOption {
  key: string;
  label: string;
  field_type: string;
  options: Json;
}

export interface AutomationOptions {
  loaded: boolean;
  /** "Pipeline › Stage" for every active stage of an active pipeline. */
  stages: StageOption[];
  pipelines: Option[];
  cadences: (Option & { isDefault: boolean })[];
  dispositions: Option[];
  taskTypes: string[];
  /** Every tag with how many deals carry it; inbound-lead tags land here too. */
  tags: TagUse[];
  leadSources: Option[];
  temperatures: Option[];
  industries: Option[];
  services: Option[];
  customFields: CustomFieldOption[];
  users: (Option & { role: string })[];
  /** Distinct company states (only when places = true). */
  states: string[];
  reload: () => void;
}

const PAGE = 1000;

async function fetchPlaces() {
  const seen = new Set<string>();
  for (let from = 0; from < PAGE * 30; from += PAGE) {
    const { data, error } = await supabase
      .from("companies")
      .select("state")
      .is("deleted_at", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error || !data) break;
    for (const d of data) {
      const state = (d.state ?? "").trim().toUpperCase();
      if (state) seen.add(state);
    }
    if (data.length < PAGE) break;
  }
  return { states: [...seen].sort() };
}

/** Everything the automation builder proposals in its pickers, loaded once per mount. */
export function useAutomationOptions({ places = false }: { places?: boolean } = {}): AutomationOptions {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<Omit<AutomationOptions, "reload">>({
    loaded: false,
    stages: [],
    pipelines: [],
    cadences: [],
    dispositions: [],
    taskTypes: [],
    tags: [],
    leadSources: [],
    temperatures: [],
    industries: [],
    services: [],
    customFields: [],
    users: [],
    states: [],
  });

  useEffect(() => {
    let alive = true;
    void Promise.all([
      supabase.from("pipelines").select("id, name, is_archived").order("sort_order"),
      supabase.from("pipeline_stages").select("id, label, pipeline_id, is_archived, is_won, is_lost").order("sort_order"),
      supabase.from("cadences").select("id, name, is_default").eq("is_archived", false).order("name"),
      supabase.from("dispositions").select("id, label").eq("is_archived", false).order("sort_order"),
      supabase.from("lookup_values").select("id, label, category").eq("is_archived", false).order("sort_order"),
      supabase.from("tag_usage").select("label, deal_count, last_seen").order("deal_count", { ascending: false }),
      supabase.from("field_definitions").select("key, label, field_type, options").eq("entity", "deal").eq("is_archived", false).order("sort_order"),
      supabase.from("profiles").select("id, full_name, role").eq("is_active", true).order("full_name"),
      places ? fetchPlaces() : Promise.resolve({ states: [] as string[] }),
    ]).then(([p, s, c, d, lv, t, f, u, pl]) => {
      if (!alive) return;
      const pipes = (p.data ?? []).filter((x) => !x.is_archived);
      const pipeName = new Map(pipes.map((x) => [x.id, x.name]));
      // stages grouped in pipeline order, then stage order
      const stages = pipes.flatMap((pp) =>
        (s.data ?? [])
          .filter((x) => !x.is_archived && x.pipeline_id === pp.id)
          .map((x) => ({
            id: x.id,
            label: `${pipeName.get(x.pipeline_id)} › ${x.label}`,
            pipelineId: x.pipeline_id,
            stage: x.label,
            isWon: x.is_won,
            isLost: x.is_lost,
          }))
      );
      const lookups = lv.data ?? [];
      setState({
        loaded: true,
        stages,
        pipelines: pipes.map((x) => ({ id: x.id, label: x.name })),
        cadences: (c.data ?? []).map((x) => ({ id: x.id, label: x.name, isDefault: x.is_default })),
        dispositions: (d.data ?? []).map((x) => ({ id: x.id, label: x.label })),
        taskTypes: lookups.filter((x) => x.category === "task_type").map((x) => x.label),
        tags: (t.data ?? []).map((x) => ({ label: x.label, deal_count: Number(x.deal_count), last_seen: x.last_seen })),
        leadSources: lookups.filter((x) => x.category === "lead_source").map((x) => ({ id: x.id, label: x.label })),
        temperatures: lookups.filter((x) => x.category === "lead_temperature").map((x) => ({ id: x.id, label: x.label })),
        industries: lookups.filter((x) => x.category === "industry").map((x) => ({ id: x.id, label: x.label })),
        services: lookups.filter((x) => x.category === "service").map((x) => ({ id: x.id, label: x.label })),
        customFields: f.data ?? [],
        users: (u.data ?? []).map((x) => ({ id: x.id, label: x.full_name, role: x.role })),
        states: pl.states,
      });
    });
    return () => {
      alive = false;
    };
  }, [places, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}
