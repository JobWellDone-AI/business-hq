import { useId, useMemo } from "react";
import type { Json } from "../../lib/database.types";
import {
  NO_VALUE, OP_LABEL, defaultValue, fieldsFor, isGroup,
  type CondItem, type Condition, type FieldDef,
} from "../../lib/automationRegistry";
import type { AutomationOptions } from "../../hooks/useAutomationOptions";
import { small } from "./ui";
import { CURRENCY_SYMBOL } from "../../lib/money";

/** "Only if" editor: AND of rows; a row can be an "any of these" (OR) group. */
export default function ConditionsEditor({
  value,
  onChange,
  o,
}: {
  value: CondItem[];
  onChange: (v: CondItem[]) => void;
  o: AutomationOptions;
}) {
  const fields = useMemo(() => fieldsFor(o), [o]);
  const setAt = (i: number, c: CondItem) => onChange(value.map((x, j) => (j === i ? c : x)));
  const removeAt = (i: number) => onChange(value.filter((_, j) => j !== i));
  const blank = (): Condition => ({ field: "tag", op: "has", value: "" });

  return (
    <div className="space-y-1.5">
      {value.length === 0 && <p className="text-xs text-slate-400">No filters: runs for every deal the trigger fires on.</p>}
      {value.map((c, i) => (
        <div key={i} className="flex items-start gap-2">
          <span className="w-9 pt-1.5 text-right text-xs font-semibold text-slate-400">{i === 0 ? "" : "and"}</span>
          {isGroup(c) ? (
            <div className="flex-1 space-y-1.5 rounded-md border border-sky-200 bg-sky-50/50 p-2">
              <p className="text-xs font-medium text-sky-800">Any of these is true:</p>
              {c.any.map((g, k) => (
                <div key={k} className="flex items-center gap-2">
                  <span className="w-6 text-right text-xs text-sky-700">{k === 0 ? "" : "or"}</span>
                  <ConditionRow
                    c={g}
                    fields={fields}
                    o={o}
                    onChange={(n) => setAt(i, { any: c.any.map((x, j) => (j === k ? n : x)) })}
                    onRemove={() => (c.any.length > 1 ? setAt(i, { any: c.any.filter((_, j) => j !== k) }) : removeAt(i))}
                  />
                </div>
              ))}
              <button type="button" onClick={() => setAt(i, { any: [...c.any, blank()] })} className="ml-8 text-xs font-medium text-sky-700">
                + or…
              </button>
            </div>
          ) : (
            <ConditionRow c={c} fields={fields} o={o} onChange={(n) => setAt(i, n)} onRemove={() => removeAt(i)} />
          )}
        </div>
      ))}
      <div className="ml-11 flex gap-3">
        <button type="button" onClick={() => onChange([...value, blank()])} className="text-xs font-medium text-emerald-700">
          + Filter
        </button>
        <button type="button" onClick={() => onChange([...value, { any: [blank(), blank()] }])} className="text-xs font-medium text-sky-700">
          + “Any of” group
        </button>
      </div>
    </div>
  );
}

function ConditionRow({
  c, fields, o, onChange, onRemove,
}: {
  c: Condition;
  fields: FieldDef[];
  o: AutomationOptions;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const f = fields.find((x) => x.key === c.field);
  const groups = [...new Set(fields.map((x) => x.group))];
  // legacy "matches (%)" rules stay editable
  const ops = f ? (c.op === "matches" && f.kind === "tag" ? [...f.ops, "matches"] : f.ops) : [c.op];

  return (
    <div className="flex flex-1 flex-wrap items-center gap-1.5">
      <select
        value={c.field}
        onChange={(e) => {
          const nf = fields.find((x) => x.key === e.target.value);
          const op = nf?.ops[0] ?? "eq";
          onChange({ field: e.target.value, op, value: defaultValue(nf, op) });
        }}
        className={`${small} w-44`}
        aria-label="Field"
      >
        {groups.map((g) => (
          <optgroup key={g} label={g}>
            {fields.filter((x) => x.group === g).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
          </optgroup>
        ))}
        {!f && <option value={c.field}>{c.field}</option>}
      </select>
      <select
        value={c.op}
        onChange={(e) => onChange({ ...c, op: e.target.value, value: sameShape(c.op, e.target.value) ? c.value : defaultValue(f, e.target.value) })}
        className={`${small} w-44`}
        aria-label="Operator"
      >
        {ops.map((op) => <option key={op} value={op}>{OP_LABEL[op] ?? op}</option>)}
      </select>
      {!NO_VALUE.has(c.op) && f && <ValueInput c={c} f={f} o={o} onChange={(value) => onChange({ ...c, value })} />}
      {f?.kind === "fact" && c.field === "in_cadence" && (
        <select
          value={String(c.value ?? "")}
          onChange={(e) => onChange({ ...c, value: e.target.value || null })}
          className={`${small} w-44`}
          aria-label="Cadence"
        >
          <option value="">any cadence</option>
          {o.cadences.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      )}
      <button type="button" onClick={onRemove} className="px-1 text-xs text-slate-400 hover:text-red-600" aria-label="Remove filter">
        ✕
      </button>
    </div>
  );
}

const shape = (op: string) => (op === "between" ? "pair" : ["in", "any_of", "none_of"].includes(op) ? "list" : NO_VALUE.has(op) ? "none" : "one");
const sameShape = (a: string, b: string) => shape(a) === shape(b);

function ValueInput({ c, f, o, onChange }: { c: Condition; f: FieldDef; o: AutomationOptions; onChange: (v: Json) => void }) {
  const listId = useId();
  const v = c.value;

  const options: { value: string; label: string }[] | null =
    f.kind === "stage" ? o.stages.map((s) => ({ value: s.id, label: s.label }))
    : f.kind === "pipeline" ? o.pipelines.map((p) => ({ value: p.id, label: p.label }))
    : f.kind === "lookup" ? ({ lead_source: o.leadSources, industry: o.industries, service: o.services }[c.field] ?? o.temperatures).map((x) => ({ value: x.id, label: x.label }))
    : f.kind === "state" ? o.states.map((s) => ({ value: s, label: s }))
    : f.kind === "custom" && f.unit === "select"
      ? (Array.isArray(o.customFields.find((x) => `custom:${x.key}` === c.field)?.options)
          ? (o.customFields.find((x) => `custom:${x.key}` === c.field)!.options as Json[]).map((x) => ({ value: String(x), label: String(x) }))
          : [])
    : f.kind === "custom" && f.unit === "bool" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }]
    : null;

  // suggestions for free-text values
  const suggestions =
    f.kind === "tag" ? o.tags.map((t) => t.label)
    : [];

  if (c.op === "between") {
    const pair = Array.isArray(v) ? v : [0, 0];
    return (
      <span className="flex items-center gap-1 text-xs text-slate-500">
        <NumberBox value={pair[0]} unit={f.unit} onChange={(n) => onChange([n, pair[1]])} />
        and
        <NumberBox value={pair[1]} unit={f.unit} onChange={(n) => onChange([pair[0], n])} />
      </span>
    );
  }

  if (["in", "any_of", "none_of"].includes(c.op)) {
    const list = Array.isArray(v) ? v.map(String) : [];
    const add = (x: string) => x.trim() && onChange([...new Set([...list, x.trim()])]);
    return (
      <span className="flex flex-wrap items-center gap-1">
        {list.map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs">
            {options?.find((p) => p.value === x)?.label ?? x}
            <button type="button" onClick={() => onChange(list.filter((y) => y !== x))} aria-label={`Remove ${x}`} className="opacity-60 hover:opacity-100">✕</button>
          </span>
        ))}
        {options ? (
          <select value="" onChange={(e) => add(e.target.value)} className={`${small} w-36`} aria-label="Add value">
            <option value="">+ add…</option>
            {options.filter((p) => !list.includes(p.value)).map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        ) : (
          <>
            <datalist id={listId}>{[...new Set(suggestions)].map((s) => <option key={s} value={s} />)}</datalist>
            <input
              list={listId}
              placeholder="type, Enter"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add(e.currentTarget.value);
                  e.currentTarget.value = "";
                }
              }}
              className={`${small} w-40`}
            />
          </>
        )}
      </span>
    );
  }

  if (options) {
    return (
      <select value={String(v ?? "")} onChange={(e) => onChange(e.target.value)} className={`${small} w-64`} aria-label="Value">
        <option value="">Choose…</option>
        {options.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      </select>
    );
  }

  if (f.kind === "number" || (f.kind === "custom" && f.unit === "number")) {
    return <NumberBox value={v} unit={f.unit} onChange={onChange} />;
  }
  if (f.kind === "custom" && f.unit === "date") {
    return <input type="date" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)} className={`${small} w-40`} aria-label="Date" />;
  }

  return (
    <>
      <datalist id={listId}>{[...new Set(suggestions)].map((s) => <option key={s} value={s} />)}</datalist>
      <input
        value={String(v ?? "")}
        list={suggestions.length ? listId : undefined}
        onChange={(e) => onChange(e.target.value)}
        placeholder={f.kind === "tag" ? "Pick a tag…" : "Value"}
        className={`${small} w-48`}
      />
    </>
  );
}

function NumberBox({ value, unit, onChange }: { value: Json; unit?: string; onChange: (n: number) => void }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-500">
      {unit === "$" && CURRENCY_SYMBOL}
      <input
        type="number"
        value={value == null || value === "" ? "" : Number(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`${small} w-24`}
        aria-label="Number"
      />
      {unit && unit !== "$" && unit !== "number" && unit}
    </span>
  );
}
