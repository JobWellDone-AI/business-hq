import { useId, useMemo, useState } from "react";
import type { Json } from "../../lib/database.types";
import { TAG_MODES, tagMatches, type Cfg } from "../../lib/automationRegistry";
import type { TagUse } from "../../hooks/useAutomationOptions";
import { small } from "./ui";

/**
 * Tag trigger options without SQL patterns: a match mode plus the real tags
 * (with deal counts) and a live preview of which tags match. Writes
 * {match, tag} or {match: "any", tags: [...]}, read by tag_config_matches().
 */
export default function TagMatchInput({ cfg, onChange, tags }: { cfg: Cfg; onChange: (c: Cfg) => void; tags: TagUse[] }) {
  const listId = useId();
  const [draft, setDraft] = useState("");
  const mode = String(cfg.match ?? "exact");
  const picked = Array.isArray(cfg.tags) ? (cfg.tags as Json[]).map(String) : [];

  const matching = useMemo(() => tags.filter((t) => tagMatches(t.label, cfg)), [tags, cfg]);
  const deals = matching.reduce((n, t) => n + t.deal_count, 0);
  const hasValue = mode === "any" ? picked.length > 0 : String(cfg.tag ?? "").trim() !== "";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm text-slate-600">that</span>
        <select
          value={mode}
          onChange={(e) =>
            onChange(e.target.value === "any"
              ? { match: "any", tags: cfg.tag ? [String(cfg.tag)] : [] }
              : { match: e.target.value, tag: String(cfg.tag ?? picked[0] ?? "") })
          }
          className={`${small} w-32`}
          aria-label="Tag match"
        >
          {TAG_MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
        <datalist id={listId}>
          {tags.map((t) => <option key={t.label} value={t.label}>{`${t.deal_count} deals`}</option>)}
        </datalist>
        {mode === "any" ? (
          <>
            {picked.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
                {t}
                <button type="button" onClick={() => onChange({ ...cfg, tags: picked.filter((x) => x !== t) })} aria-label={`Remove ${t}`} className="opacity-60 hover:opacity-100">
                  ✕
                </button>
              </span>
            ))}
            <input
              value={draft}
              list={listId}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && draft.trim()) {
                  e.preventDefault();
                  onChange({ ...cfg, tags: [...new Set([...picked, draft.trim().toLowerCase()])] });
                  setDraft("");
                }
              }}
              placeholder="Pick or type a tag, Enter"
              className={`${small} w-56`}
            />
          </>
        ) : (
          <input
            value={String(cfg.tag ?? "")}
            list={listId}
            onChange={(e) => onChange({ ...cfg, tag: e.target.value })}
            placeholder="Pick a tag…"
            className={`${small} w-56`}
          />
        )}
      </div>
      {hasValue && (
        <p className="text-xs text-slate-500">
          {matching.length === 0 ? (
            <>No existing tag matches yet. It will still fire when a matching tag first arrives.</>
          ) : (
            <>
              Matches {matching.length} tag{matching.length > 1 ? "s" : ""}:{" "}
              <span className="text-slate-700">{matching.slice(0, 6).map((t) => t.label).join(", ")}{matching.length > 6 ? ", …" : ""}</span>
              {" · "}
              {deals} deal{deals === 1 ? "" : "s"} carry one now
            </>
          )}
        </p>
      )}
    </div>
  );
}
