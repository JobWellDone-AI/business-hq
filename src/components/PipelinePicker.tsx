import { useEffect, useRef, useState } from "react";
import type { Pipeline } from "../hooks/usePipelines";

/**
 * GHL-style pipeline switcher: a button showing the current pipeline that
 * opens a searchable list (deal count per pipeline, ✓ on the current one)
 * with "+ New pipeline" at the bottom.
 */
export default function PipelinePicker({
  pipelines,
  value,
  counts,
  onChange,
  onNewPipeline,
}: {
  pipelines: Pipeline[];
  value: string | null;
  counts: Record<string, number>;
  onChange: (id: string) => void;
  /** Omit to hide "+ New pipeline" (e.g. for users who can't edit pipelines). */
  onNewPipeline?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const current = pipelines.find((p) => p.id === value);

  // close on outside click / Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const shown = pipelines.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          setQuery("");
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex min-w-56 items-center justify-between gap-3 rounded-md border border-slate-300 bg-white px-3 py-2 text-left text-sm font-semibold text-slate-800 shadow-sm hover:border-emerald-400"
      >
        <span className="truncate">{current?.name ?? "Choose pipeline"}</span>
        <span className="text-xs text-slate-400">▾</span>
      </button>

      {open && (
        <div className="absolute left-0 z-30 mt-1 w-72 rounded-md border border-slate-200 bg-white shadow-lg">
          <div className="border-b border-slate-100 p-2">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search pipelines"
              className="w-full rounded border border-slate-200 px-2 py-1 text-sm focus:border-emerald-500 focus:outline-none"
              aria-label="Search pipelines"
            />
          </div>
          <ul role="listbox" className="max-h-72 overflow-y-auto py-1">
            {shown.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={p.id === value}
                  onClick={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-emerald-50 ${
                    p.id === value ? "font-semibold text-emerald-700" : "text-slate-700"
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span className="ml-2 flex shrink-0 items-center gap-2 text-xs text-slate-400">
                    {counts[p.id] ?? 0}
                    {p.id === value && <span className="text-emerald-600">✓</span>}
                  </span>
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-slate-400">No pipeline matches.</li>}
          </ul>
          {onNewPipeline && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onNewPipeline();
              }}
              className="w-full border-t border-slate-100 px-3 py-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50"
            >
              + New pipeline
            </button>
          )}
        </div>
      )}
    </div>
  );
}
