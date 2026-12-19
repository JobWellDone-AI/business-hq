import { useEffect, useRef, useState } from "react";
import { createCompany, searchCompanies } from "../lib/companies";
import { inputCls } from "./ui";

type Hit = Awaited<ReturnType<typeof searchCompanies>>[number];

/** Pick a company by name or website, or create one from what was typed. */
export default function CompanyPicker({
  value,
  valueLabel,
  onChange,
  userId,
  autoFocus,
}: {
  value: string | null;
  /** Name of the selected company, shown when the field isn't being edited. */
  valueLabel?: string | null;
  onChange: (id: string | null, name: string | null) => void;
  userId: string;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const t = setTimeout(() => {
      searchCompanies(text).then((h) => alive && setHits(h), (e: Error) => alive && setError(e.message));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [text, open]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  async function create() {
    const name = text.trim();
    if (!name) return;
    setError(null);
    try {
      const looksLikeSite = /\.[a-z]{2,}(\/|$)/i.test(name) && !/\s/.test(name);
      const { id } = await createCompany({
        name: looksLikeSite ? name.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "") : name,
        website: looksLikeSite ? name : null,
        created_by: userId,
      });
      onChange(id, name);
      setText("");
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const exact = hits.some((h) => h.name.toLowerCase() === text.trim().toLowerCase());

  return (
    <div ref={box} className="relative">
      {value && !open ? (
        <div className="mt-1 flex items-center gap-2">
          <span className="flex-1 truncate rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm font-semibold text-slate-900">
            {valueLabel ?? "Company"}
          </span>
          <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-slate-600 hover:underline">
            Change
          </button>
          <button type="button" onClick={() => onChange(null, null)} className="text-xs text-slate-500 hover:text-red-700">
            Clear
          </button>
        </div>
      ) : (
        <input
          value={text}
          autoFocus={autoFocus}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "Enter") {
              e.preventDefault();
              if (hits[0] && hits[0].name.toLowerCase() === text.trim().toLowerCase()) {
                onChange(hits[0].id, hits[0].name);
                setOpen(false);
              } else void create();
            }
          }}
          placeholder="Company name or website"
          className={inputCls}
        />
      )}
      {open && (
        <div className="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-md border border-slate-300 bg-white py-1 text-sm shadow-lg">
          {hits.map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => {
                onChange(h.id, h.name);
                setText("");
                setOpen(false);
              }}
              className="block w-full px-3 py-1.5 text-left hover:bg-emerald-50"
            >
              <span className="font-medium text-slate-900">{h.name}</span>
              <span className="ml-2 text-xs text-slate-500">
                {[h.website, [h.city, h.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
              </span>
            </button>
          ))}
          {text.trim() && !exact && (
            <button
              type="button"
              onClick={() => void create()}
              className="block w-full px-3 py-1.5 text-left font-semibold text-slate-900 hover:bg-emerald-50"
            >
              + Create “{text.trim()}”
            </button>
          )}
          {!hits.length && !text.trim() && <p className="px-3 py-1.5 text-slate-500">Type to search companies</p>}
          {error && <p className="px-3 py-1.5 text-red-700">{error}</p>}
        </div>
      )}
    </div>
  );
}
