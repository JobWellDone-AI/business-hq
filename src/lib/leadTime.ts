// Lead-local time for the 8am–9pm contact window (phone add-on: calls and texts
// warn outside it). The zone comes from the company's US state (states split
// across zones use the zone most of the state is in); with no known state it
// falls back to this computer's own time zone.

const STATE_ZONES: Record<string, string> = {
  AL: "America/Chicago", AK: "America/Anchorage", AZ: "America/Phoenix", AR: "America/Chicago",
  CA: "America/Los_Angeles", CO: "America/Denver", CT: "America/New_York", DE: "America/New_York",
  DC: "America/New_York", FL: "America/New_York", GA: "America/New_York", HI: "Pacific/Honolulu",
  ID: "America/Boise", IL: "America/Chicago", IN: "America/Indiana/Indianapolis", IA: "America/Chicago",
  KS: "America/Chicago", KY: "America/New_York", LA: "America/Chicago", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/Detroit", MN: "America/Chicago",
  MS: "America/Chicago", MO: "America/Chicago", MT: "America/Denver", NE: "America/Chicago",
  NV: "America/Los_Angeles", NH: "America/New_York", NJ: "America/New_York", NM: "America/Denver",
  NY: "America/New_York", NC: "America/New_York", ND: "America/Chicago", OH: "America/New_York",
  OK: "America/Chicago", OR: "America/Los_Angeles", PA: "America/New_York", RI: "America/New_York",
  SC: "America/New_York", SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago",
  UT: "America/Denver", VT: "America/New_York", VA: "America/New_York", WA: "America/Los_Angeles",
  WV: "America/New_York", WI: "America/Chicago", WY: "America/Denver",
};

const STATE_NAMES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY",
  louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
  tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
  "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

export const CONTACT_WINDOW = { startHour: 8, endHour: 21 }; // 8:00am – 9:00pm lead-local

export function zoneForState(state: string | null | undefined): string | null {
  if (!state) return null;
  const s = state.trim();
  const code = s.length === 2 ? s.toUpperCase() : STATE_NAMES[s.toLowerCase()];
  return (code && STATE_ZONES[code]) || null;
}

export interface LeadTime {
  zone: string;
  /** true when the lead's state is unknown and this computer's zone is used */
  guessed: boolean;
  /** e.g. "9:42 PM EST" */
  label: string;
  /** true when outside 8am–9pm where the lead is */
  outside: boolean;
}

/** The lead's local time now (this computer's time when their state is unknown). */
export function leadTime(state: string | null | undefined, now = new Date()): LeadTime | null {
  const known = zoneForState(state);
  const zone = known ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!zone) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 12);
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(now);
  return { zone, guessed: !known, label, outside: hour < CONTACT_WINDOW.startHour || hour >= CONTACT_WINDOW.endHour };
}

/**
 * Confirm before contacting a lead outside the window. Returns true to go
 * ahead (inside the window, or the user chose to proceed).
 */
export function confirmContactWindow(kind: "call" | "text", state: string | null | undefined): boolean {
  const t = leadTime(state);
  if (!t || !t.outside) return true;
  return window.confirm(
    `It's ${t.label} ${t.guessed ? "here (this lead has no state on file)" : "where this lead is"} — outside the 8am–9pm window.\n\n` +
      `Contacting people outside these hours can break calling/texting rules. ` +
      `${kind === "call" ? "Call" : "Text"} anyway?`
  );
}
