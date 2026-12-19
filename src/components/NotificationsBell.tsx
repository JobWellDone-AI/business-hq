import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";
import {
  chime,
  desktopNotify,
  desktopPermission,
  loadAlertPrefs,
  primeAudio,
  requestDesktop,
  saveAlertPrefs,
  setTitleBadge,
  type AlertPrefs,
} from "../lib/alerts";
import { APP_NAME, IN_APP_PHONE } from "../lib/brand";

type Note = Tables<"notifications"> & { deal: { id: string; primary_contact: { full_name: string } | null } | null };

const SELECT =
  "*, deal:deals!notifications_deal_id_fkey(id, primary_contact:contacts!deals_primary_contact_id_fkey(full_name))";

/** Texts and missed calls (phone add-on, 0020) open the Inbox. */
function isComms(n: Tables<"notifications">) {
  return IN_APP_PHONE && /^(Text from|Missed call|Opted out)/.test(n.title);
}

/** A text or missed call opens the Inbox; any other notice about a deal opens that deal. */
function target(n: Tables<"notifications">) {
  if (isComms(n)) return n.deal_id ? `/inbox?deal=${n.deal_id}` : "/inbox";
  return n.deal_id ? `/deals/${n.deal_id}` : null;
}

/**
 * The bell: notifications from automations (0013), plus texts and missed
 * calls with the phone add-on (0020). New ones arrive over Supabase Realtime
 * (0019) and chime, pop a
 * toast and (in a background tab) a desktop notification. Polls every minute
 * as a fallback in case the Realtime connection drops.
 */
export default function NotificationsBell({ userId }: { userId: string }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [toasts, setToasts] = useState<Tables<"notifications">[]>([]);
  const [open, setOpen] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [prefs, setPrefs] = useState<AlertPrefs>(loadAlertPrefs);
  const [perm, setPerm] = useState(desktopPermission);
  const ref = useRef<HTMLDivElement>(null);
  const prefsRef = useRef(prefs);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);
  const navigate = useNavigate();

  const mine = useCallback(
    (n: Tables<"notifications">) => prefsRef.current.wholeTeam || n.user_id === null || n.user_id === userId,
    [userId]
  );

  const load = useCallback(async () => {
    let q = supabase.from("notifications").select(SELECT).order("created_at", { ascending: false }).limit(30);
    if (!prefsRef.current.wholeTeam) q = q.or(`user_id.is.null,user_id.eq.${userId}`);
    const { data } = await q;
    if (data) setNotes(data as unknown as Note[]);
  }, [userId]);

  useEffect(() => {
    primeAudio();
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    const channel = supabase
      .channel(`bell-${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications" }, (payload) => {
        const n = payload.new as Tables<"notifications">;
        if (!mine(n)) return;
        void load();
        const p = prefsRef.current;
        if (p.sound) chime(n.title.startsWith("Missed call") ? "call" : "notice");
        setToasts((ts) => [n, ...ts.filter((x) => x.id !== n.id)].slice(0, 4));
        if (p.desktop) {
          const to = target(n);
          desktopNotify(n.title, n.body, n.id, to ? () => navigate(to) : undefined);
        }
      })
      .subscribe();
    return () => {
      clearInterval(t);
      void supabase.removeChannel(channel);
    };
  }, [userId, load, mine, navigate]);

  // the whole-team switch changes which rows the bell lists (after the ref above updates)
  useEffect(() => {
    void load();
  }, [prefs.wholeTeam, load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const unread = notes.filter((n) => !n.read_at);
  useEffect(() => {
    setTitleBadge(unread.length);
  }, [unread.length]);

  function updatePrefs(p: Partial<AlertPrefs>) {
    const next = { ...prefs, ...p };
    setPrefs(next);
    saveAlertPrefs(next);
  }

  async function enableDesktop() {
    setPerm(await requestDesktop());
    updatePrefs({ desktop: true });
  }

  async function markAllRead() {
    const ids = unread.map((n) => n.id);
    if (!ids.length) return;
    await supabase.from("notifications").update({ read_at: new Date().toISOString() }).in("id", ids);
    await load();
  }

  async function openToast(n: Tables<"notifications">) {
    setToasts((ts) => ts.filter((x) => x.id !== n.id));
    await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", n.id);
    void load();
    const to = target(n);
    if (to) navigate(to);
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="relative rounded-full px-2 py-1.5 text-slate-300 hover:bg-slate-800 hover:text-canvas"
        aria-label={`Notifications${unread.length ? ` (${unread.length} unread)` : ""}`}
      >
        <svg viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5" aria-hidden="true">
          <path d="M10 2a6 6 0 0 0-6 6v2.6l-1.3 2.6A1 1 0 0 0 3.6 15h12.8a1 1 0 0 0 .9-1.4L16 10.6V8a6 6 0 0 0-6-6Zm0 16a2.5 2.5 0 0 1-2.4-2h4.8a2.5 2.5 0 0 1-2.4 2Z" />
        </svg>
        {unread.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white">
            {unread.length > 9 ? "9+" : unread.length}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-80 rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold">Notifications</span>
            <span className="flex items-center gap-3">
              {unread.length > 0 && (
                <button type="button" onClick={() => void markAllRead()} className="text-xs text-emerald-700 hover:underline">
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPrefs(!showPrefs)}
                className="text-xs text-slate-500 hover:underline"
                aria-expanded={showPrefs}
              >
                Alert settings
              </button>
            </span>
          </div>
          {showPrefs && (
            <div className="space-y-1.5 border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prefs.sound} onChange={(e) => updatePrefs({ sound: e.target.checked })} />
                Play a sound
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={prefs.desktop && perm === "granted"}
                  disabled={perm === "unsupported" || perm === "denied"}
                  onChange={(e) => (e.target.checked && perm !== "granted" ? void enableDesktop() : updatePrefs({ desktop: e.target.checked }))}
                />
                Desktop pop-up when this tab is in the background
              </label>
              {perm === "denied" && (
                <p className="text-amber-700">Blocked by the browser: allow notifications for this site in the address bar.</p>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prefs.wholeTeam} onChange={(e) => updatePrefs({ wholeTeam: e.target.checked })} />
                Also show notices for teammates
              </label>
              <p className="text-slate-500">Alerts need a {APP_NAME} tab open (it can be in the background).</p>
            </div>
          )}
          {!showPrefs && perm === "default" && (
            <button
              type="button"
              onClick={() => void enableDesktop()}
              className="block w-full border-b border-slate-100 bg-amber-50 px-3 py-2 text-left text-xs text-amber-800 hover:bg-amber-100"
            >
              Turn on desktop alerts →
            </button>
          )}
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto text-sm">
            {notes.length === 0 && <li className="px-3 py-6 text-center text-slate-400">Nothing yet.</li>}
            {notes.map((n) => (
              <li key={n.id} className={`px-3 py-2 ${n.read_at ? "" : "bg-emerald-50/50"}`}>
                <p className="font-medium text-slate-800">{n.title}</p>
                {n.body && <p className="text-xs text-slate-600">{n.body}</p>}
                <p className="mt-0.5 text-xs text-slate-400">
                  {new Date(n.created_at).toLocaleString()}
                  {n.deal && (
                    <>
                      {" · "}
                      <Link to={`/deals/${n.deal.id}`} onClick={() => setOpen(false)} className="text-emerald-700 hover:underline">
                        {n.deal.primary_contact?.full_name ?? "Deal"}
                      </Link>
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Toasts: stay until closed, always in this one labelled region. */}
      <div
        role="region"
        aria-label="New notifications"
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {toasts.map((n) => (
          <div
            key={n.id}
            className="pointer-events-auto rounded-lg border border-emerald-200 bg-white p-3 text-sm shadow-lg"
          >
            <p className="font-semibold text-slate-900">{n.title}</p>
            {n.body && <p className="mt-0.5 line-clamp-3 break-words text-slate-600">{n.body}</p>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setToasts((ts) => ts.filter((x) => x.id !== n.id))}
                className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
              >
                Close
              </button>
              {target(n) && (
                <button
                  type="button"
                  onClick={() => void openToast(n)}
                  className="rounded bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  Open
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
