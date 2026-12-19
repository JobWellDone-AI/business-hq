import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import TextThread from "../../components/TextThread";
import type { TabProps } from "./DealDetail";

/** The deal's shared text thread: primary contact and co-owners can be texted. */
export default function TextsTab({ deal, lookups }: TabProps) {
  const [contactIds, setContactIds] = useState<string[]>(
    deal.primary_contact ? [deal.primary_contact.id] : []
  );

  useEffect(() => {
    supabase
      .from("deal_contacts")
      .select("contact_id")
      .eq("deal_id", deal.id)
      .then(({ data }) => {
        const ids = new Set<string>(deal.primary_contact ? [deal.primary_contact.id] : []);
        for (const r of data ?? []) ids.add(r.contact_id);
        setContactIds([...ids]);
      });
  }, [deal.id, deal.primary_contact]);

  return (
    <TextThread
      dealId={deal.id}
      contactIds={contactIds}
      merge={{
        contactName: deal.primary_contact?.full_name,
        company: deal.company?.name,
        city: deal.company?.city,
        service: lookups.service.find((l) => l.id === deal.service_id)?.label,
        state: deal.company?.state,
      }}
    />
  );
}
