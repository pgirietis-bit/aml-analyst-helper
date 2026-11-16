/**
 * One CSV cell. Values that start with = + - @ (or a tab / carriage return) get a
 * leading apostrophe so spreadsheets do not run them as formulas. Cells with
 * commas, quotes or line breaks are quoted.
 */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
