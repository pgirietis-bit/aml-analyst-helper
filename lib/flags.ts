import { isCountryCode } from "./country-codes";
import { isCurrencyCode } from "./currency-codes";
import { flagsConfig, type FlagsConfig } from "./flags-config";
import type { Flag, Transaction } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** True when the row has neither a counterparty name nor an IBAN / account number. */
export function isUnknownCounterparty(t: Transaction): boolean {
  return !t.counterpartyIban && t.counterpartyName.trim() === "";
}

/**
 * Stable key for a counterparty: the IBAN / account number (spaces removed,
 * uppercase) if present, otherwise the trimmed lowercase name. A row with
 * neither gets its own key, so unrelated unknown rows are never merged.
 */
export function counterpartyKey(t: Transaction): string {
  if (t.counterpartyIban) return t.counterpartyIban.replace(/\s+/g, "").toUpperCase();
  const name = t.counterpartyName.trim().toLowerCase();
  return name === "" ? `(unknown, row ${t.rowNumber})` : name;
}

const FLAG_LABELS: Record<Flag["id"], string> = {
  F1: "High-risk country",
  F2: "Pass-through",
  F3: "Many small inbound",
  F4: "Rejected / pending",
  F5: "Keyword",
};

/** Short human-readable name of a flag. F1 follows its severity: red = high-risk, yellow = medium-risk. */
export function flagLabel(flag: Pick<Flag, "id" | "severity">): string {
  if (flag.id === "F1" && flag.severity === "yellow") return "Medium-risk country";
  return FLAG_LABELS[flag.id];
}

/** "4,300.00 EUR": same format as the amounts shown in the UI. */
const money = (amount: number, currency: string) =>
  // Only a validated code is written into a reason, never other cell text.
  `${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${isCurrencyCode(currency) ? currency : ""}`.trim();

const MAX_ROWS_IN_REASON = 10;

/** "row 2" / "rows 2, 5" / "rows 1, 2, ... and 4 more" */
export function rowsLabel(rowNumbers: number[]): string {
  const shown = rowNumbers.slice(0, MAX_ROWS_IN_REASON).join(", ");
  const more = rowNumbers.length - MAX_ROWS_IN_REASON;
  const list = more > 0 ? `${shown} and ${more} more` : shown;
  return `${rowNumbers.length === 1 ? "row" : "rows"} ${list}`;
}

/** "United Arab Emirates (AE)", or just the code when the name is unknown. */
export function countryLabel(code: string, config: FlagsConfig): string {
  const name = config.countryNames[code];
  return name ? `${name} (${code})` : code;
}

function countryRisk(country: string, config: FlagsConfig): "red" | "yellow" | null {
  // Invalid codes are never assessed (the parser keeps the row but marks the country invalid).
  if (!isCountryCode(country)) return null;
  if (config.redCountries.includes(country)) return "red";
  if (config.yellowCountries.includes(country)) return "yellow";
  return null;
}

/** F1: accepted transaction (any payment type) with a counterparty in a high- or medium-risk country. */
function flagHighRiskCountry(accepted: Transaction[], config: FlagsConfig): Flag[] {
  const flags: Flag[] = [];
  for (const t of accepted) {
    const risk = countryRisk(t.counterpartyCountry, config);
    if (!risk) continue;
    const kind = t.isAtm
      ? "ATM withdrawal"
      : `${t.direction} ${t.paymentType.toLowerCase() === "transfer" ? "transfer" : "payment"}`;
    flags.push({
      id: "F1",
      severity: risk,
      reason: `${kind} of ${money(t.amount, t.currency)} with ${countryLabel(t.counterpartyCountry, config)}, a ${risk === "red" ? "high-risk" : "medium-risk"} country.`,
      rowNumbers: [t.rowNumber],
      counterpartyKey: counterpartyKey(t),
    });
  }
  return flags;
}

/** F2: accepted OUT that is at least minRatio of the accepted INs (same currency) of the previous days. */
function flagPassThrough(accepted: Transaction[], config: FlagsConfig): Flag[] {
  const { windowDays, minOutAmount, minRatio } = config.passThrough;
  const ins = accepted.filter((t) => t.direction === "IN");
  const flags: Flag[] = [];

  for (const out of accepted) {
    if (out.direction !== "OUT" || out.amount < minOutAmount) continue;
    const to = out.date.getTime();
    const from = to - windowDays * DAY_MS;
    const related = ins.filter(
      (t) => t.currency === out.currency && t.date.getTime() >= from && t.date.getTime() <= to,
    );
    const sum = related.reduce((acc, t) => acc + t.amount, 0);
    // A small total inflow is not a meaningful source for the OUT (e.g. IN 50, OUT 800 rent).
    if (sum < minOutAmount) continue;
    if (out.amount < minRatio * sum - 1e-9) continue;

    const risk = countryRisk(out.counterpartyCountry, config);
    const percent = Math.round((out.amount / sum) * 100);
    flags.push({
      id: "F2",
      severity: risk ? "red" : "yellow",
      reason:
        `OUT ${money(out.amount, out.currency)} (row ${out.rowNumber}) is ${percent}% of IN ${money(sum, out.currency)} received in the previous ${windowDays} days (${rowsLabel(related.map((t) => t.rowNumber))})` +
        (risk
          ? `, sent to ${countryLabel(out.counterpartyCountry, config)}, a ${risk === "red" ? "high-risk" : "medium-risk"} country.`
          : "."),
      rowNumbers: [out.rowNumber, ...related.map((t) => t.rowNumber)],
      counterpartyKey: counterpartyKey(out),
    });
  }
  return flags;
}

/**
 * F3: many different payers of small amounts in a rolling window. One flag per account.
 * Rows without a counterparty name and IBAN are not counted as payers.
 */
function flagManySmallInbound(accepted: Transaction[], config: FlagsConfig): Flag[] {
  const { windowDays, maxAmount, yellowPayers, redPayers } = config.manySmallInbound;
  const small = accepted
    .filter((t) => t.direction === "IN" && t.amount < maxAmount && !isUnknownCounterparty(t))
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  let best: { count: number; currency: string; rows: Transaction[] } | null = null;

  for (const currency of new Set(small.map((t) => t.currency))) {
    const list = small.filter((t) => t.currency === currency);
    for (let i = 0; i < list.length; i++) {
      const end = list[i].date.getTime() + windowDays * DAY_MS;
      const rows = list.slice(i).filter((t) => t.date.getTime() < end);
      const count = new Set(rows.map(counterpartyKey)).size;
      if (!best || count > best.count) best = { count, currency, rows };
    }
  }

  if (!best || best.count < yellowPayers) return [];
  return [
    {
      id: "F3",
      severity: best.count >= redPayers ? "red" : "yellow",
      reason: `${best.count} different payers sent amounts under ${money(maxAmount, best.currency)} within ${windowDays} days.`,
      rowNumbers: best.rows.map((t) => t.rowNumber),
      counterpartyKey: null,
    },
  ];
}

/** F4: rejected or in-progress transaction. */
function flagNotAccepted(transactions: Transaction[]): Flag[] {
  return transactions
    .filter((t) => t.paymentStatus !== "accepted")
    .map((t) => ({
      id: "F4" as const,
      severity: "yellow" as const,
      reason: `${t.direction} payment of ${money(t.amount, t.currency)} is ${t.paymentStatus === "in_progress" ? "in progress" : "rejected"} and excluded from totals.`,
      rowNumbers: [t.rowNumber],
      counterpartyKey: counterpartyKey(t),
    }));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole word / phrase match: the keyword must not touch another letter. */
function keywordRegex(keyword: string): RegExp {
  const phrase = keyword.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
  return new RegExp(`(?<!\\p{L})${phrase}(?!\\p{L})`, "iu");
}

/** F5: risky keyword in the payment description. */
function flagKeywords(transactions: Transaction[], config: FlagsConfig): Flag[] {
  const matchers = config.keywords.map((k) => ({ keyword: k, regex: keywordRegex(k) }));
  const flags: Flag[] = [];
  for (const t of transactions) {
    const matched = matchers.filter((m) => m.regex.test(t.paymentDesc)).map((m) => m.keyword);
    if (matched.length === 0) continue;
    flags.push({
      id: "F5",
      severity: "yellow",
      reason: `Payment description contains ${matched.map((k) => `"${k}"`).join(", ")}.`,
      rowNumbers: [t.rowNumber],
      counterpartyKey: counterpartyKey(t),
      keywords: matched,
    });
  }
  return flags;
}

export function computeFlags(transactions: Transaction[], config: FlagsConfig = flagsConfig): Flag[] {
  const accepted = transactions.filter((t) => t.paymentStatus === "accepted");
  return [
    ...flagHighRiskCountry(accepted, config),
    ...flagPassThrough(accepted, config),
    ...flagManySmallInbound(accepted, config),
    ...flagNotAccepted(transactions),
    ...flagKeywords(transactions, config),
  ];
}
