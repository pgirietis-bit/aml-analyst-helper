/**
 * One CSV cell. Values that start with = + - @ or any control character (tab,
 * carriage return, line feed, NUL, ...) get a leading apostrophe so
 * spreadsheets do not run them as formulas. Cells with commas, quotes or line
 * breaks are quoted.
 */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@\x00-\x1f\x7f]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
