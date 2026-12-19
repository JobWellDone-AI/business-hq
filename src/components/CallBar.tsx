import { useEffect, useState } from "react";
import { useDialer } from "../contexts/DialerContext";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Floating bar for the call in progress (bottom-right, on every page). */
export default function CallBar() {
  const { call, busy, accept, decline, hangUp, toggleMute, sendDigits, dismiss } = useDialer();
  const [now, setNow] = useState(() => Date.now());
  const [keypad, setKeypad] = useState(false);

  useEffect(() => {
    if (call?.phase !== "in-call") return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [call?.phase]);

  // an ended call clears itself after a few seconds; a failed one waits for ✕
  useEffect(() => {
    if (call?.phase !== "ended") return;
    setKeypad(false);
    const t = window.setTimeout(dismiss, 4000);
    return () => window.clearTimeout(t);
  }, [call?.phase, dismiss]);

  if (!call) return null;

  const status =
    call.phase === "incoming"
      ? "Incoming call"
      : call.phase === "connecting"
      ? "Connecting…"
      : call.phase === "ringing"
        ? "Ringing…"
        : call.phase === "in-call"
          ? clock(now - call.startedAt)
          : call.phase === "ended"
            ? "Call ended"
            : "Call failed";

  return (
    <div className="fixed bottom-4 right-4 z-50 w-72 rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-800">{call.target.label ?? call.target.to}</p>
          {call.target.label && <p className="truncate text-xs text-slate-500">{call.target.to}</p>}
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
            call.phase === "in-call"
              ? "bg-emerald-100 text-emerald-800"
              : call.phase === "incoming"
                ? "animate-pulse bg-amber-100 text-amber-800"
              : call.phase === "failed"
                ? "bg-red-100 text-red-700"
                : "bg-slate-100 text-slate-600"
          }`}
        >
          {status}
        </span>
      </div>

      {call.error && (
        <p className={`mt-2 text-xs ${call.phase === "failed" ? "text-red-700" : "text-slate-500"}`}>{call.error}</p>
      )}

      {call.phase === "incoming" ? (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={decline}
            className="flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={accept}
            className="flex-1 rounded-md bg-emerald-600 px-2 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Answer
          </button>
        </div>
      ) : busy ? (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={toggleMute}
            disabled={call.phase !== "in-call"}
            className={`flex-1 rounded-md border px-2 py-1.5 text-sm font-medium disabled:opacity-40 ${
              call.muted ? "border-amber-300 bg-amber-50 text-amber-800" : "border-slate-300 text-slate-700 hover:bg-slate-50"
            }`}
          >
            {call.muted ? "Unmute" : "Mute"}
          </button>
          <button
            type="button"
            onClick={() => setKeypad((v) => !v)}
            disabled={call.phase !== "in-call"}
            className="flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Keypad
          </button>
          <button
            type="button"
            onClick={hangUp}
            className="flex-1 rounded-md bg-red-600 px-2 py-1.5 text-sm font-semibold text-white hover:bg-red-700"
          >
            Hang up
          </button>
        </div>
      ) : (
        <div className="mt-2 flex justify-end">
          <button type="button" onClick={dismiss} className="text-xs text-slate-500 hover:text-slate-800">
            Close
          </button>
        </div>
      )}

      {keypad && busy && (
        <div className="mt-2 grid grid-cols-3 gap-1">
          {KEYS.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => sendDigits(k)}
              className="rounded border border-slate-200 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {k}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
