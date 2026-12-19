import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { Field, LookupSelect, inputCls } from "./ui";
import { createCompany } from "../lib/companies";
import { USE_COMPANIES } from "../lib/brand";
import { SEED } from "../lib/seedNames";

interface QuickAddProps {
  open: boolean;
  onClose: () => void;
}

export default function QuickAdd({ open, onClose }: QuickAddProps) {
  const { session } = useAuth();
  const { lookups } = useLookups();
  const pipes = usePipelines();
  const navigate = useNavigate();
  const nameRef = useRef<HTMLInputElement>(null);

  const [companyName, setCompanyName] = useState("");
  const [website, setWebsite] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [existed, setExisted] = useState(false);
  const [followUp, setFollowUp] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedDealId, setSavedDealId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSavedDealId(null);
      setError(null);
      // let the modal mount before focusing
      setTimeout(() => nameRef.current?.focus(), 50);
    }
  }, [open]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    if (open) window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  function resetForm() {
    setCompanyName("");
    setWebsite("");
    setCity("");
    setState("");
    setAddress("");
    setName("");
    setTitle("");
    setPhone("");
    setEmail("");
    setServiceId(null);
    setExisted(false);
    setFollowUp("");
    setSavedDealId(null);
    setError(null);
    setTimeout(() => nameRef.current?.focus(), 50);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!session) return;
    const userId = session.user.id;
    setSaving(true);
    setError(null);

    const hasCompany = USE_COMPANIES && companyName.trim() !== "";
    if (!hasCompany && !name.trim()) {
      setError(USE_COMPANIES ? "Enter a company or a person's name." : "Enter the person's name.");
      setSaving(false);
      return;
    }

    let companyId: string | null = null;
    if (hasCompany) try {
      const c = await createCompany({
        name: companyName.trim(),
        website: website.trim() || null,
        city: city.trim() || null,
        state: state.trim().toUpperCase() || null,
        phone: phone.trim() || null,
        created_by: userId,
        updated_by: userId,
      });
      companyId = c.id;
      setExisted(c.existed);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
      return;
    }

    let contactId: string | null = null;
    if (name.trim()) {
      const { data: contact, error: sErr } = await supabase
        .from("contacts")
        .insert({
          full_name: name.trim(),
          job_title: title.trim() || null,
          primary_phone: phone.trim() || null,
          email: email.trim() || null,
          company_id: companyId,
          mailing_address: address.trim() || null,
          created_by: userId,
          updated_by: userId,
        })
        .select("id")
        .single();
      if (sErr) {
        setError(sErr.message);
        setSaving(false);
        return;
      }
      contactId = contact.id;
    }

    const pipelineId = pipes.defaultPipeline?.id ?? null;
    const newLeadStage = pipes.entryStage(pipelineId);
    const { data: deal, error: dErr } = await supabase
      .from("deals")
      .insert({
        company_id: companyId,
        primary_contact_id: contactId,
        service_id: serviceId,
        pipeline_id: pipelineId,
        stage_id: newLeadStage?.id ?? null,
        created_by: userId,
        updated_by: userId,
      })
      .select("id")
      .single();
    if (dErr) {
      setError(dErr.message);
      setSaving(false);
      return;
    }

    if (followUp) {
      const followUpType = lookups.task_type.find(
        (t) => t.label === SEED.taskTypes.followUp
      );
      const { error: tErr } = await supabase.from("tasks").insert({
        deal_id: deal.id,
        contact_id: contactId,
        title: `Follow up with ${name.trim() || companyName.trim()}`,
        task_type_id: followUpType?.id ?? null,
        due_date: followUp,
        assigned_to: userId,
        created_by: userId,
        updated_by: userId,
      });
      if (tErr) {
        setError(`Lead saved, but task failed: ${tErr.message}`);
      }
    }

    setSaving(false);
    setSavedDealId(deal.id);
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 pt-24"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {savedDealId ? (
          <div className="text-center">
            <p className="text-lg font-semibold text-emerald-700">
              ✓ Lead captured
            </p>
            <p className="mt-1 text-sm text-slate-500">
              {[
                companyName.trim() && USE_COMPANIES ? (existed ? "Company already existed; added a new deal to it" : "Company") : null,
                name.trim() ? "contact" : null,
                "deal",
                followUp ? "follow-up task" : null,
              ]
                .filter(Boolean)
                .join(", ")}{" "}
              created.
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate(`/deals/${savedDealId}`);
                }}
                className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Open deal
              </button>
              <button
                type="button"
                onClick={resetForm}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                Add another
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)}>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Quick Add Lead</h2>
              <button
                type="button"
                onClick={onClose}
                className="text-slate-400 hover:text-slate-600"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              {USE_COMPANIES ? (
                <>
                  <Field label="Company" className="col-span-2">
                    <input
                      ref={nameRef}
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      className={inputCls}
                      placeholder="Smith Plumbing (leave blank for a private customer)"
                    />
                  </Field>
                  <Field label="Website" className="col-span-2">
                    <input
                      value={website}
                      onChange={(e) => setWebsite(e.target.value)}
                      className={inputCls}
                      placeholder="smithplumbing.com (matches an existing company)"
                    />
                  </Field>
                  <Field label="City">
                    <input value={city} onChange={(e) => setCity(e.target.value)} className={inputCls} />
                  </Field>
                  <Field label="State">
                    <input
                      value={state}
                      onChange={(e) => setState(e.target.value)}
                      className={inputCls}
                      maxLength={2}
                      placeholder="TN"
                    />
                  </Field>
                  <Field label="Contact name">
                    <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Jane Smith" />
                  </Field>
                  <Field label="Job title">
                    <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} placeholder="Owner" />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="Name *" className="col-span-2">
                    <input ref={nameRef} required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Jane Smith" />
                  </Field>
                  <Field label="Address" className="col-span-2">
                    <input value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} placeholder="12 Oak St, Springfield, IL 62701" />
                  </Field>
                </>
              )}
              <Field label="Phone">
                <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Email">
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Service">
                <LookupSelect value={serviceId} onChange={setServiceId} options={lookups.service} />
              </Field>
              <Field label="Follow-up date">
                <input
                  type="date"
                  value={followUp}
                  onChange={(e) => setFollowUp(e.target.value)}
                  className={inputCls}
                />
              </Field>
            </div>

            {error && (
              <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={saving}
              className="mt-4 w-full rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Capture lead"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
