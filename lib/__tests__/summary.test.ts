import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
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
