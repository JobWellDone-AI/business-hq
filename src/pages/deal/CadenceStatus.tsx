import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabase";

/** "On: Standard follow-up · step 4 of 21" for the deal header (one cadence at a time). */
export default function CadenceStatus({ dealId, refresh }: { dealId: string; refresh: unknown }) {
  const [s, setS] = useState<{ name: string; step: number; steps: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void supabase
      .from("cadence_enrollments")
      .select("current_step_no, cadence:cadences!cadence_enrollments_cadence_id_fkey(id, name)")
      .eq("deal_id", dealId)
      .eq("status", "active")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(async ({ data }) => {
        const row = data as unknown as { current_step_no: number; cadence: { id: string; name: string } | null } | null;
        if (!row?.cadence) return alive && setS(null);
        const { count } = await supabase
          .from("cadence_steps")
          .select("id", { count: "exact", head: true })
          .eq("cadence_id", row.cadence.id);
        if (alive) setS({ name: row.cadence.name, step: row.current_step_no, steps: count ?? 0 });
      });
    return () => {
      alive = false;
    };
  }, [dealId, refresh]);

  if (!s) return null;
  return (
    <Link
      to="/automations?tab=cadences"
      className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
      title="Starting another cadence replaces this one"
    >
      On: {s.name} · step {s.step} of {s.steps}
    </Link>
  );
}
