import type { ReactNode } from "react";
import { formatMoney } from "../lib/money";
import type { LookupValue } from "../hooks/useLookups";

export const inputCls =
  "mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 bg-white";

export function Field({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block text-xs font-medium text-slate-600 ${className}`}>
      {label}
      {children}
    </label>
  );
}

export function LookupSelect({
  value,
  onChange,
  options,
  allowEmpty = true,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  options: LookupValue[];
  allowEmpty?: boolean;
}) {
  return (
    <select
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={inputCls}
    >
      {allowEmpty && <option value="">—</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function fmtMoney(n: number | null | undefined): string {
  if (n == null) return "—";
  return formatMoney(n);
}

export function daysSince(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const d = new Date(dateStr + "T00:00:00");
  return Math.floor((Date.now() - d.getTime()) / 86_400_000);
}

/** Whole days since a timestamp, counted in local calendar days like daysSince. */
export function daysSinceTs(ts: string | null | undefined): number | null {
  return ts ? daysSince(new Date(ts).toLocaleDateString("en-CA")) : null;
}

export function parseMoney(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}
