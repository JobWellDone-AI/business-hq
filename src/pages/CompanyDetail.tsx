import { Fragment, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Tables, TablesUpdate } from "../lib/database.types";
import { useAuth } from "../contexts/AuthContext";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { Field, LookupSelect, fmtMoney, inputCls } from "../components/ui";
import CustomFieldsEditor from "../components/CustomFieldsEditor";
import ContactPanel from "./deal/ContactPanel";
import { CONTACT_ROLES, EMPLOYEE_BANDS, REVENUE_BANDS, roleLabel, type Company } from "../lib/companies";
import { fetchFieldDefinitions, mailtoHref, type CustomValues, type FieldDefinition } from "../lib/contacts";

type Contact = Tables<"contacts">;

interface CompanyDeal {
  id: string;
  created_at: string;
  total_value: number | null;
  stage: { label: string; is_won: boolean; is_lost: boolean } | null;
  pipeline: { name: string } | null;
  service: { label: string } | null;
  primary_contact: { full_name: string } | null;
}

const DEAL_SELECT = `id, created_at, total_value,
  stage:pipeline_stages!deals_stage_id_fkey(label, is_won, is_lost),
  pipeline:pipelines!deals_pipeline_id_fkey(name),
  service:lookup_values!deals_service_id_fkey(label),
  primary_contact:contacts!deals_primary_contact_id_fkey(full_name)`;

/** Fields edited on this page (everything else on the row is system-kept). */
const EDITABLE = [
  "name", "website", "industry_id", "employee_band", "revenue_band", "phone", "address",
  "city", "state", "zip", "linkedin_url", "lead_source_id", "notes", "custom_fields",
] as const;
type CompanyForm = Pick<TablesUpdate<"companies">, (typeof EDITABLE)[number]>;
const toForm = (c: Company): CompanyForm => Object.fromEntries(EDITABLE.map((k) => [k, c[k]])) as CompanyForm;

export default function CompanyDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { session } = useAuth();
  const userId = session?.user.id ?? "";
  const { lookups } = useLookups();
  const pipes = usePipelines();

  const [company, setCompany] = useState<Company | null>(null);
  const [form, setForm] = useState<CompanyForm>({});
  const [people, setPeople] = useState<Contact[]>([]);
  const [deals, setDeals] = useState<CompanyDeal[]>([]);
  const [defs, setDefs] = useState<FieldDefinition[]>([]);
  const [openPerson, setOpenPerson] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  async function load() {
    if (!id) return;
    const [c, p, d] = await Promise.all([
      supabase.from("companies").select("*").eq("id", id).is("deleted_at", null).maybeSingle(),
      supabase.from("contacts").select("*").eq("company_id", id).is("deleted_at", null).order("created_at"),
      supabase.from("deals").select(DEAL_SELECT).eq("company_id", id).is("deleted_at", null).order("created_at", { ascending: false }),
    ]);
    const err = c.error ?? p.error ?? d.error;
    if (err) setError(err.message);
    if (!c.data) {
      setNotFound(true);
      return;
    }
    setCompany(c.data);
    setPeople(p.data ?? []);
    setDeals((d.data ?? []) as unknown as CompanyDeal[]);
  }

  useEffect(() => {
    void load();
    fetchFieldDefinitions("company").then(setDefs, () => setDefs([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // the form resets only when a different company loads, so a reload never wipes typing
  useEffect(() => {
    if (company) {
      setForm(toForm(company));
      setDirty(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id]);

  function set<K extends keyof CompanyForm>(key: K, value: CompanyForm[K]) {
    setDirty(true);
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!company) return;
    setError(null);
    const { error } = await supabase
      .from("companies")
      .update({ ...form, name: form.name?.trim() || company.name, updated_by: userId })
      .eq("id", company.id);
    if (error) {
      // the unique index on domain is the usual cause
      setError(error.message.includes("domain") ? "Another company already has this website." : error.message);
      return;
    }
    setDirty(false);
    const { data } = await supabase.from("companies").select("*").eq("id", company.id).single();
    if (data) setCompany(data);
  }

  async function newDeal() {
    if (!company) return;
    setError(null);
    const lead = people.find((p) => p.contact_role === "decision_maker") ?? people[0];
    const pipelineId = pipes.defaultPipeline?.id ?? null;
    const { data, error } = await supabase
      .from("deals")
      .insert({
        company_id: company.id,
        primary_contact_id: lead?.id ?? null,
        pipeline_id: pipelineId,
        stage_id: pipes.entryStage(pipelineId)?.id ?? null,
        created_by: userId,
        updated_by: userId,
      })
      .select("id")
      .single();
    if (error) setError(error.message);
    else navigate(`/deals/${data.id}`);
  }

  async function remove() {
    if (!company) return;
    const open = deals.filter((d) => !d.stage?.is_won && !d.stage?.is_lost).length;
    const msg = open
      ? `${company.name} has ${open} open deal(s). Delete the company anyway? Its deals and people are kept.`
      : `Delete ${company.name}? Its deals and people are kept.`;
    if (!confirm(msg)) return;
    const { error } = await supabase
      .from("companies")
      .update({ deleted_at: new Date().toISOString(), updated_by: userId })
      .eq("id", company.id);
    if (error) setError(error.message);
    else navigate("/companies");
  }

  if (notFound) {
    return (
      <p className="text-sm text-slate-500">
        Company not found. <Link to="/companies" className="underline">Back to companies</Link>
      </p>
    );
  }
  if (!company) return <p className="text-sm text-slate-400">Loading…</p>;

  const text = (key: "website" | "phone" | "address" | "city" | "zip" | "linkedin_url", label: string, extra = "") => (
    <Field label={label} className={extra}>
      <input value={(form[key] as string | null) ?? ""} onChange={(e) => set(key, e.target.value || null)} className={inputCls} />
    </Field>
  );

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-baseline gap-3">
        <Link to="/companies" className="text-sm text-slate-600 hover:underline">← Companies</Link>
        <h1 className="text-2xl font-bold tracking-tight">{company.name}</h1>
        {company.website && (
          <a
            href={/^https?:\/\//.test(company.website) ? company.website : `https://${company.website}`}
            target="_blank"
            rel="noreferrer"
            className="text-sm text-slate-600 underline hover:text-spark"
          >
            {company.domain ?? company.website}
          </a>
        )}
        <button
          type="button"
          onClick={() => void newDeal()}
          className="ml-auto rounded-full border-2 border-ink bg-accent px-4 py-1.5 text-sm font-bold text-ink hover:bg-emerald-200"
        >
          + New deal
        </button>
      </div>

      {error && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <form onSubmit={(e) => void save(e)} className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-slate-700">Company</h2>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Name *" className="col-span-2">
              <input required value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} className={inputCls} />
            </Field>
            <Field label="Industry">
              <LookupSelect value={form.industry_id ?? null} onChange={(v) => set("industry_id", v)} options={lookups.industry} />
            </Field>
            {text("website", "Website", "col-span-2")}
            <Field label="Lead source">
              <LookupSelect value={form.lead_source_id ?? null} onChange={(v) => set("lead_source_id", v)} options={lookups.lead_source} />
            </Field>
            <Field label="Employees">
              <select value={form.employee_band ?? ""} onChange={(e) => set("employee_band", e.target.value || null)} className={inputCls}>
                <option value="">—</option>
                {EMPLOYEE_BANDS.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </Field>
            <Field label="Revenue">
              <select value={form.revenue_band ?? ""} onChange={(e) => set("revenue_band", e.target.value || null)} className={inputCls}>
                <option value="">—</option>
                {REVENUE_BANDS.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </Field>
            {text("phone", "Main phone")}
            {text("address", "Street address", "col-span-3")}
            {text("city", "City")}
            <Field label="State">
              <input
                value={form.state ?? ""}
                onChange={(e) => set("state", e.target.value.toUpperCase() || null)}
                className={inputCls}
                maxLength={2}
                placeholder="TN"
              />
            </Field>
            {text("zip", "Zip")}
            {text("linkedin_url", "Company LinkedIn", "col-span-3")}
            <Field label="Notes" className="col-span-3">
              <textarea
                value={form.notes ?? ""}
                onChange={(e) => set("notes", e.target.value || null)}
                className={`${inputCls} h-24 resize-y`}
                placeholder="What they do, who they serve, tools they use…"
              />
            </Field>
          </div>
          {defs.some((d) => !d.is_archived) && (
            <CustomFieldsEditor
              defs={defs}
              values={(form.custom_fields as CustomValues | undefined) ?? {}}
              onChange={(v) => set("custom_fields", v)}
            />
          )}
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={!dirty}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              Save company
            </button>
            <button type="button" onClick={() => void remove()} className="ml-auto text-xs text-red-600 hover:underline">
              Delete company
            </button>
          </div>
        </form>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-700">Deals ({deals.length})</h2>
          {deals.length === 0 ? (
            <p className="text-sm text-slate-400">No deals yet.</p>
          ) : (
            <ul className="space-y-2">
              {deals.map((d) => (
                <li key={d.id}>
                  <Link
                    to={`/deals/${d.id}`}
                    className="block rounded-lg border border-slate-200 bg-white p-3 text-sm hover:border-emerald-300"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold text-slate-900">{d.service?.label ?? "Deal"}</span>
                      <span className="font-semibold">{fmtMoney(d.total_value)}</span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {[d.pipeline?.name, d.stage?.label].filter(Boolean).join(" › ")}
                      {d.primary_contact && ` · ${d.primary_contact.full_name}`}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <People
        companyId={company.id}
        people={people}
        userId={userId}
        openPerson={openPerson}
        setOpenPerson={setOpenPerson}
        reload={load}
        companyState={company.state}
      />
    </div>
  );
}

function People({
  companyId,
  people,
  userId,
  openPerson,
  setOpenPerson,
  reload,
  companyState,
}: {
  companyId: string;
  people: Contact[];
  userId: string;
  openPerson: string | null;
  setOpenPerson: (id: string | null) => void;
  reload: () => Promise<void>;
  companyState: string | null;
}) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [role, setRole] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    const { error } = await supabase.from("contacts").insert({
      company_id: companyId,
      full_name: name.trim(),
      job_title: title.trim() || null,
      contact_role: role || null,
      primary_phone: phone.trim() || null,
      email: email.trim() || null,
      created_by: userId,
      updated_by: userId,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setName("");
    setTitle("");
    setRole("");
    setPhone("");
    setEmail("");
    await reload();
  }

  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold text-slate-700">People ({people.length})</h2>
      {people.length > 0 && (
        <table className="mt-2 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-4">Name</th>
              <th className="py-2 pr-4">Title</th>
              <th className="py-2 pr-4">Role</th>
              <th className="py-2 pr-4">Phone</th>
              <th className="py-2 pr-4">Email</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <Fragment key={p.id}>
                <tr className="border-b border-slate-100">
                  <td className="py-2 pr-4 font-medium text-slate-900">{p.full_name}</td>
                  <td className="py-2 pr-4">{p.job_title ?? "—"}</td>
                  <td className="py-2 pr-4">{roleLabel(p.contact_role) ?? "—"}</td>
                  <td className="py-2 pr-4">
                    {p.primary_phone ? <a href={`tel:${p.primary_phone}`} className="hover:underline">{p.primary_phone}</a> : "—"}
                  </td>
                  <td className="py-2 pr-4">
                    {p.email ? <a href={mailtoHref(p.email)} className="hover:underline">{p.email}</a> : "—"}
                  </td>
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      onClick={() => setOpenPerson(openPerson === p.id ? null : p.id)}
                      className="text-xs font-medium text-slate-700 hover:underline"
                    >
                      {openPerson === p.id ? "Close" : "Edit"}
                    </button>
                  </td>
                </tr>
                {openPerson === p.id && (
                  <tr className="border-b border-slate-100">
                    <td colSpan={6} className="py-2">
                      <ContactPanel contact={p} userId={userId} onChanged={reload} dealState={companyState} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}

      <form onSubmit={(e) => void add(e)} className="mt-3 grid grid-cols-6 items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
        <Field label="Add person" className="col-span-2">
          <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Full name" />
        </Field>
        <Field label="Title">
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} placeholder="Owner" />
        </Field>
        <Field label="Role">
          <select value={role} onChange={(e) => setRole(e.target.value)} className={inputCls}>
            <option value="">—</option>
            {CONTACT_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Phone">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
        </Field>
        <div className="col-span-6 flex items-center gap-3">
          <button
            type="submit"
            disabled={!name.trim()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            Add person
          </button>
          {error && <span className="text-sm text-red-700">{error}</span>}
        </div>
      </form>
    </section>
  );
}
