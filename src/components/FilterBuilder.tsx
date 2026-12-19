import { useState } from "react";
import {
  NO_VALUE_OPS,
  OP_LABELS,
  opsFor,
  type FieldDef,
  type FilterCondition,
  type ViewFilters,
} from "../lib/filters";
import { inputCls } from "./ui";

export interface RefOption {
  id: string;
  label: string;
}

/**
 * Right-hand drawer for building view filters, modelled on GHL's smart-list
 * filter: each box is a group of AND'd conditions, boxes are OR'd together.
 * Edits are local until Apply.
 */
export default function FilterBuilder({
  open,
  value,
  fields,
  refOptions,
  onApply,
  onClose,
}: {
  open: boolean;
  value: ViewFilters;
  fields: FieldDef[];
  /** Choices for "ref" and "tag" fields, keyed by field key. */
  refOptions: Record<string, RefOption[]>;
  onApply: (f: ViewFilters) => void;
  onClose: () => void;
}) {
  const [groups, setGroups] = useState<FilterCondition[][]>(value.groups);
  const [lastValue, setLastValue] = useState(value);
  // re-seed local state whenever the drawer is reopened with new filters
  if (value !== lastValue) {
    setLastValue(value);
    setGroups(value.groups);
  }

  if (!open) return null;

  const blank = (): FilterCondition => ({ field: fields[0]?.key ?? "", op: opsFor(fields[0])[0] ?? "eq", value: "" });

  function update(gi: number, ci: number, patch: Partial<FilterCondition>) {
    setGroups((gs) =>
      gs.map((g, i) =>
        i !== gi
          ? g
          : g.map((c, j) => {
              if (j !== ci) return c;
              const next = { ...c, ...patch };
              if (patch.field) {
                // field changed: reset op/value to something valid for its kind
                const f = fields.find((x) => x.key === patch.field);
                next.op = opsFor(f)[0] ?? "eq";
                next.value = "";
              }
              return next;
            })
      )
    );
  }

  const removeCond = (gi: number, ci: number) =>
    setGroups((gs) => gs.map((g, i) => (i === gi ? g.filter((_, j) => j !== ci) : g)).filter((g) => g.length > 0));

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/20" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-md flex-col bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
        aria-label="Filters"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold">Filters</h2>
          <button type="button" onClick={() => setGroups([])} className="text-xs text-slate-500 hover:text-slate-800">
            Clear all
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {groups.length === 0 && (
            <p className="text-sm text-slate-400">No filters — every deal in the pipeline is shown.</p>
          )}
          {groups.map((g, gi) => (
            <div key={gi}>
              {gi > 0 && (
                <p className="my-2 text-center text-xs font-semibold uppercase tracking-wide text-slate-400">or</p>
              )}
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                {g.map((c, ci) => {
                  const f = fields.find((x) => x.key === c.field);
                  const options = refOptions[c.field];
                  return (
                    <div key={ci} className="space-y-1.5">
                      {ci > 0 && <p className="text-xs font-semibold uppercase text-slate-400">and</p>}
                      <div className="flex gap-1.5">
                        <select
                          value={c.field}
                          onChange={(e) => update(gi, ci, { field: e.target.value })}
                          className={`${inputCls} mt-0`}
                          aria-label="Field"
                        >
                          {fields.map((x) => (
                            <option key={x.key} value={x.key}>{x.label}</option>
                          ))}
                        </select>
                        <select
                          value={c.op}
                          onChange={(e) => update(gi, ci, { op: e.target.value as FilterCondition["op"] })}
                          className={`${inputCls} mt-0 w-36`}
                          aria-label="Operator"
                        >
                          {opsFor(f).map((op) => (
                            <option key={op} value={op}>{OP_LABELS[op]}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => removeCond(gi, ci)}
                          className="px-1 text-slate-400 hover:text-red-600"
                          aria-label="Remove condition"
                        >
                          ✕
                        </button>
                      </div>
                      {!NO_VALUE_OPS.includes(c.op) &&
                        (options ? (
                          <select
                            value={String(c.value ?? "")}
                            onChange={(e) => update(gi, ci, { value: e.target.value })}
                            className={`${inputCls} mt-0`}
                            aria-label="Value"
                          >
                            <option value="">Choose…</option>
                            {options.map((o) => (
                              <option key={o.id} value={o.id}>{o.label}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={f?.kind === "number" ? "number" : f?.kind === "date" ? "date" : "text"}
                            value={String(c.value ?? "")}
                            onChange={(e) => update(gi, ci, { value: e.target.value })}
                            className={`${inputCls} mt-0`}
                            placeholder="Value"
                            aria-label="Value"
                          />
                        ))}
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setGroups((gs) => gs.map((x, i) => (i === gi ? [...x, blank()] : x)))}
                  className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
                >
                  + And
                </button>
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setGroups((gs) => [...gs, [blank()]])}
            className="rounded-md border border-dashed border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
          >
            {groups.length === 0 ? "+ Add filter" : "+ Or"}
          </button>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onApply({ groups: groups.filter((g) => g.length > 0) });
              onClose();
            }}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Apply
          </button>
        </div>
      </aside>
    </div>
  );
}
