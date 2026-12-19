import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";
import { formatPhone, sortChannels, type ContactPhone } from "../lib/contacts";
import {
  fetchTemplates,
  fetchThread,
  fillTemplate,
  segmentCount,
  sendText,
  type MergeContext,
  type SmsMessage,
  type SmsTemplate,
} from "../lib/sms";
import { confirmContactWindow, leadTime } from "../lib/leadTime";
import { inputCls } from "./ui";

// One shared text thread per deal (everyone on the team sees it). Texts go out
// from the signed-in person's own number; replies land here and in the bell.
// Polls every 10 s while open.

const NO_TEXT = new Set(["dnc", "wrong", "disconnected"]);
const STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  sending: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  undelivered: "Not delivered",
  failed: "Failed",
  canceled: "Canceled",
};

function fmtWhen(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function TextThread({
  dealId,
  contactIds,
  merge,
  phones: givenPhones,
  selectedPhoneId,
  compact = false,
}: {
  dealId: string;
  /** whose phones can be texted (primary contact + co-owners); ignored when phones are given */
  contactIds?: string[];
  merge: MergeContext;
  phones?: ContactPhone[];
  /** preselect this phone (e.g. the one picked on the Follow Up card) */
  selectedPhoneId?: string | null;
  compact?: boolean;
}) {
  const { profile } = useAuth();
  const [messages, setMessages] = useState<SmsMessage[]>([]);
  const [templates, setTemplates] = useState<SmsTemplate[]>([]);
  const [fetchedPhones, setFetchedPhones] = useState<ContactPhone[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [phoneId, setPhoneId] = useState<string>("");
  const [body, setBody] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const phones = useMemo(() => givenPhones ?? fetchedPhones, [givenPhones, fetchedPhones]);
  const textable = phones.filter((p) => !NO_TEXT.has(p.status) && p.phone_e164);
  const contactKey = (contactIds ?? []).join(",");

  const load = useCallback(async () => {
    try {
      const rows = await fetchThread(dealId);
      setMessages(rows);
      if (rows.some((m) => m.direction === "inbound" && !m.read_at)) {
        await supabase.rpc("mark_sms_read", { p_deal: dealId });
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [dealId]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [load]);

  useEffect(() => {
    fetchTemplates()
      .then((t) => setTemplates(t.filter((x) => x.is_active)))
      .catch(() => undefined);
    supabase
      .from("profiles")
      .select("id, full_name")
      .then(({ data }) => {
        if (data) setNames(Object.fromEntries(data.map((p) => [p.id, p.full_name ?? ""])));
      });
  }, []);

  useEffect(() => {
    if (givenPhones || !contactKey) return;
    supabase
      .from("contact_phones")
      .select("*")
      .in("contact_id", contactKey.split(","))
      .is("deleted_at", null)
      .then(({ data }) => setFetchedPhones(sortChannels(data ?? [])));
  }, [givenPhones, contactKey]);

  // keep a valid phone picked: the caller's choice, else the first textable one
  useEffect(() => {
    const ok = (id: string | null | undefined) => !!id && textable.some((p) => p.id === id);
    if (ok(selectedPhoneId)) setPhoneId(selectedPhoneId!);
    else if (!ok(phoneId)) setPhoneId(textable[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPhoneId, phones]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length]);

  function pickTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    setTemplateId(t?.id ?? null);
    if (t) setBody(fillTemplate(t.body, { ...merge, myName: profile?.full_name }));
  }

  async function send() {
    setError(null);
    if (!phoneId || !body.trim()) return;
    if (/\{[a-z_]+\}/.test(body) && !window.confirm("This text still has a {field} that wasn't filled in. Send anyway?"))
      return;
    if (!confirmContactWindow("text", merge.state)) return;
    setBusy(true);
    try {
      await sendText({ dealId, phoneId, body, templateId });
      setBody("");
      setTemplateId(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      await load();
    }
  }

  const myNumber = profile?.twilio_number;
  const segs = segmentCount(body);
  const lt = leadTime(merge.state);

  return (
    <div className={compact ? "" : "max-w-2xl"}>
      <div
        className={`space-y-2 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-3 ${
          compact ? "max-h-64" : "max-h-[28rem]"
        }`}
      >
        {messages.length === 0 && <p className="text-sm text-slate-500">No texts yet.</p>}
        {messages.map((m) => {
          const out = m.direction === "outbound";
          const bad = m.status === "failed" || m.status === "undelivered" || m.status === "canceled";
          return (
            <div key={m.id} className={`flex ${out ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${
                  out ? "bg-emerald-600 text-white" : "bg-white text-slate-800 ring-1 ring-slate-200"
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                <p className={`mt-1 text-[11px] ${out ? "text-emerald-100" : "text-slate-400"}`}>
                  {out && m.user_id ? `${(names[m.user_id] ?? "").split(" ")[0] || "Team"} · ` : ""}
                  {fmtWhen(m.created_at)}
                  {out && (
                    <span className={bad ? "font-semibold text-amber-200" : ""}>
                      {" · "}
                      {m.source !== "manual" ? `${m.source} · ` : ""}
                      {STATUS_LABEL[m.status] ?? m.status}
                    </span>
                  )}
                </p>
                {bad && m.error_message && (
                  <p className="mt-1 text-[11px] text-amber-100">{m.error_message}</p>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {!myNumber ? (
        <p className="mt-2 text-xs text-slate-500">
          You don't have a texting number yet. The owner can assign one in Settings → Team.
        </p>
      ) : textable.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500">No textable phone on file (DNC, wrong and disconnected numbers are skipped).</p>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <label className="flex items-center gap-1">
              To
              <select
                value={phoneId}
                onChange={(e) => setPhoneId(e.target.value)}
                className="rounded border border-slate-300 px-1.5 py-1 text-xs"
              >
                {textable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {formatPhone(p)}
                    {p.label ? ` (${p.label})` : ""}
                  </option>
                ))}
              </select>
            </label>
            {templates.length > 0 && (
              <select
                value={templateId ?? ""}
                onChange={(e) => pickTemplate(e.target.value)}
                className="rounded border border-slate-300 px-1.5 py-1 text-xs"
              >
                <option value="">Template…</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
            <span className="text-slate-400">
              from {formatPhone({ phone_e164: myNumber, raw: myNumber })}
            </span>
            {lt && (
              <span className={lt.outside ? "font-medium text-amber-700" : "text-slate-400"}>
                · their time {lt.label}
              </span>
            )}
          </div>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
              e.stopPropagation(); // don't trigger the Follow Up page's hotkeys
            }}
            rows={compact ? 2 : 3}
            placeholder="Type a text…  (⌘/Ctrl+Enter to send)"
            className={inputCls}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">
              {body.length} chars · {segs} segment{segs === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              onClick={() => void send()}
              disabled={busy || !body.trim() || !phoneId}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              {busy ? "Sending…" : "Send text"}
            </button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
