import { useEffect, useState, type FormEvent } from "react";
import { useAuth, type Profile } from "../contexts/AuthContext";
import { createSignupClient, supabase } from "../lib/supabase";
import LookupManager from "../components/LookupManager";
import PipelineManager from "../components/PipelineManager";
import FollowUpSettings from "../components/FollowUpSettings";
import TagManager from "../components/TagManager";
import CustomFieldManager from "../components/CustomFieldManager";
import DangerZone from "../components/DangerZone";
import GoogleCalendarSettings from "../components/GoogleCalendarSettings";
import { ROLE_LABELS } from "../lib/seedNames";
import { IN_APP_PHONE, NAV_LABELS } from "../lib/brand";
import TextTemplateManager from "../components/TextTemplateManager";

export default function Settings() {
  const { profile, session } = useAuth();
  const userId = session?.user.id;
  const isOwner = profile?.role === "owner";
  const canCustomize = isOwner || profile?.role === "admin";

  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.settings}</h1>
      <p className="mt-2 text-sm text-slate-500">
        Users and preferences.
      </p>
      {isOwner ? (
        <TeamManagement />
      ) : (
        <p className="mt-8 text-sm text-slate-400">
          Team management is available to the owner.
        </p>
      )}
      {canCustomize && userId && <PipelineManager userId={userId} />}
      {canCustomize && userId && <FollowUpSettings userId={userId} />}
      {canCustomize && <LookupManager />}
      {canCustomize && userId && <TagManager userId={userId} />}
      {canCustomize && userId && <CustomFieldManager userId={userId} />}
      {IN_APP_PHONE && canCustomize && userId && <TextTemplateManager userId={userId} />}
      <GoogleCalendarSettings />
      <DangerZone />
    </div>
  );
}

function TeamManagement() {
  const { profile: me, refreshProfile } = useAuth();
  const [team, setTeam] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function loadTeam() {
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .order("created_at");
    if (error) setError(error.message);
    else setTeam(data);
  }

  useEffect(() => {
    void loadTeam();
  }, []);

  async function setRole(id: string, role: string) {
    setError(null);
    const { error } = await supabase
      .from("profiles")
      .update({ role })
      .eq("id", id);
    if (error) setError(error.message);
    await loadTeam();
    if (id === me?.id) await refreshProfile();
  }

  async function setNumber(id: string, value: string) {
    setError(null);
    const { error } = await supabase.rpc("set_team_number", { p_user: id, p_number: value });
    if (error) setError(error.message);
    await loadTeam();
    if (id === me?.id) await refreshProfile();
  }

  async function setActive(id: string, is_active: boolean) {
    setError(null);
    const { error } = await supabase
      .from("profiles")
      .update({ is_active })
      .eq("id", id);
    if (error) setError(error.message);
    await loadTeam();
  }

  return (
    <section className="mt-8 max-w-3xl">
      <h2 className="text-lg font-semibold">Team</h2>

      {error && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {notice}
        </p>
      )}

      <table className="mt-4 w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <th className="py-2 pr-4">Name</th>
            <th className="py-2 pr-4">Email</th>
            <th className="py-2 pr-4">Role</th>
            {IN_APP_PHONE && (
              <th className="py-2 pr-4" title="Twilio number: their calls and texts go out from it">Phone number</th>
            )}
            <th className="py-2">Active</th>
          </tr>
        </thead>
        <tbody>
          {team.map((p) => (
            <tr key={p.id} className="border-b border-slate-100">
              <td className="py-2 pr-4 font-medium">{p.full_name}</td>
              <td className="py-2 pr-4 text-slate-500">{p.email}</td>
              <td className="py-2 pr-4">
                {p.id === me?.id ? (
                  <span className="text-slate-500">{ROLE_LABELS[p.role] ?? p.role}</span>
                ) : (
                  <select
                    value={p.role}
                    onChange={(e) => void setRole(p.id, e.target.value)}
                    className="rounded-md border border-slate-300 px-2 py-1 text-sm"
                  >
                    <option value="va">{ROLE_LABELS.va}</option>
                    <option value="admin">{ROLE_LABELS.admin}</option>
                    <option value="owner">{ROLE_LABELS.owner}</option>
                  </select>
                )}
              </td>
              {IN_APP_PHONE && (
              <td className="py-2 pr-4">
                {me?.role === "owner" || me?.role === "admin" ? (
                  <input
                    key={p.twilio_number ?? ""}
                    defaultValue={p.twilio_number ?? ""}
                    placeholder="+1…"
                    onBlur={(e) => {
                      if (e.target.value.trim() !== (p.twilio_number ?? "")) void setNumber(p.id, e.target.value);
                    }}
                    className="w-36 rounded-md border border-slate-300 px-2 py-1 text-sm"
                  />
                ) : (
                  <span className="text-slate-500">{p.twilio_number ?? "—"}</span>
                )}
                {p.on_clock && p.on_clock_seen_at && Date.now() - Date.parse(p.on_clock_seen_at) < 180_000 && (
                  <span className="ml-2 text-xs font-medium text-emerald-700">● on the clock</span>
                )}
              </td>
              )}
              <td className="py-2">
                {p.id === me?.id ? (
                  <span className="text-slate-500">yes</span>
                ) : (
                  <input
                    type="checkbox"
                    checked={p.is_active}
                    onChange={(e) => void setActive(p.id, e.target.checked)}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <InviteForm
        onCreated={(msg) => {
          setNotice(msg);
          void loadTeam();
        }}
      />
    </section>
  );
}

function InviteForm({ onCreated }: { onCreated: (msg: string) => void }) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("va");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    // 0018: sign-ups are refused unless the email was invited first (in the
    // last 15 minutes, 0019 §14); a failed sign-up withdraws the invite
    const inviteEmail = email.trim().toLowerCase();
    const { error: inviteError } = await supabase
      .from("team_invites")
      .upsert({ email: inviteEmail, full_name: fullName, role, used_at: null });
    if (inviteError) {
      setSubmitting(false);
      setError(inviteError.message);
      return;
    }

    // Isolated client: creating the account must not touch our session
    const signupClient = createSignupClient();
    const { error } = await signupClient.auth.signUp({
      email: inviteEmail,
      password,
      // must_change_password: they pick their own password on first sign-in
      options: { data: { full_name: fullName, must_change_password: true } },
    });

    if (error) {
      await supabase.from("team_invites").delete().eq("email", inviteEmail).is("used_at", null);
      setSubmitting(false);
      setError(error.message);
      return;
    }
    setSubmitting(false);
    onCreated(
      `Account created for ${fullName}. Give them their email and temporary password; they'll choose their own password the first time they sign in.`
    );
    setFullName("");
    setEmail("");
    setPassword("");
    setRole("va");
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-8 rounded-lg border border-slate-200 bg-white p-4"
    >
      <h3 className="text-sm font-semibold">Add team member</h3>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="text-xs font-medium text-slate-600">
          Full name
          <input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Temporary password
          <input
            type="text"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Role
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="va">{ROLE_LABELS.va}</option>
            <option value="admin">{ROLE_LABELS.admin}</option>
          </select>
        </label>
      </div>
      {error && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={submitting}
        className="mt-4 rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
      >
        {submitting ? "Creating…" : "Create account"}
      </button>
    </form>
  );
}
