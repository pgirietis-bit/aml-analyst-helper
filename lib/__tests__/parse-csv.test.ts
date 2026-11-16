import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTransactionsCsv } from "../parse-csv";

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
  it.each([
    ["4500.00", 4500],
    ["4500,00", 4500],
    ["1 234,56", 1234.56],
    ["1 234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1,234", 1234],
  ])("parses %s", (raw, expected) => {
    // ";" file so a comma amount needs no quoting
    const text = `${HEADER.replaceAll(",", ";")}\n2026-08-02;IN;${raw};EUR;A;-;LT;transfer;x;accepted`;
    const { transactions, warnings } = parseTransactionsCsv(text);
    expect(warnings).toEqual([]);
    expect(transactions[0].amount).toBe(expected);
  });

  it.each(["0", "-5.00", "abc", ""])("rejects %j", (raw) => {
    const { transactions, warnings } = parseRow(
      `2026-08-02,IN,${raw},EUR,A,-,LT,transfer,x,accepted`,
    );
    expect(transactions).toHaveLength(0);
    expect(warnings[0]).toMatch(/^Row 2: invalid amount/);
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

  it.each(["2026-02-31", "2026-13-01", "02/08/2026", "2026-08-02 25:00", ""])(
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
