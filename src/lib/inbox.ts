// Inbox (phone add-on, 0020): every call and text in one list, grouped by the other
// person's number. Pure: no Supabase client, so it can be tested on its own.

export interface LineOwner {
  id: string;
  full_name: string | null;
  twilio_number: string | null;
}

export interface SmsRow {
  id: string;
  direction: string; // inbound | outbound
  deal_id: string | null;
  phone_id: string | null;
  user_id: string | null;
  from_number: string;
  to_number: string;
  body: string;
  status: string;
  read_at: string | null;
  created_at: string;
  contact: { full_name: string | null } | null;
}

export interface CallRow {
  id: string;
  direction: string;
  deal_id: string | null;
  phone_id: string | null;
  user_id: string | null;
  from_number: string | null;
  to_number: string | null;
  status: string;
  duration_seconds: number | null;
  started_at: string;
  contact: { full_name: string | null } | null;
}

export interface InboxItem {
  key: string;
  kind: "text" | "call";
  direction: "inbound" | "outbound";
  at: string;
  /** the contact's / caller's number */
  other: string;
  /** whose team number it went through; null = a number nobody owns */
  line: string | null;
  dealId: string | null;
  phoneId: string | null;
  contactName: string | null;
  text: string;
  status: string;
  unread: boolean;
  missed: boolean;
}

export interface Conversation {
  other: string;
  contactName: string | null;
  dealId: string | null;
  phoneId: string | null;
  lines: (string | null)[];
  items: InboxItem[]; // oldest first
  last: InboxItem;
  unread: number;
  missed: number;
}

export const NO_LINE = "none";

export function fmtDuration(s: number | null | undefined) {
  const n = Math.max(0, s ?? 0);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

/** Display name for a teammate: their name, or the part of their email before @. */
export function ownerName(p: Pick<LineOwner, "full_name"> | undefined | null) {
  const n = (p?.full_name ?? "").trim();
  return n.includes("@") ? n.split("@")[0] : n || "Unknown";
}

function lineOf(direction: string, ourNumber: string | null, userId: string | null, byNumber: Map<string, string>) {
  // inbound: the number that was called/texted; outbound: whoever sent it
  if (direction === "inbound") return (ourNumber && byNumber.get(ourNumber)) ?? userId ?? null;
  return userId ?? (ourNumber ? byNumber.get(ourNumber) ?? null : null);
}

function callText(c: CallRow): { text: string; missed: boolean } {
  const inbound = c.direction === "inbound";
  if (c.status === "completed") return { text: `${inbound ? "Inbound" : "Outbound"} call · ${fmtDuration(c.duration_seconds)}`, missed: false };
  if (c.status === "initiated") return { text: `${inbound ? "Inbound" : "Outbound"} call · in progress`, missed: false };
  if (inbound) return { text: "Missed call", missed: true };
  const label: Record<string, string> = { "no-answer": "no answer", busy: "busy", canceled: "hung up before answer", failed: "failed" };
  return { text: `Outbound call · ${label[c.status] ?? c.status}`, missed: false };
}

export function toItems(sms: SmsRow[], calls: CallRow[], owners: LineOwner[]): InboxItem[] {
  const byNumber = new Map(owners.filter((o) => o.twilio_number).map((o) => [o.twilio_number!, o.id]));
  const items: InboxItem[] = [];
  for (const m of sms) {
    const inbound = m.direction === "inbound";
    items.push({
      key: `t:${m.id}`,
      kind: "text",
      direction: inbound ? "inbound" : "outbound",
      at: m.created_at,
      other: inbound ? m.from_number : m.to_number,
      line: lineOf(m.direction, inbound ? m.to_number : m.from_number, m.user_id, byNumber),
      dealId: m.deal_id,
      phoneId: m.phone_id,
      contactName: m.contact?.full_name ?? null,
      text: m.body,
      status: m.status,
      unread: inbound && !m.read_at,
      missed: false,
    });
  }
  for (const c of calls) {
    const inbound = c.direction === "inbound";
    const other = (inbound ? c.from_number : c.to_number) ?? "";
    if (!other || other.startsWith("client:")) continue;
    const { text, missed } = callText(c);
    items.push({
      key: `c:${c.id}`,
      kind: "call",
      direction: inbound ? "inbound" : "outbound",
      at: c.started_at,
      other,
      line: lineOf(c.direction, inbound ? c.to_number : c.from_number, c.user_id, byNumber),
      dealId: c.deal_id,
      phoneId: c.phone_id,
      contactName: c.contact?.full_name ?? null,
      text,
      status: c.status,
      unread: false,
      missed,
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at)); // newest first
}

export interface InboxFilter {
  /** profile ids, plus NO_LINE for numbers nobody owns */
  lines: Set<string>;
  kind: "all" | "text" | "call";
  needsAttention: boolean;
  search: string;
}

export function filterItems(items: InboxItem[], f: InboxFilter): InboxItem[] {
  const q = f.search.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, "");
  return items.filter((i) => {
    if (!f.lines.has(i.line ?? NO_LINE)) return false;
    if (f.kind !== "all" && i.kind !== f.kind) return false;
    if (f.needsAttention && !i.unread && !i.missed) return false;
    if (q) {
      const hit =
        (i.contactName ?? "").toLowerCase().includes(q) ||
        i.text.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && i.other.replace(/\D/g, "").includes(qDigits));
      if (!hit) return false;
    }
    return true;
  });
}

/** Newest conversation first. items must be newest first (as toItems returns). */
export function groupConversations(items: InboxItem[]): Conversation[] {
  const map = new Map<string, Conversation>();
  for (const i of items) {
    let c = map.get(i.other);
    if (!c) {
      c = { other: i.other, contactName: null, dealId: null, phoneId: null, lines: [], items: [], last: i, unread: 0, missed: 0 };
      map.set(i.other, c);
    }
    c.items.unshift(i);
    c.contactName ??= i.contactName;
    c.dealId ??= i.dealId;
    c.phoneId ??= i.phoneId;
    if (!c.lines.includes(i.line)) c.lines.push(i.line);
    if (i.unread) c.unread++;
    if (i.missed) c.missed++;
  }
  return [...map.values()];
}
