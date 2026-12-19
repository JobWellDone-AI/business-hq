import type { Json } from "../lib/database.types";
import { fieldOptions, type CustomValues, type FieldDefinition } from "../lib/contacts";
import { Field, inputCls } from "./ui";

/** Inputs for every active custom field of one entity. Controlled: the parent
 *  owns the custom_fields object and saves it with the rest of the record.
 *  Values for archived definitions are left untouched in the object. */
export default function CustomFieldsEditor({
  defs,
  values,
  onChange,
}: {
  defs: FieldDefinition[];
  values: CustomValues;
  onChange: (next: CustomValues) => void;
}) {
  const active = defs.filter((d) => !d.is_archived);
  if (active.length === 0) return null;

  const set = (key: string, v: Json | undefined) => {
    const next = { ...values };
    if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) delete next[key];
    else next[key] = v;
    onChange(next);
  };

  return (
    <div className="grid grid-cols-3 gap-3">
      {active.map((d) => {
        const v = values[d.key];
        const opts = fieldOptions(d);
        let input;
        switch (d.field_type) {
          case "number":
            input = (
              <input
                type="number"
                step="any"
                value={typeof v === "number" ? v : ""}
                onChange={(e) => set(d.key, e.target.value === "" ? undefined : Number(e.target.value))}
                className={inputCls}
              />
            );
            break;
          case "date":
            input = (
              <input type="date" value={typeof v === "string" ? v : ""} onChange={(e) => set(d.key, e.target.value || undefined)} className={inputCls} />
            );
            break;
          case "bool":
            input = (
              <select
                value={v === true ? "yes" : v === false ? "no" : ""}
                onChange={(e) => set(d.key, e.target.value === "" ? undefined : e.target.value === "yes")}
                className={inputCls}
              >
                <option value="">—</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            );
            break;
          case "select":
            input = (
              <select value={typeof v === "string" ? v : ""} onChange={(e) => set(d.key, e.target.value || undefined)} className={inputCls}>
                <option value="">—</option>
                {/* keep an off-list value (e.g. imported) selectable */}
                {typeof v === "string" && v && !opts.includes(v) && <option value={v}>{v}</option>}
                {opts.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            );
            break;
          case "multiselect": {
            const picked = Array.isArray(v) ? v.map(String) : [];
            input = (
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 rounded-md border border-slate-300 bg-white px-2 py-1.5">
                {[...new Set([...opts, ...picked])].map((o) => (
                  <label key={o} className="flex items-center gap-1 text-sm font-normal text-slate-700">
                    <input
                      type="checkbox"
                      checked={picked.includes(o)}
                      onChange={(e) => set(d.key, e.target.checked ? [...picked, o] : picked.filter((p) => p !== o))}
                    />
                    {o}
                  </label>
                ))}
                {opts.length === 0 && picked.length === 0 && <span className="text-xs text-slate-400">No options defined</span>}
              </div>
            );
            break;
          }
          case "url":
            input = (
              <div className="flex items-center gap-1">
                <input type="url" value={typeof v === "string" ? v : ""} onChange={(e) => set(d.key, e.target.value || undefined)} className={inputCls} />
                {typeof v === "string" && v && (
                  <a href={v} target="_blank" rel="noreferrer" className="mt-1 text-xs text-emerald-700 hover:underline">
                    open
                  </a>
                )}
              </div>
            );
            break;
          default:
            input = (
              <input value={typeof v === "string" ? v : v == null ? "" : String(v)} onChange={(e) => set(d.key, e.target.value || undefined)} className={inputCls} />
            );
        }
        return (
          <Field key={d.id} label={d.label} className={d.field_type === "multiselect" ? "col-span-3" : ""}>
            {input}
          </Field>
        );
      })}
    </div>
  );
}
