// Statistics computed by code from the MASKED payload (docs/specs/narrative-v2.md §2). The browser
// (lib/mask.ts) and the server (lib/narrative/validate-payload.ts) both run this module and compare
// the JSON text, so it must be pure, import nothing browser-only or server-only, and give the same
// bytes everywhere: no locale or local-time APIs, ties broken with < and >, fields written in the
// order of the types below.

import { isCountryCode } from "./country-codes";
import { flagLabel } from "./flags";
import { flagsConfig } from "./flags-config";
import type { MaskedFlag, MaskedTransaction } from "./mask";
import type { Direction, FlagId, Severity } from "./types";

export type CountryStats = {
  /** Distinct valid country codes, all currencies. */
  countryCount: number;
  byCurrency: {
    currency: string;
    countries: { country: string; total: number; rowCount: number; rowNumbers: number[] }[];
    /** Countries with this currency that are not listed. */
    moreCountries: number;
  }[];
  /** Payments with an empty country. */
  unknownCount: number;
  /** Payments with [REDACTED] as country. */
  invalidCount: number;
};

export type Frequency = {
  counterpartyKey: string;
  direction: Direction;
  shortestDays: number;
  medianDays: number;
  longestDays: number;
  rowCount: number;
  rowNumbers: number[];
};

export type RedFlag = { id: FlagId; severity: Severity; label: string; rowNumbers: number[] };

export type CaseInsights = {
  countries: { in: CountryStats; out: CountryStats };
  frequency: Frequency[];
  topCounterparties: { in: string[]; out: string[] };
  redFlags: { major: RedFlag | null; minor: RedFlag | null };
  cardWithdrawalRows: number[];
};

const MAX_ENTRY_ROWS = 10;
const TOP_COUNTRIES = 5;
const TOP_COUNTERPARTIES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A token of lib/mask.ts (a test fails if the kinds drift apart). */
const TOKEN = /^(?:PERSON|COMPANY|PARTY|IBAN|ACCOUNT|ATM|EMAIL|PHONE|CARD|REF)_\d+$/;

/**
 * The counterparty of a masked row: the IBAN / account token, else the name token. Null for a row
 * with neither (empty, "-" or [REDACTED]).
 */
export function insightsCounterpartyKey(t: Pick<MaskedTransaction, "counterpartyIban" | "counterpartyName">): string | null {
  if (t.counterpartyIban !== null && TOKEN.test(t.counterpartyIban)) return t.counterpartyIban;
  return TOKEN.test(t.counterpartyName) ? t.counterpartyName : null;
}

const compare = <T extends string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);
/** Integer thousandths, so sums do not drift. */
const toThousandths = (amount: number) => Math.round(amount * 1000);
/** Rows are added in rowNumber order, so the first ones are the lowest numbers. */
const lowestRows = (rowNumbers: number[]) => rowNumbers.slice(0, MAX_ENTRY_ROWS);

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
const sortedGroups = <T>(groups: Map<string, T[]>) => [...groups].sort(([a], [b]) => compare(a, b));
const sumThousandths = (rows: MaskedTransaction[]) => rows.reduce((sum, t) => sum + toThousandths(t.amount), 0);

/** Countries ranked by total amount, separately per currency (§2.1). */
function countryStats(rows: MaskedTransaction[]): CountryStats {
  const known = rows.filter((t) => isCountryCode(t.counterpartyCountry));
  const unknownCount = rows.filter((t) => t.counterpartyCountry === "").length;
  return {
    countryCount: new Set(known.map((t) => t.counterpartyCountry)).size,
    byCurrency: sortedGroups(groupBy(known, (t) => t.currency)).map(([currency, inCurrency]) => {
      const ranked = [...groupBy(inCurrency, (t) => t.counterpartyCountry)]
        .map(([country, list]) => ({ country, sum: sumThousandths(list), list }))
        .sort((a, b) => b.sum - a.sum || compare(a.country, b.country));
      return {
        currency,
        countries: ranked.slice(0, TOP_COUNTRIES).map(({ country, sum, list }) => ({
          country,
          total: sum / 1000,
          rowCount: list.length,
          rowNumbers: lowestRows(list.map((t) => t.rowNumber)),
        })),
        moreCountries: Math.max(0, ranked.length - TOP_COUNTRIES),
      };
    }),
    unknownCount,
    invalidCount: rows.length - known.length - unknownCount,
  };
}

/** The UTC day number of a payload date, or null when it does not start with a real YYYY-MM-DD. */
function dayNumber(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  const time = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const day = new Date(time);
  return day.getUTCMonth() === +m[2] - 1 && day.getUTCDate() === +m[3] ? time / DAY_MS : null;
}

/** Gaps in whole days between the payments of one counterparty and direction (§2.2). */
function frequencies(accepted: MaskedTransaction[]): Frequency[] {
  const withKey = accepted.filter((t) => insightsCounterpartyKey(t) !== null);
  const result: Frequency[] = [];
  for (const [key, ofKey] of sortedGroups(groupBy(withKey, (t) => insightsCounterpartyKey(t)!))) {
    for (const direction of ["IN", "OUT"] as const) {
      const dated = ofKey
        .filter((t) => t.direction === direction)
        .flatMap((t) => {
          const day = dayNumber(t.date);
          return day === null ? [] : [{ day, rowNumber: t.rowNumber }];
        });
      if (dated.length < 2) continue;
      const days = dated.map((d) => d.day).sort(compare);
      const gaps = days.slice(1).map((day, i) => day - days[i]).sort(compare);
      result.push({
        counterpartyKey: key,
        direction,
        shortestDays: gaps[0],
        // With an even number of gaps, the lower of the two middle ones.
        medianDays: gaps[Math.floor((gaps.length - 1) / 2)],
        longestDays: gaps[gaps.length - 1],
        rowCount: dated.length,
        rowNumbers: lowestRows(dated.map((d) => d.rowNumber)),
      });
    }
  }
  return result;
}

/** Up to 3 keys by accepted total; currencies are added without conversion (§2.3, known limitation). */
function topKeys(rows: MaskedTransaction[]): string[] {
  const withKey = rows.filter((t) => insightsCounterpartyKey(t) !== null);
  return [...groupBy(withKey, (t) => insightsCounterpartyKey(t)!)]
    .map(([key, list]) => ({ key, sum: sumThousandths(list) }))
    .sort((a, b) => b.sum - a.sum || compare(a.key, b.key))
    .slice(0, TOP_COUNTERPARTIES)
    .map((c) => c.key);
}

/** The two strongest flag groups, by label (§2.4). */
function redFlags(flags: MaskedFlag[]): CaseInsights["redFlags"] {
  const order = (id: FlagId) => flagsConfig.majorFlagOrder.indexOf(id);
  const ranked = [...groupBy(flags, flagLabel)]
    .map(([label, list]): RedFlag => ({
      id: list[0].id,
      severity: list.some((f) => f.severity === "red") ? "red" : "yellow",
      label,
      rowNumbers: [...new Set(list.flatMap((f) => f.rowNumbers))].sort(compare),
    }))
    .sort(
      (a, b) =>
        Number(b.severity === "red") - Number(a.severity === "red") ||
        b.rowNumbers.length - a.rowNumbers.length ||
        order(a.id) - order(b.id) ||
        compare(a.label, b.label),
    );
  return { major: ranked[0] ?? null, minor: ranked[1] ?? null };
}

/** An OUT row whose payment type is a configured card withdrawal, with any status, and not an ATM row (§2.5). */
function isCardWithdrawal(t: MaskedTransaction): boolean {
  const type = t.paymentType.toLowerCase().replace(/[^\p{L}]+/gu, " ").trim();
  return t.direction === "OUT" && !t.isAtm && flagsConfig.cardWithdrawalTypes.includes(type);
}

export function computeInsights(transactions: MaskedTransaction[], flags: MaskedFlag[]): CaseInsights {
  const rows = [...transactions].sort((a, b) => a.rowNumber - b.rowNumber);
  const accepted = rows.filter((t) => t.paymentStatus === "accepted");
  const incoming = accepted.filter((t) => t.direction === "IN");
  const outgoing = accepted.filter((t) => t.direction === "OUT");
  return {
    countries: { in: countryStats(incoming), out: countryStats(outgoing) },
    frequency: frequencies(accepted),
    topCounterparties: { in: topKeys(incoming), out: topKeys(outgoing) },
    redFlags: redFlags(flags),
    cardWithdrawalRows: rows.filter(isCardWithdrawal).map((t) => t.rowNumber),
  };
}

/** The field names of CaseInsights. Any other key in a received path could be a value. */
const INSIGHT_FIELDS: ReadonlySet<string> = new Set([
  "countries", "in", "out", "countryCount", "byCurrency", "currency", "country", "total", "rowCount", "rowNumbers",
  "moreCountries", "unknownCount", "invalidCount", "frequency", "counterpartyKey", "direction", "shortestDays",
  "medianDays", "longestDays", "topCounterparties", "redFlags", "major", "minor", "id", "severity", "label",
  "cardWithdrawalRows",
]);

/**
 * Where `received` first differs from `computed`, as JSON.stringify would see it (key order
 * counts): for example "countries.in.byCurrency[0].countries[1].total". Only array indexes and
 * known field names are written, never a value; any other key is "(unknown field)". Returns null
 * when there is no difference and "(root)" when the two differ as a whole.
 */
export function firstDifferencePath(received: unknown, computed: unknown): string | null {
  const field = (key: string) => (INSIGHT_FIELDS.has(key) ? key : "(unknown field)");
  const join = (path: string, key: string) => (path === "" ? field(key) : `${path}.${field(key)}`);

  const walk = (a: unknown, b: unknown, path: string): string | null => {
    if (a === b) return null;
    const here = path === "" ? "(root)" : path;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return here;
    if (Array.isArray(a) !== Array.isArray(b)) return here;
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (i >= a.length || i >= b.length) return `${path}[${i}]`;
        const found = walk(a[i], b[i], `${path}[${i}]`);
        if (found !== null) return found;
      }
      return null;
    }
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    for (let i = 0; i < Math.max(aKeys.length, bKeys.length); i++) {
      const key = aKeys[i];
      if (key !== bKeys[i]) {
        // An extra key is named as it is (unknown); otherwise the field that was expected here.
        const unknown = key !== undefined && !INSIGHT_FIELDS.has(key);
        return join(path, unknown ? key : (bKeys[i] ?? key));
      }
      const found = walk((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], join(path, key));
      if (found !== null) return found;
    }
    return null;
  };
  return walk(received, computed, "");
}
