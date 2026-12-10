import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeInsights, firstDifferencePath, insightsCounterpartyKey } from "../case-insights";
import { computeFlags } from "../flags";
import { maskCase, TOKEN_KINDS, type MaskedFlag, type MaskedTransaction } from "../mask";
import { validateNarrativePayload } from "../narrative/validate-payload";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";

const DEMO_1 = join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv");
const DEMO_2 = join(__dirname, "..", "..", "sample-data", "demo-case-2-online-pharma-funnel.csv");
const MESSY = join(__dirname, "fixtures", "messy-case.csv");
const HEADER = "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status";

function maskCsv(csv: string) {
  const transactions = parseTransactionsCsv(csv).transactions;
  return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions)).masked;
}
const maskFile = (path: string) => maskCsv(readFileSync(path, "utf8"));

/** A masked row; row numbers follow the call order unless given. */
let nextRow = 2;
function tx(over: Partial<MaskedTransaction> = {}): MaskedTransaction {
  return {
    rowNumber: nextRow++,
    date: "2026-03-01",
    direction: "IN",
    amount: 100,
    currency: "EUR",
    counterpartyName: "PERSON_1",
    counterpartyIban: "IBAN_1",
    counterpartyCountry: "LT",
    paymentType: "transfer",
    paymentDesc: "",
    paymentStatus: "accepted",
    isAtm: false,
    ...over,
  };
}

function flag(id: MaskedFlag["id"], severity: MaskedFlag["severity"], rowNumbers: number[]): MaskedFlag {
  return { id, severity, rowNumbers, reason: "", counterpartyKey: null, reasonTemplate: "keyword", reasonParams: { keywords: ["cash"] } };
}

const insightsOf = (rows: MaskedTransaction[], flags: MaskedFlag[] = []) => computeInsights(rows, flags);

describe("countries", () => {
  it("ranks the top 5 by total per currency and direction, never adding currencies", () => {
    const rows = [
      ...["LT", "LV", "EE", "PL", "DE", "FR"].map((c, i) => tx({ counterpartyCountry: c, amount: 100 * (i + 1) })),
      tx({ counterpartyCountry: "LT", currency: "USD", amount: 5 }),
      tx({ counterpartyCountry: "AE", direction: "OUT", amount: 50 }),
    ];
    const { countries } = insightsOf(rows);
    expect(countries.in.countryCount).toBe(6);
    expect(countries.in.byCurrency.map((c) => c.currency)).toEqual(["EUR", "USD"]);
    expect(countries.in.byCurrency[0].countries.map((c) => c.country)).toEqual(["FR", "DE", "PL", "EE", "LV"]);
    expect(countries.in.byCurrency[0].moreCountries).toBe(1);
    expect(countries.in.byCurrency[1]).toEqual({
      currency: "USD",
      countries: [{ country: "LT", total: 5, rowCount: 1, rowNumbers: [rows[6].rowNumber] }],
      moreCountries: 0,
    });
    expect(countries.out.byCurrency[0].countries.map((c) => c.country)).toEqual(["AE"]);
  });

  it("breaks ties by country code and adds amounts in thousandths", () => {
    const rows = [
      tx({ counterpartyCountry: "LV", amount: 0.3 }),
      tx({ counterpartyCountry: "EE", amount: 0.1 }),
      tx({ counterpartyCountry: "EE", amount: 0.2 }),
    ];
    const [eur] = insightsOf(rows).countries.in.byCurrency;
    expect(eur.countries.map((c) => [c.country, c.total])).toEqual([["EE", 0.3], ["LV", 0.3]]);
  });

  it("counts empty and [REDACTED] countries apart", () => {
    const { countries } = insightsOf([tx({ counterpartyCountry: "" }), tx({ counterpartyCountry: "[REDACTED]" }), tx()]);
    expect(countries.in).toMatchObject({ countryCount: 1, unknownCount: 1, invalidCount: 1 });
  });

  it("lists the 10 lowest rows and counts all of them, whatever the input order", () => {
    const rows = Array.from({ length: 12 }, (_, i) => tx({ rowNumber: i + 2 })).reverse();
    const insights = insightsOf(rows);
    const lowest = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    expect(insights.countries.in.byCurrency[0].countries[0]).toMatchObject({ rowCount: 12, rowNumbers: lowest });
    expect(insights.frequency[0]).toMatchObject({ rowCount: 12, rowNumbers: lowest });
  });
});

describe("payment frequency", () => {
  const dates = (...list: string[]) => insightsOf(list.map((date) => tx({ date }))).frequency;

  it("takes the lower middle gap of an even number of gaps", () => {
    // Gaps 1, 2, 5, 9.
    expect(dates("2026-03-18", "2026-03-01", "2026-03-02", "2026-03-04", "2026-03-09")[0]).toMatchObject({
      shortestDays: 1,
      medianDays: 2,
      longestDays: 9,
      rowCount: 5,
    });
  });

  it("is 0 for payments on one day", () => {
    expect(dates("2026-03-01", "2026-03-01", "2026-03-01")[0]).toMatchObject({ shortestDays: 0, medianDays: 0, longestDays: 0 });
  });

  it("counts calendar days, not 24-hour periods", () => {
    expect(dates("2026-03-01T23:59", "2026-03-02T00:01")[0]).toMatchObject({ shortestDays: 1, longestDays: 1 });
  });

  it("skips a row whose date does not start with a real YYYY-MM-DD, without NaN", () => {
    const rows = ["2026-03-01", "", "03.03.2026", "2026-02-30", "2026-03-05"].map((date) => tx({ date }));
    const { frequency } = insightsOf(rows);
    expect(frequency).toEqual([
      {
        counterpartyKey: "IBAN_1",
        direction: "IN",
        shortestDays: 4,
        medianDays: 4,
        longestDays: 4,
        rowCount: 2,
        rowNumbers: [rows[0].rowNumber, rows[4].rowNumber],
      },
    ]);
    expect(JSON.stringify(frequency)).not.toContain("null");
    expect(dates("2026-03-01", "not a date")).toEqual([]);
  });

  it("is empty with one payment per counterparty and direction", () => {
    expect(insightsOf([tx(), tx({ direction: "OUT" }), tx({ counterpartyIban: "IBAN_2" })]).frequency).toEqual([]);
  });

  it("is ordered by key, then IN before OUT", () => {
    const rows = ["IBAN_2", "IBAN_1"].flatMap((counterpartyIban) =>
      (["OUT", "IN"] as const).flatMap((direction) => [tx({ counterpartyIban, direction }), tx({ counterpartyIban, direction })]),
    );
    expect(insightsOf(rows).frequency.map((f) => `${f.counterpartyKey} ${f.direction}`)).toEqual([
      "IBAN_1 IN", "IBAN_1 OUT", "IBAN_2 IN", "IBAN_2 OUT",
    ]);
  });
});

describe("counterparties", () => {
  it("uses the IBAN token, else the name token, and leaves unknown rows out", () => {
    expect(insightsCounterpartyKey(tx())).toBe("IBAN_1");
    expect(insightsCounterpartyKey(tx({ counterpartyIban: null }))).toBe("PERSON_1");
    const unknown = [
      { counterpartyIban: null, counterpartyName: "" },
      { counterpartyIban: null, counterpartyName: "-" },
      { counterpartyIban: "[REDACTED]", counterpartyName: "[REDACTED]" },
    ].map((over) => tx(over));
    const insights = insightsOf([...unknown, ...unknown.map((t) => ({ ...t, rowNumber: nextRow++ }))]);
    expect(insights.frequency).toEqual([]);
    expect(insights.topCounterparties).toEqual({ in: [], out: [] });
    // They still count for countries.
    expect(insights.countries.in.byCurrency[0].countries[0].rowCount).toBe(6);
  });

  it("knows every token kind of the masker", () => {
    for (const kind of TOKEN_KINDS) {
      expect(insightsCounterpartyKey({ counterpartyIban: null, counterpartyName: `${kind}_7` })).toBe(`${kind}_7`);
    }
  });

  it.each([DEMO_1, DEMO_2])("matches counterpartyKey of lib/flags.ts after masking (%s)", (file) => {
    const masked = maskFile(file);
    const byRow = new Map(masked.transactions.map((t) => [t.rowNumber, t]));
    const keyed = masked.flags.filter((f) => f.counterpartyKey !== null && f.rowNumbers.length === 1);
    expect(keyed.length).toBeGreaterThan(0);
    for (const f of keyed) expect(insightsCounterpartyKey(byRow.get(f.rowNumbers[0])!)).toBe(f.counterpartyKey);
    // Every row, not only flagged ones: the same set of counterparties as the summary.
    const keys = new Set(masked.transactions.map(insightsCounterpartyKey).filter((k) => k !== null));
    const summaryKeys = new Set(masked.summary.counterparties.map((c) => c.key).filter((k) => !k.startsWith("(unknown")));
    expect([...keys].sort()).toEqual([...summaryKeys].sort());
  });

  it("lists up to 3 per direction by total (currencies added), ties by key", () => {
    const row = (counterpartyIban: string, amount: number, currency = "EUR") => tx({ counterpartyIban, amount, currency });
    const rows = [row("IBAN_4", 10), row("IBAN_3", 50), row("IBAN_2", 30), row("IBAN_2", 20, "USD"), row("IBAN_1", 40)];
    expect(insightsOf(rows).topCounterparties).toEqual({ in: ["IBAN_2", "IBAN_3", "IBAN_1"], out: [] });
  });
});

describe("red flags", () => {
  it("ranks red first, then more rows, then majorFlagOrder", () => {
    expect(insightsOf([], [flag("F5", "yellow", [1, 2, 3]), flag("F3", "red", [4])]).redFlags.major?.id).toBe("F3");
    expect(insightsOf([], [flag("F2", "yellow", [1]), flag("F5", "yellow", [2, 3])]).redFlags.major?.id).toBe("F5");
    const tie = insightsOf([], [flag("F4", "yellow", [1]), flag("F5", "yellow", [2]), flag("F1", "yellow", [3]), flag("F3", "yellow", [4]), flag("F2", "yellow", [5])]);
    expect([tie.redFlags.major?.id, tie.redFlags.minor?.id]).toEqual(["F2", "F3"]);
    const tail = insightsOf([], [flag("F4", "yellow", [1]), flag("F5", "yellow", [2]), flag("F1", "yellow", [3])]);
    expect([tail.redFlags.major?.id, tail.redFlags.minor?.id]).toEqual(["F1", "F5"]);
  });

  it("groups by label: highest severity and the distinct rows", () => {
    const { redFlags } = insightsOf([], [flag("F2", "yellow", [9, 3]), flag("F2", "red", [3, 5])]);
    expect(redFlags).toEqual({ major: { id: "F2", severity: "red", label: "Pass-through", rowNumbers: [3, 5, 9] }, minor: null });
  });

  it("treats high-risk and medium-risk country as two labels", () => {
    const { redFlags } = insightsOf([], [flag("F1", "yellow", [1, 2]), flag("F1", "red", [3])]);
    expect([redFlags.major?.label, redFlags.minor?.label]).toEqual(["High-risk country", "Medium-risk country"]);
  });

  it("is null without flags", () => {
    expect(insightsOf([tx()]).redFlags).toEqual({ major: null, minor: null });
  });
});

describe("card withdrawal rows", () => {
  it("takes OUT rows of a configured type with any status", () => {
    const out = (paymentType: string, over: Partial<MaskedTransaction> = {}) => tx({ direction: "OUT", paymentType, ...over });
    const rows = [
      out("withdrawal_to_card", { paymentStatus: "rejected" }),
      out("  Withdrawal -- to CARD. "),
      out("card_payment"),
      out("ATM_withdrawal", { isAtm: true }),
      tx({ paymentType: "withdrawal_to_card" }),
      out(""),
    ];
    expect(insightsOf(rows).cardWithdrawalRows).toEqual([rows[0].rowNumber, rows[1].rowNumber]);
  });

  it("leaves out a card withdrawal type on an ATM row (ATM wins)", () => {
    const rows = [
      tx({ direction: "OUT", paymentType: "withdrawal_to_card", counterpartyName: "ATM_1", isAtm: true }),
      tx({ direction: "OUT", paymentType: "withdrawal_to_card", counterpartyName: "ATM_2", isAtm: true, paymentStatus: "rejected" }),
      tx({ direction: "OUT", paymentType: "withdrawal_to_card" }),
    ];
    expect(insightsOf(rows).cardWithdrawalRows).toEqual([rows[2].rowNumber]);
  });

  it.each([
    [DEMO_1, [10, 11]],
    [DEMO_2, [54]],
  ])("on the demo file %s", (file, rows) => {
    expect(maskFile(file).insights.cardWithdrawalRows).toEqual(rows);
  });

  it("is empty without a payment_type column", () => {
    const csv = "date,direction,amount,currency,counterparty_name,payment_desc,payment_status\n2026-03-01,OUT,5,EUR,Jonas Petraitis,withdrawal to card,accepted";
    expect(maskCsv(csv).insights.cardWithdrawalRows).toEqual([]);
  });
});

describe("only rejected and in-progress rows", () => {
  it("leaves the statistics empty, but keeps flags and card rows", () => {
    const rows = ["rejected", "in_progress"].map((paymentStatus) =>
      tx({ paymentStatus: paymentStatus as MaskedTransaction["paymentStatus"], direction: "OUT", paymentType: "withdrawal_to_card" }),
    );
    const insights = insightsOf(rows, [flag("F4", "yellow", [rows[0].rowNumber])]);
    const empty = { countryCount: 0, byCurrency: [], unknownCount: 0, invalidCount: 0 };
    expect(insights.countries).toEqual({ in: empty, out: empty });
    expect(insights.frequency).toEqual([]);
    expect(insights.topCounterparties).toEqual({ in: [], out: [] });
    expect(insights.redFlags.major?.id).toBe("F4");
    expect(insights.cardWithdrawalRows).toEqual(rows.map((t) => t.rowNumber));
  });
});

describe("a 2,000-row case", () => {
  const countries = ["LT", "LV", "EE", "PL"];
  const csv = [
    HEADER,
    ...Array.from({ length: 2000 }, (_, i) => {
      const day = String((i % 28) + 1).padStart(2, "0");
      return `2026-03-${day},IN,10,EUR,Jonas Petraitis,LT601010012345678901,${countries[i % 4]},transfer,Loan return,accepted`;
    }),
  ].join("\n");

  it("counts every row, lists at most 10 per entry, and is fast", () => {
    const masked = maskCsv(csv);
    const started = performance.now();
    const insights = computeInsights(masked.transactions, masked.flags);
    // A generous bound, so a slow CI machine does not fail it.
    expect(performance.now() - started).toBeLessThan(5000);
    const listed = insights.countries.in.byCurrency[0].countries;
    expect(listed.map((c) => [c.country, c.rowCount, c.total, c.rowNumbers.length])).toEqual(
      ["EE", "LT", "LV", "PL"].map((c) => [c, 500, 5000, 10]),
    );
    expect(insights.frequency).toHaveLength(1);
    expect(insights.frequency[0].rowCount).toBe(2000);
    expect(insights.frequency[0].rowNumbers).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});

describe("determinism", () => {
  const ZONES = ["UTC", "Europe/Vilnius", "America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Niue"];

  it("gives the same bytes in the browser path and the server path in every time zone", () => {
    const before = process.env.TZ;
    const offsets = new Set<number>();
    const outputs = new Set<string>();
    try {
      for (const zone of ZONES) {
        process.env.TZ = zone;
        offsets.add(new Date(Date.UTC(2026, 2, 1)).getTimezoneOffset());
        const output = [DEMO_1, DEMO_2, MESSY].map((file) => {
          // Browser: maskCase. Server: the same function on the parsed request body.
          const masked = maskFile(file);
          const received = JSON.parse(JSON.stringify(masked));
          const server = JSON.stringify(computeInsights(received.transactions, received.flags));
          expect(server).toBe(JSON.stringify(masked.insights));
          expect(validateNarrativePayload(received).ok).toBe(true);
          return server;
        });
        outputs.add(output.join("\n"));
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
    // The offset really changed, so the comparison above tested something.
    expect(offsets.size).toBe(ZONES.length);
    expect(outputs.size).toBe(1);
  });

  it("uses no locale or local-time APIs", () => {
    const source = readFileSync(join(__dirname, "..", "case-insights.ts"), "utf8");
    expect(source).not.toMatch(/localeCompare|\bIntl\b|toLocale/);
    expect(source).not.toMatch(/\.(?:get|set)(?:FullYear|Month|Date|Day|Hours|Minutes)\(/);
  });
});

describe("firstDifferencePath", () => {
  const rows = [tx(), tx(), tx({ direction: "OUT" })];
  const computed = () => insightsOf(rows);

  it("is null for equal values", () => {
    expect(firstDifferencePath(computed(), computed())).toBeNull();
  });

  it("finds a different key order and a longer list", () => {
    const { frequency, countries, ...rest } = computed();
    expect(firstDifferencePath({ frequency, countries, ...rest }, computed())).toBe("countries");
    const longer = computed();
    longer.topCounterparties.in.push("IBAN_9");
    expect(firstDifferencePath(longer, computed())).toBe("topCounterparties.in[1]");
  });
});
