import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import Papa from "papaparse";
import { useAuth } from "../contexts/AuthContext";
import { useLookups } from "../hooks/useLookups";
import { usePipelines } from "../hooks/usePipelines";
import { customHeader, fetchFieldDefinitions, type FieldDefinition } from "../lib/contacts";
import { inputCls } from "../components/ui";
import { USE_COMPANIES } from "../lib/brand";
import {
  TARGETS,
  autoMapColumn,
  matchCustomColumns,
  runImport,
  type ColumnMapping,
  type ImportSummary,
  type TargetKey,
} from "../lib/importDeals";
import { unescapeCell } from "../lib/csvCells";

type Step = "upload" | "map" | "importing" | "done";

const EMPTY_MAPPING = Object.fromEntries(
  TARGETS.map((t) => [t.key, -1])
) as ColumnMapping;

export default function DealsImport() {
  const { session } = useAuth();
  const { lookups } = useLookups();
  const pipes = usePipelines();
  const [fieldDefs, setFieldDefs] = useState<FieldDefinition[]>([]);
  useEffect(() => {
    fetchFieldDefinitions().then(setFieldDefs, () => setFieldDefs([]));
  }, []);
  const location = useLocation();
  // Arriving from the "Replace All Leads" flow defaults duplicate detection
  // off, so a company with several deals in a backup keeps all of them.
  const arrivedFromReplace = (location.state as { replaceAll?: boolean } | null)
    ?.replaceAll === true;

  const [step, setStep] = useState<Step>("upload");
  const [skipDedupe, setSkipDedupe] = useState(arrivedFromReplace);
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>(EMPTY_MAPPING);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  function handleFile(file: File) {
    setError(null);
    setFileName(file.name);
    Papa.parse<string[]>(file, {
      skipEmptyLines: "greedy",
      complete: (result) => {
        if (result.data.length < 2) {
          setError("File appears to be empty (needs a header row plus data).");
          return;
        }
        // unique-ify duplicate header names: Status, Status.1, Status.2 …
        const seen = new Map<string, number>();
        const hdrs = (result.data[0] as string[]).map((raw) => {
          // strip UTF-8 BOM (Excel exports) before matching
          const h = (raw ?? "").replace(/^﻿/, "").trim() || "column";
          const n = seen.get(h) ?? 0;
          seen.set(h, n + 1);
          return n === 0 ? h : `${h}.${n}`;
        });
        const dataRows = (result.data.slice(1) as string[][]).map((r) =>
          hdrs.map((_, i) => unescapeCell((r[i] ?? "").toString()))
        );

        const auto = { ...EMPTY_MAPPING };
        hdrs.forEach((h, i) => {
          const target = autoMapColumn(h);
          if (target && auto[target] === -1) auto[target] = i;
        });

        setHeaders(hdrs);
        setRows(dataRows);
        setMapping(auto);
        setStep("map");
      },
      error: (e) => setError(`Could not parse file: ${e.message}`),
    });
  }

  const customColumns = useMemo(
    () => matchCustomColumns(headers, fieldDefs.filter((d) => !d.is_archived)),
    [headers, fieldDefs]
  );

  const mappedCount = useMemo(
    () => Object.values(mapping).filter((v) => v >= 0).length,
    [mapping]
  );

  async function startImport() {
    if (!session) return;
    setStep("importing");
    setProgress({ done: 0, total: rows.length });
    const result = await runImport(
      rows,
      mapping,
      lookups,
      pipes,
      session.user.id,
      (done, total) => setProgress({ done, total }),
      { dedupe: !skipDedupe, customColumns, useCompanies: USE_COMPANIES }
    );
    setSummary(result);
    setStep("done");
  }

  return (
    <div>
      <div className="flex items-baseline gap-3">
        <Link to="/deals" className="text-sm text-emerald-700 hover:underline">
          ← Deals
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Import Leads</h1>
      </div>

      {error && (
        <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {step === "upload" && (
        <div className="mt-8 max-w-xl">
          <label className="flex h-40 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 bg-white text-sm text-slate-500 hover:border-emerald-400 hover:text-emerald-700">
            <span className="text-2xl">📥</span>
            <span className="mt-2 font-medium">Choose a CSV file</span>
            <span className="mt-1 text-xs">
              Exporting from Excel? File → Save As → CSV first.
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
              }}
            />
          </label>
          <p className="mt-4 text-xs text-slate-400">
            Each row becomes a deal with its person{USE_COMPANIES && " and, when the row has one, its company"}.
            Rows already in the CRM are skipped ({USE_COMPANIES && "companies by website or name; "}people by
            email, phone, then name), so re-running a file is safe. Industry, Service, Stage and Temperature
            columns must match the labels in Settings; anything else is kept in the
            deal's notes.
          </p>
        </div>
      )}

      {step === "map" && (
        <div className="mt-6 space-y-6">
          <p className="text-sm text-slate-600">
            <span className="font-medium">{fileName}</span> — {rows.length} data
            rows. {mappedCount} of {TARGETS.length} fields mapped. Fix any that
            auto-detection missed, then import.
          </p>

          <section className="max-w-2xl">
            <h2 className="text-sm font-semibold text-slate-700">Column mapping</h2>
            <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2">
              {TARGETS.map((t) => (
                <label
                  key={t.key}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span className="text-slate-600">{t.label}</span>
                  <select
                    value={mapping[t.key]}
                    onChange={(e) =>
                      setMapping((m) => ({
                        ...m,
                        [t.key]: Number(e.target.value),
                      }))
                    }
                    className={`${inputCls} mt-0 w-48`}
                  >
                    <option value={-1}>— not in file —</option>
                    {headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </section>

          {customColumns.length > 0 && (
            <section className="max-w-2xl">
              <h2 className="text-sm font-semibold text-slate-700">Custom fields detected</h2>
              <p className="mt-1 text-sm text-slate-600">
                {customColumns.map((c) => customHeader(c.def)).join(" · ")}
              </p>
            </section>
          )}

          <section>
            <h2 className="text-sm font-semibold text-slate-700">
              Preview (first 5 rows)
            </h2>
            <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200">
                    {headers.map((h, i) => {
                      const target = (
                        Object.entries(mapping) as [TargetKey, number][]
                      ).find(([, idx]) => idx === i)?.[0];
                      return (
                        <th key={i} className="whitespace-nowrap px-2 py-2">
                          <p className="font-semibold text-slate-700">{h}</p>
                          <p
                            className={
                              target || customColumns.some((c) => c.index === i)
                                ? "font-normal text-emerald-600"
                                : "font-normal text-slate-300"
                            }
                          >
                            {target
                              ? `→ ${TARGETS.find((t) => t.key === target)?.label}`
                              : customColumns.some((c) => c.index === i)
                                ? "→ custom field"
                                : "ignored"}
                          </p>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 5).map((r, ri) => (
                    <tr key={ri} className="border-b border-slate-100 last:border-0">
                      {r.map((c, ci) => (
                        <td key={ci} className="max-w-48 truncate whitespace-nowrap px-2 py-1.5 text-slate-600">
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <label className="flex items-start gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={skipDedupe}
              onChange={(e) => setSkipDedupe(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Skip duplicate-company detection</span> —
              import every row even if a company repeats.{" "}
              {arrivedFromReplace
                ? "Recommended here: you just cleared all leads, so this restores your sheet exactly (a company with several deals keeps them all)."
                : "Leave off for normal imports so leads you already have aren't re-added."}
            </span>
          </label>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => void startImport()}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Import {rows.length} rows
            </button>
            <button
              type="button"
              onClick={() => {
                setStep("upload");
                setRows([]);
                setHeaders([]);
              }}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
            >
              Choose different file
            </button>
          </div>
        </div>
      )}

      {step === "importing" && (
        <div className="mt-10 max-w-md">
          <p className="text-sm font-medium text-slate-700">
            Importing… {progress.done} / {progress.total}
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full bg-emerald-600 transition-all"
              style={{
                width: progress.total
                  ? `${(progress.done / progress.total) * 100}%`
                  : "0%",
              }}
            />
          </div>
        </div>
      )}

      {step === "done" && summary && (
        <div className="mt-6 max-w-2xl space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
            <h2 className="font-semibold text-emerald-800">Import complete</h2>
            <ul className="mt-2 space-y-1 text-sm text-emerald-900">
              <li>{summary.companiesCreated} companies created</li>
              <li>{summary.contactsCreated} contacts created</li>
              <li>{summary.dealsCreated} deals created</li>
              <li>{summary.tasksCreated} follow-up tasks created</li>
              <li>{summary.skippedDuplicates.length} skipped as already in the CRM</li>
              {summary.skippedNoName.length > 0 && (
                <li>
                  {summary.skippedNoName.length} skipped with no company or person name (rows{" "}
                  {summary.skippedNoName.slice(0, 20).join(", ")}
                  {summary.skippedNoName.length > 20 && "…"})
                </li>
              )}
            </ul>
          </div>

          {Object.keys(summary.unknownLabels).length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
              <h3 className="font-semibold text-amber-800">
                Labels I didn’t recognize (left blank, kept in the deal’s notes)
              </h3>
              <ul className="mt-1 text-amber-900">
                {Object.entries(summary.unknownLabels).map(([s, n]) => (
                  <li key={s}>
                    “{s}” × {n}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summary.skippedDuplicates.length > 0 && (
            <details className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <summary className="cursor-pointer font-semibold text-slate-700">
                Skipped duplicates ({summary.skippedDuplicates.length})
              </summary>
              <ul className="mt-2 space-y-0.5 text-slate-600">
                {summary.skippedDuplicates.map((d) => (
                  <li key={d.row}>
                    Row {d.row}: {d.company} — {d.why}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {summary.errors.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm">
              <h3 className="font-semibold text-red-800">Errors</h3>
              <ul className="mt-1 text-red-900">
                {summary.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          <Link
            to="/deals"
            className="inline-block rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Go to Deals
          </Link>
        </div>
      )}
    </div>
  );
}
