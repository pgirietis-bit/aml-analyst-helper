import type { Direction, Flag, Severity, Transaction } from "./types";

/**
 * Layout data for the money-flow chart on Overview (components/case-ui/money-flow.tsx).
 * Pure and deterministic, so it is unit-tested; the component only turns it into SVG.
 *
 * Rules:
 * - Payments on the same day, in the same direction, currency and status group (accepted or not) share one mark.
 * - Money in goes up from the axis, money out goes down. Stem length follows the amount.
 * - Rejected and in-progress payments get their own mark, drawn crossed out; they are never in totals.
 * - Each pass-through flag (F2) joins the inflow(s) it names to its outflow with an arc.
 * - A mark takes the highest transaction-level flag severity among its rows (account-level flags, those with
 *   counterpartyKey null, are ignored).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type FlowMark = {
  /** Stable id: day, direction, currency and whether the payments count in totals. */
  key: string;
  /** Days since the first transaction (UTC calendar days). */
  day: number;
  date: Date;
  direction: Direction;
  currency: string;
  /** Row numbers in this mark, ascending. */
  rows: number[];
  count: number;
  amount: number;
  /** True when every payment in the mark is rejected or in progress. */
  excluded: boolean;
  severity: Severity | null;
};

export type FlowArc = {
  key: string;
  fromKey: string;
  toKey: string;
  /** Every row the arc stands for: the inflow row(s) and the outflow row. */
  rows: number[];
  severity: Severity;
};

export type FlowLayout = {
  start: Date;
  end: Date;
  /** Days from start to end; at least 1 so a one-day case still has width. */
  span: number;
  marks: FlowMark[];
  arcs: FlowArc[];
  /** Largest mark amount per currency: stems are scaled within their currency (no conversion). */
  maxAmount: Record<string, number>;
  currencies: string[];
};

const utcDay = (d: Date) => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / DAY_MS);

const rank = (s: Severity | null) => (s === "red" ? 2 : s === "yellow" ? 1 : 0);

export function buildMoneyFlow(transactions: Transaction[], flags: Flag[]): FlowLayout | null {
  if (transactions.length === 0) return null;

  // A loop, not Math.min(...)/Math.max(...): spreading tens of thousands of rows hits the argument limit.
  let firstDay = Infinity;
  let lastDay = -Infinity;
  for (const t of transactions) {
    const d = utcDay(t.date);
    if (d < firstDay) firstDay = d;
    if (d > lastDay) lastDay = d;
  }

  // Highest transaction-level severity per row. Account-level flags (counterpartyKey null) are skipped.
  const rowSeverity = new Map<number, Severity>();
  for (const f of flags) {
    if (f.counterpartyKey === null) continue;
    for (const r of f.rowNumbers) {
      if (rank(f.severity) > rank(rowSeverity.get(r) ?? null)) rowSeverity.set(r, f.severity);
    }
  }

  const byKey = new Map<string, FlowMark>();
  const markOfRow = new Map<number, string>();
  for (const t of transactions) {
    const day = utcDay(t.date) - firstDay;
    const excluded = t.paymentStatus !== "accepted";
    const key = `${day}|${t.direction}|${t.currency}|${excluded ? "x" : "a"}`;
    let mark = byKey.get(key);
    if (!mark) {
      mark = {
        key,
        day,
        date: new Date((firstDay + day) * DAY_MS),
        direction: t.direction,
        currency: t.currency,
        rows: [],
        count: 0,
        amount: 0,
        excluded,
        severity: null,
      };
      byKey.set(key, mark);
    }
    mark.rows.push(t.rowNumber);
    mark.count += 1;
    mark.amount += t.amount;
    const sev = rowSeverity.get(t.rowNumber) ?? null;
    if (rank(sev) > rank(mark.severity)) mark.severity = sev;
    markOfRow.set(t.rowNumber, key);
  }

  const marks = [...byKey.values()]
    .map((m) => ({ ...m, rows: [...m.rows].sort((a, b) => a - b), amount: Math.round(m.amount * 100) / 100 }))
    .sort((a, b) => a.day - b.day || (a.direction === b.direction ? 0 : a.direction === "IN" ? -1 : 1));

  const arcs = new Map<string, FlowArc>();
  for (const f of flags) {
    if (f.reasonTemplate !== "pass-through") continue;
    const p = f.reasonParams;
    const toKey = markOfRow.get(p.outRow);
    if (!toKey) continue;
    for (const inRow of p.inRows) {
      const fromKey = markOfRow.get(inRow);
      if (!fromKey) continue;
      const key = `${fromKey}>${toKey}`;
      const arc = arcs.get(key);
      if (arc) {
        arc.rows = [...new Set([...arc.rows, inRow, p.outRow])].sort((a, b) => a - b);
        if (rank(f.severity) > rank(arc.severity)) arc.severity = f.severity;
      } else {
        arcs.set(key, { key, fromKey, toKey, rows: [...new Set([inRow, p.outRow])].sort((a, b) => a - b), severity: f.severity });
      }
    }
  }

  const maxAmount: Record<string, number> = {};
  for (const m of marks) maxAmount[m.currency] = Math.max(maxAmount[m.currency] ?? 0, m.amount);

  return {
    start: new Date(firstDay * DAY_MS),
    end: new Date(lastDay * DAY_MS),
    span: Math.max(1, lastDay - firstDay),
    marks,
    arcs: [...arcs.values()],
    maxAmount,
    currencies: Object.keys(maxAmount).sort(),
  };
}

/** Arcs that contain a row, and the marks at their two ends. A same-day mark can sit in several arcs. */
export function highlightForRow(layout: FlowLayout, row: number | null): { arcKeys: Set<string>; markKeys: Set<string> } {
  const arcKeys = new Set<string>();
  const markKeys = new Set<string>();
  if (row == null) return { arcKeys, markKeys };
  for (const a of layout.arcs) {
    if (!a.rows.includes(row)) continue;
    arcKeys.add(a.key);
    markKeys.add(a.fromKey);
    markKeys.add(a.toKey);
  }
  return { arcKeys, markKeys };
}

/** The mark that contains a row, if any. */
export function markForRow(layout: FlowLayout, row: number): FlowMark | undefined {
  return layout.marks.find((m) => m.rows.includes(row));
}

/** Tick days for the date axis: weekly, or every 2 or 4 weeks when the case is long or the chart narrow. */
export function axisTicks(span: number, plotWidth: number, minGap = 90): number[] {
  const steps = [1, 7, 14, 28, 56, 91, 182, 364];
  const step = steps.find((s) => (plotWidth * s) / span >= minGap) ?? steps[steps.length - 1];
  const ticks: number[] = [];
  for (let d = 0; d <= span; d += step) ticks.push(d);
  return ticks;
}

/** "08-24": the date labels on the axis. */
export function shortDate(d: Date): string {
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
