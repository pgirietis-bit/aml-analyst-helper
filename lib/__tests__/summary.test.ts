import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary, buildFlagRows, buildFlagSections, overallRisk, topCounterparties } from "../summary";
import type { Transaction } from "../types";

let nextRow = 2;

function tx(p: Partial<Transaction> & { day?: number }): Transaction {
  const { day, ...rest } = p;
  return {
    rowNumber: nextRow++,
    date: new Date(Date.UTC(2026, 0, day ?? 1)),
    direction: "IN",
    amount: 100,
    currency: "EUR",
    counterpartyName: "Acme",
    counterpartyIban: null,
    counterpartyCountry: "LT",
    paymentType: "transfer",
    paymentDesc: "",
    paymentStatus: "accepted",
    isAtm: false,
    ...rest,
  };
}

describe("grouping", () => {
  it("groups by IBAN regardless of case, spaces and name", () => {
    const s = buildCounterpartySummary([
      tx({ counterpartyName: "Acme Ltd", counterpartyIban: "LT12 1000 0111" }),
      tx({ counterpartyName: "ACME LIMITED", counterpartyIban: "lt121000 0111" }),
    ]);
    expect(s.counterparties).toHaveLength(1);
    expect(s.counterparties[0].key).toBe("LT121000 0111".replace(" ", ""));
    expect(s.counterparties[0].inCount).toBe(2);
  });

  it("groups by trimmed, case-insensitive name when there is no IBAN", () => {
    const s = buildCounterpartySummary([
      tx({ counterpartyName: "Ivan Petrov" }),
      tx({ counterpartyName: "  ivan PETROV " }),
      tx({ counterpartyName: "Someone Else" }),
    ]);
    expect(s.counterparties).toHaveLength(2);
    expect(s.counterparties[0].key).toBe("ivan petrov");
  });

  it("keeps the first non-empty name as written for display", () => {
    const s = buildCounterpartySummary([
      tx({ counterpartyName: "" }),
      tx({ counterpartyName: "UAB Baltijos Prekyba", counterpartyIban: "LT1" }),
      tx({ counterpartyName: "uab baltijos prekyba", counterpartyIban: "LT1" }),
    ]);
    const cp = s.counterparties.find((c) => c.key === "LT1");
    expect(cp?.name).toBe("UAB Baltijos Prekyba");
  });

  it("keeps rows without name and IBAN as separate counterparties", () => {
    const s = buildCounterpartySummary([
      tx({ rowNumber: 2, counterpartyName: "" }),
      tx({ rowNumber: 3, counterpartyName: "  " }),
      tx({ rowNumber: 4, counterpartyName: "Named" }),
    ]);
    expect(s.counterparties.map((c) => c.key).sort()).toEqual(["(unknown, row 2)", "(unknown, row 3)", "named"]);
  });

  it("collects country and distinct payment types", () => {
    const s = buildCounterpartySummary([
      tx({ paymentType: "transfer", counterpartyCountry: "" }),
      tx({ paymentType: "transfer", counterpartyCountry: "DE" }),
      tx({ paymentType: "card_payment" }),
    ]);
    expect(s.counterparties[0].country).toBe("DE");
    expect(s.counterparties[0].paymentTypes).toEqual(["transfer", "card_payment"]);
  });
});

describe("totals", () => {
  it("counts and sums accepted transactions only, per currency", () => {
    const s = buildCounterpartySummary([
      tx({ amount: 10.1, day: 3 }),
      tx({ amount: 20.2, day: 1 }),
      tx({ amount: 5, currency: "USD" }),
      tx({ direction: "OUT", amount: 7.5 }),
      tx({ amount: 999, paymentStatus: "rejected" }),
      tx({ direction: "OUT", amount: 888, paymentStatus: "in_progress" }),
    ]);
    const cp = s.counterparties[0];
    expect(cp.inCount).toBe(3);
    expect(cp.inTotals).toEqual({ EUR: 30.3, USD: 5 });
    expect(cp.outCount).toBe(1);
    expect(cp.outTotals).toEqual({ EUR: 7.5 });
    expect(s.totals).toEqual({
      inCount: 3,
      inTotals: { EUR: 30.3, USD: 5 },
      outCount: 1,
      outTotals: { EUR: 7.5 },
    });
  });

  it("sets first and last date from accepted transactions", () => {
    const s = buildCounterpartySummary([
      tx({ day: 5 }),
      tx({ day: 2 }),
      tx({ day: 9 }),
      tx({ day: 20, paymentStatus: "rejected" }),
    ]);
    expect(s.counterparties[0].firstDate?.toISOString()).toBe("2026-01-02T00:00:00.000Z");
    expect(s.counterparties[0].lastDate?.toISOString()).toBe("2026-01-09T00:00:00.000Z");
  });

  it("lists a rejected-only counterparty with zero totals and null dates", () => {
    const s = buildCounterpartySummary([tx({ counterpartyName: "Rejected Co", paymentStatus: "rejected" })]);
    const cp = s.counterparties[0];
    expect(cp.inCount + cp.outCount).toBe(0);
    expect(cp.firstDate).toBeNull();
    expect(cp.lastDate).toBeNull();
    expect(cp.flags.map((f) => f.id)).toEqual(["F4"]);
  });
});

describe("excluded and flags", () => {
  it("returns rejected and in-progress transactions separately", () => {
    const rejected = tx({ paymentStatus: "rejected" });
    const pending = tx({ paymentStatus: "in_progress" });
    const s = buildCounterpartySummary([tx({}), rejected, pending]);
    expect(s.excluded).toEqual([rejected, pending]);
  });

  it("attaches flags to their counterparty and keeps F3 at account level", () => {
    const txs = [
      tx({ counterpartyName: "Ivan", counterpartyCountry: "RU" }),
      ...Array.from({ length: 10 }, (_, i) => tx({ counterpartyName: `Payer ${i}` })),
    ];
    const s = buildCounterpartySummary(txs);
    const ivan = s.counterparties.find((c) => c.key === "ivan");
    expect(ivan?.flags.map((f) => f.id)).toContain("F1");
    expect(s.accountFlags.map((f) => f.id)).toEqual(["F3"]);
    expect(s.counterparties.flatMap((c) => c.flags).some((f) => f.id === "F3")).toBe(false);
  });
});

describe("demo files", () => {
  const load = (name: string) =>
    parseTransactionsCsv(readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8")).transactions;

  it("demo-case-1: Ivan Petrov (AE) has two OUTs and a red F2", () => {
    const s = buildCounterpartySummary(load("demo-case-1-pass-through-uae.csv"));
    const ivan = s.counterparties.find((c) => c.name === "Ivan Petrov");
    expect(ivan?.outCount).toBe(2);
    expect(ivan?.outTotals).toEqual({ EUR: 9150 });
    expect(ivan?.flags.some((f) => f.id === "F2" && f.severity === "red")).toBe(true);
    expect(s.excluded).toHaveLength(2);
  });

  it("demo-case-2: account-level F3 is red", () => {
    const s = buildCounterpartySummary(load("demo-case-2-online-pharma-funnel.csv"));
    expect(s.accountFlags.map((f) => [f.id, f.severity])).toEqual([["F3", "red"]]);
    expect(s.totals.inCount + s.totals.outCount).toBe(53);
  });
});

describe("topCounterparties", () => {
  const load = (name: string) =>
    parseTransactionsCsv(readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8")).transactions;

  it("returns the largest payers and payees, at most the limit, largest first", () => {
    const s = buildCounterpartySummary(load("demo-case-2-online-pharma-funnel.csv"));
    const inTop = topCounterparties(s.counterparties, "IN", 3);
    const outTop = topCounterparties(s.counterparties, "OUT", 3);
    expect(inTop).toHaveLength(3);
    expect(outTop[0].name).toBe("Vitalis Supply s.r.o.");
    const inSum = (c: (typeof inTop)[number]) => Object.values(c.inTotals).reduce((a, b) => a + b, 0);
    expect(inSum(inTop[0])).toBeGreaterThanOrEqual(inSum(inTop[1]));
    expect(inSum(inTop[1])).toBeGreaterThanOrEqual(inSum(inTop[2]));
    expect(inTop.every((c) => c.inCount > 0)).toBe(true);
  });

  it("leaves out counterparties with no accepted payments in that direction", () => {
    const s = buildCounterpartySummary([tx({ rowNumber: 2 }), tx({ rowNumber: 3, paymentStatus: "rejected", direction: "OUT", counterpartyName: "Other" })]);
    expect(topCounterparties(s.counterparties, "OUT", 3)).toEqual([]);
    expect(topCounterparties(s.counterparties, "IN", 3)).toHaveLength(1);
  });
});

describe("overallRisk", () => {
  const risk = (txs: Transaction[]) => overallRisk(buildCounterpartySummary(txs));

  it("Low when there are no flags", () => {
    expect(risk([tx({})])).toBe("Low");
  });
  it("Medium when there are only yellow flags", () => {
    expect(risk([tx({ paymentDesc: "Loan" })])).toBe("Medium");
  });
  it("High when a transaction has a red flag", () => {
    expect(risk([tx({ counterpartyCountry: "RU" })])).toBe("High");
  });
  it("High when only an account-level flag is red", () => {
    const txs = Array.from({ length: 20 }, (_, i) => tx({ counterpartyName: `Payer ${i}` }));
    const summary = buildCounterpartySummary(txs);
    expect(summary.counterparties.flatMap((c) => c.flags)).toHaveLength(0);
    expect(summary.accountFlags.map((f) => f.severity)).toEqual(["red"]);
    expect(overallRisk(summary)).toBe("High");
  });
});

describe("flag rows and sections", () => {
  const build = (txs: Transaction[]) => {
    const summary = buildCounterpartySummary(txs);
    const rows = buildFlagRows(txs, summary);
    return { rows, sections: buildFlagSections(rows) };
  };

  it("puts red transactions first, then by row number", () => {
    const { rows } = build([
      tx({ rowNumber: 2, paymentDesc: "Loan" }),
      tx({ rowNumber: 3, paymentDesc: "Loan", counterpartyName: "B" }),
      tx({ rowNumber: 4, counterpartyCountry: "RU", counterpartyName: "C" }),
    ]);
    expect(rows.map((r) => r.rowNumber)).toEqual([4, 2, 3]);
  });

  it("makes one section per type, red types first, with transaction counts", () => {
    const { sections } = build([
      tx({ rowNumber: 2, paymentDesc: "Loan" }),
      tx({ rowNumber: 3, paymentDesc: "Cash", counterpartyName: "B" }),
      tx({ rowNumber: 4, counterpartyCountry: "RU", counterpartyName: "C" }),
      tx({ rowNumber: 5, counterpartyCountry: "AE", counterpartyName: "D" }),
      tx({ rowNumber: 6, paymentStatus: "rejected", counterpartyName: "E" }),
    ]);
    expect(sections.map((s) => [s.label, s.severity, s.rows.length])).toEqual([
      ["High-risk country", "red", 1],
      ["Medium-risk country", "yellow", 1],
      ["Rejected / pending", "yellow", 1],
      ["Keyword", "yellow", 2],
    ]);
  });

  it("breaks keywords down by how often each matched", () => {
    const { sections } = build([
      tx({ rowNumber: 2, paymentDesc: "Anavar", counterpartyName: "A" }),
      tx({ rowNumber: 3, paymentDesc: "anavar again", counterpartyName: "B" }),
      tx({ rowNumber: 4, paymentDesc: "HGH and anavar", counterpartyName: "C" }),
    ]);
    const keyword = sections.find((s) => s.label === "Keyword");
    expect(keyword?.breakdown).toEqual([
      { label: "anavar", count: 3 },
      { label: "hgh", count: 1 },
    ]);
  });

  it("breaks other types down by country, counterparty and status", () => {
    const { sections } = build([
      tx({ rowNumber: 2, counterpartyCountry: "AE", counterpartyName: "A" }),
      tx({ rowNumber: 3, counterpartyCountry: "AE", counterpartyName: "B" }),
      tx({ rowNumber: 4, paymentStatus: "rejected", counterpartyName: "C" }),
      tx({ rowNumber: 5, paymentStatus: "in_progress", counterpartyName: "D" }),
    ]);
    const by = (label: string) => sections.find((s) => s.label === label)?.breakdown;
    expect(by("Medium-risk country")).toEqual([{ label: "United Arab Emirates (AE)", count: 2 }]);
    expect(by("Rejected / pending")).toEqual([
      { label: "in progress", count: 1 },
      { label: "rejected", count: 1 },
    ]);
  });

  it("lists a transaction in every section it has a flag for, keeping all its flags", () => {
    const { sections } = build([
      tx({ rowNumber: 2, amount: 1000, day: 1 }),
      tx({ rowNumber: 3, direction: "OUT", amount: 950, day: 2, counterpartyCountry: "AE", paymentDesc: "Loan" }),
    ]);
    const labels = sections.map((s) => s.label).sort();
    expect(labels).toEqual(["Keyword", "Medium-risk country", "Pass-through"]);
    for (const s of sections) {
      expect(s.rows).toHaveLength(1);
      expect(s.rows[0].flags.map((f) => f.id).sort()).toEqual(["F1", "F2", "F5"]);
    }
  });

  it("does not put account-level flags into sections", () => {
    const txs = Array.from({ length: 10 }, (_, i) => tx({ counterpartyName: `Payer ${i}` }));
    const { rows, sections } = build(txs);
    expect(rows).toHaveLength(0);
    expect(sections).toHaveLength(0);
  });
});
