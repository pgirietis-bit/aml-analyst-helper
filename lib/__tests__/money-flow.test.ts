import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { axisTicks, buildMoneyFlow, markForRow, shortDate } from "../money-flow";
import { parseTransactionsCsv } from "../parse-csv";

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
