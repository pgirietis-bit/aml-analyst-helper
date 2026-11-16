import Papa from "papaparse";
import type { Direction, PaymentStatus, Transaction } from "./types";

// Runs in the browser only. Parsed data is never sent or stored by this module.

export type ParseResult = {
  transactions: Transaction[];
  warnings: string[];
};

const REQUIRED_COLUMNS = ["date", "direction", "amount", "payment_status"];

// Letters-only boundary, so "ATM_withdrawal" matches but "Treatment" does not.
const ATM_WORD = /(^|[^a-z])atm([^a-z]|$)/i;
const ATM_NAME = /^ATM\d+/i;

export function parseAmount(raw: string): number | null {
  const s = raw.replace(/[\s ]/g, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;

  // The last "," or "." is the decimal separator only if 1-2 digits follow it.
  const lastSep = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  let normalized: string;
  if (lastSep !== -1 && s.length - lastSep - 1 <= 2) {
    const intPart = s.slice(0, lastSep).replace(/[.,]/g, "");
    normalized = `${intPart}.${s.slice(lastSep + 1)}`;
  } else {
    normalized = s.replace(/[.,]/g, "");
  }

  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Parses "YYYY-MM-DD" or "YYYY-MM-DD HH:mm" as UTC. Rejects impossible dates. */
export function parseDate(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(raw);
  if (!m) return null;
  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0"].map(Number);
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const valid =
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute;
  return valid ? d : null;
}

function parseDirection(raw: string): Direction | null {
  const s = raw.toUpperCase();
  if (s.startsWith("IN")) return "IN";
  if (s.startsWith("OUT")) return "OUT";
  return null;
}

function parseStatus(raw: string): PaymentStatus | null {
  const s = raw.toLowerCase().replace(/\s+/g, "_");
  return s === "accepted" || s === "rejected" || s === "in_progress" ? s : null;
}

export function parseTransactionsCsv(text: string): ParseResult {
  const transactions: Transaction[] = [];
  const warnings: string[] = [];

  try {
    const parsed = Papa.parse<string[]>(text, {
      delimitersToGuess: [",", ";"],
      skipEmptyLines: false,
    });
    const rows = parsed.data;
    const headers = (rows[0] ?? []).map((h) => h.trim().toLowerCase());

    const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
    if (missing.length > 0) {
      warnings.push(`Missing required column(s): ${missing.join(", ")}. No rows were parsed.`);
      return { transactions, warnings };
    }

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const rowNumber = i + 1;
      if (cells.every((c) => c.trim() === "")) continue;

      try {
        if (cells.length !== headers.length) {
          warnings.push(
            `Row ${rowNumber}: expected ${headers.length} fields but found ${cells.length}, row skipped`,
          );
          continue;
        }
        const get = (name: string) => (cells[headers.indexOf(name)] ?? "").trim();

        const date = parseDate(get("date"));
        if (!date) {
          warnings.push(`Row ${rowNumber}: invalid date "${get("date")}", row skipped`);
          continue;
        }
        const direction = parseDirection(get("direction"));
        if (!direction) {
          warnings.push(`Row ${rowNumber}: invalid direction "${get("direction")}", row skipped`);
          continue;
        }
        const amount = parseAmount(get("amount"));
        if (amount === null) {
          warnings.push(`Row ${rowNumber}: invalid amount "${get("amount")}", row skipped`);
          continue;
        }
        const paymentStatus = parseStatus(get("payment_status"));
        if (!paymentStatus) {
          warnings.push(
            `Row ${rowNumber}: invalid payment status "${get("payment_status")}", row skipped`,
          );
          continue;
        }

        const counterpartyName = get("counterparty_name");
        const paymentType = get("payment_type");
        const iban = get("counterparty_iban");

        transactions.push({
          rowNumber,
          date,
          direction,
          amount,
          currency: get("currency").toUpperCase(),
          counterpartyName,
          counterpartyIban: iban === "" || iban === "-" ? null : iban,
          counterpartyCountry: get("counterparty_country").toUpperCase(),
          paymentType,
          paymentDesc: get("payment_desc"),
          paymentStatus,
          isAtm: ATM_WORD.test(paymentType) || ATM_NAME.test(counterpartyName),
        });
      } catch {
        warnings.push(`Row ${rowNumber}: could not be read, row skipped`);
      }
    }
  } catch {
    warnings.push("The file could not be parsed as CSV.");
  }

  return { transactions, warnings };
}
