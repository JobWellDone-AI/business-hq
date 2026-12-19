import { CURRENCY, LOCALE } from "./brand";

/** 2500 → "$2,500" in the business's currency and locale (brand.ts). */
export function formatMoney(n: number): string {
  return n.toLocaleString(LOCALE, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
}

/** "$", "£", "CA$"…: for input placeholders. */
export const CURRENCY_SYMBOL = formatMoney(0).replace(/[\d\s.,\u00a0]/g, "");
