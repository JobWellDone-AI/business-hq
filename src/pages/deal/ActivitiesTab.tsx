import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { Field, inputCls } from "../../components/ui";
import type { TabProps } from "./DealDetail";

const ACTIVITY_TYPES = [
  "call",
  "text",
  "voicemail",
  "email",
  "proposal",
  "note",
  "status_change",
] as const;

const TYPE_ICONS: Record<string, string> = {
  call: "📞",
  text: "💬",
  voicemail: "🎙",
  email: "✉️",
  proposal: "💵",
  note: "📝",
  status_change: "🔀",
};

export default function ActivitiesTab({ deal, userId, reload }: TabProps) {
  const [activities, setActivities] = useState<Tables<"activities">[]>([]);
  const [profiles, setProfiles] = useState<Tables<"profiles">[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<string>("call");
  const [summary, setSummary] = useState("");
  const [details, setDetails] = useState("");
  const [touchContact, setTouchContact] = useState(true);

  async function load() {
    const [a, p] = await Promise.all([
      supabase
        .from("activities")
        .select("*")
        .eq("deal_id", deal.id)
        .order("activity_date", { ascending: false }),
      supabase.from("profiles").select("*"),
    ]);
    if (a.error) setError(a.error.message);
    else setActivities(a.data);
    if (p.data) setProfiles(p.data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id]);

  async function addActivity(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { error } = await supabase.from("activities").insert({
      deal_id: deal.id,
      contact_id: deal.primary_contact_id,
      user_id: userId,
      activity_type: type,
      summary: summary || null,
      details: details || null,
    });
    if (error) {
      setError(error.message);
      return;
    }
    // Contact-type activities bump the deal's last_contact_date
    if (touchContact && ["call", "text", "voicemail", "email"].includes(type)) {
      await supabase
        .from("deals")
        .update({
          last_contact_date: new Date().toISOString().slice(0, 10),
          updated_by: userId,
        })
        .eq("id", deal.id);
    }
    setSummary("");
    setDetails("");
    await load();
    await reload();
  }

  async function removeActivity(a: Tables<"activities">) {
    const linked = a.proposal_id ? " Its proposal on the Proposals tab is deleted too." : "";
    if (!confirm(`Delete this activity: "${a.summary ?? a.activity_type}"?${linked}`)) return;
    setError(null);
    const { data, error } = await supabase.from("activities").delete().eq("id", a.id).select("id");
    if (error || !data.length) setError(error?.message ?? "Activity was not deleted (is migration 0011 applied?)");
    await load();
    // A linked proposal delete can change the deal's proposal price
    if (a.proposal_id) await reload();
  }

  const userName = (id: string | null) =>
    profiles.find((p) => p.id === id)?.full_name ?? "Unknown";

  return (
    <div className="max-w-3xl space-y-5">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <form onSubmit={(e) => void addActivity(e)} className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Type">
            <select value={type} onChange={(e) => setType(e.target.value)} className={inputCls}>
              {ACTIVITY_TYPES.map((t) => (
                <option key={t} value={t}>{t.replace("_", " ")}</option>
              ))}
            </select>
          </Field>
          <Field label="Summary" className="col-span-2">
            <input required value={summary} onChange={(e) => setSummary(e.target.value)} className={inputCls} placeholder="Left voicemail about proposal…" />
          </Field>
          <Field label="Details (optional)" className="col-span-3">
            <textarea value={details} onChange={(e) => setDetails(e.target.value)} className={`${inputCls} h-16 resize-y`} />
          </Field>
        </div>
        <div className="mt-3 flex items-center justify-between">
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={touchContact}
              onChange={(e) => setTouchContact(e.target.checked)}
              className="h-3.5 w-3.5 accent-emerald-600"
            />
            Update “last contact” date (calls/texts/emails)
          </label>
          <button type="submit" className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700">
            Log activity
          </button>
        </div>
      </form>

      {activities.length === 0 ? (
        <p className="text-sm text-slate-400">No activity logged yet.</p>
      ) : (
        <ol className="relative space-y-4 border-l border-slate-200 pl-6">
          {activities.map((a) => (
            <li key={a.id} className="relative">
              <span className="absolute -left-[31px] flex h-5 w-5 items-center justify-center rounded-full bg-white text-xs ring-1 ring-slate-200">
                {TYPE_ICONS[a.activity_type] ?? "•"}
              </span>
              <p className="text-sm">
                <span className="font-medium">{a.summary ?? a.activity_type}</span>
              </p>
              {a.details && <p className="mt-0.5 text-sm text-slate-600">{a.details}</p>}
              <p className="mt-0.5 text-xs text-slate-400">
                {new Date(a.activity_date).toLocaleString()} · {userName(a.user_id)} ·{" "}
                {a.activity_type.replace("_", " ")} ·{" "}
                <button type="button" onClick={() => void removeActivity(a)} className="text-red-600 hover:underline">
                  Delete
                </button>
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
