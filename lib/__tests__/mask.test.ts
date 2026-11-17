import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { findLeakTypes, findLeaks, maskCase, unmask } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
import type { Transaction } from "../types";

let nextRow = 2;

function tx(p: Partial<Transaction>): Transaction {
  return {
    rowNumber: nextRow++,
    date: new Date(Date.UTC(2026, 7, 2)),
    direction: "OUT",
    amount: 100,
    currency: "EUR",
    counterpartyName: "",
    counterpartyIban: null,
    counterpartyCountry: "LT",
    paymentType: "transfer",
    paymentDesc: "",
    paymentStatus: "accepted",
    isAtm: false,
    ...p,
  };
}

function maskTransactions(transactions: Transaction[]) {
  return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions));
}

/** Masks the descriptions and returns the masked text of each one. */
function maskDescs(descs: string[], names: string[] = []) {
  const transactions = [
    ...names.map((counterpartyName) => tx({ counterpartyName })),
    ...descs.map((paymentDesc) => tx({ paymentDesc })),
  ];
  const { masked, tokenMap } = maskTransactions(transactions);
  return { out: masked.transactions.slice(names.length).map((t) => t.paymentDesc), tokenMap, masked, transactions };
}

/** Token of the counterparty name of the i-th row, i.e. the company token. */
function maskTransactionsToken(masked: { transactions: { counterpartyName: string }[] }, i: number) {
  return masked.transactions[i].counterpartyName;
}

function demo(name: string) {
  const csv = readFileSync(join(__dirname, "..", "..", "sample-data", name), "utf8");
  return parseTransactionsCsv(csv).transactions;
}

const DEMOS = ["demo-case-1-pass-through-uae.csv", "demo-case-2-online-pharma-funnel.csv"];

describe("demo files", () => {
  for (const file of DEMOS) {
    it(`${file}: no name, IBAN or ATM ID survives masking`, () => {
      const transactions = demo(file);
      expect(transactions.length).toBeGreaterThan(5);
      const { masked, tokenMap } = maskTransactions(transactions);

      expect(findLeaks(masked, tokenMap)).toEqual([]);

      // Independent check: every original column value is absent from the serialized output.
      const json = JSON.stringify(masked).toLowerCase();
      for (const t of transactions) {
        for (const value of [t.counterpartyName, t.counterpartyIban]) {
          if (value && value !== "-") expect(json).not.toContain(value.toLowerCase());
        }
      }
    });

    it(`${file}: keeps amounts, dates, countries, directions, statuses, row numbers and flag ids`, () => {
      const transactions = demo(file);
      const flags = computeFlags(transactions);
      const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), flags);
      masked.transactions.forEach((m, i) => {
        const t = transactions[i];
        expect(m).toMatchObject({
          rowNumber: t.rowNumber,
          date: t.date,
          amount: t.amount,
          currency: t.currency,
          counterpartyCountry: t.counterpartyCountry,
          direction: t.direction,
          paymentType: t.paymentType,
          paymentStatus: t.paymentStatus,
        });
      });
      expect(masked.flags.map((f) => [f.id, f.severity, f.rowNumbers])).toEqual(
        flags.map((f) => [f.id, f.severity, f.rowNumbers]),
      );
    });
  }

  it("demo 1: the loan description keeps its words and masks the name", () => {
    const { masked, tokenMap } = maskTransactions(demo(DEMOS[0]));
    const loan = masked.transactions.find((t) => t.paymentDesc.startsWith("Loan return"))!;
    expect(loan.paymentDesc).toBe(`Loan return to ${loan.counterpartyName}`);
    expect(tokenMap[loan.counterpartyName]).toBe("Jonas Jonaitis");
  });

  it("masks counterparty names and keys in the summary and flags", () => {
    const transactions = demo(DEMOS[0]);
    const { masked } = maskTransactions(transactions);
    for (const cp of masked.summary.counterparties) {
      expect(cp.name).toMatch(/^[A-Z]+_\d+$/);
      expect(cp.key).toMatch(/^[A-Z]+_\d+$/);
    }
  });
});

describe("tokens", () => {
  it("gives the same value the same token, ignoring case, spacing and IBAN formatting", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE07 0331 2345 6789 0123 456" }),
      tx({ counterpartyName: "  IVAN   petrov ", counterpartyIban: "ae070331234567890123456" }),
    ]);
    const [a, b] = masked.transactions;
    expect(a.counterpartyName).toBe(b.counterpartyName);
    expect(a.counterpartyIban).toBe(b.counterpartyIban);
  });

  it("gives different values different tokens", () => {
    const { masked, tokenMap } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE070331234567890123456" }),
      tx({ counterpartyName: "Jonas Jonaitis", counterpartyIban: "LT607300010012345678" }),
    ]);
    const [a, b] = masked.transactions;
    expect(a.counterpartyName).not.toBe(b.counterpartyName);
    expect(a.counterpartyIban).not.toBe(b.counterpartyIban);
    expect(new Set(Object.keys(tokenMap)).size).toBe(4);
  });

  it("uses COMPANY for names with a company form", () => {
    const names = ["UAB Baltijos Prekyba", "Vitalis Supply s.r.o.", "Acme Ltd", "Muster GmbH", "Kowalski Sp. z o.o.", "Rigas Nams SIA", "Tartu OÜ", "Big Corp LLC"];
    const { masked } = maskTransactions(names.map((counterpartyName) => tx({ counterpartyName })));
    for (const t of masked.transactions) expect(t.counterpartyName).toMatch(/^COMPANY_\d+$/);
  });

  it("uses PERSON for personal names, including a trailing initial", () => {
    const names = ["Ivan Petrov", "Jonas Jonaitis", "Julia W.", "Lukas M", "Anna-Maria Von Trapp", "Madonna"];
    const { masked } = maskTransactions(names.map((counterpartyName) => tx({ counterpartyName })));
    for (const t of masked.transactions) expect(t.counterpartyName).toMatch(/^PERSON_\d+$/);
  });

  it("uses PARTY for names that are neither a company form nor a personal name", () => {
    const names = ["Grocery Store 112", "grocery store", "Four Capitalised Words Here", "Shop #5"];
    const { masked } = maskTransactions(names.map((counterpartyName) => tx({ counterpartyName })));
    for (const t of masked.transactions) expect(t.counterpartyName).toMatch(/^PARTY_\d+$/);
  });

  it("uses ATM for ATM IDs, IBAN for IBANs and ACCOUNT for other account numbers", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "ATM3703838", counterpartyIban: "-" }),
      tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE070331234567890123456" }),
      tx({ counterpartyName: "Greta B.", counterpartyIban: "217683821073" }),
    ]);
    expect(masked.transactions[0].counterpartyName).toMatch(/^ATM_\d+$/);
    expect(masked.transactions[0].counterpartyIban).toBeNull();
    expect(masked.transactions[1].counterpartyIban).toMatch(/^IBAN_\d+$/);
    expect(masked.transactions[2].counterpartyIban).toMatch(/^ACCOUNT_\d+$/);
  });

  it("leaves empty names alone", () => {
    const { masked, tokenMap } = maskTransactions([tx({ counterpartyName: "", counterpartyIban: null, paymentDesc: "-" })]);
    expect(masked.transactions[0]).toMatchObject({ counterpartyName: "", counterpartyIban: null, paymentDesc: "-" });
    expect(tokenMap).toEqual({});
  });
});

describe("payment_desc", () => {
  it("replaces a counterparty name with the same token as the name column (case-insensitive)", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Jonas Jonaitis", paymentDesc: "Loan return to JONAS jonaitis, thanks" }),
    ]);
    const [t] = masked.transactions;
    expect(t.counterpartyName).toMatch(/^PERSON_\d+$/);
    expect(t.paymentDesc).toBe(`Loan return to ${t.counterpartyName}, thanks`);
  });

  it("replaces a name that belongs to another row's counterparty", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov" }),
      tx({ counterpartyName: "UAB Baltijos Prekyba", paymentDesc: "Refund for Ivan Petrov" }),
    ]);
    expect(masked.transactions[1].paymentDesc).toBe(`Refund for ${masked.transactions[0].counterpartyName}`);
  });

  it("replaces an IBAN, also with spaces, with the same token as the IBAN column", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Jonas Jonaitis", counterpartyIban: "LT607300010012345678", paymentDesc: "to LT60 7300 0100 1234 5678 please" }),
    ]);
    const [t] = masked.transactions;
    expect(t.paymentDesc).toBe(`to ${t.counterpartyIban} please`);
  });

  it("masks single words of a person name with the token of the full name", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Jonas Jonaitis", paymentDesc: "Loan return to Jonas" }),
      tx({ counterpartyName: "Julia W.", paymentDesc: "from julia, Julia and JULIA" }),
    ]);
    const [a, b] = masked.transactions;
    expect(a.paymentDesc).toBe(`Loan return to ${a.counterpartyName}`);
    expect(b.paymentDesc).toBe(`from ${b.counterpartyName}, ${b.counterpartyName} and ${b.counterpartyName}`);
  });

  it("masks a name part only as a whole word and ignores initials and short words", () => {
    const { out } = maskDescs(["Jonasson paid", "Jo paid Ana"], ["Jonas Jo Ana Li"]);
    expect(out[0]).toBe("Jonasson paid");
    expect(out[1]).toBe("Jo paid Ana");
  });

  it("keeps the words of the description and masks only identifiers", () => {
    const { out } = maskDescs(["Testosterone 250mg x100", "for vitamins"]);
    expect(out).toEqual(["Testosterone 250mg x100", "for vitamins"]);
  });

  it("masks emails, phones, personal codes and reference numbers", () => {
    const { out, tokenMap } = maskDescs([
      "Contact ana.k@example.com or +370 612 34567, code 39001010001, Invoice 2231, Order #4821",
    ]);
    expect(out[0]).toBe("Contact EMAIL_1 or PHONE_1, code ID_1, Invoice REF_1, Order #REF_2");
    expect(Object.values(tokenMap)).toEqual(["ana.k@example.com", "+370 612 34567", "39001010001", "2231", "4821"]);
  });

  it("masks contract and invoice numbers with letters", () => {
    const { out } = maskDescs(["Contract no. A-1234/22 and invoice INV-2231."]);
    expect(out[0]).toBe("Contract no. REF_1 and invoice REF_2.");
  });

  it("gives the same reference or email the same token", () => {
    const { out } = maskDescs(["Invoice 2231 from A@B.co", "invoice 2231 again A@b.CO"]);
    expect(out[0]).toBe("Invoice REF_1 from EMAIL_1");
    expect(out[1]).toBe("invoice REF_1 again EMAIL_1");
  });

  it("masks card numbers with or without separators", () => {
    const { out } = maskDescs(["Card 4111 1111 1111 1111, 4111111111111111 and 4111-1111-1111-1111", "Amex 3782 822463 10005"]);
    expect(out[0]).toBe("Card CARD_1, CARD_1 and CARD_1");
    expect(out[1]).toBe("Amex CARD_2");
  });

  it("masks standalone digit sequences of 8 or more digits as ACCOUNT", () => {
    const { out } = maskDescs(["to 1234567890 and 12345678 and 123456789012", "short 1234567 stays"]);
    expect(out[0]).toMatch(/^to ACCOUNT_1 and ACCOUNT_2 and ACCOUNT_3$/);
    expect(out[1]).toBe("short 1234567 stays");
  });

  it("does not mask dates or amounts in text or columns", () => {
    const text = "Paid 4,500.00 EUR on 2026-08-02, then 4500.00, 1 234,56, 12345678.90, 20260802 and 02.08.2026, Invoice 2026-08-02, Invoice 4,500.00";
    const t = tx({ paymentDesc: text, amount: 4500, counterpartyName: "Ana Kask" });
    const { masked } = maskTransactions([t]);
    expect(masked.transactions[0].paymentDesc).toBe(text);
    expect(masked.transactions[0].amount).toBe(4500);
    expect(masked.transactions[0].date).toEqual(t.date);
  });
});

describe("company names without the company form", () => {
  const companies = ["UAB Baltijos Prekyba", "Vitalis Supply s.r.o."];

  it('masks the core name and its words with the company token ("Payment to Baltijos Prekyba")', () => {
    const { out, masked } = maskDescs(["Payment to Baltijos Prekyba", "Baltijos invoice", "to baltijos prekyba ltd."], companies);
    const token = maskTransactionsToken(masked, 0);
    expect(out[0]).toBe(`Payment to ${token}`);
    expect(out[1]).toBe(`${token} invoice`);
    expect(out[2]).toBe(`to ${token} ltd.`);
  });

  it("masks words of other companies, and the core name of a company with a trailing form", () => {
    const { out, masked } = maskDescs(["for Vitalis Supply", "Vitalis order"], companies);
    const token = maskTransactionsToken(masked, 1);
    expect(out).toEqual([`for ${token}`, `${token} order`]);
  });

  it("does not mask short words, parts of longer words or digits-only variants", () => {
    const { out } = maskDescs(["Prekybal and baltijosx, rio", "Rio Nova x"], ["Rio Nova Supply Ltd"]);
    expect(out[0]).toBe("Prekybal and baltijosx, rio");
    expect(out[1]).toBe("Rio COMPANY_1 x"); // "Rio" has only 3 letters
  });

  it("finds a leaked core name or company word", () => {
    const { masked, tokenMap } = maskDescs(["x"], companies);
    expect(findLeaks("paid Baltijos Prekyba today", tokenMap)).toContain("Baltijos Prekyba");
    expect(findLeaks("paid baltijos today", tokenMap)).toContain("Baltijos");
    expect(findLeaks("Baltijosx", tokenMap)).toEqual([]);
    expect(findLeaks(masked, tokenMap)).toEqual([]);
  });
});

describe("phones", () => {
  it.each([
    ["Call 8 612 34567 now", "Call PHONE_1 now"],
    ["Call +370 612 34567 now", "Call PHONE_1 now"],
    ["Call (0) 612-34567 now", "Call PHONE_1 now"],
    ["Call 0612-34567.", "Call PHONE_1."],
    ["Call +44 (20) 7946 0958, ok", "Call PHONE_1, ok"],
    ["tel 8-612-34567", "tel PHONE_1"],
  ])("masks %s", (text, expected) => {
    expect(maskDescs([text]).out[0]).toBe(expected);
  });

  it("gives the same number in the same format the same token and different numbers different tokens", () => {
    const { out } = maskDescs(["8 612 34567 and 8 612 34567 and 8 612 34568"]);
    expect(out[0]).toBe("PHONE_1 and PHONE_1 and PHONE_2");
  });

  it("leaves amounts and dates untouched", () => {
    const text = "Paid 4 500,00 and 8 500,00 and 1 234 567,89 on 2026-08-02 and 2026-08-02 08:30, 02.08.2026 08:30, 80 000 000";
    expect(maskDescs([text]).out[0]).toBe(text);
  });

  it("does not turn plain digit runs starting with 0 or 8 into phones", () => {
    const { out } = maskDescs(["to 80123456789 and 08123456"]);
    expect(out[0]).toBe("to ID_1 and ACCOUNT_1");
  });

  it("detects a leaked phone number in any format", () => {
    const { tokenMap } = maskDescs(["Call 8 612 34567"]);
    expect(findLeaks("call 8-612-34567", tokenMap)).toContain("8 612 34567");
  });
});

describe("unmask", () => {
  it("restores the original text", () => {
    const original = tx({
      counterpartyName: "Ivan Petrov",
      counterpartyIban: "LT607300010012345678",
      paymentDesc: "Paid Ivan Petrov at LT607300010012345678, mail a@b.co, +370 612 34567, Invoice 2231, card 4111 1111 1111 1111, 39001010001",
    });
    const { masked, tokenMap } = maskTransactions([original]);
    const [m] = masked.transactions;
    expect(m.paymentDesc).not.toContain("Ivan");
    expect(unmask(m.paymentDesc, tokenMap)).toBe(original.paymentDesc);
    expect(unmask(m.counterpartyName, tokenMap)).toBe(original.counterpartyName);
    expect(unmask(m.counterpartyIban!, tokenMap)).toBe(original.counterpartyIban);
  });

  it("restores tokens in free text and leaves unknown tokens alone", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "Ivan Petrov" })]);
    expect(unmask("Summary: PERSON_1 sent money; PERSON_9 unknown; PERSON_10x", tokenMap)).toBe(
      "Summary: Ivan Petrov sent money; PERSON_9 unknown; PERSON_10x",
    );
  });

  it("restores a whole demo file's names and IBANs", () => {
    const transactions = demo(DEMOS[1]);
    const { masked, tokenMap } = maskTransactions(transactions);
    masked.transactions.forEach((m, i) => {
      expect(unmask(m.counterpartyName, tokenMap)).toBe(transactions[i].counterpartyName);
      expect(unmask(m.counterpartyIban ?? "", tokenMap)).toBe(transactions[i].counterpartyIban ?? "");
    });
  });
});

describe("findLeaks", () => {
  const base = () => maskTransactions([
    tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE070331234567890123456", paymentDesc: "Invoice 2231 to Ivan" }),
    tx({ counterpartyName: "Li", paymentDesc: "x" }),
  ]);

  it("returns an empty list for clean output", () => {
    const { masked, tokenMap } = base();
    expect(findLeaks(masked, tokenMap)).toEqual([]);
    expect(findLeaks("Summary for PERSON_1 and IBAN_1", tokenMap)).toEqual([]);
  });

  it("detects a deliberately leaked name, case-insensitively", () => {
    const { masked, tokenMap } = base();
    masked.transactions[0].paymentDesc += " (paid to IVAN PETROV)";
    expect(findLeaks(masked, tokenMap)).toContain("Ivan Petrov");
  });

  it("detects a leaked IBAN, also reformatted, and a leaked single name word", () => {
    const { tokenMap } = base();
    expect(findLeaks({ a: ["x", { b: "ae07 0331 2345 6789 0123 456" }] }, tokenMap)).toContain("AE070331234567890123456");
    expect(findLeaks("see petrov", tokenMap)).toContain("Petrov");
  });

  it("detects leaks in nested keys and arrays", () => {
    const { tokenMap } = base();
    expect(findLeaks({ list: [{ "Ivan Petrov": 1 }] }, tokenMap)).toContain("Ivan Petrov");
  });

  it("matches values shorter than 4 characters as whole words only", () => {
    const { tokenMap } = base();
    expect(findLeaks("Lisbon and Lithuania", tokenMap)).toEqual([]);
    expect(findLeaks("sent to li today", tokenMap)).toContain("Li");
  });

  it("matches reference numbers as whole numbers only", () => {
    const { tokenMap } = base();
    expect(findLeaks("EUR 12,231.00 and 22315", tokenMap)).toEqual([]);
    expect(findLeaks("Invoice 2231", tokenMap)).toContain("2231");
  });

  it("ignores numbers and dates in the payload", () => {
    const { tokenMap } = base();
    expect(findLeaks({ n: 2231, d: new Date(), ok: true, nothing: null }, tokenMap)).toEqual([]);
  });
});

describe("findLeakTypes", () => {
  it("returns the token types of leaked values, not the values", () => {
    const { tokenMap } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE070331234567890123456", paymentDesc: "Invoice 2231" }),
      tx({ counterpartyName: "UAB Baltijos Prekyba" }),
    ]);
    expect(findLeakTypes("clean PERSON_1 text", tokenMap)).toEqual([]);
    expect(findLeakTypes({ a: "ae070331234567890123456", b: "to Ivan Petrov", c: "Baltijos" }, tokenMap)).toEqual([
      "PERSON",
      "COMPANY",
      "IBAN",
    ]);
  });
});
