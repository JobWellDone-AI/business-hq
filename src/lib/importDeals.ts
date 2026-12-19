// CSV lead-import engine: (company →) contact → deal rows, dedupe, bulk inserts.
// A row needs a company or a person; person-only rows are deduped by email, phone, then name.
import { supabase } from "./supabase";
import type { Json, TablesInsert } from "./database.types";
import type { Lookups } from "../hooks/useLookups";
import type { PipelineData } from "../hooks/usePipelines";
import { companyDomain, EMPLOYEE_BANDS } from "./companies";
import {
  cellToCustom,
  customHeader,
  normalizePhone,
  splitList,
  type FieldDefinition,
} from "./contacts";
import { SEED } from "./seedNames";

export const TARGETS = [
  { key: "company", label: "Company name" },
  { key: "website", label: "Website (dedupe key)" },
  { key: "industry", label: "Industry (exact label)" },
  { key: "employees", label: "Employees (band, e.g. 10-24)" },
  { key: "company_phone", label: "Company phone" },
  { key: "address", label: "Street address" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "zip", label: "Zip" },
  { key: "company_linkedin", label: "Company LinkedIn" },
  { key: "lead_source", label: "Lead source (exact label)" },
  { key: "first_name", label: "First Name → contact" },
  { key: "last_name", label: "Last Name → contact" },
  { key: "full_name", label: "Full name → contact" },
  { key: "job_title", label: "Job title → contact" },
  { key: "phone", label: "Phone → contact" },
  { key: "secondary_phone", label: "Phone 2 → contact" },
  { key: "email", label: "Email → contact" },
  { key: "contact_linkedin", label: "LinkedIn → contact" },
  { key: "service", label: "Service (exact label)" },
  { key: "one_time_amount", label: "One-time amount" },
  { key: "monthly_amount", label: "Monthly amount" },
  { key: "term_months", label: "Term (months)" },
  { key: "budget", label: "Budget" },
  { key: "needs", label: "Needs" },
  { key: "campaign", label: "Campaign / list" },
  { key: "last_touch", label: "Last contact date" },
  { key: "follow_up", label: "Follow-up date → Task" },
  { key: "notes", label: "Notes" },
  { key: "stage_raw", label: "Stage (exact label)" },
  { key: "temp_raw", label: "Temperature (exact label)" },
  { key: "pipeline_raw", label: "Pipeline (exact name)" },
  { key: "other_phones", label: "More phones → contact (; separated)" },
  { key: "other_emails", label: "More emails → contact (; separated)" },
  { key: "tags", label: "Deal tags (; separated)" },
  { key: "contact_tags", label: "Contact tags (; separated)" },
] as const;

export type TargetKey = (typeof TARGETS)[number]["key"];
export type ColumnMapping = Record<TargetKey, number>; // -1 = unmapped

/** header-name → target auto-detection (covers the lead-sheet export and common list exports) */
export function autoMapColumn(header: string): TargetKey | null {
  const h = header.trim().toLowerCase();
  const table: Record<string, TargetKey> = {
    company: "company",
    "company name": "company",
    business: "company",
    "business name": "company",
    organization: "company",
    website: "website",
    "company website": "website",
    domain: "website",
    url: "website",
    industry: "industry",
    employees: "employees",
    "employee count": "employees",
    "company phone": "company_phone",
    address: "address",
    "street address": "address",
    city: "city",
    state: "state",
    zip: "zip",
    "zip code": "zip",
    "postal code": "zip",
    "company linkedin": "company_linkedin",
    "lead source": "lead_source",
    source: "lead_source",
    "first name": "first_name",
    "last name": "last_name",
    name: "full_name",
    "full name": "full_name",
    "contact name": "full_name",
    title: "job_title",
    "job title": "job_title",
    phone: "phone",
    "phone number": "phone",
    "direct phone": "phone",
    mobile: "phone",
    phone2: "secondary_phone",
    email: "email",
    "email address": "email",
    linkedin: "contact_linkedin",
    "linkedin url": "contact_linkedin",
    "contact linkedin": "contact_linkedin",
    service: "service",
    "one-time amount": "one_time_amount",
    "one time amount": "one_time_amount",
    amount: "one_time_amount",
    price: "one_time_amount",
    "setup fee": "one_time_amount",
    "monthly amount": "monthly_amount",
    "monthly fee": "monthly_amount",
    "term (months)": "term_months",
    term: "term_months",
    budget: "budget",
    needs: "needs",
    "pain points": "needs",
    campaign: "campaign",
    "campaign / list": "campaign",
    "last touch date": "last_touch",
    "last contact date": "last_touch",
    "follow up date": "follow_up",
    notes: "notes",
    stage: "stage_raw",
    temperature: "temp_raw",
    pipeline: "pipeline_raw",
    "other phones": "other_phones",
    "other emails": "other_emails",
    tags: "tags",
    "deal tags": "tags",
    "contact tags": "contact_tags",
  };
  return table[h] ?? null;
}

export function parseMoneyCell(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (cleaned === "" || cleaned === "-") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** Accepts yyyy-mm-dd, m/d/yy, m/d/yyyy (with optional trailing time,
 *  e.g. "09/16/25 9:25 PM") → yyyy-mm-dd, else null */
export function parseDateCell(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s|$)/);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    const mo = String(Number(m[1])).padStart(2, "0");
    const day = String(Number(m[2])).padStart(2, "0");
    if (Number(m[1]) > 12 || Number(m[2]) > 31) return null;
    return `${year}-${mo}-${day}`;
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  return null;
}

/** Dedupe key for a person with no company: email, else phone, else name. */
export function personKey(name: string, email: string | null | undefined, phone: string | null | undefined): string {
  const e = (email ?? "").trim().toLowerCase();
  if (e) return `e:${e}`;
  const p = phone ? normalizePhone(phone) ?? phone.replace(/\D/g, "") : "";
  if (p) return `p:${p}`;
  return `n:${name.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/** Dedupe key for a company: its website domain, else its name (lowercased, spaces collapsed). */
export function companyKey(name: string, website: string | null | undefined): string {
  const d = companyDomain(website);
  return d ? `d:${d}` : `n:${name.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

export interface ImportSummary {
  companiesCreated: number;
  dealsCreated: number;
  contactsCreated: number;
  tasksCreated: number;
  skippedDuplicates: { row: number; company: string; why: string }[];
  /** Rows with neither a company nor a person's name. */
  skippedNoName: number[];
  /** Labels in Industry / Service / Stage… columns that matched nothing (kept in deal notes). */
  unknownLabels: Record<string, number>;
  errors: string[];
}

export interface PreparedRow {
  rowNum: number;
  /** null for a person with no company (or when USE_COMPANIES is off). */
  company: TablesInsert<"companies"> | null;
  contact: TablesInsert<"contacts"> | null;
  deal: TablesInsert<"deals">;
  tasks: Omit<TablesInsert<"tasks">, "deal_id">[];
  /** Phones/emails beyond Phone, Phone2 and Email (contact rows only). */
  extraPhones: string[];
  extraEmails: string[];
  dealTags: string[];
  contactTags: string[];
}

/** A file column that feeds one custom field. */
export interface CustomColumn {
  def: FieldDefinition;
  index: number;
}

/** Find custom-field columns by header: "Company: / Contact: / Deal: <label>"
 *  (what the lead-sheet export writes), or the same prefix with the field key. */
export function matchCustomColumns(headers: string[], defs: FieldDefinition[]): CustomColumn[] {
  const out: CustomColumn[] = [];
  headers.forEach((h, index) => {
    const norm = h.trim().toLowerCase();
    const def = defs.find(
      (d) => customHeader(d).toLowerCase() === norm || `${d.entity}: ${d.key}` === norm
    );
    if (def && !out.some((c) => c.def.id === def.id)) out.push({ def, index });
  });
  return out;
}

const CHUNK = 200;

function emptySummary(): ImportSummary {
  return {
    companiesCreated: 0,
    dealsCreated: 0,
    contactsCreated: 0,
    tasksCreated: 0,
    skippedDuplicates: [],
    skippedNoName: [],
    unknownLabels: {},
    errors: [],
  };
}

export interface ImportOptions {
  /** When false, every row imports even if its company already exists (each
   *  row still gets its own company record). Default true: a row whose company
   *  (website domain, else name) is already in the CRM or earlier in the file
   *  is skipped, so re-running a file is safe. */
  dedupe?: boolean;
  /** Company keys (see companyKey) already in the DB (dedupe mode only). */
  existingCompanies?: Set<string>;
  /** Person keys (see personKey) already in the DB (dedupe mode only). */
  existingPeople?: Set<string>;
  /** false = ignore company columns: every row is a person (brand.ts USE_COMPANIES). Default true. */
  useCompanies?: boolean;
  /** Custom-field columns detected in the file (see matchCustomColumns). */
  customColumns?: CustomColumn[];
}

/** Pure classification: raw CSV rows + a column mapping → insert-ready
 *  company/contact/deal/task records plus a summary. No I/O, so it is safe to
 *  dry-run. Lookup columns match exact labels (what the lead-sheet export writes). */
export function prepareRows(
  rows: string[][],
  mapping: ColumnMapping,
  lookups: Lookups,
  pipes: PipelineData,
  userId: string,
  opts: ImportOptions = {}
): { prepared: PreparedRow[]; summary: ImportSummary } {
  const dedupe = opts.dedupe ?? true;
  const summary = emptySummary();

  const byLabel = (cat: keyof Lookups, label: string) =>
    lookups[cat].find((l) => l.label.toLowerCase() === label.toLowerCase())?.id ?? null;
  const pipelineByName = (name: string) =>
    pipes.pipelines.find((p) => p.name.toLowerCase() === name.toLowerCase()) ?? null;
  const stageIn = (pipelineId: string | undefined, label: string) =>
    pipes.stagesOf(pipelineId).find((s) => s.label.toLowerCase() === label.toLowerCase()) ?? null;

  const followUpTypeId = byLabel("task_type", SEED.taskTypes.followUp);
  const seen = new Set(opts.existingCompanies ?? []);
  const seenPeople = new Set(opts.existingPeople ?? []);
  const useCompanies = opts.useCompanies ?? true;

  const cell = (row: string[], key: TargetKey): string => {
    const idx = mapping[key];
    return idx >= 0 ? (row[idx] ?? "").trim() : "";
  };

  const prepared: PreparedRow[] = [];
  rows.forEach((row, i) => {
    const rowNum = i + 2; // 1-based + header row
    if (row.every((c) => !c || !c.trim())) return;

    const companyName = useCompanies ? cell(row, "company") : "";
    const website = cell(row, "website");
    const fullName =
      cell(row, "full_name") || [cell(row, "first_name"), cell(row, "last_name")].filter(Boolean).join(" ").trim();
    const phone = cell(row, "phone");
    const phone2 = cell(row, "secondary_phone");
    const email = cell(row, "email");
    if (!companyName && !fullName) {
      summary.skippedNoName.push(rowNum);
      return;
    }
    if (dedupe) {
      if (companyName) {
        const key = companyKey(companyName, website);
        if (seen.has(key)) {
          summary.skippedDuplicates.push({
            row: rowNum,
            company: companyName,
            why: key.startsWith("d:") ? `website ${key.slice(2)} already exists` : "same company name already exists",
          });
          return;
        }
        seen.add(key);
      } else {
        const key = personKey(fullName, email, phone);
        if (seenPeople.has(key)) {
          summary.skippedDuplicates.push({
            row: rowNum,
            company: fullName,
            why: key.startsWith("e:") ? `email ${key.slice(2)} already exists`
              : key.startsWith("p:") ? "same phone already exists" : "same name already exists",
          });
          return;
        }
        seenPeople.add(key);
      }
    }

    const noteParts: string[] = [];
    const notes = cell(row, "notes");
    if (notes) noteParts.push(notes);
    // a label that matches no lookup is kept in notes and reported, never lost
    const lookup = (cat: keyof Lookups, target: TargetKey, label: string) => {
      const raw = cell(row, target);
      if (!raw) return null;
      const id = byLabel(cat, raw);
      if (!id) {
        const k = `${label}: ${raw}`;
        summary.unknownLabels[k] = (summary.unknownLabels[k] ?? 0) + 1;
        noteParts.push(k);
      }
      return id;
    };
    const money = (target: TargetKey, label: string) => {
      const raw = cell(row, target);
      const n = parseMoneyCell(raw);
      if (raw && n === null) noteParts.push(`${label}: ${raw}`);
      return n;
    };

    const employees = cell(row, "employees");
    const band = (EMPLOYEE_BANDS as readonly string[]).includes(employees) ? employees : null;
    if (employees && !band) noteParts.push(`Employees: ${employees}`);

    const companyCustom: Record<string, Json> = {};
    const contactCustom: Record<string, Json> = {};
    const dealCustom: Record<string, Json> = {};
    for (const { def, index } of opts.customColumns ?? []) {
      const v = cellToCustom(def, (row[index] ?? "").toString(), parseDateCell);
      if (v === undefined) continue;
      (def.entity === "company" ? companyCustom : def.entity === "contact" ? contactCustom : dealCustom)[def.key] = v;
    }

    const company: TablesInsert<"companies"> | null = !companyName ? null : {
      name: companyName,
      website: website || null,
      industry_id: lookup("industry", "industry", "Industry"),
      employee_band: band,
      phone: cell(row, "company_phone") || null,
      address: cell(row, "address") || null,
      city: cell(row, "city") || null,
      state: cell(row, "state").toUpperCase() || null,
      zip: cell(row, "zip") || null,
      linkedin_url: cell(row, "company_linkedin") || null,
      lead_source_id: lookup("lead_source", "lead_source", "Lead source"),
      custom_fields: companyCustom,
      created_by: userId,
      updated_by: userId,
    };

    // with no company, the address columns describe the person
    const personAddress = company
      ? null
      : [cell(row, "address"), cell(row, "city"), [cell(row, "state").toUpperCase(), cell(row, "zip")].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(", ") || null;
    const contact: TablesInsert<"contacts"> | null = fullName
      ? {
          full_name: fullName,
          job_title: cell(row, "job_title") || null,
          primary_phone: phone || null,
          secondary_phone: phone2 || null,
          email: email || null,
          linkedin_url: cell(row, "contact_linkedin") || null,
          mailing_address: personAddress,
          lead_source_id: company ? null : lookup("lead_source", "lead_source", "Lead source"),
          custom_fields: contactCustom,
          created_by: userId,
          updated_by: userId,
        }
      : null;

    // Pipeline by exact name, else the default; stage by exact label in it, else its entry stage.
    const rawPipeline = cell(row, "pipeline_raw");
    const rawStage = cell(row, "stage_raw");
    const pipeline = (rawPipeline ? pipelineByName(rawPipeline) : null) ?? pipes.defaultPipeline;
    const stage = (rawStage ? stageIn(pipeline?.id, rawStage) : null) ?? pipes.entryStage(pipeline?.id);
    if (rawStage && stage?.label.toLowerCase() !== rawStage.toLowerCase()) {
      const k = `Stage: ${rawStage}`;
      summary.unknownLabels[k] = (summary.unknownLabels[k] ?? 0) + 1;
      noteParts.push(k);
    }
    const termRaw = cell(row, "term_months");
    const term = termRaw ? Number.parseInt(termRaw, 10) : NaN;

    const deal: TablesInsert<"deals"> = {
      service_id: lookup("service", "service", "Service"),
      lead_temperature_id: lookup("lead_temperature", "temp_raw", "Temperature"),
      one_time_amount: money("one_time_amount", "One-time amount"),
      monthly_amount: money("monthly_amount", "Monthly amount"),
      term_months: Number.isFinite(term) ? term : null,
      budget: money("budget", "Budget"),
      needs: cell(row, "needs") || null,
      campaign: cell(row, "campaign") || null,
      last_contact_date: parseDateCell(cell(row, "last_touch")),
      pipeline_id: pipeline?.id ?? null,
      stage_id: stage?.id ?? null,
      // always set, even when empty: in a bulk insert PostgREST sends a key that
      // some rows lack as NULL, which the NOT NULL column would reject
      custom_fields: dealCustom,
      created_by: userId,
      updated_by: userId,
    };
    deal.status_notes = noteParts.length ? noteParts.join(" | ") : null;

    const tasks: PreparedRow["tasks"] = [];
    const followUp = parseDateCell(cell(row, "follow_up"));
    if (followUp) {
      tasks.push({ title: "Follow Up", task_type_id: followUpTypeId, due_date: followUp, created_by: userId, updated_by: userId });
    }

    // extra channels: skip repeats of Phone / Phone2 / Email (a duplicate
    // would fail the contact's unique-phone index and the whole chunk insert)
    const seenPhones = new Set([phone, phone2].filter(Boolean).map((p) => normalizePhone(p) ?? p));
    const extraPhones: string[] = [];
    for (const p of splitList(cell(row, "other_phones"))) {
      const k = normalizePhone(p) ?? p;
      if (!seenPhones.has(k)) {
        seenPhones.add(k);
        extraPhones.push(p);
      }
    }
    const seenEmails = new Set([email.toLowerCase()].filter(Boolean));
    const extraEmails: string[] = [];
    for (const m of splitList(cell(row, "other_emails"))) {
      const k = m.toLowerCase();
      if (!seenEmails.has(k)) {
        seenEmails.add(k);
        extraEmails.push(k);
      }
    }

    prepared.push({
      rowNum,
      company,
      contact,
      deal,
      tasks,
      extraPhones: contact ? extraPhones : [],
      extraEmails: contact ? extraEmails : [],
      dealTags: splitList(cell(row, "tags")),
      contactTags: contact ? splitList(cell(row, "contact_tags")) : [],
    });
  });

  return { prepared, summary };
}

/** Tag label (lowercased) → id, creating any labels that don't exist yet. */
async function resolveTags(labels: string[], userId: string): Promise<Map<string, string>> {
  const { data, error } = await supabase.from("tags").select("id, label");
  if (error) throw new Error(`tags: ${error.message}`);
  const map = new Map((data ?? []).map((t) => [t.label.toLowerCase(), t.id]));
  const missing = [...new Map(labels.map((l) => [l.toLowerCase(), l])).entries()]
    .filter(([k]) => !map.has(k))
    .map(([, l]) => ({ label: l, created_by: userId, updated_by: userId }));
  if (missing.length > 0) {
    const { data: created, error: cErr } = await supabase.from("tags").insert(missing).select("id, label");
    if (cErr) throw new Error(`tags: ${cErr.message}`);
    for (const t of created ?? []) map.set(t.label.toLowerCase(), t.id);
  }
  return map;
}

/** Keys of every live person (email, phone and name), paged past PostgREST's 1000-row cap. */
async function fetchPersonKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("contacts")
      .select("full_name, contact_emails(email), contact_phones(phone_e164, raw)")
      .is("deleted_at", null)
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    for (const c of data) {
      keys.add(personKey(c.full_name, null, null));
      for (const e of c.contact_emails ?? []) keys.add(personKey(c.full_name, e.email, null));
      for (const p of c.contact_phones ?? []) keys.add(personKey(c.full_name, null, p.phone_e164 ?? p.raw));
    }
    if (data.length < page) break;
  }
  return keys;
}

/** Keys of every live company, paged past PostgREST's 1000-row cap. */
async function fetchCompanyKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("companies")
      .select("name, website")
      .is("deleted_at", null)
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    // a company with a website is matched by domain AND by name
    for (const c of data) {
      keys.add(companyKey(c.name, c.website));
      keys.add(companyKey(c.name, null));
    }
    if (data.length < page) break;
  }
  return keys;
}

export async function runImport(
  rows: string[][],
  mapping: ColumnMapping,
  lookups: Lookups,
  pipes: PipelineData,
  userId: string,
  onProgress: (done: number, total: number) => void,
  opts: ImportOptions = {}
): Promise<ImportSummary> {
  const dedupe = opts.dedupe ?? true;

  let existingCompanies: Set<string> | undefined;
  let existingPeople: Set<string> | undefined;
  if (dedupe) {
    try {
      [existingCompanies, existingPeople] = await Promise.all([fetchCompanyKeys(), fetchPersonKeys()]);
    } catch (e) {
      const s = emptySummary();
      s.errors.push(`Could not load existing records: ${(e as Error).message}`);
      return s;
    }
  }

  const { prepared, summary } = prepareRows(rows, mapping, lookups, pipes, userId, {
    dedupe,
    existingCompanies,
    existingPeople,
    useCompanies: opts.useCompanies,
    customColumns: opts.customColumns,
  });

  let tagIds = new Map<string, string>();
  const allTags = prepared.flatMap((p) => [...p.dealTags, ...p.contactTags]);
  if (allTags.length > 0) {
    try {
      tagIds = await resolveTags(allTags, userId);
    } catch (e) {
      summary.errors.push((e as Error).message);
    }
  }
  const tagIdsFor = (labels: string[]) =>
    [...new Set(labels.map((l) => tagIds.get(l.toLowerCase())).filter(Boolean))] as string[];

  // ---- bulk insert in chunks: companies → contacts → deals → tasks ----
  const total = prepared.length;
  let done = 0;

  for (let start = 0; start < prepared.length; start += CHUNK) {
    const chunk = prepared.slice(start, start + CHUNK);
    const span = `Rows ${chunk[0].rowNum}–${chunk[chunk.length - 1].rowNum}`;

    const companyRows = chunk.filter((p) => p.company);
    if (companyRows.length > 0) {
      const { data: companyIds, error: coErr } = await supabase
        .from("companies")
        .insert(companyRows.map((p) => p.company!))
        .select("id");
      if (coErr) {
        summary.errors.push(`${span}: company insert failed — ${coErr.message}`);
        continue;
      }
      summary.companiesCreated += companyIds.length;
      companyRows.forEach((p, j) => {
        p.deal.company_id = companyIds[j].id;
        if (p.contact) p.contact.company_id = companyIds[j].id;
      });
    }

    const contactRows = chunk.filter((p) => p.contact);
    if (contactRows.length > 0) {
      const { data: contactIds, error } = await supabase
        .from("contacts")
        .insert(contactRows.map((p) => p.contact!))
        .select("id");
      if (error) {
        summary.errors.push(`${span}: contact insert failed — ${error.message}`);
        continue;
      }
      contactRows.forEach((p, j) => {
        p.deal.primary_contact_id = contactIds[j].id;
      });
      summary.contactsCreated += contactIds.length;

      // Phone / Phone2 / Email were copied into contact_phones/contact_emails
      // by the contacts trigger; add the extra ones and contact tags here.
      const extraPhones: TablesInsert<"contact_phones">[] = [];
      const extraEmails: TablesInsert<"contact_emails">[] = [];
      const contactTags: TablesInsert<"contact_tags">[] = [];
      contactRows.forEach((p, j) => {
        const contact_id = contactIds[j].id;
        for (const raw of p.extraPhones)
          extraPhones.push({ contact_id, raw, phone_e164: normalizePhone(raw), source: "import", created_by: userId, updated_by: userId });
        for (const email of p.extraEmails)
          extraEmails.push({ contact_id, email, source: "import", created_by: userId, updated_by: userId });
        for (const tag_id of tagIdsFor(p.contactTags)) contactTags.push({ contact_id, tag_id, created_by: userId });
      });
      const childErrs = await Promise.all([
        extraPhones.length ? supabase.from("contact_phones").insert(extraPhones) : null,
        extraEmails.length ? supabase.from("contact_emails").insert(extraEmails) : null,
        contactTags.length ? supabase.from("contact_tags").insert(contactTags) : null,
      ]);
      for (const r of childErrs)
        if (r?.error) summary.errors.push(`${span}: extra phones/emails/tags failed — ${r.error.message}`);
    }

    const { data: dealIds, error: dealErr } = await supabase
      .from("deals")
      .insert(chunk.map((p) => p.deal))
      .select("id");
    if (dealErr) {
      summary.errors.push(`${span}: deal insert failed — ${dealErr.message}`);
      continue;
    }
    summary.dealsCreated += dealIds.length;

    const taskRows: TablesInsert<"tasks">[] = [];
    const dealTags: TablesInsert<"deal_tags">[] = [];
    chunk.forEach((p, j) => {
      for (const t of p.tasks) taskRows.push({ ...t, deal_id: dealIds[j].id, contact_id: p.deal.primary_contact_id ?? null });
      for (const tag_id of tagIdsFor(p.dealTags)) dealTags.push({ deal_id: dealIds[j].id, tag_id, created_by: userId });
    });
    if (dealTags.length > 0) {
      const { error: tagErr } = await supabase.from("deal_tags").insert(dealTags);
      if (tagErr) summary.errors.push(`Deal tag insert failed — ${tagErr.message}`);
    }
    if (taskRows.length > 0) {
      const { error: taskErr, count } = await supabase.from("tasks").insert(taskRows, { count: "exact" });
      if (taskErr) summary.errors.push(`Task insert failed — ${taskErr.message}`);
      else summary.tasksCreated += count ?? taskRows.length;
    }

    done += chunk.length;
    onProgress(done, total);
  }

  return summary;
}
