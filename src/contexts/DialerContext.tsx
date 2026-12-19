import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Call, Device } from "@twilio/voice-sdk";
import { supabase } from "../lib/supabase";
import { useAuth } from "./AuthContext";
import { confirmContactWindow } from "../lib/leadTime";
import { desktopNotify, loadAlertPrefs } from "../lib/alerts";
import { IN_APP_PHONE } from "../lib/brand";

// In-app calling through Twilio (phone add-on, migration 0020; off unless IN_APP_PHONE in brand.ts).
// The browser gets a token from the twilio-token Edge Function and connects
// to the TwiML App; twilio-voice dials the lead from the caller's own
// number and logs the call. While clocked in, the Device is also registered
// so callbacks to the person's number ring here (call_route in 0020).
// The SDK (~400 kB) loads on the first call or clock-in, not on page load.

export type CallContext = "session" | "deal" | "inbound";

export interface CallTarget {
  to: string; // phone number as stored (E.164 preferred); the caller's number for inbound
  label?: string; // what the call bar shows, e.g. the contact's name
  dealId?: string | null;
  phoneId?: string | null;
  /** the deal's state, for the 8am–9pm lead-local warning */
  state?: string | null;
  context: CallContext;
}

export type CallPhase = "incoming" | "connecting" | "ringing" | "in-call" | "ended" | "failed";

export interface ActiveCall {
  target: CallTarget;
  phase: CallPhase;
  startedAt: number; // ms, when the call was answered (0 until then)
  muted: boolean;
  error: string | null;
}

interface DialerValue {
  call: ActiveCall | null;
  /** True while a call is incoming, connecting, ringing or live. */
  busy: boolean;
  /** Deals called from this tab, for the Follow Up page's link_call_activity(). */
  calledDeals: Set<string>;
  start: (target: CallTarget) => Promise<void>;
  accept: () => void;
  decline: () => void;
  hangUp: () => void;
  toggleMute: () => void;
  sendDigits: (digits: string) => void;
  dismiss: () => void;
  /** Clock in/out: callbacks to my number ring this tab while on the clock. */
  canClockIn: boolean;
  onClock: boolean;
  clockBusy: boolean;
  clockError: string | null;
  toggleClock: () => Promise<void>;
}

const DialerContext = createContext<DialerValue | null>(null);
const HEARTBEAT_MS = 60_000;

async function fetchToken(): Promise<string> {
  const { data, error } = await supabase.functions.invoke("twilio-token", { body: {} });
  if (error) {
    // FunctionsHttpError keeps the response; surface the function's own message
    const body = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(body?.error ?? error.message);
  }
  return (data as { token: string }).token;
}

function friendly(e: unknown): string {
  const err = e as { code?: number; message?: string; description?: string } | null | undefined;
  if (!err) return "Couldn't connect to Twilio. Try again; if it keeps failing, check Twilio → Monitor → Logs.";
  if (err.code === 31208 || err.code === 31401 || /permission/i.test(err.message ?? ""))
    return "Microphone blocked. Allow it for this site in the browser's address bar, then try again.";
  if (err.code === 31005 || err.code === 53405) return "Lost the connection to Twilio. Check your internet and try again.";
  if (err.code === 20104 || err.code === 31205) return "Calling token expired. Try the call again.";
  if ([20101, 20151, 31201, 31202, 31204].includes(err.code ?? 0))
    return `Twilio refused the calling token (${err.code}). Check that TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET come from the same Twilio account and that the API key is a Standard key.`;
  return err.message || err.description || `Twilio error ${err.code ?? "(no code)"}`;
}

export function DialerProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const [call, setCall] = useState<ActiveCall | null>(null);
  const [calledDeals, setCalledDeals] = useState<Set<string>>(new Set());
  const [onClock, setOnClock] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);
  const [clockError, setClockError] = useState<string | null>(null);
  const device = useRef<Device | null>(null);
  const live = useRef<Call | null>(null);
  const ringing = useRef<Call | null>(null); // incoming, not yet answered
  const attempt = useRef(0); // bumped by Hang up while still connecting
  // Token/signaling failures are reported on the Device, and connect() then
  // rejects with no reason: keep the Device's last error to show instead.
  const deviceError = useRef<unknown>(null);

  const canClockIn = !!profile?.twilio_number && !!profile?.is_active;

  const patch = useCallback((p: Partial<ActiveCall>) => setCall((c) => (c ? { ...c, ...p } : c)), []);

  /** Wire a live call (outgoing or answered incoming) to the call bar. */
  const wire = useCallback(
    (c: Call) => {
      live.current = c;
      c.on("ringing", () => patch({ phase: "ringing" }));
      c.on("accept", () => patch({ phase: "in-call", startedAt: Date.now() }));
      c.on("mute", (muted: boolean) => patch({ muted }));
      const end = () => {
        live.current = null;
        setCall((cur) => (cur && cur.phase !== "failed" ? { ...cur, phase: "ended" } : cur));
      };
      c.on("disconnect", end);
      c.on("cancel", end);
      c.on("reject", end);
      c.on("error", (e: unknown) => {
        live.current = null;
        patch({ phase: "failed", error: friendly(e) });
      });
    },
    [patch]
  );

  const onIncoming = useCallback((c: Call) => {
    if (live.current || ringing.current) {
      c.reject(); // already on a call: twilio-voice forwards it to the owner
      return;
    }
    ringing.current = c;
    const params = c.customParameters;
    const from = c.parameters.From ?? "";
    setCall({
      target: {
        to: from,
        label: params.get("label") || from,
        dealId: params.get("deal_id") || null,
        context: "inbound",
      },
      phase: "incoming",
      startedAt: 0,
      muted: false,
      error: null,
    });
    const gone = () => {
      if (ringing.current !== c) return;
      ringing.current = null;
      setCall((cur) => (cur?.phase === "incoming" ? { ...cur, phase: "ended", error: "Missed — sent to the owner's phone" } : cur));
    };
    // the SDK plays its own ringtone; a background tab also gets a desktop pop-up
    if (loadAlertPrefs().desktop) {
      desktopNotify("Incoming call", params.get("label") || from, `call-${c.parameters.CallSid ?? from}`);
    }
    c.on("cancel", gone); // caller hung up, or 20 s passed and it went to the owner
    c.on("disconnect", gone);
  }, []);

  async function getDevice(): Promise<Device> {
    if (device.current) return device.current;
    const [{ Device, Call }, token] = await Promise.all([import("@twilio/voice-sdk"), fetchToken()]);
    const d = new Device(token, {
      codecPreferences: [Call.Codec.Opus, Call.Codec.PCMU],
      closeProtection: "A call is in progress. Leave anyway?",
      logLevel: "error",
    });
    d.on("error", (e: unknown) => {
      deviceError.current = e;
    });
    d.on("tokenWillExpire", () => {
      fetchToken().then((t) => d.updateToken(t), () => undefined);
    });
    d.on("incoming", onIncoming);
    device.current = d;
    return d;
  }

  const start = useCallback(
    async (target: CallTarget) => {
      if (live.current || ringing.current) return;
      if (!confirmContactWindow("call", target.state)) return;
      const mine = ++attempt.current;
      deviceError.current = null;
      setCall({ target, phase: "connecting", startedAt: 0, muted: false, error: null });
      if (target.dealId) setCalledDeals((s) => (s.has(target.dealId!) ? s : new Set(s).add(target.dealId!)));
      try {
        const d = await getDevice();
        const params: Record<string, string> = { To: target.to, context: target.context };
        if (target.dealId) params.deal_id = target.dealId;
        if (target.phoneId) params.phone_id = target.phoneId;
        const c = await d.connect({ params });
        if (mine !== attempt.current) {
          c.disconnect();
          return;
        }
        wire(c);
      } catch (e) {
        if (mine !== attempt.current) return;
        live.current = null;
        const reason = e ?? deviceError.current;
        // a stale token or a dropped Device: start fresh next time (re-registers if on the clock)
        device.current?.destroy();
        device.current = null;
        patch({ phase: "failed", error: friendly(reason) });
      }
    },
    // getDevice only touches refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [patch, wire]
  );

  const accept = useCallback(() => {
    const c = ringing.current;
    if (!c) return;
    ringing.current = null;
    wire(c);
    c.accept();
    patch({ phase: "in-call", startedAt: Date.now() });
  }, [patch, wire]);

  const decline = useCallback(() => {
    const c = ringing.current;
    if (!c) return;
    ringing.current = null;
    c.reject(); // twilio-voice then rings the owner's phone
    patch({ phase: "ended", error: "Declined — sent to the owner's phone" });
  }, [patch]);

  const hangUp = useCallback(() => {
    if (live.current) live.current.disconnect();
    else {
      attempt.current++;
      setCall((c) => (c && c.phase === "connecting" ? { ...c, phase: "ended" } : c));
    }
  }, []);

  const toggleMute = useCallback(() => {
    const c = live.current;
    if (c) c.mute(!c.isMuted());
  }, []);

  const sendDigits = useCallback((digits: string) => live.current?.sendDigits(digits), []);

  const dismiss = useCallback(() => {
    if (!live.current && !ringing.current) setCall(null);
  }, []);

  // ---- clock in/out ----
  const register = useCallback(async () => {
    const d = await getDevice();
    if (d.state !== "registered") await d.register();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clockIn = useCallback(async () => {
    setClockError(null);
    setClockBusy(true);
    try {
      await register(); // mic/token problems show up here, before we claim to be on the clock
      const { error } = await supabase.rpc("set_on_clock", { p_on: true });
      if (error) throw new Error(error.message);
      setOnClock(true);
    } catch (e) {
      setClockError(friendly(e));
      device.current?.unregister().catch(() => undefined);
    } finally {
      setClockBusy(false);
    }
  }, [register]);

  const clockOut = useCallback(async () => {
    setClockBusy(true);
    try {
      await supabase.rpc("set_on_clock", { p_on: false });
      if (device.current?.state === "registered") await device.current.unregister().catch(() => undefined);
    } finally {
      setOnClock(false);
      setClockBusy(false);
    }
  }, []);

  const toggleClock = useCallback(() => (onClock ? clockOut() : clockIn()), [onClock, clockIn, clockOut]);

  // A reload while clocked in picks the clock back up (if it hasn't lapsed).
  useEffect(() => {
    if (!canClockIn || !profile?.on_clock) return;
    const seen = profile.on_clock_seen_at ? Date.parse(profile.on_clock_seen_at) : 0;
    if (Date.now() - seen < 3 * 60_000) void clockIn();
    // only on sign-in / first load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  // Heartbeat: keeps call_route() treating this tab as reachable.
  useEffect(() => {
    if (!onClock) return;
    const beat = async () => {
      const { data, error } = await supabase.rpc("clock_heartbeat");
      if (!error && data === false) {
        setOnClock(false); // clocked out elsewhere, or deactivated
        device.current?.unregister().catch(() => undefined);
      }
      // a dropped Device (e.g. after a failed call) is re-registered
      if (!error && data && device.current?.state !== "registered") void register().catch(() => undefined);
    };
    const t = window.setInterval(() => void beat(), HEARTBEAT_MS);
    return () => window.clearInterval(t);
  }, [onClock, register]);

  useEffect(
    () => () => {
      device.current?.destroy();
      device.current = null;
    },
    []
  );

  const busy =
    !!call && (call.phase === "incoming" || call.phase === "connecting" || call.phase === "ringing" || call.phase === "in-call");

  return (
    <DialerContext.Provider
      value={{
        call,
        busy,
        calledDeals,
        start,
        accept,
        decline,
        hangUp,
        toggleMute,
        sendDigits,
        dismiss,
        canClockIn,
        onClock,
        clockBusy,
        clockError,
        toggleClock,
      }}
    >
      {children}
    </DialerContext.Provider>
  );
}

/** What screens see while the phone add-on is off: no call, nothing to do. */
const OFF: DialerValue = {
  call: null,
  busy: false,
  calledDeals: new Set(),
  start: async () => undefined,
  accept: () => undefined,
  decline: () => undefined,
  hangUp: () => undefined,
  toggleMute: () => undefined,
  sendDigits: () => undefined,
  dismiss: () => undefined,
  canClockIn: false,
  onClock: false,
  clockBusy: false,
  clockError: null,
  toggleClock: async () => undefined,
};

export function useDialer(): DialerValue {
  const v = useContext(DialerContext);
  if (v) return v;
  if (IN_APP_PHONE) throw new Error("useDialer must be used inside <DialerProvider>");
  return OFF;
}
