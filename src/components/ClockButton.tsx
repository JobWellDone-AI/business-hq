import { useDialer } from "../contexts/DialerContext";

/**
 * Clock in/out (0020). While on the clock, callbacks to my number ring this
 * tab; otherwise they go to the owner's phone. Shown only to people who have
 * a number assigned.
 */
export default function ClockButton() {
  const { canClockIn, onClock, clockBusy, clockError, toggleClock } = useDialer();
  if (!canClockIn) return null;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => void toggleClock()}
        disabled={clockBusy}
        title={
          onClock
            ? "On the clock: callbacks to your number ring here. Click to clock out."
            : "Off the clock: callbacks to your number go to the owner's phone. Click to clock in."
        }
        className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 disabled:opacity-50 ${
          onClock
            ? "bg-emerald-50 text-emerald-800 ring-emerald-300 hover:bg-emerald-100"
            : "bg-white text-slate-600 ring-slate-300 hover:bg-slate-50"
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${onClock ? "bg-emerald-500" : "bg-slate-300"}`} />
        {clockBusy ? "…" : onClock ? "On the clock" : "Clock in"}
      </button>
      {clockError && (
        <p className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md bg-red-50 px-2 py-1 text-xs text-red-700 shadow">
          {clockError}
        </p>
      )}
    </div>
  );
}
