import { useDialer, type CallTarget } from "../contexts/DialerContext";
import { IN_APP_PHONE } from "../lib/brand";

const BLOCKED: Record<string, string> = {
  dnc: "Marked Do Not Call",
  wrong: "Marked wrong number",
  disconnected: "Marked disconnected",
};

/**
 * 📞 next to a phone number: calls it in the app through Twilio. Renders
 * nothing unless the phone add-on is on (IN_APP_PHONE): the number itself is
 * always a click-to-call link.
 */
export default function CallButton({
  target,
  status,
  onCall,
}: {
  target: CallTarget;
  /** contact_phones.status: dnc/wrong/disconnected numbers can't be called */
  status?: string;
  onCall?: () => void;
}) {
  const { busy, start } = useDialer();
  if (!IN_APP_PHONE) return null;
  const blocked = status ? BLOCKED[status] : undefined;
  const title = blocked ?? (busy ? "Already on a call" : `Call ${target.to} from the business number`);

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={busy || !!blocked}
      onClick={(e) => {
        e.stopPropagation();
        onCall?.();
        void start(target);
      }}
      className="rounded px-1.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:ring-slate-200 disabled:hover:bg-transparent"
    >
      📞 Call
    </button>
  );
}
