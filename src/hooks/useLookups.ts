import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";

export type LookupValue = Tables<"lookup_values">;

export type LookupCategory =
  | "pipeline_stage"
  | "service"
  | "industry"
  | "lead_temperature"
  | "lead_source"
  | "task_type"
  | "priority";

export type Lookups = Record<LookupCategory, LookupValue[]>;

const EMPTY: Lookups = {
  pipeline_stage: [],
  service: [],
  industry: [],
  lead_temperature: [],
  lead_source: [],
  task_type: [],
  priority: [],
};

export function useLookups() {
  const [lookups, setLookups] = useState<Lookups>(EMPTY);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase
      .from("lookup_values")
      .select("*")
      .eq("is_archived", false)
      .order("sort_order")
      .then(({ data }) => {
        if (data) {
          const grouped = { ...EMPTY };
          for (const row of data) {
            const cat = row.category as LookupCategory;
            grouped[cat] = [...(grouped[cat] ?? []), row];
          }
          setLookups(grouped);
        }
        setLoading(false);
      });
  }, []);

  return { lookups, loading };
}
