import type { DealBadges as Badges } from "../lib/deals";

const pill = "rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide";

/** Computed status badges from the deal_badges view (GHL "smart tags", but data-driven). */
export default function DealBadges({ badges, isParked }: { badges: Badges | null; isParked?: boolean }) {
  if (!badges && !isParked) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {isParked && <span className={`${pill} bg-slate-100 text-slate-500`}>Parked</span>}
      {badges?.needs_next_step && (
        <span className={`${pill} bg-red-50 text-red-700`} title="No open task and not parked/won/lost">
          No next step
        </span>
      )}
      {badges?.has_overdue_task && <span className={`${pill} bg-amber-50 text-amber-700`}>Overdue</span>}
      {badges?.is_stale && (
        <span className={`${pill} bg-orange-50 text-orange-700`} title="No touch in 14+ days">
          Stale
        </span>
      )}
      {badges?.is_new && <span className={`${pill} bg-sky-50 text-sky-700`}>New</span>}
    </span>
  );
}
