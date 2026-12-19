import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { small } from "./ui";
import { DEAL_LABEL_FIELDS, dealLabel, dealPlace, type DealLabelRef } from "../../lib/deals";

export interface DealHit {
  id: string;
  name: string;
  where: string;
}

/** Find a deal by company or contact name. */
export default function DealSearch({ onPick, placeholder = "Company or contact name…" }: { onPick: (d: DealHit) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<DealHit[]>([]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      const like = `%${term.replace(/[%_]/g, "")}%`;
      const [companies, contacts] = await Promise.all([
        supabase.from("companies").select("id").ilike("name", like).is("deleted_at", null).limit(15),
        supabase.from("contacts").select("id").ilike("full_name", like).is("deleted_at", null).limit(15),
      ]);
      const companyIds = (companies.data ?? []).map((c) => c.id);
      const contactIds = (contacts.data ?? []).map((c) => c.id);
      const none = Promise.resolve({ data: [] });
      const [byCompany, byContact] = await Promise.all([
        companyIds.length
          ? supabase.from("deals").select(DEAL_LABEL_FIELDS).in("company_id", companyIds).is("deleted_at", null).limit(15)
          : none,
        contactIds.length
          ? supabase.from("deals").select(DEAL_LABEL_FIELDS).in("primary_contact_id", contactIds).is("deleted_at", null).limit(15)
          : none,
      ]);
      if (!alive) return;
      const seen = new Set<string>();
      const rows = [...(byCompany.data ?? []), ...(byContact.data ?? [])] as unknown as DealLabelRef[];
      setHits(
        rows
          .filter((d) => !seen.has(d.id) && seen.add(d.id))
          .map((d) => ({ id: d.id, name: dealLabel(d), where: dealPlace(d) }))
      );
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="relative">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className={`${small} w-64`} />
      {hits.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-64 w-80 overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-lg">
          {hits.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(h);
                  setQ("");
                  setHits([]);
                }}
                className="block w-full px-3 py-1.5 text-left hover:bg-slate-50"
              >
                {h.name}
                <span className="ml-2 text-xs text-slate-400">{h.where}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
