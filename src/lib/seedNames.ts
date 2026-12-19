/**
 * Pipelines, stages, cadences, call outcomes and task types the app finds by
 * name (seeded in migration 0019). Settings can rename them; if one is renamed,
 * change it here too, or the feature that uses it quietly stops matching.
 * `supabase/tests/app_names.test.sql` checks the database still has every name.
 */
export const SEED = {
  /** Automation templates and the Lead quality chart. */
  salesPipeline: "Sales",
  stages: {
    qualified: "Qualified",
    negotiating: "Negotiating",
    won: "Won",
    nurture: "Nurture",
    notAFit: "Not a fit",
  },
  cadences: { standard: "Standard follow-up", drip: "Drip nurture" },
  dispositions: { notReady: "Talked – Not Ready" },
  /** Quick Add, CSV import, lead-sheet export and the dashboard's follow-up tile. */
  taskTypes: { followUp: "Follow Up" },
} as const;

/** How team roles read in the app; the stored values (0018) stay va / admin / owner. */
export const ROLE_LABELS: Record<string, string> = {
  va: "Team member",
  admin: "Admin",
  owner: "Owner",
};
