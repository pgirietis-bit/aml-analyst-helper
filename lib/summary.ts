import { flagsConfig, type FlagsConfig } from "./flags-config";
import { computeFlags, counterpartyKey, countryLabel, flagLabel } from "./flags";
import type {
  CounterpartySummary,
  CurrencyTotals,
  Flag,
  FlagRow,
  FlagSection,
  OverallRisk,
  Severity,
  Summary,
  Transaction,
} from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

function addTo(totals: CurrencyTotals, currency: string, amount: number) {
  totals[currency] = (totals[currency] ?? 0) + amount;
}

function roundTotals(totals: CurrencyTotals): CurrencyTotals {
  return Object.fromEntries(Object.entries(totals).map(([c, v]) => [c, round2(v)]));
}

export function buildCounterpartySummary(
  transactions: Transaction[],
  config: FlagsConfig = flagsConfig,
): Summary {
  const flags = computeFlags(transactions, config);
  const groups = new Map<string, CounterpartySummary>();
  const totals = { inCount: 0, inTotals: {} as CurrencyTotals, outCount: 0, outTotals: {} as CurrencyTotals };
  const excluded: Transaction[] = [];

  for (const t of transactions) {
    const key = counterpartyKey(t);
    let cp = groups.get(key);
    if (!cp) {
      cp = {
        key,
        name: "",
        country: "",
        paymentTypes: [],
        inCount: 0,
        inTotals: {},
        outCount: 0,
        outTotals: {},
        firstDate: null,
        lastDate: null,
        flags: [],
      };
      groups.set(key, cp);
    }

    if (cp.name === "" && t.counterpartyName !== "") cp.name = t.counterpartyName;
    if (cp.country === "" && t.counterpartyCountry !== "") cp.country = t.counterpartyCountry;
    if (t.paymentType !== "" && !cp.paymentTypes.includes(t.paymentType)) cp.paymentTypes.push(t.paymentType);

    if (t.paymentStatus !== "accepted") {
      excluded.push(t);
      continue;
    }

    if (t.direction === "IN") {
      cp.inCount++;
      addTo(cp.inTotals, t.currency, t.amount);
      totals.inCount++;
      addTo(totals.inTotals, t.currency, t.amount);
    } else {
      cp.outCount++;
      addTo(cp.outTotals, t.currency, t.amount);
      totals.outCount++;
      addTo(totals.outTotals, t.currency, t.amount);
    }
    if (!cp.firstDate || t.date < cp.firstDate) cp.firstDate = t.date;
    if (!cp.lastDate || t.date > cp.lastDate) cp.lastDate = t.date;
  }

  const counterparties = [...groups.values()].map((cp) => ({
    ...cp,
    name: cp.name === "" ? cp.key : cp.name,
    inTotals: roundTotals(cp.inTotals),
    outTotals: roundTotals(cp.outTotals),
    flags: flags.filter((f) => f.counterpartyKey === cp.key),
  }));

  return {
    counterparties,
    totals: {
      ...totals,
      inTotals: roundTotals(totals.inTotals),
      outTotals: roundTotals(totals.outTotals),
    },
    excluded,
    accountFlags: flags.filter((f) => f.counterpartyKey === null),
  };
}

// ---------- grouping helpers used by the New case page ----------

export const severityRank = (s: Severity) => (s === "red" ? 0 : 1);

export function highestSeverity(flags: Flag[]): Severity {
  return flags.some((f) => f.severity === "red") ? "red" : "yellow";
}

/** High if any red flag (transaction or account-level), Medium if only yellow, Low if none. */
export function overallRisk(summary: Summary): OverallRisk {
  const flags = [...summary.counterparties.flatMap((c) => c.flags), ...summary.accountFlags];
  if (flags.some((f) => f.severity === "red")) return "High";
  return flags.length > 0 ? "Medium" : "Low";
}

/**
 * One row per transaction that has transaction-level flags. A flag belongs to
 * the transaction in its first row number (for F2 that is the OUT; the
 * following rows are the INs it was compared to). Red rows first, then by row.
 */
export function buildFlagRows(transactions: Transaction[], summary: Summary): FlagRow[] {
  const byRow = new Map<number, Flag[]>();
  for (const f of summary.counterparties.flatMap((c) => c.flags)) {
    const row = f.rowNumbers[0];
    byRow.set(row, [...(byRow.get(row) ?? []), f]);
  }
  const txByRow = new Map(transactions.map((t) => [t.rowNumber, t]));
  return [...byRow.entries()]
    .map(([rowNumber, flags]) => ({ rowNumber, flags, tx: txByRow.get(rowNumber) }))
    .sort(
      (a, b) =>
        severityRank(highestSeverity(a.flags)) - severityRank(highestSeverity(b.flags)) ||
        a.rowNumber - b.rowNumber,
    );
}

/** What a flag matched, for the section breakdown (several for F5 keywords). */
function breakdownLabels(flag: Flag, tx: Transaction | undefined, config: FlagsConfig): string[] {
  if (flag.id === "F5") return flag.keywords ?? [];
  if (!tx) return [];
  switch (flag.id) {
    case "F1":
      return [countryLabel(tx.counterpartyCountry, config)];
    case "F2":
      return [tx.counterpartyName || counterpartyKey(tx)];
    case "F4":
      return [tx.paymentStatus === "in_progress" ? "in progress" : "rejected"];
    default:
      return [];
  }
}

/**
 * One section per flag type (F1 is split into high-risk and medium-risk),
 * red sections first. A transaction appears in every section it has a flag for.
 */
export function buildFlagSections(rows: FlagRow[], config: FlagsConfig = flagsConfig): FlagSection[] {
  const sections = new Map<string, FlagSection>();
  const counts = new Map<string, Map<string, number>>();

  for (const row of rows) {
    const seen = new Set<string>();
    for (const f of row.flags) {
      const label = flagLabel(f);
      let section = sections.get(label);
      if (!section) {
        section = { id: f.id, label, severity: f.severity, rows: [], breakdown: [] };
        sections.set(label, section);
        counts.set(label, new Map());
      }
      if (f.severity === "red") section.severity = "red";
      if (!seen.has(label)) {
        seen.add(label);
        section.rows.push(row);
      }
      const sectionCounts = counts.get(label)!;
      for (const item of breakdownLabels(f, row.tx, config)) {
        sectionCounts.set(item, (sectionCounts.get(item) ?? 0) + 1);
      }
    }
  }

  for (const [label, section] of sections) {
    section.breakdown = [...counts.get(label)!.entries()]
      .map(([item, count]) => ({ label: item, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  return [...sections.values()].sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.id.localeCompare(b.id) ||
      a.label.localeCompare(b.label),
  );
}

/**
 * The counterparties with the largest accepted totals in one direction, largest first, at most
 * `limit`. Totals in different currencies are added without conversion (one account usually has
 * one currency). Counterparties without accepted payments in that direction are left out.
 */
export function topCounterparties(
  counterparties: CounterpartySummary[],
  direction: "IN" | "OUT",
  limit: number,
): CounterpartySummary[] {
  const total = (c: CounterpartySummary) =>
    Object.values(direction === "IN" ? c.inTotals : c.outTotals).reduce((a, b) => a + b, 0);
  return counterparties
    .filter((c) => (direction === "IN" ? c.inCount : c.outCount) > 0)
    .map((c) => ({ c, t: total(c) }))
    .sort((a, b) => b.t - a.t || a.c.key.localeCompare(b.c.key))
    .slice(0, limit)
    .map(({ c }) => c);
}
