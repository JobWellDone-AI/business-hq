import { useState, type FormEvent } from "react";
import { useAuth, type PasswordSetupReason } from "../contexts/AuthContext";
import AuthShell, {
  authButtonCls,
  FormError,
  PasswordInput,
} from "../components/AuthShell";
import { APP_NAME } from "../lib/brand";

const MIN_LENGTH = 8;

const copy: Record<PasswordSetupReason, { title: string; body: string }> = {
  invite: {
    title: `Welcome to ${APP_NAME}`,
    body: "Choose a password for your account. You'll use it with your email to sign in from now on.",
  },
  recovery: {
    title: "Choose a new password",
    body: "Enter a new password for your account.",
  },
  temp: {
    title: "Replace your temporary password",
    body: "Your account was set up with a temporary password. Choose your own to continue.",
  },
};

// The form on its own: used full-screen when a password is required and
// inside the "Change password" dialog in the header.
export function PasswordForm({
  submitLabel,
  onDone,
}: {
  submitLabel: string;
  onDone?: () => void;
}) {
  const { setPassword } = useAuth();
  const [password, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setSubmitting(true);
    const err = await setPassword(password);
    setSubmitting(false);
    if (err) setError(err);
    else onDone?.();
  }

  return (
    <form onSubmit={handleSubmit}>
      <label className="mt-6 block text-sm font-medium text-slate-700">
        New password
        <PasswordInput
          value={password}
          onChange={setPw}
          autoComplete="new-password"
          autoFocus
          minLength={MIN_LENGTH}
        />
      </label>
      <p className="mt-1 text-xs text-slate-500">At least {MIN_LENGTH} characters.</p>
      <label className="mt-4 block text-sm font-medium text-slate-700">
        Confirm password
        <PasswordInput
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          minLength={MIN_LENGTH}
        />
      </label>
      <FormError message={error} />
      <button type="submit" disabled={submitting} className={authButtonCls}>
        {submitting ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}

export default function SetPassword({ reason }: { reason: PasswordSetupReason }) {
  const { session, signOut } = useAuth();
  const { title, body } = copy[reason];

  return (
    <AuthShell>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-slate-600">{body}</p>
      {session?.user.email && (
        <p className="mt-4 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
          Signed in as <span className="font-medium">{session.user.email}</span>
        </p>
      )}
      {/* once saved, passwordSetupReason clears and the app shell renders */}
      <PasswordForm submitLabel="Save password and continue" />
      <button
        type="button"
        onClick={() => void signOut()}
        className="mt-4 text-sm font-medium text-slate-500 hover:text-slate-800"
      >
        Not you? Log out
      </button>
    </AuthShell>
  );
}
