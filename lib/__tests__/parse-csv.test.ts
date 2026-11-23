import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkInputLimits, MAX_INPUT_BYTES, MAX_INPUT_ROWS, parseTransactionsCsv } from "../parse-csv";

const HEADER =
  "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status";

function parseRow(row: string, header = HEADER) {
  return parseTransactionsCsv(`${header}\n${row}`);
}

function sample(name: string) {
  return readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8");
}

describe("demo files", () => {
  it("demo-case-1 parses 10 rows with 0 warnings", () => {
    const { transactions, warnings } = parseTransactionsCsv(
      sample("demo-case-1-pass-through-uae.csv"),
    );
    expect(warnings).toEqual([]);
    expect(transactions).toHaveLength(10);
    expect(transactions.map((t) => t.paymentStatus)).toContain("in_progress");
    expect(transactions.map((t) => t.paymentStatus)).toContain("rejected");
    expect(transactions.filter((t) => t.isAtm)).toHaveLength(2);
  });

  it("demo-case-2 parses 53 rows with 0 warnings", () => {
    const { transactions, warnings } = parseTransactionsCsv(
      sample("demo-case-2-online-pharma-funnel.csv"),
    );
    expect(warnings).toEqual([]);
    expect(transactions).toHaveLength(53);
  });
});

describe("direction", () => {
  it('normalizes "IN (credit)" and "OUT (debit)"', () => {
    const { transactions } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN (credit),10.00,EUR,A,-,LT,transfer,x,accepted",
        "2026-08-03,OUT (debit),10.00,EUR,B,-,LT,transfer,x,accepted",
        "2026-08-04,out,10.00,EUR,C,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(transactions.map((t) => t.direction)).toEqual(["IN", "OUT", "OUT"]);
  });

  it("accepts CREDIT and DEBIT, case-insensitively", () => {
    const { transactions } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,Credit,10.00,EUR,A,-,LT,transfer,x,accepted",
        "2026-08-03,DEBIT,10.00,EUR,B,-,LT,transfer,x,accepted",
        "2026-08-04,in (CREDIT),10.00,EUR,C,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(transactions.map((t) => t.direction)).toEqual(["IN", "OUT", "IN"]);
  });

  it.each(["INTERNAL", "OUTBOUND", "IN (debit)", "TRANSFER", ""])("skips %j with a warning", (raw) => {
    const { transactions, warnings } = parseRow(`2026-08-02,${raw},10.00,EUR,A,-,LT,transfer,x,accepted`);
    expect(transactions).toHaveLength(0);
    expect(warnings[0]).toMatch(/^Row 2: invalid direction/);
  });
});

describe("delimiter", () => {
  it('parses ";" separated files', () => {
    const text = [
      HEADER.replaceAll(",", ";"),
      "2026-08-02;IN;4500,00;EUR;UAB Test;LT121000011101001000;LT;transfer;Invoice 1;accepted",
    ].join("\n");
    const { transactions, warnings } = parseTransactionsCsv(text);
    expect(warnings).toEqual([]);
    expect(transactions).toHaveLength(1);
    expect(transactions[0].amount).toBe(4500);
    expect(transactions[0].counterpartyIban).toBe("LT121000011101001000");
  });
});

describe("amount", () => {
  // ";" file so a comma amount needs no quoting
  const SEMI = HEADER.replaceAll(",", ";");
  const parseAmounts = (...amounts: string[]) =>
    parseTransactionsCsv(
      [SEMI, ...amounts.map((a, i) => `2026-08-0${i + 1};IN;${a};EUR;A;-;LT;transfer;x;accepted`)].join("\n"),
    );

  it.each([
    ["4500.00", 4500],
    ["4500,00", 4500],
    ["1 234,56", 1234.56],
    ["1\u00a0234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1.234,56", 1234.56],
    ["1.234.567", 1234567],
    ["1,234,567", 1234567],
    ["0.125", 0.125],
    ["0,125", 0.125],
    ["1234.567", 1234.567],
  ])("parses %s on its own", (raw, expected) => {
    const { transactions, warnings } = parseAmounts(raw);
    expect(warnings).toEqual([]);
    expect(transactions[0].amount).toBe(expected);
  });

  it("reads ambiguous amounts as thousands in a file with decimal points", () => {
    const { transactions, warnings } = parseAmounts("4,500.00", "1,234", "1.234");
    expect(warnings).toEqual([]);
    expect(transactions.map((t) => t.amount)).toEqual([4500, 1234, 1.234]);
  });

  it("reads ambiguous amounts as decimals in a file with decimal commas", () => {
    const { transactions, warnings } = parseAmounts("4500,00", "1,234", "1.234");
    expect(warnings).toEqual([]);
    expect(transactions.map((t) => t.amount)).toEqual([4500, 1.234, 1234]);
  });

  it("skips ambiguous amounts when the file format cannot be determined", () => {
    const r = parseAmounts("1,234", "1.234", "250");
    expect(r.transactions.map((t) => t.amount)).toEqual([250]);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/^Row 2: amount "1,234" is ambiguous/);
    expect(r.rowsSkipped).toBe(2);
    expect(r.incompleteReasons[0]).toBe("2 of 3 rows skipped");
  });

  it("treats a file that mixes both formats as undetermined", () => {
    const r = parseAmounts("4500,00", "4,500.00", "1,234");
    expect(r.transactions).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/^Row 4: amount "1,234" is ambiguous/);
  });

  it.each(["0", "abc", "", "1.2.3"])("rejects %j", (raw) => {
    const { transactions, warnings } = parseRow(
      `2026-08-02,IN,${raw},EUR,A,-,LT,transfer,x,accepted`,
    );
    expect(transactions).toHaveLength(0);
    expect(warnings[0]).toMatch(/^Row 2: invalid amount/);
  });

  it.each([
    ["-50.00", "IN", true],
    ["+4500.00", "OUT", true],
    ["+4500.00", "IN", false],
    ["-50.00", "OUT", false],
  ])("sign %s with %s: warns = %s", (raw, direction, warns) => {
    const { transactions, warnings } = parseRow(
      `2026-08-02,${direction},${raw},EUR,A,-,LT,transfer,x,accepted`,
    );
    expect(transactions).toHaveLength(1);
    expect(transactions[0].amount).toBe(Math.abs(Number(raw)));
    expect(warnings).toHaveLength(warns ? 1 : 0);
    if (warns) expect(warnings[0]).toMatch(/sign that contradicts the direction/);
  });
});

describe("date", () => {
  it("parses dates as UTC regardless of machine timezone", () => {
    const { transactions } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,accepted",
        "2026-09-01 21:55,IN,1,EUR,A,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(transactions[0].date.toISOString()).toBe("2026-08-02T00:00:00.000Z");
    expect(transactions[1].date.toISOString()).toBe("2026-09-01T21:55:00.000Z");
  });

  it.each([
    ["2026-08-02 21:55:07", "2026-08-02T21:55:07.000Z"],
    ["2026-08-02T21:55:07Z", "2026-08-02T21:55:07.000Z"],
    ["2026-08-02T21:55Z", "2026-08-02T21:55:00.000Z"],
    ["2026-08-02T21:55", "2026-08-02T21:55:00.000Z"],
  ])("parses %s as UTC", (raw, iso) => {
    const { transactions, warnings } = parseRow(`${raw},IN,1,EUR,A,-,LT,transfer,x,accepted`);
    expect(warnings).toEqual([]);
    expect(transactions[0].date.toISOString()).toBe(iso);
  });

  it.each(["2026-02-31", "2026-13-01", "02/08/2026", "2026-08-02 25:00", "2026-08-02 10:00:61", "2026-08-02Z", ""])(
    "rejects %j",
    (raw) => {
      const { transactions, warnings } = parseRow(
        `${raw},IN,1,EUR,A,-,LT,transfer,x,accepted`,
      );
      expect(transactions).toHaveLength(0);
      expect(warnings[0]).toMatch(/^Row 2: invalid date/);
    },
  );
});

describe("payment status and IBAN", () => {
  it("maps statuses case-insensitively", () => {
    const { transactions } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,Accepted",
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,REJECTED",
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,in progress",
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,in_progress",
      ].join("\n"),
    );
    expect(transactions.map((t) => t.paymentStatus)).toEqual([
      "accepted",
      "rejected",
      "in_progress",
      "in_progress",
    ]);
  });

  it('turns "-" and empty IBAN into null and keeps internal account numbers', () => {
    const { transactions } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,1,EUR,A,-,LT,transfer,x,accepted",
        "2026-08-02,IN,1,EUR,A,,LT,transfer,x,accepted",
        "2026-08-02,IN,1,EUR,A, 217683821073 ,US,transfer,x,accepted",
      ].join("\n"),
    );
    expect(transactions.map((t) => t.counterpartyIban)).toEqual([null, null, "217683821073"]);
  });
});

describe("isAtm", () => {
  const atm = (name: string, type: string) =>
    parseRow(`2026-08-02,OUT,1,EUR,${name},-,LT,${type},x,accepted`).transactions[0].isAtm;

  it('"ATM_withdrawal" -> true', () => expect(atm("Someone", "ATM_withdrawal")).toBe(true));
  it('"atm" -> true', () => expect(atm("Someone", "atm")).toBe(true));
  it('"Treatment" -> false', () => expect(atm("Someone", "Treatment")).toBe(false));
  it("name like ATM3703838 -> true", () => expect(atm("ATM3703838", "transfer")).toBe(true));
  it("ordinary name and type -> false", () => expect(atm("Ivan Petrov", "transfer")).toBe(false));
});

describe("missing optional columns", () => {
  const without = (...drop: string[]) => {
    const cols = HEADER.split(",");
    const keep = cols.map((c) => !drop.includes(c));
    const row = "2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted".split(",");
    return parseTransactionsCsv(
      [cols.filter((_, i) => keep[i]).join(","), row.filter((_, i) => keep[i]).join(",")].join("\n"),
    );
  };

  it("still parses the rows and names the checks affected by a missing country column", () => {
    const r = without("counterparty_country");
    expect(r.transactions).toHaveLength(1);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/counterparty_country.*country risk checks were not performed/);
    expect(r.warnings[0]).toMatch(/High-risk country/);
    expect(r.incompleteReasons).toEqual(["country column missing"]);
  });

  it("names the checks affected by a missing currency column", () => {
    const r = without("currency");
    expect(r.transactions).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/"currency" is missing.*totals, Pass-through, Many small inbound/);
    expect(r.incompleteReasons).toEqual(["currency column missing"]);
  });

  it("names the checks affected by a missing payment_desc column", () => {
    const r = without("payment_desc");
    expect(r.warnings[0]).toMatch(/keyword checks were not performed \(affected: Keyword\)/);
    expect(r.incompleteReasons).toEqual(["payment description column missing"]);
  });

  it("blocks the AI view and marks the case incomplete without a counterparty_name column", () => {
    // The sample row has IBAN "-", so with the name column gone it has no counterparty at all.
    const noName = without("counterparty_name");
    expect(noName.incompleteReasons).toEqual(["counterparty name column missing", "1 row without counterparty"]);
    expect(noName.warnings[0]).toMatch(/"counterparty_name" is missing.*"What AI sees" is blocked/);
    expect(noName.aiBlockedReasons).toEqual([expect.stringMatching(/"counterparty_name" is missing/)]);
    const r = without("counterparty_name", "counterparty_iban");
    expect(r.transactions).toHaveLength(1);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/cannot be grouped by counterparty.*Pass-through, Many small inbound/);
    expect(r.incompleteReasons).toEqual(["counterparty columns missing"]);
    expect(r.aiBlockedReasons).toHaveLength(1);
  });

  it("blocks the AI view when counterparty_name appears more than once", () => {
    const r = parseTransactionsCsv(
      `${HEADER},counterparty_name\n2026-08-02,IN,10.00,EUR,,-,LT,transfer,x,accepted,Ivan Petrov`,
    );
    expect(r.transactions).toHaveLength(1);
    expect(r.warnings).toContainEqual(expect.stringMatching(/"counterparty_name" appears 2 times/));
    expect(r.incompleteReasons).toContain("counterparty name column duplicated");
    expect(r.aiBlockedReasons).toEqual([expect.stringMatching(/appears more than once/)]);
    // The block message never contains a cell value.
    expect(r.aiBlockedReasons.join(" ")).not.toMatch(/Ivan/);
  });

  it("warns and marks the case incomplete without counterparty_iban or payment_type, without blocking", () => {
    const noIban = without("counterparty_iban");
    expect(noIban.warnings).toEqual([expect.stringMatching(/"counterparty_iban" is missing.*grouped by name only/)]);
    expect(noIban.incompleteReasons).toEqual(["counterparty IBAN column missing"]);
    const noType = without("payment_type");
    expect(noType.warnings).toEqual([expect.stringMatching(/"payment_type" is missing.*ATM withdrawals/)]);
    expect(noType.incompleteReasons).toEqual(["payment type column missing"]);
    expect(noIban.aiBlockedReasons).toEqual([]);
    expect(noType.aiBlockedReasons).toEqual([]);
  });

  it("does not block the AI view when all counterparty columns are present", () => {
    expect(without().aiBlockedReasons).toEqual([]);
  });

  it("collects every missing group", () => {
    expect(without("counterparty_country", "currency", "payment_desc").incompleteReasons).toEqual([
      "country column missing",
      "currency column missing",
      "payment description column missing",
    ]);
  });
});

describe("rows without a counterparty", () => {
  const parse = (...rows: string[]) => parseTransactionsCsv([HEADER, ...rows].join("\n"));

  it("keeps them and warns, naming the rows and the excluded payer counts", () => {
    const r = parse(
      "2026-08-02,IN,10.00,EUR,,-,LT,transfer,x,accepted",
      "2026-08-03,IN,10.00,EUR,Named,-,LT,transfer,x,accepted",
      "2026-08-04,IN,10.00,EUR, ,,LT,transfer,x,accepted",
    );
    expect(r.transactions).toHaveLength(3);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^2 rows have no counterparty name and no IBAN \(rows 2, 4\)/);
    expect(r.warnings[0]).toMatch(/excluded from payer counts/);
    expect(r.incompleteReasons).toEqual(["2 rows without counterparty"]);
  });

  it("does not warn when a row has only an IBAN or only a name", () => {
    const r = parse(
      "2026-08-02,IN,10.00,EUR,,LT121000011101001000,LT,transfer,x,accepted",
      "2026-08-03,IN,10.00,EUR,Named,-,LT,transfer,x,accepted",
    );
    expect(r.warnings).toEqual([]);
    expect(r.incompleteReasons).toEqual([]);
  });
});

describe("bad data", () => {
  it("skips a bad row with a warning and parses the rest", () => {
    const { transactions, warnings } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted",
        "2026-08-03,SIDEWAYS,10.00,EUR,B,-,LT,transfer,x,accepted",
        "",
        "2026-08-04,OUT,10.00,EUR,C,-,LT,transfer,x,pending",
        "2026-08-05,OUT,10.00,EUR,D,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(transactions.map((t) => t.counterpartyName)).toEqual(["A", "D"]);
    expect(transactions.map((t) => t.rowNumber)).toEqual([2, 6]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^Row 3: invalid direction/);
    expect(warnings[1]).toMatch(/^Row 5: invalid payment status/);
  });

  it("skips rows with the wrong number of fields", () => {
    const { transactions, warnings } = parseRow("2026-08-02,IN,10.00,EUR");
    expect(transactions).toHaveLength(0);
    expect(warnings[0]).toMatch(/^Row 2: expected 10 fields/);
  });

  it("returns one warning and no rows when a required column is missing", () => {
    const { transactions, warnings } = parseTransactionsCsv("date,amount\n2026-08-02,10");
    expect(transactions).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Missing required column/);
  });

  it("reports how many rows an unclosed quote swallowed", () => {
    const r = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted",
        '2026-08-03,IN,10.00,EUR,"Broken,-,LT,transfer,x,accepted',
        "2026-08-04,IN,10.00,EUR,C,-,LT,transfer,x,accepted",
        "2026-08-05,IN,10.00,EUR,D,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(r.transactions.map((t) => t.counterpartyName)).toEqual(["A"]);
    expect(r.rowsTotal).toBe(4);
    expect(r.rowsSkipped).toBe(3);
    expect(r.warnings[0]).toMatch(/^Row 3: a quote is never closed.*about 3 rows lost/);
    expect(r.incompleteReasons[0]).toBe("3 of 4 rows skipped");
  });

  it("counts total and skipped rows and marks skipped rows as incomplete", () => {
    const r = parseTransactionsCsv(
      [HEADER, "2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted", "bad,row", ""].join("\n"),
    );
    expect(r.rowsTotal).toBe(2);
    expect(r.rowsSkipped).toBe(1);
    expect(r.incompleteReasons).toEqual(["1 of 2 rows skipped"]);
  });

  it("is complete for a clean file", () => {
    const r = parseRow("2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted");
    expect(r.incompleteReasons).toEqual([]);
    expect(r.rowsTotal).toBe(1);
    expect(r.rowsSkipped).toBe(0);
  });

  it("never throws on empty or garbage input", () => {
    expect(() => parseTransactionsCsv("")).not.toThrow();
    expect(() => parseTransactionsCsv('\u0000\u0001,,;;\n"')).not.toThrow();
  });

  it("trims spaces in headers and values", () => {
    const header = HEADER.split(",")
      .map((h) => ` ${h} `)
      .join(",");
    const { transactions, warnings } = parseRow(
      " 2026-08-02 , IN , 10.00 , eur , A , - , lt , transfer , x , accepted ",
      header,
    );
    expect(warnings).toEqual([]);
    expect(transactions[0].currency).toBe("EUR");
    expect(transactions[0].counterpartyCountry).toBe("LT");
  });
});

describe("input limits", () => {
  it("accepts a normal file", () => {
    expect(checkInputLimits(`${HEADER}\n2026-08-02,IN,1,EUR,A,-,LT,transfer,x,accepted`)).toBeNull();
  });
  it("rejects more than 50,000 rows with a clear message", () => {
    const text = `${HEADER}\n${"x\n".repeat(MAX_INPUT_ROWS + 1)}`;
    expect(checkInputLimits(text)).toMatch(/more than 50,000 rows/);
  });
  it("accepts exactly 50,000 lines", () => {
    expect(checkInputLimits(`${HEADER}\n${"x\n".repeat(MAX_INPUT_ROWS - 1)}`)).toBeNull();
  });
  it("rejects input above 10 MB", () => {
    expect(checkInputLimits("x", MAX_INPUT_BYTES + 1)).toMatch(/larger than 10 MB/);
    expect(checkInputLimits("x", MAX_INPUT_BYTES)).toBeNull();
  });
});

describe("currency", () => {
  it("accepts ISO 4217 and common crypto codes, case-insensitively", () => {
    const { transactions, warnings } = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,10.00,eur,A,-,LT,transfer,x,accepted",
        "2026-08-03,IN,10.00,USD,B,-,LT,transfer,x,accepted",
        "2026-08-04,IN,10.00,btc,C,-,LT,transfer,x,accepted",
        "2026-08-05,IN,10.00,USDT,D,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(warnings).toEqual([]);
    expect(transactions.map((t) => t.currency)).toEqual(["EUR", "USD", "BTC", "USDT"]);
  });

  it("skips rows with an invalid or empty currency and marks the case incomplete", () => {
    const r = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,10.00,EUR,A,-,LT,transfer,x,accepted",
        "2026-08-03,OUT,10.00,Petraitis,B,-,LT,transfer,x,rejected",
        "2026-08-04,OUT,10.00,,C,-,LT,transfer,x,accepted",
        "2026-08-05,OUT,10.00,EURO,D,-,LT,transfer,x,accepted",
      ].join("\n"),
    );
    expect(r.transactions.map((t) => t.currency)).toEqual(["EUR"]);
    expect(r.rowsSkipped).toBe(3);
    expect(r.warnings).toHaveLength(3);
    expect(r.warnings[0]).toMatch(/^Row 3: invalid currency .*row skipped$/);
    expect(r.incompleteReasons).toEqual(["3 of 4 rows skipped", "3 rows with invalid currency"]);
  });
});

describe("amount limit and country codes", () => {
  it("skips rows with an amount above 999,999,999.99", () => {
    const r = parseTransactionsCsv(
      [HEADER, "2026-08-02,IN,999999999.99,EUR,A,-,LT,transfer,x,accepted", "2026-08-03,IN,39001010001,EUR,B,-,LT,transfer,x,accepted"].join("\n"),
    );
    expect(r.transactions.map((t) => t.amount)).toEqual([999999999.99]);
    expect(r.warnings).toEqual(['Row 3: amount "39001010001" is above 999,999,999.99, row skipped']);
  });

  it("keeps rows with an invalid country code, warns and marks the case incomplete", () => {
    const r = parseTransactionsCsv(
      [
        HEADER,
        "2026-08-02,IN,10.00,EUR,A,-,lt,transfer,x,accepted",
        "2026-08-03,IN,10.00,EUR,B,-,jj,transfer,x,accepted",
        "2026-08-04,IN,10.00,EUR,C,-,Vilnius,transfer,x,accepted",
        "2026-08-05,IN,10.00,EUR,D,-,,transfer,x,accepted",
      ].join("\n"),
    );
    expect(r.transactions.map((t) => t.counterpartyCountry)).toEqual(["LT", "JJ", "VILNIUS", ""]);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/^Row 3: invalid country code "jj"/);
    expect(r.incompleteReasons).toEqual(["2 rows with invalid country code"]);
  });
});
