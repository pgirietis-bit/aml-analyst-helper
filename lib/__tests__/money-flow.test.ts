import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { axisTicks, buildMoneyFlow, highlightForRow, markForRow, shortDate } from "../money-flow";
import { parseTransactionsCsv } from "../parse-csv";
import type { Flag, Transaction } from "../types";

const load = (name: string) => {
  const { transactions } = parseTransactionsCsv(readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8"));
  return { transactions, flags: computeFlags(transactions) };
};

describe("buildMoneyFlow", () => {
  it("lays out sample case 1: one mark per payment, two pass-through arcs", () => {
    const { transactions, flags } = load("demo-case-1-pass-through-uae.csv");
    const layout = buildMoneyFlow(transactions, flags)!;
    expect(shortDate(layout.start)).toBe("08-02");
    expect(shortDate(layout.end)).toBe("09-07");
    expect(layout.span).toBe(36);
    expect(layout.marks).toHaveLength(10);
    expect(layout.arcs.map((a) => a.rows)).toEqual([
      [2, 3],
      [8, 9],
    ]);
    expect(markForRow(layout, 3)?.severity).toBe("red");
    expect(markForRow(layout, 5)?.severity).toBe("yellow");
    expect(markForRow(layout, 4)?.severity).toBeNull();
    expect(layout.marks.filter((m) => m.excluded).map((m) => m.rows)).toEqual([[10], [11]]);
    expect(layout.maxAmount).toEqual({ EUR: 5000 });
  });

  it("groups same-day payments in sample case 2 and ignores the account-level flag", () => {
    const { transactions, flags } = load("demo-case-2-online-pharma-funnel.csv");
    const layout = buildMoneyFlow(transactions, flags)!;
    expect(layout.marks).toHaveLength(31);
    expect(layout.marks.filter((m) => m.count > 1)).toHaveLength(18);
    expect(layout.marks.reduce((n, m) => n + m.count, 0)).toBe(transactions.length);
    // F3 (many small inbound) is red but account-level, so no inflow turns red; keyword flags keep them yellow.
    expect(layout.marks.filter((m) => m.direction === "IN").every((m) => m.severity === "yellow")).toBe(true);
    expect(layout.arcs).toHaveLength(19);
    expect(layout.arcs.every((a) => a.severity === "yellow")).toBe(true);
  });

  it("returns null for no transactions", () => {
    expect(buildMoneyFlow([], [])).toBeNull();
  });
});

describe("axisTicks", () => {
  it("uses weekly ticks when there is room and wider steps when there isn't", () => {
    expect(axisTicks(36, 1010)).toEqual([0, 7, 14, 21, 28, 35]);
    expect(axisTicks(36, 300)).toEqual([0, 14, 28]);
  });
});

const syntheticTx = (rowNumber: number, day: number): Transaction => ({
  rowNumber,
  date: new Date(Date.UTC(2026, 0, 1 + day)),
  direction: rowNumber % 2 === 0 ? "IN" : "OUT",
  amount: 10 + (rowNumber % 100),
  currency: "EUR",
  counterpartyName: `Counterparty ${rowNumber % 50}`,
  counterpartyIban: null,
  counterpartyCountry: "LT",
  paymentType: "SEPA",
  paymentDesc: "",
  paymentStatus: "accepted",
  isAtm: false,
});

describe("buildMoneyFlow edge cases", () => {
  it("handles 50,000 rows without hitting the argument limit", () => {
    const transactions = Array.from({ length: 50_000 }, (_, i) => syntheticTx(i + 2, i % 365));
    const layout = buildMoneyFlow(transactions, [])!;
    expect(layout.span).toBe(364);
    expect(shortDate(layout.start)).toBe("01-01");
    expect(shortDate(layout.end)).toBe("12-31");
    expect(layout.marks.reduce((n, m) => n + m.count, 0)).toBe(50_000);
  });

  it("ignores any flag with counterpartyKey null, not only F3", () => {
    const transactions = [syntheticTx(2, 0), syntheticTx(3, 1)];
    const accountLevel = {
      id: "F5",
      severity: "red",
      reason: "",
      rowNumbers: [2],
      counterpartyKey: null,
      reasonTemplate: "keyword",
      reasonParams: { keywords: ["x"] },
    } as Flag;
    const layout = buildMoneyFlow(transactions, [accountLevel])!;
    expect(layout.marks.every((m) => m.severity === null)).toBe(true);
    const counterpartyLevel = { ...accountLevel, counterpartyKey: "cp" } as Flag;
    expect(markForRow(buildMoneyFlow(transactions, [counterpartyLevel])!, 2)?.severity).toBe("red");
  });
});

describe("highlightForRow", () => {
  const passThrough = (outRow: number, inRows: number[]) =>
    ({
      id: "F2",
      severity: "red",
      reason: "",
      rowNumbers: [...inRows, outRow],
      counterpartyKey: "cp",
      reasonTemplate: "pass-through",
      reasonParams: { outAmount: 10, currency: "EUR", outRow, inAmount: 10, windowDays: 3, inRows, country: null, risk: null },
    }) as Flag;

  const txs = [syntheticTx(3, 0), syntheticTx(5, 1), syntheticTx(7, 2)].map((t, i) => ({
    ...t,
    direction: i === 0 ? ("IN" as const) : ("OUT" as const),
  }));
  const layout = buildMoneyFlow(txs, [passThrough(5, [3]), passThrough(7, [3])])!;

  it("highlights every arc that contains the selected row, with the marks at both ends", () => {
    expect(layout.arcs).toHaveLength(2);
    const hot = highlightForRow(layout, 3);
    expect([...hot.arcKeys].sort()).toEqual(layout.arcs.map((a) => a.key).sort());
    expect(hot.markKeys.size).toBe(3);
  });

  it("highlights only the arcs of a row that belongs to one arc", () => {
    const hot = highlightForRow(layout, 5);
    expect(hot.arcKeys.size).toBe(1);
    expect(hot.markKeys.size).toBe(2);
  });

  it("highlights nothing for no selection or a row in no arc", () => {
    expect(highlightForRow(layout, null).arcKeys.size).toBe(0);
    expect(highlightForRow(layout, 999).markKeys.size).toBe(0);
  });
});
