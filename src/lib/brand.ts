// Everything that names or brands the business, in one place. The setup AI fills
// this in from setup/BUSINESS_PROFILE.md; the owner can change it any time.
// Colors live in src/index.css (the @theme block). The tab title is set from
// APP_NAME at startup (index.html only has a fallback).

/** Shown in the header, the browser tab and the sign-in page. */
export const APP_NAME = "Business HQ";

/** The owner's business, as customers know it. */
export const COMPANY_NAME = "Your Company";

/** One line on the sign-in page. */
export const TAGLINE = "Every lead, customer and follow-up in one place.";

/** A logo file in public/ (e.g. "/logo.svg" or "/logo.png"), or null to show APP_NAME as text. */
export const LOGO_URL: string | null = null;

/**
 * Do customers belong to companies?
 *  true  = they're businesses, or a mix (B2B): Companies page, company fields on deals.
 *  false = they're people or households (B2C): no Companies page; deals are by person.
 */
export const USE_COMPANIES = true;

/** Money format (ISO currency code + locale), e.g. "USD"/"en-US", "CAD"/"en-CA", "GBP"/"en-GB". */
export const CURRENCY = "USD";
export const LOCALE = "en-US";

/** Contract length (months) a new proposal starts with when it has a monthly amount. */
export const DEFAULT_TERM_MONTHS = 12;

/**
 * In-app calling and texting (the phone add-on, Twilio). Off by default: phone
 * numbers are plain click-to-call links that open the device's phone app.
 * Turn on only after setup/PHONE.md is done (Twilio account, carrier
 * registration, secrets, functions deployed). On adds: a Call button next to
 * each number, the call bar, texting on deals and the Follow-Up card, an Inbox
 * page, team numbers + text templates in Settings, and clock in/out.
 */
export const IN_APP_PHONE = false;

/**
 * Top-menu labels. Change the words to the ones the business uses
 * ("Jobs", "Clients", "Projects"...). Routes and code names stay the same.
 */
export const NAV_LABELS = {
  dashboard: "Dashboard",
  companies: "Companies",
  deals: "Deals",
  followUp: "Follow-Up",
  inbox: "Inbox",
  tasks: "Tasks",
  calendar: "Calendar",
  automations: "Automations",
  settings: "Settings",
} as const;
