import { supabase } from "./supabase";
import type { Tables, Views } from "./database.types";

export type Deal = Tables<"deals">;
export type Task = Tables<"tasks">;
export type DealBadges = Views<"deal_badges">;

/** PostgREST caps a response at 1000 rows; page until a short page comes back. */
const PAGE = 1000;

interface LabelRef {
  id: string;
  label: string;
}
interface StageRef extends LabelRef {
  is_won: boolean;
  is_lost: boolean;
}
export interface DealTagRef {
  tag: { id: string; label: string; color: string | null } | null;
}
interface ContactRef {
  id: string;
  full_name: string;
  job_title: string | null;
  primary_phone: string | null;
  email: string | null;
  mailing_address: string | null;
}
export interface CompanyRef {
  id: string;
  name: string;
  website: string | null;
  city: string | null;
  state: string | null;
  industry: LabelRef | null;
}

export interface DealListRow extends Deal {
  primary_contact: ContactRef | null;
  company: CompanyRef | null;
  stage: StageRef | null;
  deal_tags: DealTagRef[];
  service: LabelRef | null;
  lead_temperature: LabelRef | null;
  tasks: Pick<Task, "id" | "title" | "due_date" | "completed" | "deleted_at">[];
  /** Proposal rows (ids only), for "has received a proposal". */
  proposals: { id: string }[];
  /** From the deal_badges view; null until 0006 is applied or for brand-new rows. */
  badges: DealBadges | null;
}

export interface DealDetailRow extends Deal {
  primary_contact: Tables<"contacts"> | null;
  company: (Tables<"companies"> & { industry: LabelRef | null }) | null;
  stage: StageRef | null;
  pipeline: { id: string; name: string; is_default: boolean } | null;
  tasks: Pick<Task, "id" | "title" | "due_date" | "completed" | "deleted_at">[];
}

const LIST_SELECT = `*,
  primary_contact:contacts!deals_primary_contact_id_fkey(id, full_name, job_title, primary_phone, email, mailing_address),
  company:companies!deals_company_id_fkey(id, name, website, city, state,
    industry:lookup_values!companies_industry_id_fkey(id, label)),
  stage:pipeline_stages!deals_stage_id_fkey(id, label, is_won, is_lost),
  deal_tags(tag:tags(id, label, color)),
  service:lookup_values!deals_service_id_fkey(id, label),
  lead_temperature:lookup_values!deals_lead_temperature_id_fkey(id, label),
  tasks(id, title, due_date, completed, deleted_at),
  proposals!proposals_deal_id_fkey(id)`;

export async function fetchDealsList(): Promise<DealListRow[]> {
  const rows: Omit<DealListRow, "badges">[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("deals")
      .select(LIST_SELECT)
      .is("deleted_at", null)
      // newest first by date added, like GHL's board (imports keep GHL's dates)
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data as unknown as Omit<DealListRow, "badges">[]));
    if (data.length < PAGE) break;
  }
  const badges = await fetchBadges();
  return rows.map((r) => ({ ...r, badges: badges.get(r.id) ?? null }));
}

/** Badges for every live deal, keyed by deal id. Empty if 0006 isn't applied yet. */
async function fetchBadges(): Promise<Map<string, DealBadges>> {
  const map = new Map<string, DealBadges>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("deal_badges")
      .select("*")
      .order("deal_id")
      .range(from, from + PAGE - 1);
    if (error) {
      console.warn("deal_badges unavailable (migration 0006 not applied?):", error.message);
      return map;
    }
    for (const b of data) map.set(b.deal_id, b);
    if (data.length < PAGE) break;
  }
  return map;
}

const DETAIL_SELECT = `*,
  primary_contact:contacts!deals_primary_contact_id_fkey(*),
  company:companies!deals_company_id_fkey(*, industry:lookup_values!companies_industry_id_fkey(id, label)),
  stage:pipeline_stages!deals_stage_id_fkey(id, label, is_won, is_lost),
  pipeline:pipelines!deals_pipeline_id_fkey(id, name, is_default),
  tasks(id, title, due_date, completed, deleted_at)`;

export async function fetchDealDetail(id: string): Promise<DealDetailRow> {
  const { data, error } = await supabase
    .from("deals")
    .select(DETAIL_SELECT)
    .eq("id", id)
    .single();
  if (error) throw new Error(error.message);
  return data as unknown as DealDetailRow;
}

/** Earliest-due incomplete task, nulls-last. */
export function nextTask(
  tasks: DealListRow["tasks"]
): DealListRow["tasks"][number] | null {
  const open = tasks.filter((t) => !t.completed && !t.deleted_at);
  if (open.length === 0) return null;
  return open.sort((a, b) => {
    if (!a.due_date && !b.due_date) return 0;
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date.localeCompare(b.due_date);
  })[0];
}

/** The few deal fields a label needs: embed with `deal:deals!<fk>(${DEAL_LABEL_FIELDS})`. */
export const DEAL_LABEL_FIELDS = `id, company:companies!deals_company_id_fkey(name, city, state),
  primary_contact:contacts!deals_primary_contact_id_fkey(full_name)`;

export interface DealLabelRef {
  id: string;
  company: { name: string; city: string | null; state: string | null } | null;
  primary_contact: { full_name: string } | null;
}

/** "Smith Plumbing — Jane Smith" (company first; either part may be missing). */
export function dealLabel(d: Pick<DealLabelRef, "company" | "primary_contact"> | null | undefined): string {
  const parts = [d?.company?.name, d?.primary_contact?.full_name].filter(Boolean);
  return parts.length ? parts.join(" — ") : "Unnamed deal";
}

/** "Nashville, TN" from the deal's company, or "". */
export function dealPlace(d: Pick<DealLabelRef, "company"> | null | undefined): string {
  return [d?.company?.city, d?.company?.state].filter(Boolean).join(", ");
}
