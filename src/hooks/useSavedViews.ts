import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Json, Tables } from "../lib/database.types";
import { parseFilters, type ViewFilters } from "../lib/filters";

export type SavedViewRow = Tables<"saved_views">;
export interface SavedView extends Omit<SavedViewRow, "filters"> {
  filters: ViewFilters;
}

/** Saved deal views (smart lists). `available` is false until migration 0006 is applied. */
export function useSavedViews(entity: "deal" | "contact" = "deal") {
  const [views, setViews] = useState<SavedView[]>([]);
  const [available, setAvailable] = useState(true);

  const reload = useCallback(async () => {
    const { data, error } = await supabase
      .from("saved_views")
      .select("*")
      .eq("entity", entity)
      .is("deleted_at", null)
      .order("sort_order")
      .order("name");
    if (error) {
      setAvailable(false);
      return;
    }
    setViews(data.map((v) => ({ ...v, filters: parseFilters(v.filters) })));
  }, [entity]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function save(
    view: { id?: string; name: string; filters: ViewFilters; pipeline_id: string | null },
    userId: string | undefined
  ): Promise<string> {
    const filters = view.filters as unknown as Json;
    if (view.id) {
      const { error } = await supabase
        .from("saved_views")
        .update({ name: view.name, filters, pipeline_id: view.pipeline_id, updated_by: userId })
        .eq("id", view.id);
      if (error) throw new Error(error.message);
      await reload();
      return view.id;
    }
    const { data, error } = await supabase
      .from("saved_views")
      .insert({
        entity,
        name: view.name,
        filters,
        pipeline_id: view.pipeline_id,
        sort_order: (views.at(-1)?.sort_order ?? 0) + 10,
        created_by: userId,
        updated_by: userId,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    await reload();
    return data.id;
  }

  async function remove(id: string, userId: string | undefined) {
    const { error } = await supabase
      .from("saved_views")
      .update({ deleted_at: new Date().toISOString(), updated_by: userId })
      .eq("id", id);
    if (error) throw new Error(error.message);
    await reload();
  }

  return { views, available, reload, save, remove };
}
