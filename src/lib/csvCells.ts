/**
 * Undo the export's formula guard: the lead sheet (and most CRMs) writes a
 * cell that starts with = + - @ as '=…, so spreadsheets show it as text.
 */
export function unescapeCell(s: string): string {
  return /^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s;
}
