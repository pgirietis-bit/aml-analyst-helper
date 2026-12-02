import { isCountryCode } from "./country-codes";
import { isCurrencyCode } from "./currency-codes";
import { flagsConfig, type FlagsConfig } from "./flags-config";
import { MAX_INPUT_ROWS } from "./parse-csv";
import type { CountryRiskKind, Flag, FlagReason, ReasonParamsByTemplate, ReasonTemplate, Severity, Transaction } from "./types";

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
const AMOUNT_FORMAT = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (amount: number, currency: string) =>
  // Only a validated code is written into a reason, never other cell text.
  `${AMOUNT_FORMAT.format(amount)} ${isCurrencyCode(currency) ? currency : ""}`.trim();

/** A currency as a reason parameter: a validated code, or "" when there is none. */
const currencyOf = (currency: string) => (isCurrencyCode(currency) ? currency : "");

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

/** Integer thousandths: exact for 2-decimal currencies (EUR) and for 3-decimal ones (KWD, BHD, JOD, OMR, TND). */
const toThousandths = (amount: number) => Math.round(amount * 1000);

const riskWord = (risk: Severity) => (risk === "red" ? "high-risk" : "medium-risk");

/**
 * The reason text of a flag, rendered only from its template parameters (see FlagReason).
 * The leak check renders it again and compares, so a reason can never carry other text.
 */
export function renderReason(r: FlagReason, config: FlagsConfig = flagsConfig): string {
  switch (r.reasonTemplate) {
    case "country-risk": {
      const p = r.reasonParams;
      return `${p.kind} of ${money(p.amount, p.currency)} with ${countryLabel(p.country, config)}, a ${riskWord(p.risk)} country.`;
    }
    case "pass-through": {
      const p = r.reasonParams;
      return (
        `Sent ${money(p.outAmount, p.currency)} (row ${p.outRow})` +
        (p.country !== null && p.risk !== null ? ` to ${countryLabel(p.country, config)}, a ${riskWord(p.risk)} country,` : "") +
        ` within ${p.windowDays} days after receiving ${money(p.inAmount, p.currency)} (${rowsLabel(p.inRows)}).` +
        // Whole thousandths: 1.44 + 64.07 adds up to 65.50999…, which must still equal an OUT of 65.51.
        (toThousandths(p.outAmount) > toThousandths(p.inAmount) ? ` More was sent than received in those ${p.windowDays} days.` : "")
      );
    }
    case "many-small-inbound": {
      const p = r.reasonParams;
      return `${p.payers} different payers sent amounts under ${money(p.maxAmount, p.currency)} within ${p.windowDays} days.`;
    }
    case "not-accepted": {
      const p = r.reasonParams;
      return `${p.direction} payment of ${money(p.amount, p.currency)} is ${p.status === "in_progress" ? "in progress" : "rejected"} and excluded from totals.`;
    }
    case "keyword":
      return `Payment description contains ${r.reasonParams.keywords.map((k) => `"${k}"`).join(", ")}.`;
  }
}

/** The parameter names of each template. */
const REASON_PARAM_KEYS: { [T in ReasonTemplate]: (keyof ReasonParamsByTemplate[T])[] } = {
  "country-risk": ["kind", "amount", "currency", "country", "risk"],
  "pass-through": ["outAmount", "currency", "outRow", "inAmount", "windowDays", "inRows", "country", "risk"],
  "many-small-inbound": ["payers", "maxAmount", "currency", "windowDays"],
  "not-accepted": ["direction", "amount", "currency", "status"],
  keyword: ["keywords"],
};

const KINDS: readonly string[] = ["ATM withdrawal", "IN transfer", "IN payment", "OUT transfer", "OUT payment"] satisfies CountryRiskKind[];
/**
 * Row numbers and counts can never exceed the input limit (lib/parse-csv.ts MAX_INPUT_ROWS; the
 * header is row 1), so a larger value in a reason cannot be ours: it could be an identifier.
 * Used only inside functions, so the import cycle with lib/parse-csv.ts is harmless.
 */
const maxRowNumber = () => MAX_INPUT_ROWS + 1;
const isAmount = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isWhole = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isCount = (v: unknown) => isWhole(v) && (v as number) <= MAX_INPUT_ROWS;
const isRow = (v: unknown) => isWhole(v) && (v as number) >= 1 && (v as number) <= maxRowNumber();
const isRows = (v: unknown) => Array.isArray(v) && v.length <= MAX_INPUT_ROWS && v.every(isRow);
const isCurrency = (v: unknown) => v === "" || (typeof v === "string" && isCurrencyCode(v));
const isCountry = (v: unknown) => typeof v === "string" && isCountryCode(v);
const isRisk = (v: unknown) => v === "red" || v === "yellow";
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * True when `r` is a known template whose parameters have exactly the template's names and only
 * allowed values: finite amounts, whole counts, row numbers, ISO currency / country codes, fixed
 * words and configured keywords.
 */
export function isValidReason(r: unknown, config: FlagsConfig = flagsConfig): r is FlagReason {
  if (r === null || typeof r !== "object") return false;
  const { reasonTemplate, reasonParams } = r as { reasonTemplate?: unknown; reasonParams?: unknown };
  if (typeof reasonTemplate !== "string" || !hasOwn(REASON_PARAM_KEYS, reasonTemplate)) return false;
  if (reasonParams === null || typeof reasonParams !== "object" || Array.isArray(reasonParams)) return false;
  const keys = REASON_PARAM_KEYS[reasonTemplate as ReasonTemplate] as string[];
  if (Object.keys(reasonParams).length !== keys.length || !keys.every((k) => hasOwn(reasonParams, k))) return false;
  const p = reasonParams as Record<string, unknown>;
  switch (reasonTemplate as ReasonTemplate) {
    case "country-risk":
      return typeof p.kind === "string" && KINDS.includes(p.kind) && isAmount(p.amount) && isCurrency(p.currency) && isCountry(p.country) && isRisk(p.risk);
    case "pass-through":
      return (
        isAmount(p.outAmount) && isCurrency(p.currency) && isRow(p.outRow) && isAmount(p.inAmount) &&
        isAmount(p.windowDays) && isRows(p.inRows) &&
        ((p.country === null && p.risk === null) || (isCountry(p.country) && isRisk(p.risk)))
      );
    case "many-small-inbound":
      return isCount(p.payers) && isAmount(p.maxAmount) && isCurrency(p.currency) && isAmount(p.windowDays);
    case "not-accepted":
      return (
        (p.direction === "IN" || p.direction === "OUT") && isAmount(p.amount) && isCurrency(p.currency) &&
        (p.status === "rejected" || p.status === "in_progress")
      );
    case "keyword":
      return (
        Array.isArray(p.keywords) && p.keywords.length > 0 &&
        p.keywords.every((k) => typeof k === "string" && config.keywords.includes(k))
      );
  }
}

/** A copy of a flag's template id and parameters, with only the template's parameter names. */
export function copyReason(r: FlagReason): FlagReason {
  const template = r.reasonTemplate as string;
  const keys = (hasOwn(REASON_PARAM_KEYS, template) ? REASON_PARAM_KEYS[template as ReasonTemplate] : []) as string[];
  const source = (r.reasonParams ?? {}) as Record<string, unknown>;
  const params: Record<string, unknown> = {};
  for (const k of keys) params[k] = Array.isArray(source[k]) ? [...(source[k] as unknown[])] : source[k];
  return { reasonTemplate: r.reasonTemplate, reasonParams: params } as FlagReason;
}

/** A flag's template fields and the reason rendered from them. */
const withReason = <R extends FlagReason>(r: R, config: FlagsConfig) => ({ ...r, reason: renderReason(r, config) });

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
    const kind: CountryRiskKind = t.isAtm
      ? "ATM withdrawal"
      : `${t.direction} ${t.paymentType.toLowerCase() === "transfer" ? "transfer" : "payment"}`;
    flags.push({
      id: "F1",
      severity: risk,
      ...withReason(
        {
          reasonTemplate: "country-risk",
          reasonParams: { kind, amount: t.amount, currency: currencyOf(t.currency), country: t.counterpartyCountry, risk },
        },
        config,
      ),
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
  // Whole thousandths (and the ratio in basis points) keep float drift out of the comparisons below,
  // without losing the third decimal of KWD, BHD, JOD, OMR and TND amounts.
  const minOut = toThousandths(minOutAmount);
  const ratioBasisPoints = Math.round(minRatio * 10_000);

  for (const out of accepted) {
    if (out.direction !== "OUT" || toThousandths(out.amount) < minOut) continue;
    const to = out.date.getTime();
    const from = to - windowDays * DAY_MS;
    const related = ins.filter(
      (t) => t.currency === out.currency && t.date.getTime() >= from && t.date.getTime() <= to,
    );
    const sum = related.reduce((acc, t) => acc + toThousandths(t.amount), 0);
    // A small total inflow is not a meaningful source for the OUT (e.g. IN 50, OUT 800 rent).
    if (sum < minOut) continue;
    if (toThousandths(out.amount) * 10_000 < ratioBasisPoints * sum) continue;

    const risk = countryRisk(out.counterpartyCountry, config);
    flags.push({
      id: "F2",
      severity: risk ? "red" : "yellow",
      ...withReason(
        {
          reasonTemplate: "pass-through",
          reasonParams: {
            outAmount: out.amount,
            currency: currencyOf(out.currency),
            outRow: out.rowNumber,
            inAmount: sum / 1000,
            windowDays,
            inRows: related.map((t) => t.rowNumber),
            country: risk ? out.counterpartyCountry : null,
            risk,
          },
        },
        config,
      ),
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
      ...withReason(
        {
          reasonTemplate: "many-small-inbound",
          reasonParams: { payers: best.count, maxAmount, currency: currencyOf(best.currency), windowDays },
        },
        config,
      ),
      rowNumbers: best.rows.map((t) => t.rowNumber),
      counterpartyKey: null,
    },
  ];
}

/** F4: rejected or in-progress transaction. */
function flagNotAccepted(transactions: Transaction[], config: FlagsConfig): Flag[] {
  return transactions
    .filter((t) => t.paymentStatus !== "accepted")
    .map((t) => ({
      id: "F4" as const,
      severity: "yellow" as const,
      ...withReason(
        {
          reasonTemplate: "not-accepted",
          reasonParams: {
            direction: t.direction,
            amount: t.amount,
            currency: currencyOf(t.currency),
            status: t.paymentStatus === "in_progress" ? "in_progress" : "rejected",
          },
        },
        config,
      ),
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
      ...withReason({ reasonTemplate: "keyword", reasonParams: { keywords: matched } }, config),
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
    ...flagNotAccepted(transactions, config),
    ...flagKeywords(transactions, config),
  ];
}
