import type { ReactNode } from "react";
import { inputCls } from "../../components/ui";

// inputCls is full-width; inline controls strip that (see compactCls in Deals.tsx)
export const small = inputCls.replace("w-full", "").replace("mt-1", "mt-0");

export const fmtTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : "—");

export const chip: Record<string, string> = {
  done: "bg-emerald-50 text-emerald-700",
  failed: "bg-red-50 text-red-700",
  running: "bg-sky-50 text-sky-700",
  skipped: "bg-slate-100 text-slate-500",
};

export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{children}</h3>;
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null;
}
