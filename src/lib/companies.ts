// Companies (0019): organizations the business works with. People and deals can hang off them.
import { supabase } from "./supabase";
import type { Tables, TablesInsert } from "./database.types";

export type Company = Tables<"companies">;

export const EMPLOYEE_BANDS = ["1-9", "10-24", "25-49", "50-99", "100-249", "250+"] as const;
export const REVENUE_BANDS = ["<$500K", "$500K-$1M", "$1M-$5M", "$5M-$20M", "$20M+"] as const;
export const CONTACT_ROLES = [
  ["decision_maker", "Decision-maker"],
  ["champion", "Champion"],
  ["influencer", "Influencer"],
  ["gatekeeper", "Gatekeeper"],
  ["user", "User"],
  ["other", "Other"],
] as const;
export const roleLabel = (r: string | null | undefined) => CONTACT_ROLES.find(([k]) => k === r)?.[1] ?? null;

/** Same rule as the database's company_domain(): the dedupe key for websites. */
export function companyDomain(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\.|[/?#:].*$/g, "");
  return s || null;
}

/** Up to 20 live companies whose name or website contains the text. */
export async function searchCompanies(text: string): Promise<Pick<Company, "id" | "name" | "website" | "city" | "state">[]> {
  const q = text.trim().replace(/[%,()]/g, " ");
  let req = supabase.from("companies").select("id, name, website, city, state").is("deleted_at", null).order("name").limit(20);
  if (q) req = req.or(`name.ilike.%${q}%,website.ilike.%${q}%`);
  const { data, error } = await req;
  if (error) throw new Error(error.message);
  return data;
}

/** Create a company, or return the live one with the same website domain. */
export async function createCompany(row: TablesInsert<"companies">): Promise<{ id: string; existed: boolean }> {
  const domain = companyDomain(row.website);
  if (domain) {
    const { data } = await supabase.from("companies").select("id").eq("domain", domain).is("deleted_at", null).maybeSingle();
    if (data) return { id: data.id, existed: true };
  }
  const { data, error } = await supabase.from("companies").insert(row).select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id, existed: false };
}
