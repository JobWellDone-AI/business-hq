// Live alerts: a chime, a desktop notification and an in-app toast when an
// automation notice arrives (notifications are on Supabase Realtime, 0019).
// Preferences are per browser (localStorage): they're about this screen.

export interface AlertPrefs {
  sound: boolean;
  desktop: boolean;
  /** also alert for notices addressed to teammates (owner watching the team) */
  wholeTeam: boolean;
}

const KEY = "crm.alertPrefs";
const DEFAULTS: AlertPrefs = { sound: true, desktop: true, wholeTeam: false };

export function loadAlertPrefs(): AlertPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<AlertPrefs>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function saveAlertPrefs(p: AlertPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // private window / blocked storage: prefs just won't stick
  }
}

// ---- sound ----
// Browsers only let a page make sound after the person has clicked or typed
// on it, so the AudioContext is created and resumed on the first gesture.
let ctx: AudioContext | null = null;

export function primeAudio() {
  const unlock = () => {
    try {
      ctx ??= new AudioContext();
      void ctx.resume();
    } catch {
      // no Web Audio: alerts stay silent
    }
  };
  window.addEventListener("pointerdown", unlock, { once: true, capture: true });
  window.addEventListener("keydown", unlock, { once: true, capture: true });
}

/** Two short rising tones, or a ring for a missed call (no audio file to load). */
export function chime(kind: "notice" | "call" = "notice") {
  if (!ctx || ctx.state !== "running") return;
  const notes = kind === "call" ? [660, 880, 660, 880] : [880, 1320];
  const t0 = ctx.currentTime;
  notes.forEach((freq, i) => {
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = t0 + i * 0.16;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(start);
    osc.stop(start + 0.16);
  });
}

// ---- desktop notifications ----
export function desktopSupported() {
  return typeof window !== "undefined" && "Notification" in window;
}

export function desktopPermission(): NotificationPermission | "unsupported" {
  return desktopSupported() ? Notification.permission : "unsupported";
}

/** Must be called from a click. */
export async function requestDesktop(): Promise<NotificationPermission | "unsupported"> {
  if (!desktopSupported()) return "unsupported";
  return Notification.requestPermission();
}

/**
 * Show an OS notification (only when this tab isn't the one in front, so it
 * doesn't double up with the toast). Clicking it focuses the tab and runs onClick.
 */
export function desktopNotify(title: string, body: string | null | undefined, tag: string, onClick?: () => void) {
  if (!desktopSupported() || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  try {
    const n = new Notification(title, { body: body ?? undefined, tag, icon: "/favicon.svg" });
    n.onclick = () => {
      window.focus();
      onClick?.();
      n.close();
    };
  } catch {
    // some browsers only allow notifications from a service worker
  }
}

/** "(3) Business HQ" in the tab title while something is unread. */
export function setTitleBadge(count: number) {
  const base = document.title.replace(/^\(\d+\+?\)\s*/, "");
  document.title = count > 0 ? `(${count > 99 ? "99+" : count}) ${base}` : base;
}
