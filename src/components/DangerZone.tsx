import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { supabase } from "../lib/supabase";
import { downloadLeadSheetCsv } from "../lib/leadSheet";

const CONFIRM_PHRASE = "DELETE ALL LEADS";

type Step = "idle" | "backing-up" | "ready" | "purging" | "done";

interface PurgeCounts {
  deals_deleted: number;
  contacts_deleted: number;
  tasks_deleted: number;
  activities_deleted: number;
}

export default function DangerZone() {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const canPurge =
    profile?.is_active === true &&
    (profile?.role === "owner" || profile?.role === "admin");

  const [step, setStep] = useState<Step>("idle");
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [counts, setCounts] = useState<PurgeCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The Danger Zone is admin-only defense-in-depth; the RPC enforces the real
  // guard. Render nothing for anyone who can't purge.
  if (!canPurge) return null;

  function reset() {
    setStep("idle");
    setBackupNote(null);
    setConfirmText("");
    setCounts(null);
    setError(null);
  }

  // Step 1 — forced backup. Abort the whole flow if it fails.
  async function backupThenArm() {
    setError(null);
    setStep("backing-up");
    try {
      const { rows, file } = await downloadLeadSheetCsv();
      setBackupNote(
        `Downloaded a lead sheet backup (${rows.toLocaleString()} leads) to ${file}. Keep this file — it's your restore point.`
      );
      setStep("ready");
    } catch (e) {
      setError(`Backup failed — aborting. Nothing was deleted. ${(e as Error).message}`);
      setStep("idle");
    }
  }

  // Step 3 — purge (server-side guard enforces owner/admin).
  async function purge() {
    if (confirmText !== CONFIRM_PHRASE) return;
    setError(null);
    setStep("purging");
    const { data, error } = await supabase.rpc("purge_all_leads");
    if (error) {
      setError(error.message);
      setStep("ready");
      return;
    }
    setCounts(data as unknown as PurgeCounts);
    setStep("done");
  }

  return (
    <section className="mt-10 max-w-3xl">
      <h2 className="text-lg font-semibold text-red-700">Danger Zone</h2>
      <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm">
        <p className="font-medium text-red-800">Replace all leads</p>
        <p className="mt-1 text-red-700">
          Permanently deletes every company, contact and deal, then sends you to the
          import page to re-upload your lead sheet. Pipelines, automations and your
          lookup settings are kept. A backup runs first — if it fails,
          nothing is deleted.
        </p>

        {error && (
          <p className="mt-3 rounded-md bg-white px-3 py-2 text-xs text-red-700 ring-1 ring-red-200">
            {error}
          </p>
        )}

        {step === "idle" && (
          <button
            type="button"
            onClick={() => void backupThenArm()}
            className="mt-4 rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
          >
            Back up &amp; replace all leads…
          </button>
        )}

        {step === "backing-up" && (
          <p className="mt-4 text-sm font-medium text-red-700">
            Backing up first…
          </p>
        )}

        {(step === "ready" || step === "purging") && (
          <div className="mt-4 space-y-3">
            {backupNote && (
              <p className="rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                ✓ {backupNote}
              </p>
            )}
            <label className="block text-xs font-medium text-red-800">
              Type <span className="font-mono">{CONFIRM_PHRASE}</span> to confirm
              <input
                autoFocus
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={CONFIRM_PHRASE}
                className="mt-1 w-full rounded-md border border-red-300 px-2 py-1.5 font-mono text-sm"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void purge()}
                disabled={confirmText !== CONFIRM_PHRASE || step === "purging"}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {step === "purging" ? "Deleting…" : "Delete all leads"}
              </button>
              <button
                type="button"
                onClick={reset}
                disabled={step === "purging"}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {step === "done" && counts && (
          <div className="mt-4 space-y-3">
            <div className="rounded-md bg-white px-3 py-2 text-xs text-slate-700 ring-1 ring-slate-200">
              Deleted {counts.deals_deleted.toLocaleString()} deals and{" "}
              {counts.contacts_deleted.toLocaleString()} contacts
              {counts.tasks_deleted + counts.activities_deleted > 0 &&
                ` (plus ${(counts.tasks_deleted + counts.activities_deleted).toLocaleString()} orphaned tasks/activities)`}
              .
            </div>
            <button
              type="button"
              onClick={() =>
                navigate("/deals/import", { state: { replaceAll: true } })
              }
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Go to Import — re-upload your sheet
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
