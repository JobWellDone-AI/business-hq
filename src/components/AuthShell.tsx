import { useState, type ReactNode } from "react";
import { APP_NAME, COMPANY_NAME, LOGO_URL, TAGLINE } from "../lib/brand";

// Full-screen frame shared by the sign-in, forgot-password and set-password
// screens: dark brand panel on the left (wide screens only), form card on the right.
// Names and logo come from src/lib/brand.ts.
function Brand({ className }: { className: string }) {
  return LOGO_URL ? (
    <img src={LOGO_URL} alt={APP_NAME} className={`${className} w-auto`} />
  ) : (
    <span className="text-xl font-bold tracking-tight">{APP_NAME}</span>
  );
}

export default function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen bg-canvas">
      <aside className="relative hidden w-[44%] max-w-xl flex-col justify-between overflow-hidden bg-ink p-10 text-white lg:flex">
        <Brand className="h-8 self-start" />
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-accent">{APP_NAME}</p>
          <p className="mt-4 text-4xl font-extrabold leading-tight tracking-tight">{TAGLINE}</p>
          <p className="mt-3 text-sm text-slate-400">The {COMPANY_NAME} team workspace.</p>
        </div>
        <p className="text-xs text-slate-500">© {new Date().getFullYear()} {COMPANY_NAME}</p>
      </aside>

      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <div className="mb-8 lg:hidden">
            <Brand className="h-6" />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

export const authInputCls =
  "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500";

// Primary button: accent pill, ink label.
export const authButtonCls =
  "mt-6 w-full rounded-full bg-accent px-4 py-2.5 text-sm font-bold text-ink hover:brightness-110 disabled:opacity-50";

export function PasswordInput({
  value,
  onChange,
  autoComplete,
  autoFocus,
  minLength,
}: {
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  autoFocus?: boolean;
  minLength?: number;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        type={shown ? "text" : "password"}
        required
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        minLength={minLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${authInputCls} pr-16`}
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        className="absolute right-2 top-1/2 mt-0.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-500 hover:text-slate-800"
      >
        {shown ? "Hide" : "Show"}
      </button>
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
      {message}
    </p>
  );
}
