import { useEffect, useState } from "react";
import { DEFAULT_TERM_MONTHS, USE_COMPANIES } from "../../lib/brand";
import { supabase } from "../../lib/supabase";
import type { TablesUpdate } from "../../lib/database.types";
import { Field, LookupSelect, fmtMoney, inputCls, parseMoney } from "../../components/ui";
import type { TabProps } from "./DealDetail";
import { usePipelines } from "../../hooks/usePipelines";
import { fetchFieldDefinitions, type CustomValues, type FieldDefinition } from "../../lib/contacts";
import CustomFieldsEditor from "../../components/CustomFieldsEditor";
import TagPicker from "../../components/TagPicker";
import CompanyPicker from "../../components/CompanyPicker";
import { Link } from "react-router-dom";
import { CURRENCY_SYMBOL } from "../../lib/money";

export default function OverviewTab({ deal, lookups, userId, reload }: TabProps) {
  const pipes = usePipelines();
  const [fieldDefs, setFieldDefs] = useState<FieldDefinition[]>([]);
  useEffect(() => {
    fetchFieldDefinitions("deal").then(setFieldDefs, () => setFieldDefs([]));
  }, []);

  const [form, setForm] = useState<TablesUpdate<"deals">>({
    pipeline_id: deal.pipeline_id,
    stage_id: deal.stage_id,
    custom_fields: deal.custom_fields,
    service_id: deal.service_id,
    lead_temperature_id: deal.lead_temperature_id,
    company_id: deal.company_id,
    needs: deal.needs,
    budget: deal.budget,
    timeline: deal.timeline,
    campaign: deal.campaign,
    one_time_amount: deal.one_time_amount,
    monthly_amount: deal.monthly_amount,
    term_months: deal.term_months,
    lost_reason: deal.lost_reason,
    last_contact_date: deal.last_contact_date,
    signed_contract_date: deal.signed_contract_date,
    expected_close_date: deal.expected_close_date,
    actual_close_date: deal.actual_close_date,
    status_notes: deal.status_notes,
  });
  const [companyName, setCompanyName] = useState<string | null>(deal.company?.name ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function set<K extends keyof TablesUpdate<"deals">>(
    key: K,
    value: TablesUpdate<"deals">[K]
  ) {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  }

  // Live preview of the DB-generated column (one-time + monthly × term)
  const totalValue =
    form.one_time_amount == null && form.monthly_amount == null
      ? null
      : (form.one_time_amount ?? 0) + (form.monthly_amount ?? 0) * (form.term_months ?? 0);

  async function save() {
    setSaving(true);
    setError(null);
    const { error } = await supabase
      .from("deals")
      .update({ ...form, updated_by: userId })
      .eq("id", deal.id);
    setSaving(false);
    if (error) {
      setError(error.message);
      return;
    }
    setSaved(true);
    await reload();
  }

  const money = (key: keyof TablesUpdate<"deals">, label: string) => (
    <Field label={label}>
      <input
        type="text"
        inputMode="decimal"
        value={(form[key] as number | null) ?? ""}
        onChange={(e) => set(key, parseMoney(e.target.value) as never)}
        className={inputCls}
        placeholder={CURRENCY_SYMBOL}
      />
    </Field>
  );

  const date = (key: keyof TablesUpdate<"deals">, label: string) => (
    <Field label={label}>
      <input
        type="date"
        value={(form[key] as string | null) ?? ""}
        onChange={(e) => set(key, (e.target.value || null) as never)}
        className={inputCls}
      />
    </Field>
  );

  return (
    <div className="max-w-3xl space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-slate-700">Pipeline</h3>
        <div className="mt-2 grid grid-cols-3 gap-3">
          <Field label="Pipeline">
            <select
              value={form.pipeline_id ?? pipes.defaultPipeline?.id ?? ""}
              onChange={(e) => {
                // switching boards drops the deal into that board's entry stage
                const id = e.target.value || null;
                setSaved(false);
                setForm((f) => ({ ...f, pipeline_id: id, stage_id: pipes.entryStage(id)?.id ?? null }));
              }}
              className={inputCls}
            >
              {pipes.pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Stage">
            <select
              value={form.stage_id ?? ""}
              onChange={(e) => {
                const id = e.target.value || null;
                setSaved(false);
                // a stage implies its pipeline (covers deals that had none yet)
                setForm((f) => ({
                  ...f,
                  stage_id: id,
                  pipeline_id: pipes.allStages.find((s) => s.id === id)?.pipeline_id ?? f.pipeline_id,
                }));
              }}
              className={inputCls}
            >
              <option value="">—</option>
              {/* keep an archived current stage visible */}
              {form.stage_id &&
                !pipes.stagesOf(form.pipeline_id ?? pipes.defaultPipeline?.id).some((s) => s.id === form.stage_id) && (
                  <option value={form.stage_id}>
                    {pipes.allStages.find((s) => s.id === form.stage_id)?.label ?? "(archived)"}
                  </option>
                )}
              {pipes.stagesOf(form.pipeline_id ?? pipes.defaultPipeline?.id).map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
          </Field>
          <Field label="Service">
            <LookupSelect
              value={form.service_id ?? null}
              onChange={(v) => set("service_id", v)}
              options={lookups.service}
            />
          </Field>
          <Field label="Temperature">
            <LookupSelect
              value={form.lead_temperature_id ?? null}
              onChange={(v) => set("lead_temperature_id", v)}
              options={lookups.lead_temperature}
            />
          </Field>
        </div>
        <div className="mt-3">
          <p className="text-xs font-medium text-slate-600">Tags</p>
          <div className="mt-1">
            <TagPicker entity="deal" recordId={deal.id} userId={userId} onChanged={() => void reload()} />
          </div>
        </div>
      </section>

      {USE_COMPANIES && (
        <section>
          <h3 className="text-sm font-semibold text-slate-700">Company</h3>
          <div className="mt-2 grid grid-cols-3 gap-3">
            <Field label="Company" className="col-span-2">
              <CompanyPicker
                value={form.company_id ?? null}
                valueLabel={companyName}
                userId={userId}
                onChange={(id, name) => {
                  set("company_id", id);
                  setCompanyName(name);
                }}
              />
            </Field>
            <div className="flex items-end pb-2 text-sm">
              {deal.company_id && deal.company_id === form.company_id && (
                <Link to={`/companies/${deal.company_id}`} className="font-semibold text-slate-900 underline hover:text-spark">
                  Open company →
                </Link>
              )}
            </div>
            {deal.company && deal.company.id === form.company_id && (
              <p className="col-span-3 -mt-1 text-xs text-slate-500">
                {[deal.company.industry?.label, deal.company.website, [deal.company.city, deal.company.state].filter(Boolean).join(", ")]
                  .filter(Boolean)
                  .join(" · ") || "No details yet — add them on the company page."}
              </p>
            )}
          </div>
        </section>
      )}

      <section>
        <h3 className="text-sm font-semibold text-slate-700">Opportunity</h3>
        <div className="mt-2 grid grid-cols-3 gap-3">
          <Field label="Needs / what they want solved" className="col-span-3">
            <textarea
              value={form.needs ?? ""}
              onChange={(e) => set("needs", e.target.value || null)}
              className={`${inputCls} h-20 resize-y`}
              placeholder="e.g. missed calls after hours, slow quotes, hours of admin"
            />
          </Field>
          {money("budget", "Budget")}
          <Field label="Timeline">
            <input
              value={form.timeline ?? ""}
              onChange={(e) => set("timeline", e.target.value || null)}
              className={inputCls}
              placeholder="e.g. this quarter"
            />
          </Field>
          <Field label="Campaign / list">
            <input
              value={form.campaign ?? ""}
              onChange={(e) => set("campaign", e.target.value || null)}
              className={inputCls}
              placeholder="e.g. Dec seminar"
            />
          </Field>
        </div>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-slate-700">Money</h3>
        <div className="mt-2 grid grid-cols-3 gap-3">
          {money("one_time_amount", "One-time amount")}
          {money("monthly_amount", "Monthly amount")}
          <Field label="Term (months)">
            <input
              type="number"
              min={0}
              value={form.term_months ?? ""}
              onChange={(e) => set("term_months", e.target.value === "" ? null : Number(e.target.value))}
              className={inputCls}
              placeholder={String(DEFAULT_TERM_MONTHS)}
            />
          </Field>
        </div>
        <div className="mt-3 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm">
          <span className="font-medium text-slate-900">Total value: </span>
          <span className="font-bold text-slate-900">{fmtMoney(totalValue)}</span>
          <span className="ml-2 text-xs text-slate-600">computed: one-time + monthly × term</span>
        </div>
        <Field label="Lost reason" className="mt-3">
          <input
            value={form.lost_reason ?? ""}
            onChange={(e) => set("lost_reason", e.target.value || null)}
            className={inputCls}
            placeholder="Only if the deal was lost"
          />
        </Field>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-slate-700">Key Dates</h3>
        <div className="mt-2 grid grid-cols-4 gap-3">
          {date("last_contact_date", "Last Contact")}
          {date("signed_contract_date", "Agreement signed")}
          {date("expected_close_date", "Expected Close")}
          {date("actual_close_date", "Actual Close")}
        </div>
      </section>

      {fieldDefs.some((d) => !d.is_archived) && (
        <section>
          <h3 className="text-sm font-semibold text-slate-700">Custom Fields</h3>
          <div className="mt-2">
            <CustomFieldsEditor
              defs={fieldDefs}
              values={(form.custom_fields as CustomValues | undefined) ?? {}}
              onChange={(v) => set("custom_fields", v)}
            />
          </div>
        </section>
      )}

      <section>
        <Field label="Status Notes">
          <textarea
            value={form.status_notes ?? ""}
            onChange={(e) => set("status_notes", e.target.value || null)}
            className={`${inputCls} h-20 resize-y`}
          />
        </Field>
      </section>

      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        {saved && <span className="text-sm text-emerald-700">Saved ✓</span>}
      </div>
    </div>
  );
}
