import { useState, type FormEvent } from "react";
import { useAuth } from "../contexts/AuthContext";
import { APP_NAME } from "../lib/brand";
import AuthShell, {
  authButtonCls,
  authInputCls,
  FormError,
  PasswordInput,
} from "../components/AuthShell";

export default function Login() {
  const { signIn, sendPasswordReset } = useAuth();
  const [mode, setMode] = useState<"signin" | "forgot" | "sent">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSignIn(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const err = await signIn(email, password);
    if (err) {
      setError(err);
      setSubmitting(false);
    }
    // on success onAuthStateChange swaps in the app shell
  }

  async function handleForgot(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const err = await sendPasswordReset(email);
    setSubmitting(false);
    if (err) setError(err);
    else setMode("sent");
  }

  function switchMode(next: typeof mode) {
    setError(null);
    setMode(next);
  }

  if (mode === "sent") {
    return (
      <AuthShell>
        <h1 className="text-2xl font-semibold tracking-tight">Check your email</h1>
        <p className="mt-2 text-sm text-slate-600">
          If <span className="font-medium text-slate-900">{email}</span> has an
          account, a link to reset the password is on its way. Open it on this
          device and you'll be asked to pick a new password.
        </p>
        <button
          type="button"
          onClick={() => switchMode("signin")}
          className="mt-6 text-sm font-medium text-emerald-700 hover:text-emerald-800"
        >
          ← Back to sign in
        </button>
      </AuthShell>
    );
  }

  if (mode === "forgot") {
    return (
      <AuthShell>
        <h1 className="text-2xl font-semibold tracking-tight">Reset your password</h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter your work email and we'll send you a reset link.
        </p>
        <form onSubmit={handleForgot}>
          <label className="mt-6 block text-sm font-medium text-slate-700">
            Email
            <input
              type="email"
              required
              autoFocus
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={authInputCls}
            />
          </label>
          <FormError message={error} />
          <button type="submit" disabled={submitting} className={authButtonCls}>
            {submitting ? "Sending…" : "Send reset link"}
          </button>
        </form>
        <button
          type="button"
          onClick={() => switchMode("signin")}
          className="mt-4 text-sm font-medium text-emerald-700 hover:text-emerald-800"
        >
          ← Back to sign in
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
      <p className="mt-2 text-sm text-slate-600">Sign in to {APP_NAME}.</p>
      <form onSubmit={handleSignIn}>
        <label className="mt-6 block text-sm font-medium text-slate-700">
          Email
          <input
            type="email"
            required
            autoFocus
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={authInputCls}
          />
        </label>

        <div className="mt-4">
          <div className="flex items-baseline justify-between">
            <label htmlFor="password" className="text-sm font-medium text-slate-700">
              Password
            </label>
            <button
              type="button"
              onClick={() => switchMode("forgot")}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
            >
              Forgot password?
            </button>
          </div>
          <PasswordInput
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
        </div>

        <FormError message={error} />

        <button type="submit" disabled={submitting} className={authButtonCls}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="mt-8 text-xs text-slate-400">
        New to the team? Use the invite link in your email to set up your
        password.
      </p>
    </AuthShell>
  );
}
