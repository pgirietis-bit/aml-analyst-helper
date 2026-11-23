import Papa from "papaparse";
import { isCountryCode } from "./country-codes";
import { isCurrencyCode } from "./currency-codes";
import { isUnknownCounterparty, rowsLabel } from "./flags";
import type { Direction, PaymentStatus, Transaction } from "./types";

// Runs in the browser only. Parsed data is never sent or stored by this module.

export type ParseResult = {
  transactions: Transaction[];
  warnings: string[];
  /** Data rows found in the file (blank lines are not counted). */
  rowsTotal: number;
  /** Data rows that could not be used and are missing from the analysis. */
  rowsSkipped: number;
  /**
   * Short reasons why the analysis may be incomplete (skipped rows, missing
   * columns, rows without a counterparty). Empty when nothing is missing.
   */
  incompleteReasons: string[];
  /**
   * Why the masked "What AI sees" view must not be built for this file (fixed messages, no cell
   * values). Empty when it may be built.
   */
  aiBlockedReasons: string[];
};

const REQUIRED_COLUMNS = ["date", "direction", "amount", "payment_status"];

/** Larger amounts make a row invalid (they are more likely an account number in the wrong column). */
const MAX_AMOUNT = 999_999_999.99;

// Letters-only boundary, so "ATM_withdrawal" matches but "Treatment" does not.
const ATM_WORD = /(^|[^a-z])atm([^a-z]|$)/i;
const ATM_NAME = /^ATM\d+/i;

// ---------- amounts ----------

/** Which character is the decimal separator: "." (4,500.00) or "," (4.500,00 / 4500,00). */
export type AmountFormat = "dot" | "comma";

type AmountReading =
  | { kind: "value"; value: number; format: AmountFormat | null; sign: string }
  /** Like "1,234" / "1.234": a decimal or a thousands separator, depending on the file. */
  | { kind: "ambiguous"; values: Record<AmountFormat, number>; sign: string }
  | { kind: "invalid" };

const isGrouped = (digits: string[]) =>
  digits.length > 1 && digits[0].length >= 1 && digits[0].length <= 3 && digits.slice(1).every((g) => g.length === 3);

/** Reads one amount string. A leading + or - is reported in `sign`; the value is always absolute. */
function readAmount(raw: string): AmountReading {
  let s = raw.replace(/[\s  ]/g, "");
  let sign = "";
  if (s[0] === "+" || s[0] === "-") {
    sign = s[0];
    s = s.slice(1);
  }
  if (!/^\d[\d.,]*$/.test(s)) return { kind: "invalid" };

  const dots = s.split(".").length - 1;
  const commas = s.split(",").length - 1;
  if (dots === 0 && commas === 0) return { kind: "value", value: Number(s), format: null, sign };

  // Both separators: the last one is the decimal separator, the other groups thousands.
  if (dots > 0 && commas > 0) {
    const decimal = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    const thousands = decimal === "." ? "," : ".";
    const at = s.lastIndexOf(decimal);
    const intPart = s.slice(0, at);
    const frac = s.slice(at + 1);
    if (s.split(decimal).length !== 2 || frac === "" || intPart.includes(decimal)) return { kind: "invalid" };
    if (!isGrouped(intPart.split(thousands))) return { kind: "invalid" };
    return {
      kind: "value",
      value: Number(`${intPart.split(thousands).join("")}.${frac}`),
      format: decimal === "." ? "dot" : "comma",
      sign,
    };
  }

  const sep = dots > 0 ? "." : ",";
  const other: AmountFormat = sep === "." ? "comma" : "dot"; // format in which `sep` groups thousands
  const parts = s.split(sep);

  // Several equal separators can only be thousands separators: "1.234.567".
  if (parts.length > 2) {
    if (!isGrouped(parts)) return { kind: "invalid" };
    return { kind: "value", value: Number(parts.join("")), format: other, sign };
  }

  const [before, after] = parts;
  if (after === "") return { kind: "invalid" };
  const asThousands = Number(before + after);
  const asDecimal = Number(`${before}.${after}`);
  // Exactly three digits after a lone separator and a short non-zero integer part: could be either.
  if (after.length === 3 && before.length <= 3 && before[0] !== "0") {
    return {
      kind: "ambiguous",
      values: sep === "." ? { dot: asDecimal, comma: asThousands } : { dot: asThousands, comma: asDecimal },
      sign,
    };
  }
  return { kind: "value", value: asDecimal, format: sep === "." ? "dot" : "comma", sign };
}

/**
 * Number format of a whole file, taken from its unambiguous amounts ("4500,00", "4,500.00").
 * Null when there is none, or when the amounts contradict each other.
 */
export function detectAmountFormat(rawAmounts: string[]): AmountFormat | null {
  const formats = new Set<AmountFormat>();
  for (const raw of rawAmounts) {
    const r = readAmount(raw);
    if (r.kind === "value" && r.format) formats.add(r.format);
  }
  return formats.size === 1 ? [...formats][0] : null;
}

/**
 * Absolute value of an amount string, or null if it is invalid, not above zero,
 * or ambiguous while `format` is unknown.
 */
export function parseAmount(raw: string, format: AmountFormat | null = null): number | null {
  const r = readAmount(raw);
  let value: number;
  if (r.kind === "value") value = r.value;
  else if (r.kind === "ambiguous" && format) value = r.values[format];
  else return null;
  return Number.isFinite(value) && value > 0 ? value : null;
}

// ---------- dates, direction, status ----------

/** Parses "YYYY-MM-DD", "YYYY-MM-DD HH:mm[:ss]" or "YYYY-MM-DDTHH:mm[:ss][Z] as UTC. Rejects impossible dates. */
export function parseDate(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?Z?)?$/.exec(raw);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const valid =
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second;
  return valid ? d : null;
}

const DIRECTIONS: Record<string, Direction> = {
  IN: "IN",
  "IN (CREDIT)": "IN",
  CREDIT: "IN",
  OUT: "OUT",
  "OUT (DEBIT)": "OUT",
  DEBIT: "OUT",
};

function parseDirection(raw: string): Direction | null {
  const s = raw.toUpperCase().replace(/\s+/g, " ").replace(/\s*\(\s*/, " (").replace(/\s*\)$/, ")");
  return DIRECTIONS[s] ?? null;
}

function parseStatus(raw: string): PaymentStatus | null {
  const s = raw.toLowerCase().replace(/\s+/g, "_");
  return s === "accepted" || s === "rejected" || s === "in_progress" ? s : null;
}

// ---------- file ----------

/** Optional columns that a check depends on, and what is lost without them. */
const COLUMN_EFFECTS = [
  {
    columns: ["counterparty_country"],
    warning: 'Column "counterparty_country" is missing – country risk checks were not performed (affected: High-risk country, Medium-risk country, Pass-through).',
    reason: "country column missing",
  },
  {
    columns: ["currency"],
    warning: 'Column "currency" is missing – amounts are not separated by currency (affected: totals, Pass-through, Many small inbound).',
    reason: "currency column missing",
  },
  {
    columns: ["payment_desc"],
    warning: 'Column "payment_desc" is missing – keyword checks were not performed (affected: Keyword).',
    reason: "payment description column missing",
  },
  {
    columns: ["payment_type"],
    warning: 'Column "payment_type" is missing – ATM withdrawals are recognised only by an ATM counterparty name, and transfers are described as payments (affected: High-risk country, Medium-risk country).',
    reason: "payment type column missing",
  },
];

/** Shown in the "What AI sees" tab when the counterparty name column cannot be used. */
const NAME_COLUMN_MISSING_BLOCK =
  'Column "counterparty_name" is missing, so counterparty names in descriptions cannot be recognised and masked.';
const NAME_COLUMN_DUPLICATE_BLOCK =
  'Column "counterparty_name" appears more than once, so it is unclear which one holds the names, and they cannot be masked reliably.';

const nonBlankLines = (text: string) => text.split(/\r?\n/).filter((l) => l.trim() !== "").length;

export function parseTransactionsCsv(text: string): ParseResult {
  const transactions: Transaction[] = [];
  const warnings: string[] = [];
  const incompleteReasons: string[] = [];
  const aiBlockedReasons: string[] = [];
  let rowsTotal = 0;
  let rowsSkipped = 0;
  let invalidCurrencyRows = 0;
  let invalidCountryRows = 0;

  try {
    const parsed = Papa.parse<string[]>(text, {
      delimitersToGuess: [",", ";"],
      skipEmptyLines: false,
    });
    const rows = parsed.data;
    const headers = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
    // Record indexes where an opening quote was never closed.
    const unclosedQuote = new Set(parsed.errors.filter((e) => e.code === "MissingQuotes").map((e) => e.row));
    const isBlank = (cells: string[]) => cells.every((c) => c.trim() === "");

    const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
    if (missing.length > 0) {
      rowsTotal = rows.slice(1).filter((cells) => !isBlank(cells)).length;
      warnings.push(`Missing required column(s): ${missing.join(", ")}. No rows were parsed.`);
      incompleteReasons.push("required column missing");
      return { transactions, warnings, rowsTotal, rowsSkipped: rowsTotal, incompleteReasons, aiBlockedReasons };
    }

    for (const { columns, warning, reason } of COLUMN_EFFECTS) {
      if (columns.every((c) => !headers.includes(c))) {
        warnings.push(warning);
        incompleteReasons.push(reason);
      }
    }
    const nameColumns = headers.filter((h) => h === "counterparty_name").length;
    const hasIbanColumn = headers.includes("counterparty_iban");
    const noCounterpartyColumns = nameColumns === 0 && !hasIbanColumn;
    if (noCounterpartyColumns) {
      warnings.push(
        'Columns "counterparty_name" and "counterparty_iban" are both missing – transactions cannot be grouped by counterparty (affected: Pass-through, Many small inbound, counterparty table).',
      );
      incompleteReasons.push("counterparty columns missing");
    } else if (nameColumns === 0) {
      warnings.push(
        'Column "counterparty_name" is missing – counterparties are grouped by IBAN only, and "What AI sees" is blocked because names in descriptions cannot be masked.',
      );
      incompleteReasons.push("counterparty name column missing");
    } else if (!hasIbanColumn) {
      warnings.push(
        'Column "counterparty_iban" is missing – counterparties are grouped by name only (affected: counterparty table, Pass-through, Many small inbound).',
      );
      incompleteReasons.push("counterparty IBAN column missing");
    }
    if (nameColumns > 1) {
      warnings.push(
        `Column "counterparty_name" appears ${nameColumns} times – only the first is used, and "What AI sees" is blocked because names cannot be masked reliably.`,
      );
      incompleteReasons.push("counterparty name column duplicated");
    }
    if (nameColumns === 0) aiBlockedReasons.push(NAME_COLUMN_MISSING_BLOCK);
    if (nameColumns > 1) aiBlockedReasons.push(NAME_COLUMN_DUPLICATE_BLOCK);

    const col = (name: string) => headers.indexOf(name);
    // Without the column, currency is empty (see COLUMN_EFFECTS); with it, every row needs a valid code.
    const hasCurrencyColumn = headers.includes("currency");
    const usable = (cells: string[]) => cells.length === headers.length;

    // The number format is a property of the file: detect it from the unambiguous amounts.
    const amountFormat = detectAmountFormat(
      rows.slice(1).filter((cells) => usable(cells)).map((cells) => (cells[col("amount")] ?? "").trim()),
    );

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const rowNumber = i + 1;
      if (isBlank(cells)) continue;

      if (unclosedQuote.has(i)) {
        // Everything after the unclosed quote ends up in this one record.
        const lost = Math.max(1, nonBlankLines(cells.join(",")));
        rowsTotal += lost;
        rowsSkipped += lost;
        warnings.push(
          `Row ${rowNumber}: a quote is never closed, so this row and the rows after it could not be read (about ${lost} ${lost === 1 ? "row" : "rows"} lost)`,
        );
        continue;
      }

      rowsTotal++;
      try {
        if (!usable(cells)) {
          warnings.push(
            `Row ${rowNumber}: expected ${headers.length} fields but found ${cells.length}, row skipped`,
          );
          rowsSkipped++;
          continue;
        }
        const get = (name: string) => (cells[col(name)] ?? "").trim();

        const date = parseDate(get("date"));
        if (!date) {
          warnings.push(`Row ${rowNumber}: invalid date "${get("date")}", row skipped`);
          rowsSkipped++;
          continue;
        }
        const direction = parseDirection(get("direction"));
        if (!direction) {
          warnings.push(`Row ${rowNumber}: invalid direction "${get("direction")}", row skipped`);
          rowsSkipped++;
          continue;
        }

        const rawAmount = get("amount");
        const reading = readAmount(rawAmount);
        let amount: number | null = null;
        if (reading.kind === "ambiguous" && !amountFormat) {
          warnings.push(
            `Row ${rowNumber}: amount "${rawAmount}" is ambiguous (${reading.values.dot} or ${reading.values.comma}) and the number format of the file could not be determined, row skipped`,
          );
          rowsSkipped++;
          continue;
        }
        if (reading.kind !== "invalid") {
          amount = parseAmount(rawAmount, amountFormat);
          if (amount !== null && reading.sign === (direction === "IN" ? "-" : "+")) {
            warnings.push(
              `Row ${rowNumber}: amount "${rawAmount}" has a "${reading.sign}" sign that contradicts the direction ${direction}, absolute value used`,
            );
          }
        }
        if (amount === null) {
          warnings.push(`Row ${rowNumber}: invalid amount "${rawAmount}" (must be a number above zero), row skipped`);
          rowsSkipped++;
          continue;
        }
        if (amount > MAX_AMOUNT) {
          warnings.push(`Row ${rowNumber}: amount "${rawAmount}" is above 999,999,999.99, row skipped`);
          rowsSkipped++;
          continue;
        }

        const paymentStatus = parseStatus(get("payment_status"));
        if (!paymentStatus) {
          warnings.push(
            `Row ${rowNumber}: invalid payment status "${get("payment_status")}", row skipped`,
          );
          rowsSkipped++;
          continue;
        }

        // Only known codes may reach totals and flag reasons: free text here could be anything.
        const currency = get("currency").toUpperCase();
        if (hasCurrencyColumn && !isCurrencyCode(currency)) {
          warnings.push(
            `Row ${rowNumber}: invalid currency "${get("currency")}" (expected a currency code such as EUR), row skipped`,
          );
          invalidCurrencyRows++;
          rowsSkipped++;
          continue;
        }

        // An invalid country code keeps the row: the country is shown as invalid, sent as
        // [REDACTED], and not used for country risk flags (see lib/flags.ts).
        const counterpartyCountry = get("counterparty_country").toUpperCase();
        if (counterpartyCountry !== "" && !isCountryCode(counterpartyCountry)) {
          warnings.push(
            `Row ${rowNumber}: invalid country code "${get("counterparty_country")}" (expected a code such as LT), country ignored`,
          );
          invalidCountryRows++;
        }

        const counterpartyName = get("counterparty_name");
        const paymentType = get("payment_type");
        const iban = get("counterparty_iban");

        transactions.push({
          rowNumber,
          date,
          direction,
          amount,
          currency,
          counterpartyName,
          counterpartyIban: iban === "" || iban === "-" ? null : iban,
          counterpartyCountry,
          paymentType,
          paymentDesc: get("payment_desc"),
          paymentStatus,
          isAtm: ATM_WORD.test(paymentType) || ATM_NAME.test(counterpartyName),
        });
      } catch {
        warnings.push(`Row ${rowNumber}: could not be read, row skipped`);
        rowsSkipped++;
      }
    }

    if (!noCounterpartyColumns) {
      const unknown = transactions.filter(isUnknownCounterparty).map((t) => t.rowNumber);
      if (unknown.length > 0) {
        warnings.push(
          `${unknown.length} ${unknown.length === 1 ? "row has" : "rows have"} no counterparty name and no IBAN (${rowsLabel(unknown)}). Each is kept as a separate counterparty; ${unknown.length === 1 ? "it was" : "they were"} excluded from payer counts (Many small inbound).`,
        );
        incompleteReasons.push(`${unknown.length} ${unknown.length === 1 ? "row" : "rows"} without counterparty`);
      }
    }
  } catch {
    warnings.push("The file could not be parsed as CSV.");
    incompleteReasons.push("file could not be parsed");
  }

  if (invalidCountryRows > 0) {
    incompleteReasons.push(`${invalidCountryRows} ${invalidCountryRows === 1 ? "row" : "rows"} with invalid country code`);
  }
  if (invalidCurrencyRows > 0) {
    incompleteReasons.push(`${invalidCurrencyRows} ${invalidCurrencyRows === 1 ? "row" : "rows"} with invalid currency`);
  }
  if (rowsSkipped > 0) incompleteReasons.unshift(`${rowsSkipped} of ${rowsTotal} rows skipped`);
  return { transactions, warnings, rowsTotal, rowsSkipped, incompleteReasons, aiBlockedReasons };
}

// ---------- input limits ----------

export const MAX_INPUT_BYTES = 10 * 1024 * 1024;
export const MAX_INPUT_ROWS = 50_000;

/** A message when the text is too large to analyze in the browser, otherwise null. */
export function checkInputLimits(text: string, byteSize: number = new Blob([text]).size): string | null {
  if (byteSize > MAX_INPUT_BYTES) {
    return `The input is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB. Split the file and analyze it in parts.`;
  }
  // Lines are an upper bound for rows; counting them is much cheaper than parsing.
  const lines = text.split("\n").length - 1;
  if (lines > MAX_INPUT_ROWS) {
    return `The input has more than ${MAX_INPUT_ROWS.toLocaleString("en-US")} rows. Split the file and analyze it in parts.`;
  }
  return null;
}
