// Flat "lead sheet" CSV export that mirrors the import format, so a file this
// produces round-trips back through DealsImport with zero manual mapping.
// Headers exactly match what importDeals.autoMapColumn() recognizes; exact
// Stage/Temperature/Service/Pipeline labels, extra phones/emails, tags and
// custom fields are included so nothing is lossy (custom-field columns are
// matched by importDeals.matchCustomColumns()).
// One row per deal: a company with two deals appears twice, so re-importing
// with dedupe on keeps only its first row (turn dedupe off to restore a backup).
import Papa from "papaparse";
import { supabase } from "./supabase";
import type { Json } from "./database.types";
import {
  customHeader,
  customToCell,
  fetchFieldDefinitions,
  sortChannels,
  type FieldDefinition,
} from "./contacts";
import { SEED } from "./seedNames";

/** Import-compatible headers (see importDeals.autoMapColumn). */
export const LEAD_SHEET_HEADERS = [
  "Company",
  "Website",
  "Industry",
  "Employees",
  "Company Phone",
  "Address",
  "City",
  "State",
  "Zip",
  "Company LinkedIn",
  "Lead Source",
  "Full Name",
  "Job Title",
  "Phone",
  "Phone2",
  "Email",
  "LinkedIn",
  "Service",
  "One-Time Amount",
  "Monthly Amount",
  "Term (months)",
  "Budget",
  "Needs",
  "Campaign",
  "Last Touch Date",
  "Follow Up Date",
  "Notes",
  "Stage",
  "Temperature",
  "Pipeline",
  "Other Phones",
  "Other Emails",
  "Tags",
  "Contact Tags",
] as const;
// …followed by one "Company: / Contact: / Deal: <label>" column per active
// custom field (see leadSheetHeaders).

export function leadSheetHeaders(defs: FieldDefinition[]): string[] {
  return [...LEAD_SHEET_HEADERS, ...defs.filter((d) => !d.is_archived).map(customHeader)];
}

interface LabelRef {
  label: string;
}
interface TagLink {
  tag: LabelRef | null;
}
interface Channel {
  is_primary: boolean;
  created_at: string;
  deleted_at: string | null;
}

/** Shape leadSheet needs from a deal row (subset of the deals select). */
export interface LeadSheetDeal {
  id: string;
  one_time_amount: number | null;
  monthly_amount: number | null;
  term_months: number | null;
  budget: number | null;
  needs: string | null;
  campaign: string | null;
  last_contact_date: string | null;
  status_notes: string | null;
  custom_fields: Json;
  company: {
    name: string;
    website: string | null;
    employee_band: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    linkedin_url: string | null;
    custom_fields: Json;
    industry: LabelRef | null;
    lead_source: LabelRef | null;
  } | null;
  primary_contact: {
    full_name: string;
    job_title: string | null;
    linkedin_url: string | null;
    custom_fields: Json;
    contact_phones: (Channel & { raw: string })[];
    contact_emails: (Channel & { email: string })[];
    contact_tags: TagLink[];
  } | null;
  stage: LabelRef | null;
  pipeline: { name: string } | null;
  deal_tags: TagLink[];
  lead_temperature: LabelRef | null;
  service: LabelRef | null;
}

const num = (n: number | null) => (n == null ? "" : String(n));

const tagLabels = (links: TagLink[] | undefined) =>
  (links ?? []).map((l) => l.tag?.label).filter(Boolean).join("; ");

const customOf = (v: Json | undefined): Record<string, Json | undefined> =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

/** Pure flattener: deals + per-deal next-follow-up date → CSV row objects. */
export function buildLeadSheetRows(
  deals: LeadSheetDeal[],
  followUpByDeal: Record<string, string>,
  defs: FieldDefinition[] = []
): Record<string, string>[] {
  const activeDefs = defs.filter((d) => !d.is_archived);
  return deals.map((d) => {
    const c = d.company;
    const s = d.primary_contact;
    // primary first, then oldest — same order the contact card shows
    const phones = sortChannels((s?.contact_phones ?? []).filter((p) => !p.deleted_at)).map((p) => p.raw);
    const emails = sortChannels((s?.contact_emails ?? []).filter((m) => !m.deleted_at)).map((m) => m.email);
    const custom: Record<string, string> = {};
    for (const def of activeDefs) {
      const owner = def.entity === "contact" ? s?.custom_fields : def.entity === "company" ? c?.custom_fields : d.custom_fields;
      custom[customHeader(def)] = customToCell(def, customOf(owner)[def.key]);
    }
    return {
      Company: c?.name ?? "",
      Website: c?.website ?? "",
      Industry: c?.industry?.label ?? "",
      Employees: c?.employee_band ?? "",
      "Company Phone": c?.phone ?? "",
      Address: c?.address ?? "",
      City: c?.city ?? "",
      State: c?.state ?? "",
      Zip: c?.zip ?? "",
      "Company LinkedIn": c?.linkedin_url ?? "",
      "Lead Source": c?.lead_source?.label ?? "",
      "Full Name": s?.full_name ?? "",
      "Job Title": s?.job_title ?? "",
      Phone: phones[0] ?? "",
      Phone2: phones[1] ?? "",
      Email: emails[0] ?? "",
      LinkedIn: s?.linkedin_url ?? "",
      Service: d.service?.label ?? "",
      "One-Time Amount": num(d.one_time_amount),
      "Monthly Amount": num(d.monthly_amount),
      "Term (months)": num(d.term_months),
      Budget: num(d.budget),
      Needs: d.needs ?? "",
      Campaign: d.campaign ?? "",
      "Last Touch Date": d.last_contact_date ?? "",
      "Follow Up Date": followUpByDeal[d.id] ?? "",
      Notes: d.status_notes ?? "",
      Stage: d.stage?.label ?? "",
      Temperature: d.lead_temperature?.label ?? "",
      Pipeline: d.pipeline?.name ?? "",
      "Other Phones": phones.slice(2).join("; "),
      "Other Emails": emails.slice(1).join("; "),
      Tags: tagLabels(d.deal_tags),
      "Contact Tags": tagLabels(s?.contact_tags),
      ...custom,
    };
  });
}

const DEAL_SELECT = `id, one_time_amount, monthly_amount, term_months, budget, needs, campaign,
  last_contact_date, status_notes, custom_fields,
  company:companies!deals_company_id_fkey(name, website, employee_band, phone, address, city, state, zip,
    linkedin_url, custom_fields,
    industry:lookup_values!companies_industry_id_fkey(label),
    lead_source:lookup_values!companies_lead_source_id_fkey(label)),
  primary_contact:contacts!deals_primary_contact_id_fkey(full_name, job_title, linkedin_url, custom_fields,
    contact_phones(raw, is_primary, created_at, deleted_at),
    contact_emails(email, is_primary, created_at, deleted_at),
    contact_tags(tag:tags(label))),
  stage:pipeline_stages!deals_stage_id_fkey(label),
  pipeline:pipelines!deals_pipeline_id_fkey(name),
  deal_tags(tag:tags(label)),
  lead_temperature:lookup_values!deals_lead_temperature_id_fkey(label),
  service:lookup_values!deals_service_id_fkey(label)`;

/** PostgREST caps responses at 1000 rows — page through non-deleted deals. */
async function fetchAllDeals(): Promise<LeadSheetDeal[]> {
  const rows: LeadSheetDeal[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("deals")
      .select(DEAL_SELECT)
      .is("deleted_at", null)
      .order("updated_at", { ascending: false })
      .range(from, from + page - 1);
    if (error) throw new Error(`deals: ${error.message}`);
    rows.push(...((data ?? []) as unknown as LeadSheetDeal[]));
    if (!data || data.length < page) break;
  }
  return rows;
}

/** Earliest open Follow Up task due date per deal (one extra query, grouped
 *  client-side). Only open, dated Follow Up tasks count. */
async function fetchFollowUps(): Promise<Record<string, string>> {
  const { data: lu, error: luErr } = await supabase
    .from("lookup_values")
    .select("id")
    .eq("category", "task_type")
    .eq("label", SEED.taskTypes.followUp)
    .maybeSingle();
  if (luErr) throw new Error(`lookup_values: ${luErr.message}`);
  const followUpTypeId = lu?.id;
  if (!followUpTypeId) return {};

  const byDeal: Record<string, string> = {};
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("tasks")
      .select("deal_id, due_date")
      .eq("task_type_id", followUpTypeId)
      .eq("completed", false)
      .is("deleted_at", null)
      .not("due_date", "is", null)
      .not("deal_id", "is", null)
      .range(from, from + page - 1);
    if (error) throw new Error(`tasks: ${error.message}`);
    for (const t of data ?? []) {
      const id = t.deal_id as string;
      const due = t.due_date as string;
      if (!byDeal[id] || due < byDeal[id]) byDeal[id] = due;
    }
    if (!data || data.length < page) break;
  }
  return byDeal;
}

/** Fetch everything and return the lead sheet CSV plus its data-row count. */
export async function generateLeadSheet(): Promise<{ csv: string; rowCount: number }> {
  const [deals, followUps, defs] = await Promise.all([
    fetchAllDeals(),
    fetchFollowUps(),
    fetchFieldDefinitions(),
  ]);
  const rows = buildLeadSheetRows(deals, followUps, defs);
  const headers = leadSheetHeaders(defs);
  // escapeFormulae: a cell a stranger typed into a web form ("=HYPERLINK(…)")
  // opens as text, not a formula; the importer strips the guard (unescapeCell)
  // (a regex, not `true`: Papa's own pattern skips cells that contain a line break)
  const csv = Papa.unparse({ fields: headers, data: rows }, { columns: headers, escapeFormulae: /^[=+\-@\t\r]/ });
  return { csv, rowCount: rows.length };
}

/** yyyy-mm-dd in local time (avoids the UTC off-by-one of toISOString). */
export function leadSheetDateStamp(d: Date): string {
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mo}-${day}`;
}

export function leadSheetFileName(now = new Date()): string {
  return `lead-sheet-${leadSheetDateStamp(now)}.csv`;
}

/** Web delivery: generate + trigger a browser download. */
export async function downloadLeadSheetCsv(): Promise<{ rows: number; file: string }> {
  const { csv, rowCount } = await generateLeadSheet();
  const file = leadSheetFileName();
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { rows: rowCount, file };
}
