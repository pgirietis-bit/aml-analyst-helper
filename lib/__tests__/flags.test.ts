import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags, flagLabel, isValidReason, renderReason } from "../flags";
import { flagsConfig } from "../flags-config";
import { MAX_INPUT_ROWS, parseTransactionsCsv } from "../parse-csv";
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
    counterpartyName: "Some Payer",
    counterpartyIban: null,
    counterpartyCountry: "LT",
    paymentType: "transfer",
    paymentDesc: "",
    paymentStatus: "accepted",
    isAtm: false,
    ...rest,
  };
}

const ids = (txs: Transaction[], id: string) => computeFlags(txs, flagsConfig).filter((f) => f.id === id);

function sample(name: string) {
  return parseTransactionsCsv(readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8"))
    .transactions;
}

describe("flagLabel", () => {
  it("F1 label follows the severity", () => {
    expect(flagLabel({ id: "F1", severity: "red" })).toBe("High-risk country");
    expect(flagLabel({ id: "F1", severity: "yellow" })).toBe("Medium-risk country");
  });
  it("other flags have one label regardless of severity", () => {
    expect(flagLabel({ id: "F2", severity: "red" })).toBe("Pass-through");
    expect(flagLabel({ id: "F2", severity: "yellow" })).toBe("Pass-through");
    expect(flagLabel({ id: "F3", severity: "red" })).toBe("Many small inbound");
    expect(flagLabel({ id: "F4", severity: "yellow" })).toBe("Rejected / pending");
    expect(flagLabel({ id: "F5", severity: "yellow" })).toBe("Keyword");
  });
  it("labels the real F1 flags from computeFlags consistently with their reason", () => {
    const flags = ids([tx({ counterpartyCountry: "RU" }), tx({ counterpartyCountry: "AE" })], "F1");
    expect(flags.map((f) => [flagLabel(f), f.reason.includes("a high-risk") ? "high" : "medium"])).toEqual([
      ["High-risk country", "high"],
      ["Medium-risk country", "medium"],
    ]);
  });
});

describe("F1 high-risk country", () => {
  it("red for an accepted transfer with a red country", () => {
    const [f] = ids([tx({ counterpartyCountry: "RU" })], "F1");
    expect(f.severity).toBe("red");
  });
  it("red for an accepted ATM withdrawal in a red country", () => {
    const [f] = ids(
      [tx({ direction: "OUT", isAtm: true, paymentType: "ATM_withdrawal", counterpartyCountry: "IR" })],
      "F1",
    );
    expect(f.severity).toBe("red");
    expect(f.reason).toContain("ATM withdrawal");
  });
  it("yellow for a yellow country", () => {
    const [f] = ids([tx({ counterpartyCountry: "AE" })], "F1");
    expect(f.severity).toBe("yellow");
  });
  it("reason shows the country name with its code and a formatted amount", () => {
    const [f] = ids([tx({ direction: "OUT", amount: 4300, counterpartyCountry: "AE" })], "F1");
    expect(f.reason).toBe("OUT transfer of 4,300.00 EUR with United Arab Emirates (AE), a medium-risk country.");
  });
  it("reason falls back to the bare code for an unknown country name", () => {
    // TV (Tuvalu) is a valid ISO code without a name in the config.
    const config = { ...flagsConfig, redCountries: [...flagsConfig.redCountries, "TV"] };
    const [f] = computeFlags([tx({ counterpartyCountry: "TV" })], config).filter((x) => x.id === "F1");
    expect(f.reason).toBe("IN transfer of 100.00 EUR with TV, a high-risk country.");
  });
  it("never flags an invalid country code, even if a list contains it", () => {
    const config = { ...flagsConfig, redCountries: [...flagsConfig.redCountries, "ZZ"] };
    expect(computeFlags([tx({ counterpartyCountry: "ZZ" })], config).filter((x) => x.id === "F1")).toEqual([]);
  });
  it("no flag for a normal country", () => {
    expect(ids([tx({ counterpartyCountry: "LT" })], "F1")).toHaveLength(0);
  });
  it("no flag when the transaction is not accepted", () => {
    expect(ids([tx({ counterpartyCountry: "RU", paymentStatus: "rejected" })], "F1")).toHaveLength(0);
  });
  it.each(["card_payment", "card", "", "SEPA instant", "Transfer"])("flags payment type %j too", (paymentType) => {
    const [f] = ids([tx({ counterpartyCountry: "RU", paymentType })], "F1");
    expect(f.severity).toBe("red");
  });
  it("calls a non-transfer a payment in the reason", () => {
    const [f] = ids([tx({ counterpartyCountry: "RU", paymentType: "card_payment" })], "F1");
    expect(f.reason).toBe("IN payment of 100.00 EUR with Russia (RU), a high-risk country.");
  });
});

describe("flags config", () => {
  const { redCountries, yellowCountries, manySmallInbound } = flagsConfig;

  it("uses two-letter uppercase country codes", () => {
    for (const code of [...redCountries, ...yellowCountries]) expect(code).toMatch(/^[A-Z]{2}$/);
  });
  it("has no country on both the red and the yellow list", () => {
    expect(redCountries.filter((c) => yellowCountries.includes(c))).toEqual([]);
  });
  it("has no duplicate countries within a list", () => {
    expect(new Set(redCountries).size).toBe(redCountries.length);
    expect(new Set(yellowCountries).size).toBe(yellowCountries.length);
  });
  it("needs at least as many payers for red as for yellow", () => {
    expect(manySmallInbound.redPayers).toBeGreaterThanOrEqual(manySmallInbound.yellowPayers);
  });
});

describe("F2 pass-through", () => {
  it("yellow when OUT is at least 90% of IN from the previous days", () => {
    const [f] = ids([tx({ amount: 1000, day: 1 }), tx({ direction: "OUT", amount: 900, day: 2 })], "F2");
    expect(f.severity).toBe("yellow");
    expect(f.rowNumbers).toHaveLength(2);
  });
  it("reason shows the OUT row and the IN rows it was compared against", () => {
    const [f] = ids(
      [
        tx({ rowNumber: 2, amount: 4500, day: 1 }),
        tx({ rowNumber: 3, direction: "OUT", amount: 4300, day: 2 }),
      ],
      "F2",
    );
    expect(f.reason).toBe(
      "Sent 4,300.00 EUR (row 3) within 3 days after receiving 4,500.00 EUR (row 2).",
    );
  });
  it("reason lists several IN rows and the risk country", () => {
    const [f] = ids(
      [
        tx({ rowNumber: 2, amount: 400, day: 1 }),
        tx({ rowNumber: 5, amount: 600.5, day: 2 }),
        tx({ rowNumber: 9, direction: "OUT", amount: 1000, day: 3, counterpartyCountry: "AE" }),
      ],
      "F2",
    );
    expect(f.reason).toBe(
      "Sent 1,000.00 EUR (row 9) to United Arab Emirates (AE), a medium-risk country, within 3 days after receiving 1,000.50 EUR (rows 2, 5).",
    );
  });
  it("reason says when more was sent than received, without a percentage", () => {
    const [f] = ids(
      [
        tx({ rowNumber: 2, amount: 530, day: 1 }),
        tx({ rowNumber: 3, direction: "OUT", amount: 1395, day: 3 }),
      ],
      "F2",
    );
    expect(f.reason).toBe(
      "Sent 1,395.00 EUR (row 3) within 3 days after receiving 530.00 EUR (row 2). More was sent than received in those 3 days.",
    );
    expect(f.reason).not.toContain("%");
  });
  it("compares amounts in whole cents, so float sums equal to the OUT do not say more was sent", () => {
    const ins = [tx({ rowNumber: 2, amount: 1.44, day: 1 }), tx({ rowNumber: 3, amount: 64.07, day: 1 })];
    expect(1.44 + 64.07).toBeLessThan(65.51);
    const params = { outAmount: 65.51, currency: "EUR", outRow: 4, inAmount: ins[0].amount + ins[1].amount, windowDays: 3, inRows: [2, 3], country: null, risk: null };
    expect(renderReason({ reasonTemplate: "pass-through", reasonParams: params })).not.toContain("More was sent");
    expect(renderReason({ reasonTemplate: "pass-through", reasonParams: { ...params, outAmount: 65.52 } })).toContain("More was sent");
  });
  // As floats, 1.44 + 64.07 + 500.69 + 0.1 = 566.3000000000001. In cents it is 56630; 90% is exactly 509.67.
  const centIns = () => [1.44, 64.07, 500.69, 0.1].map((amount) => tx({ amount, day: 1 }));
  it("flags an OUT exactly at the ratio in cents and stores inAmount rounded to cents", () => {
    const [f] = ids([...centIns(), tx({ direction: "OUT", amount: 509.67, day: 2 })], "F2");
    if (f?.reasonTemplate !== "pass-through") throw new Error("expected a pass-through flag");
    const { inAmount } = f.reasonParams;
    expect(inAmount).toBe(566.3);
    expect(String(inAmount)).toMatch(/^\d+(\.\d{1,2})?$/);
  });
  it("no flag for an OUT one cent below the ratio", () => {
    expect(ids([...centIns(), tx({ direction: "OUT", amount: 509.66, day: 2 })], "F2")).toHaveLength(0);
  });
  // KWD has 3 decimals: 4 x 150.004 = 600.016 really came in, and 90% of that is 540.0144.
  describe("3-decimal currencies (KWD)", () => {
    const kwdIns = () => Array.from({ length: 4 }, () => tx({ amount: 150.004, currency: "KWD", day: 1 }));
    it("no flag for an OUT of 540.000, which is below 90% of the 600.016 received", () => {
      expect(ids([...kwdIns(), tx({ direction: "OUT", amount: 540, currency: "KWD", day: 2 })], "F2")).toHaveLength(0);
    });
    it("flags an OUT of 540.015 and keeps the third decimal in inAmount", () => {
      const [f] = ids([...kwdIns(), tx({ direction: "OUT", amount: 540.015, currency: "KWD", day: 2 })], "F2");
      if (f?.reasonTemplate !== "pass-through") throw new Error("expected a pass-through flag");
      expect(f.reasonParams.inAmount).toBe(600.016);
    });
  });
  it("applies the minimum OUT amount in whole cents: 499.99 does not flag, 500.00 does", () => {
    const run = (amount: number) => ids([tx({ amount: 500, day: 1 }), tx({ direction: "OUT", amount, day: 2 })], "F2");
    expect(run(499.99)).toHaveLength(0);
    expect(run(500)).toHaveLength(1);
  });
  it("reason shortens a long list of IN rows", () => {
    const ins = Array.from({ length: 13 }, (_, i) => tx({ rowNumber: 100 + i, amount: 100, day: 1 }));
    const [f] = ids([...ins, tx({ rowNumber: 200, direction: "OUT", amount: 1300, day: 2 })], "F2");
    expect(f.reason).toContain("(rows 100, 101, 102, 103, 104, 105, 106, 107, 108, 109 and 3 more)");
    expect(f.rowNumbers).toHaveLength(14);
  });
  it("red when the OUT goes to a red or yellow country", () => {
    const [f] = ids(
      [tx({ amount: 1000, day: 1 }), tx({ direction: "OUT", amount: 950, day: 2, counterpartyCountry: "AE" })],
      "F2",
    );
    expect(f.severity).toBe("red");
  });
  it("no flag when OUT is below 90% of IN", () => {
    expect(ids([tx({ amount: 1000, day: 1 }), tx({ direction: "OUT", amount: 800, day: 2 })], "F2")).toHaveLength(0);
  });
  it("ignores an OUT with no INs before it", () => {
    expect(ids([tx({ direction: "OUT", amount: 900, day: 5 })], "F2")).toHaveLength(0);
  });
  it("ignores an OUT when the inflow in the window is below the minimum amount (e.g. rent)", () => {
    expect(ids([tx({ amount: 50, day: 1 }), tx({ direction: "OUT", amount: 800, day: 2 })], "F2")).toHaveLength(0);
  });
  it("flags when the inflow in the window is exactly the minimum amount", () => {
    expect(ids([tx({ amount: 500, day: 1 }), tx({ direction: "OUT", amount: 500, day: 2 })], "F2")).toHaveLength(1);
  });
  it("ignores an IN that comes after the OUT", () => {
    expect(
      ids([tx({ direction: "OUT", amount: 900, day: 2 }), tx({ amount: 1000, day: 3 })], "F2"),
    ).toHaveLength(0);
  });
  it("ignores INs older than the window", () => {
    expect(ids([tx({ amount: 1000, day: 1 }), tx({ direction: "OUT", amount: 900, day: 5 })], "F2")).toHaveLength(0);
  });
  it("includes an IN exactly 3 days before the OUT, but not one hour earlier", () => {
    const out = new Date(Date.UTC(2026, 0, 4));
    const inAt = (ms: number) => tx({ amount: 1000, date: new Date(out.getTime() - ms) });
    const outTx = () => tx({ direction: "OUT", amount: 900, date: out });
    const HOUR = 60 * 60 * 1000;
    expect(ids([inAt(72 * HOUR), outTx()], "F2")).toHaveLength(1);
    expect(ids([inAt(73 * HOUR), outTx()], "F2")).toHaveLength(0);
  });
  it("ignores an OUT below the minimum amount", () => {
    expect(ids([tx({ amount: 400, day: 1 }), tx({ direction: "OUT", amount: 400, day: 2 })], "F2")).toHaveLength(0);
  });
  it("does not mix currencies", () => {
    expect(
      ids([tx({ amount: 1000, day: 1, currency: "USD" }), tx({ direction: "OUT", amount: 900, day: 2 })], "F2"),
    ).toHaveLength(0);
  });
  it("ignores INs that are not accepted", () => {
    expect(
      ids(
        [tx({ amount: 1000, day: 1, paymentStatus: "rejected" }), tx({ direction: "OUT", amount: 900, day: 2 })],
        "F2",
      ),
    ).toHaveLength(0);
  });
});

describe("F3 many small inbound", () => {
  const payers = (n: number, amount = 100, spreadDays = 1) =>
    Array.from({ length: n }, (_, i) =>
      tx({ counterpartyName: `Payer ${i}`, amount, day: 1 + (i % spreadDays) }),
    );

  it("yellow at 10 distinct payers", () => {
    const [f] = ids(payers(10), "F3");
    expect(f.severity).toBe("yellow");
    expect(f.counterpartyKey).toBeNull();
  });
  it("red at 20 distinct payers", () => {
    expect(ids(payers(20), "F3")[0].severity).toBe("red");
  });
  it("one flag only, with the highest count", () => {
    const flags = ids(payers(25), "F3");
    expect(flags).toHaveLength(1);
    expect(flags[0].reason).toBe("25 different payers sent amounts under 500.00 EUR within 30 days.");
  });
  it("no flag at 9 payers", () => {
    expect(ids(payers(9), "F3")).toHaveLength(0);
  });
  it("counts a repeated payer once", () => {
    const txs = [...payers(9), tx({ counterpartyName: "Payer 0", day: 2 })];
    expect(ids(txs, "F3")).toHaveLength(0);
  });
  it("ignores amounts at or above the maximum", () => {
    expect(ids(payers(12, 500), "F3")).toHaveLength(0);
  });
  it("ignores payers spread over more than the window", () => {
    // 10 payers, 40 days apart from each other
    const txs = Array.from({ length: 10 }, (_, i) => tx({ counterpartyName: `P${i}`, day: 1 + i * 40 }));
    expect(ids(txs, "F3")).toHaveLength(0);
  });
  it("counts payers up to just before 30 days after the first, not at exactly 30 days", () => {
    // 9 payers on 1 Jan; the 10th pays 29 days later (in the window) or 30 days later (outside it)
    const nine = payers(9);
    expect(ids([...nine, tx({ counterpartyName: "Late", day: 30 })], "F3")).toHaveLength(1);
    expect(ids([...nine, tx({ counterpartyName: "Late", day: 31 })], "F3")).toHaveLength(0);
  });
  it("does not count rows without a counterparty name and IBAN as payers", () => {
    const unknown = Array.from({ length: 12 }, () => tx({ counterpartyName: "" }));
    expect(ids(unknown, "F3")).toHaveLength(0);
    expect(ids([...payers(9), ...unknown], "F3")).toHaveLength(0);
  });
  it("still flags when enough known payers exist next to unknown rows", () => {
    const unknown = Array.from({ length: 5 }, () => tx({ counterpartyName: "" }));
    const [f] = ids([...payers(10), ...unknown], "F3");
    expect(f.reason).toMatch(/^10 different payers/);
  });
  it("ignores OUT and non-accepted transactions", () => {
    const txs = payers(12).map((t, i) => (i < 3 ? { ...t, paymentStatus: "rejected" as const } : t));
    expect(ids(txs, "F3")).toHaveLength(0);
  });
});

describe("F4 rejected / in progress", () => {
  it("yellow flag per rejected or in-progress transaction", () => {
    const flags = ids(
      [tx({ paymentStatus: "rejected" }), tx({ paymentStatus: "in_progress" }), tx({})],
      "F4",
    );
    expect(flags).toHaveLength(2);
    expect(flags.every((f) => f.severity === "yellow")).toBe(true);
  });
  it("no flag for accepted transactions", () => {
    expect(ids([tx({})], "F4")).toHaveLength(0);
  });
});

describe("F5 keywords", () => {
  const f5 = (desc: string) => ids([tx({ paymentDesc: desc })], "F5");

  it("matches a whole word, case-insensitively", () => {
    const [f] = f5("Tren 100mg");
    expect(f.severity).toBe("yellow");
    expect(f.reason).toContain('"tren"');
  });
  it('"tren" does not match "trend"', () => expect(f5("trend report")).toHaveLength(0));
  it('"cash" does not match "cashback"', () => expect(f5("cashback")).toHaveLength(0));
  it('"cash" matches "Cash"', () => expect(f5("Cash")).toHaveLength(1));
  it("matches whole phrases", () => {
    expect(f5("Growth hormone 36iu")[0].reason).toContain('"growth hormone"');
    expect(f5("growth only")).toHaveLength(0);
  });
  it("matches next to digits and punctuation", () => {
    expect(f5("Loan return to someone")).toHaveLength(1);
    expect(f5("HGH-pen")).toHaveLength(1);
    expect(f5("tren100mg")).toHaveLength(1);
  });
  it("one flag per transaction naming all matched keywords", () => {
    const flags = f5("anavar and tren");
    expect(flags).toHaveLength(1);
    expect(flags[0].reason).toContain('"anavar"');
    expect(flags[0].reason).toContain('"tren"');
  });
  it("no flag without keywords", () => expect(f5("Invoice 2231")).toHaveLength(0));
  it("exposes the matched keywords", () => expect(f5("anavar and tren")[0].keywords).toEqual(["anavar", "tren"]));
});

describe("demo-case-1 (pass-through via UAE)", () => {
  const flags = computeFlags(sample("demo-case-1-pass-through-uae.csv"), flagsConfig);

  it("F1 red for the RU ATM withdrawals", () => {
    const red = flags.filter((f) => f.id === "F1" && f.severity === "red");
    expect(red.map((f) => f.rowNumbers)).toEqual([[6], [7]]);
  });
  it("F2 red for both OUTs to AE", () => {
    const f2 = flags.filter((f) => f.id === "F2");
    expect(f2.map((f) => [f.severity, f.rowNumbers[0]])).toEqual([
      ["red", 3],
      ["red", 9],
    ]);
  });
  it("F4 for the rejected and the in-progress transaction", () => {
    expect(flags.filter((f) => f.id === "F4").map((f) => f.rowNumbers)).toEqual([[10], [11]]);
  });
});

describe("demo-case-2 (online pharma funnel)", () => {
  const flags = computeFlags(sample("demo-case-2-online-pharma-funnel.csv"), flagsConfig);

  it("F2 for OUTs shortly after incoming payments", () => {
    expect(flags.filter((f) => f.id === "F2").length).toBeGreaterThan(0);
  });
  it("F3 red for many small payers", () => {
    const f3 = flags.filter((f) => f.id === "F3");
    expect(f3).toHaveLength(1);
    expect(f3[0].severity).toBe("red");
  });
  it("F5 for drug keywords", () => {
    expect(flags.filter((f) => f.id === "F5").length).toBeGreaterThan(0);
  });
});

describe("flag reasons", () => {
  it("never contain a currency cell that is not a currency code", () => {
    const flags = computeFlags([
      tx({ currency: "PETRAITIS", paymentStatus: "rejected" }),
      tx({ currency: "LT12 3456", counterpartyCountry: "RU" }),
    ]);
    expect(flags.length).toBeGreaterThan(0);
    for (const f of flags) expect(f.reason).not.toMatch(/PETRAITIS|LT12/);
  });
});

describe("reason templates", () => {
  it("every flag has a valid template whose rendered text is its reason", () => {
    const flags = [
      ...computeFlags(sample("demo-case-1-pass-through-uae.csv")),
      ...computeFlags(sample("demo-case-2-online-pharma-funnel.csv")),
      ...computeFlags([
        tx({ counterpartyCountry: "RU", isAtm: true, direction: "OUT" }),
        tx({ paymentStatus: "in_progress", currency: "" }),
        tx({ paymentDesc: "crypto loan" }),
      ]),
    ];
    expect(new Set(flags.map((f) => f.reasonTemplate))).toEqual(
      new Set(["country-risk", "pass-through", "many-small-inbound", "not-accepted", "keyword"]),
    );
    for (const f of flags) {
      expect(isValidReason(f), f.reason).toBe(true);
      expect(renderReason(f)).toBe(f.reason);
    }
  });

  it("rejects unknown templates, missing or extra parameters and values that are not allowed", () => {
    const ok = { reasonTemplate: "not-accepted", reasonParams: { direction: "IN", amount: 1, currency: "EUR", status: "rejected" } };
    expect(isValidReason(ok)).toBe(true);
    const bad = [
      { ...ok, reasonTemplate: "other" },
      { ...ok, reasonParams: { ...ok.reasonParams, note: "x" } },
      { ...ok, reasonParams: { direction: "IN", amount: 1, currency: "EUR" } },
      { ...ok, reasonParams: { ...ok.reasonParams, currency: "Ivan" } },
      { ...ok, reasonParams: { ...ok.reasonParams, amount: Number.NaN } },
      { ...ok, reasonParams: { ...ok.reasonParams, direction: "SIDEWAYS" } },
      { reasonTemplate: "keyword", reasonParams: { keywords: ["Ivan Petrov"] } },
      { reasonTemplate: "keyword", reasonParams: { keywords: [] } },
      { reasonTemplate: "country-risk", reasonParams: { kind: "IN transfer", amount: 1, currency: "EUR", country: "Vilnius", risk: "red" } },
      { reasonTemplate: "pass-through", reasonParams: { outAmount: 1, currency: "EUR", outRow: 0, inAmount: 1, windowDays: 3, inRows: [2], country: null, risk: null } },
      { reasonTemplate: "pass-through", reasonParams: { outAmount: 1, currency: "EUR", outRow: 3, inAmount: 1, windowDays: 3, inRows: [2], country: "AE", risk: null } },
    ];
    for (const [i, r] of bad.entries()) expect(isValidReason(r), `case ${i}`).toBe(false);
  });

  it("caps row numbers and counts at the input limits", () => {
    const pass = (outRow: number, inRows: number[]) => ({
      reasonTemplate: "pass-through",
      reasonParams: { outAmount: 1, currency: "EUR", outRow, inAmount: 1, windowDays: 3, inRows, country: null, risk: null },
    });
    const many = (payers: number) => ({ reasonTemplate: "many-small-inbound", reasonParams: { payers, maxAmount: 50, currency: "EUR", windowDays: 3 } });
    // The last possible row: MAX_INPUT_ROWS data lines after the header.
    expect(isValidReason(pass(MAX_INPUT_ROWS + 1, [2]))).toBe(true);
    expect(isValidReason(many(MAX_INPUT_ROWS))).toBe(true);
    expect(isValidReason(pass(MAX_INPUT_ROWS + 2, [2]))).toBe(false);
    expect(isValidReason(pass(38001011234, [2]))).toBe(false);
    expect(isValidReason(pass(3, [39001011235]))).toBe(false);
    expect(isValidReason(pass(3, Array.from({ length: MAX_INPUT_ROWS + 1 }, () => 2)))).toBe(false);
    expect(isValidReason(many(MAX_INPUT_ROWS + 1))).toBe(false);
  });
});
