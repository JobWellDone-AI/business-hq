import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../contexts/AuthContext";
import CallButton from "../components/CallButton";
import { inputCls } from "../components/ui";
import { formatPhone } from "../lib/contacts";
import { sendText, segmentCount } from "../lib/sms";
import { confirmContactWindow, leadTime } from "../lib/leadTime";
import { APP_NAME } from "../lib/brand";
import {
  NO_LINE,
  filterItems,
  groupConversations,
  ownerName,
  toItems,
  type CallRow,
  type Conversation,
  type InboxItem,
  type LineOwner,
  type SmsRow,
} from "../lib/inbox";

// Inbox (phone add-on, 0020): all calls and texts on every team number in one place.
// Check the lines (yours, Mae's…) to see; pick a conversation to read the
// whole back-and-forth, reply, or call back. Live over Supabase Realtime,
// with a 30 s poll as a fallback.

const PAGE = 1000;
const RANGES = [7, 30, 90] as const;
const LINES_KEY = "crm.inbox.lines";

function fmtWhen(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const phoneLabel = (e164: string) => formatPhone({ phone_e164: e164, raw: e164 });

async function fetchPaged<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; from < 10 * PAGE; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function loadSavedLines(): string[] | null {
  try {
    const raw = localStorage.getItem(LINES_KEY);
    return raw ? (JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

export default function Inbox() {
  const { session } = useAuth();
  const [params, setParams] = useSearchParams();
  const [owners, setOwners] = useState<LineOwner[]>([]);
  const [sms, setSms] = useState<SmsRow[]>([]);
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<number>(30);
  const [lines, setLines] = useState<Set<string> | null>(null);
  const [kind, setKind] = useState<"all" | "text" | "call">("all");
  const [needsAttention, setNeedsAttention] = useState(false);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"conversations" | "log">("conversations");
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    try {
      const [o, s, c] = await Promise.all([
        supabase.from("profiles").select("id, full_name, twilio_number").order("full_name"),
        fetchPaged<SmsRow>((a, b) =>
          supabase
            .from("sms_messages")
            .select("id, direction, deal_id, phone_id, user_id, from_number, to_number, body, status, read_at, created_at, contact:contacts(full_name)")
            .gte("created_at", since)
            .order("created_at", { ascending: false })
            .range(a, b) as unknown as PromiseLike<{ data: SmsRow[] | null; error: { message: string } | null }>
        ),
        fetchPaged<CallRow>((a, b) =>
          supabase
            .from("calls")
            .select("id, direction, deal_id, phone_id, user_id, from_number, to_number, status, duration_seconds, started_at, contact:contacts(full_name)")
            .gte("started_at", since)
            .order("started_at", { ascending: false })
            .range(a, b) as unknown as PromiseLike<{ data: CallRow[] | null; error: { message: string } | null }>
        ),
      ]);
      if (o.error) throw new Error(o.error.message);
      setOwners(o.data ?? []);
      setSms(s);
      setCalls(c);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [days]);

  // live: reload (debounced) whenever a text or call is written
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    void load();
    const poll = window.setInterval(() => void load(), 30_000);
    const soon = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void load(), 800);
    };
    const channel = supabase
      .channel("inbox")
      .on("postgres_changes", { event: "*", schema: "public", table: "sms_messages" }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "calls" }, soon)
      .subscribe();
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timer.current);
      void supabase.removeChannel(channel);
    };
  }, [load]);

  // the lines (numbers) to show: saved choice, else everyone's
  const lineOptions = useMemo(() => {
    const opts = owners.filter((o) => o.twilio_number).map((o) => ({ id: o.id, label: ownerName(o), number: o.twilio_number }));
    return [...opts, { id: NO_LINE, label: "Other numbers", number: null }];
  }, [owners]);
  useEffect(() => {
    if (lines || !owners.length) return;
    const saved = loadSavedLines();
    const valid = new Set(lineOptions.map((l) => l.id));
    const pick = saved?.filter((id) => valid.has(id));
    setLines(new Set(pick?.length ? pick : [...valid]));
  }, [owners, lineOptions, lines]);

  function toggleLine(id: string) {
    const next = new Set(lines ?? []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setLines(next);
    try {
      localStorage.setItem(LINES_KEY, JSON.stringify([...next]));
    } catch {
      // storage blocked: the choice lasts for this visit
    }
  }

  const allItems = useMemo(() => toItems(sms, calls, owners), [sms, calls, owners]);
  const items = useMemo(
    () => (lines ? filterItems(allItems, { lines, kind, needsAttention, search }) : []),
    [allItems, lines, kind, needsAttention, search]
  );
  const conversations = useMemo(() => groupConversations(items), [items]);
  const ownerById = useMemo(() => new Map(owners.map((o) => [o.id, o])), [owners]);
  const lineLabel = (id: string | null) => (id ? ownerName(ownerById.get(id)) : "Other number");

  // ?deal=… (from a notification) picks that contact's conversation
  const dealParam = params.get("deal");
  useEffect(() => {
    if (!dealParam || !allItems.length) return;
    const hit = allItems.find((i) => i.dealId === dealParam);
    if (hit) {
      setSelected(hit.other);
      setView("conversations");
    }
    setParams({}, { replace: true });
  }, [dealParam, allItems, setParams]);

  // the open conversation, built from everything loaded (not just the filtered view)
  const current = useMemo(
    () => (selected ? groupConversations(allItems.filter((i) => i.other === selected))[0] ?? null : null),
    [selected, allItems]
  );

  const unreadTotal = allItems.filter((i) => i.unread && lines?.has(i.line ?? NO_LINE)).length;

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Inbox</h1>
          <p className="text-sm text-slate-500">
            Every call and text on your {APP_NAME} numbers{unreadTotal ? ` · ${unreadTotal} unread text${unreadTotal === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        <div className="flex rounded-md border border-slate-300 bg-white p-0.5 text-sm">
          {(["conversations", "log"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={`rounded px-3 py-1 ${view === v ? "bg-emerald-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {v === "conversations" ? "Conversations" : "Activity log"}
            </button>
          ))}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
        <fieldset className="flex flex-wrap items-center gap-3">
          <legend className="sr-only">Phone lines</legend>
          <span className="font-medium text-slate-700">Lines:</span>
          {lineOptions.map((l) => (
            <label key={l.id} className="flex items-center gap-1.5" title={l.number ? phoneLabel(l.number) : `Numbers with no owner in ${APP_NAME}`}>
              <input type="checkbox" checked={!!lines?.has(l.id)} onChange={() => toggleLine(l.id)} />
              {l.label}
              {l.id === session?.user.id && <span className="text-xs text-slate-400">(me)</span>}
            </label>
          ))}
        </fieldset>
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="rounded border border-slate-300 px-2 py-1" aria-label="Show">
          <option value="all">Calls + texts</option>
          <option value="text">Texts only</option>
          <option value="call">Calls only</option>
        </select>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={needsAttention} onChange={(e) => setNeedsAttention(e.target.checked)} />
          Unread + missed only
        </label>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded border border-slate-300 px-2 py-1" aria-label="Date range">
          {RANGES.map((d) => (
            <option key={d} value={d}>
              Last {d} days
            </option>
          ))}
        </select>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, number, text…"
          className="min-w-48 flex-1 rounded border border-slate-300 px-2 py-1"
        />
      </div>

      {error && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {loading && <p className="text-sm text-slate-500">Loading…</p>}

      {!loading && view === "log" && <ActivityLog items={items} lineLabel={lineLabel} onOpen={(o) => { setSelected(o); setView("conversations"); }} />}

      {!loading && view === "conversations" && (
        <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
          <ul className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white">
            {conversations.length === 0 && <li className="px-3 py-8 text-center text-sm text-slate-400">No calls or texts match.</li>}
            {conversations.map((c) => (
              <li key={c.other}>
                <button
                  type="button"
                  onClick={() => setSelected(c.other)}
                  aria-current={selected === c.other}
                  className={`block w-full px-3 py-2 text-left hover:bg-slate-50 ${selected === c.other ? "bg-emerald-50" : ""}`}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={`truncate ${c.unread || c.missed ? "font-semibold text-slate-900" : "font-medium text-slate-700"}`}>
                      {c.contactName ?? phoneLabel(c.other)}
                    </span>
                    <span className="shrink-0 text-xs text-slate-400">{fmtWhen(c.last.at)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                    <span aria-hidden="true">{c.last.kind === "call" ? "📞" : "💬"}</span>
                    <span className={`truncate ${c.last.missed ? "text-red-600" : ""}`}>
                      {c.last.direction === "outbound" && c.last.kind === "text" ? "You: " : ""}
                      {c.last.text}
                    </span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                    {c.lines.map((l) => (
                      <span key={l ?? NO_LINE} className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        {lineLabel(l)}
                      </span>
                    ))}
                    {c.unread > 0 && <span className="rounded bg-emerald-600 px-1.5 py-0.5 font-semibold text-white">{c.unread} unread</span>}
                    {c.missed > 0 && <span className="rounded bg-red-100 px-1.5 py-0.5 font-semibold text-red-700">{c.missed} missed</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {current ? (
            <ConversationPane key={current.other} convo={current} lineLabel={lineLabel} onChanged={() => void load()} />
          ) : (
            <div className="hidden items-center justify-center rounded-lg border border-dashed border-slate-300 text-sm text-slate-400 lg:flex">
              Pick a conversation
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ActivityLog({
  items,
  lineLabel,
  onOpen,
}: {
  items: InboxItem[];
  lineLabel: (id: string | null) => string;
  onOpen: (other: string) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">When</th>
            <th className="px-3 py-2">Line</th>
            <th className="px-3 py-2">Type</th>
            <th className="px-3 py-2">Contact</th>
            <th className="px-3 py-2">Details</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.length === 0 && (
            <tr>
              <td colSpan={5} className="px-3 py-8 text-center text-slate-400">
                No calls or texts match.
              </td>
            </tr>
          )}
          {items.map((i) => (
            <tr key={i.key} className={i.unread ? "bg-emerald-50/50" : ""}>
              <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{fmtWhen(i.at)}</td>
              <td className="whitespace-nowrap px-3 py-1.5">{lineLabel(i.line)}</td>
              <td className="whitespace-nowrap px-3 py-1.5">
                {i.kind === "call" ? "📞" : "💬"} {i.direction === "inbound" ? "In" : "Out"}
              </td>
              <td className="whitespace-nowrap px-3 py-1.5">
                <button type="button" onClick={() => onOpen(i.other)} className="text-emerald-700 hover:underline">
                  {i.contactName ?? phoneLabel(i.other)}
                </button>
              </td>
              <td className={`max-w-md truncate px-3 py-1.5 ${i.missed ? "text-red-600" : "text-slate-700"}`} title={i.text}>
                {i.text}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConversationPane({
  convo,
  lineLabel,
  onChanged,
}: {
  convo: Conversation;
  lineLabel: (id: string | null) => string;
  onChanged: () => void;
}) {
  const [deal, setDeal] = useState<{ name: string; city: string | null; state: string | null } | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const { dealId, phoneId } = convo;

  useEffect(() => {
    if (!dealId) return;
    supabase
      .from("deals")
      .select("company:companies!deals_company_id_fkey(name, city, state)")
      .eq("id", dealId)
      .maybeSingle()
      .then(({ data }) => setDeal((data?.company as unknown as { name: string; city: string | null; state: string | null } | null) ?? null));
  }, [dealId]);

  // opening the conversation marks its texts read (same as the deal's Texts tab)
  const unread = convo.unread;
  useEffect(() => {
    if (!dealId || !unread) return;
    void supabase.rpc("mark_sms_read", { p_deal: dealId }).then(() => onChanged());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, unread]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [convo.items.length]);

  const lt = leadTime(deal?.state);

  async function send() {
    if (!dealId || !phoneId || !body.trim()) return;
    if (!confirmContactWindow("text", deal?.state)) return;
    setBusy(true);
    setError(null);
    try {
      await sendText({ dealId, phoneId, body });
      setBody("");
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex max-h-[70vh] flex-col rounded-lg border border-slate-200 bg-white" aria-label="Conversation">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2">
        <div>
          <p className="font-semibold">{convo.contactName ?? phoneLabel(convo.other)}</p>
          <p className="text-xs text-slate-500">
            {phoneLabel(convo.other)} · on {convo.lines.map(lineLabel).join(", ")}
            {deal && ` · ${[deal.name, [deal.city, deal.state].filter(Boolean).join(", ")].filter(Boolean).join(", ")}`}
            {lt && ` · their time ${lt.label}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <CallButton
            target={{ to: convo.other, label: convo.contactName ?? undefined, dealId, phoneId, state: deal?.state, context: "deal" }}
          />
          {dealId && (
            <Link to={`/deals/${dealId}`} className="rounded px-2 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">
              Open deal →
            </Link>
          )}
        </div>
      </header>

      <ol className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-sm">
        {convo.items.map((i) =>
          i.kind === "call" ? (
            <li key={i.key} className="flex justify-center">
              <span className={`rounded-full px-3 py-0.5 text-xs ${i.missed ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600"}`}>
                📞 {i.text} · {fmtWhen(i.at)} · {lineLabel(i.line)}
              </span>
            </li>
          ) : (
            <li key={i.key} className={`flex ${i.direction === "outbound" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-3 py-2 ${
                  i.direction === "outbound" ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-900"
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{i.text}</p>
                <p className={`mt-0.5 text-[11px] ${i.direction === "outbound" ? "text-emerald-100" : "text-slate-500"}`}>
                  {fmtWhen(i.at)} · {lineLabel(i.line)}
                  {i.direction === "outbound" && ` · ${i.status}`}
                </p>
              </div>
            </li>
          )
        )}
        <div ref={bottom} />
      </ol>

      <footer className="border-t border-slate-100 px-4 py-2">
        {dealId && phoneId ? (
          <>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={2}
              placeholder="Reply from your number…"
              className={inputCls}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
              }}
            />
            <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
              <span>
                {body ? `${body.length} chars · ${segmentCount(body)} segment${segmentCount(body) === 1 ? "" : "s"}` : "⌘/Ctrl + Enter to send"}
                {" · templates are on the deal's Texts tab"}
              </span>
              <button
                type="button"
                disabled={busy || !body.trim()}
                onClick={() => void send()}
                className="rounded bg-emerald-600 px-3 py-1 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy ? "Sending…" : "Send"}
              </button>
            </div>
            {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
          </>
        ) : (
          <p className="text-xs text-slate-500">
            This number isn't on a contact in {APP_NAME} yet. Add it to a contact's phones (or Quick Add a lead) to text back from here; you can still call it.
          </p>
        )}
      </footer>
    </section>
  );
}
