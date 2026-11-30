import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { computeFlags, renderReason } from "../flags";
import Papa from "papaparse";
import { checkLeaks, findLeakTypes, findLeaks, genericCounterpartyNames, maskCase, REDACTED, TokenMap, toPayloadDate, unmask } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
import type { Flag, Summary, Transaction } from "../types";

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

/** Masks the descriptions (after rows that only register `names`) and returns the masked descriptions. */
function maskDescs(descs: string[], names: string[] = []) {
  const transactions = [
    ...names.map((counterpartyName) => tx({ counterpartyName })),
    ...descs.map((paymentDesc) => tx({ paymentDesc })),
  ];
  const { masked, tokenMap } = maskTransactions(transactions);
  return { out: masked.transactions.slice(names.length).map((t) => t.paymentDesc), tokenMap, masked };
}

/** The token that the i-th row's counterparty name got. */
const nameTokenAt = (masked: { transactions: { counterpartyName: string }[] }, i: number) =>
  masked.transactions[i].counterpartyName;

function readCsv(...path: string[]) {
  return parseTransactionsCsv(readFileSync(join(__dirname, ...path), "utf8")).transactions;
}

const demo = (name: string) => readCsv("..", "..", "sample-data", name);

const DEMOS = ["demo-case-1-pass-through-uae.csv", "demo-case-2-online-pharma-funnel.csv"];

/** Lower case without diacritics, as the masker compares text. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** True when `word` appears as a whole word in `text` (case and diacritics ignored). */
const hasWord = (text: string, word: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${fold(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(
    fold(text),
  );

/** Every object key in a value, deep. */
function allKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    for (const [k, v] of Object.entries(value)) {
      if (!Array.isArray(value)) out.add(k);
      allKeys(v, out);
    }
  }
  return out;
}

/** True when the digits / letters of `value` appear in `text` with separators ignored. */
const hasCompact = (text: string, value: string) => {
  const strip = (s: string) => fold(s).replace(/[\s.\-()/+]/g, "");
  return new RegExp(`(?<![\\p{L}\\p{N}])${strip(value)}(?![\\p{L}\\p{N}])`, "u").test(strip(text));
};

describe("demo files", () => {
  for (const file of DEMOS) {
    it(`${file}: no name, IBAN or ATM ID survives masking`, () => {
      const transactions = demo(file);
      expect(transactions.length).toBeGreaterThan(5);
      const { masked, tokenMap } = maskTransactions(transactions);

      expect(findLeaks(masked, tokenMap)).toEqual([]);
      // Independent check: every original column value is absent from the serialized output.
      const json = JSON.stringify(masked);
      for (const t of transactions) {
        if (t.counterpartyName) expect(hasWord(json, t.counterpartyName)).toBe(false);
        if (t.counterpartyIban) expect(hasCompact(json, t.counterpartyIban)).toBe(false);
      }
    });

    it(`${file}: keeps amounts, dates, countries, directions, statuses, payment types, row numbers and flags`, () => {
      const transactions = demo(file);
      const flags = computeFlags(transactions);
      const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), flags);
      masked.transactions.forEach((m, i) => {
        const t = transactions[i];
        expect(m).toMatchObject({
          rowNumber: t.rowNumber,
          date: toPayloadDate(t.date),
          amount: t.amount,
          currency: t.currency,
          counterpartyCountry: t.counterpartyCountry,
          direction: t.direction,
          paymentType: t.paymentType,
          paymentStatus: t.paymentStatus,
        });
      });
      expect(masked.flags.map((f) => [f.id, f.severity, f.rowNumbers, f.reason])).toEqual(
        flags.map((f) => [f.id, f.severity, f.rowNumbers, f.reason]),
      );
    });
  }

  it("demo 1: the loan description keeps its words and masks the name", () => {
    const { masked, tokenMap } = maskTransactions(demo(DEMOS[0]));
    const loan = masked.transactions.find((t) => t.paymentDesc.startsWith("Loan return"))!;
    expect(loan.paymentDesc).toBe(`Loan return to ${loan.counterpartyName}`);
    expect(tokenMap.get(loan.counterpartyName)).toBe("Jonas Jonaitis");
  });

  it("demo 2: product descriptions and AML keywords are kept", () => {
    const { masked } = maskTransactions(demo(DEMOS[1]));
    const descs = masked.transactions.map((t) => t.paymentDesc);
    for (const kept of ["Anavar 10mg x100", "Clenbuterol 40mcg", "Growth hormone 36iu", "HGH pen", "for vitamins", "Tren 100mg"]) {
      expect(descs).toContain(kept);
    }
    expect(descs.filter((d) => d.startsWith("Order #")).every((d) => /^Order #REF_\d+$/.test(d))).toBe(true);
  });

  it("masks counterparty names and keys in the summary", () => {
    const { masked } = maskTransactions(demo(DEMOS[0]));
    for (const cp of masked.summary.counterparties) {
      expect(cp.name).toMatch(/^[A-Z]+_\d+$/);
      expect(cp.key).toMatch(/^[A-Z]+_\d+$/);
    }
  });
});

describe("messy fixture", () => {
  const transactions = readCsv("fixtures", "messy-case.csv");
  const { masked, tokenMap } = maskTransactions(transactions);
  const json = JSON.stringify(masked);

  it("parses every row", () => {
    expect(transactions).toHaveLength(10);
  });

  it("removes names (with and without diacritics), a non-counterparty name and an address", () => {
    for (const word of [
      "Žydrūnas", "Zydrunas", "Šimkus", "Simkus", "Šiaurės", "Siaures", "Prekyba", "Kazlauskienė", "Ona", "Rasa",
      "Petras", "Petraitis", "Jonas", "Jonui", "Zaneta", "Simkute", "Vitalis", "Gedimino", "Vilnius", "rugsėjį",
    ]) {
      expect(hasWord(json, word), word).toBe(false);
    }
  });

  it("removes emails, phones in many formats, the ATM ID, IBANs (also dotted), accounts, cards and codes", () => {
    for (const email of ["siaures.prekyba@example.com", "ona.k@example.org"]) expect(hasWord(json, email), email).toBe(false);
    for (const value of [
      "+370 612 34567", "8 612 34567", "(0) 612-34567", "861 234 567", "00370 612 34568",
      "3703838", "ATM3703838",
      "LT12 1000 0111 0100 1000", "LT607300010012345678", "LT60.7300.0100.1234.5678", "LT447300010098765432",
      "SK3112000000198742637541", "217683821073",
      "4111 1111 1111 1111", "39001010001", "390 010 100 01", "2026118", "01103",
    ]) {
      expect(hasCompact(json, value), value).toBe(false);
    }
  });

  it("keeps dates, amounts, units and AML keywords in descriptions", () => {
    const descs = masked.transactions.map((t) => t.paymentDesc).join(" | ");
    for (const kept of ["2026-09-02", "Testosterone", "250mg", "x100", "Cash", "Loan return"]) {
      expect(descs).toContain(kept);
    }
  });

  it("keeps Lithuanian payment words and gives the dotted IBAN the column's token", () => {
    const [first, second, , , fifth] = masked.transactions;
    expect(first.paymentDesc).toMatch(/^Paskolos grąžinimas PERSON_\d+, tel\. PHONE_\d+$/);
    expect(second.paymentDesc).toContain("Sąskaita faktūra");
    expect(fifth.paymentDesc).toContain(`to ${second.counterpartyIban}`);
  });

  it("passes the leak check", () => {
    expect(checkLeaks(masked, tokenMap)).toMatchObject({ values: [], kinds: [], locations: [] });
  });
});

describe("tokens", () => {
  it("gives the same value the same token, ignoring case, spacing, diacritics and IBAN formatting", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Žydrūnas Šimkus", counterpartyIban: "AE07 0331 2345 6789 0123 456" }),
      tx({ counterpartyName: "  ZYDRUNAS   simkus ", counterpartyIban: "ae070331234567890123456" }),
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
    expect([...tokenMap.entries()].map(([t]) => t)).toHaveLength(4);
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

  it("gives an IBAN-only counterparty its IBAN token everywhere, never a PARTY token", () => {
    const { masked, tokenMap } = maskTransactions([
      tx({ counterpartyName: "", counterpartyIban: "LT607300010012345678", paymentDesc: "to LT607300010012345678" }),
    ]);
    const [t] = masked.transactions;
    expect(t.counterpartyIban).toBe("IBAN_1");
    expect(t.paymentDesc).toBe("to IBAN_1");
    expect(masked.summary.counterparties[0]).toMatchObject({ key: "IBAN_1", name: "IBAN_1" });
    expect([...tokenMap.entries()].map(([t]) => t)).toEqual(["IBAN_1"]);
  });

  it("leaves empty names and the unknown-counterparty placeholder alone", () => {
    const { masked, tokenMap } = maskTransactions([tx({ counterpartyName: "", counterpartyIban: null, paymentDesc: "-" })]);
    expect(masked.transactions[0]).toMatchObject({ counterpartyName: "", counterpartyIban: null, paymentDesc: "-" });
    expect(masked.summary.counterparties[0].key).toMatch(/^\(unknown, row \d+\)$/);
    expect(tokenMap.size).toBe(0);
  });
});

describe("payment_desc (allow-list)", () => {
  it("keeps allowed words and redacts every other word, keeping punctuation", () => {
    const { out } = maskDescs(["Loan from Petras Petraitis, thanks!", "for vitamins and supplies"]);
    expect(out).toEqual([`Loan from ${REDACTED} ${REDACTED}, thanks!`, "for vitamins and supplies"]);
  });

  it("redacts addresses and words that are also names", () => {
    const { out } = maskDescs(["Rent Gedimino pr. 9-12, Vilnius LT-01103", "Gift from Mark and Grace"]);
    expect(out[0]).toBe(`Rent ${REDACTED} ${REDACTED}. 9-12, ${REDACTED} ${REDACTED}-${REDACTED}`);
    expect(out[1]).toBe(`Gift from ${REDACTED} and ${REDACTED}`);
  });

  it("keeps Lithuanian payment words, with or without diacritics", () => {
    const { out } = maskDescs(["Mokėjimas už prekes ir paslaugas", "saskaita faktura"]);
    expect(out).toEqual(["Mokėjimas už prekes ir paslaugas", "saskaita faktura"]);
  });

  it("redacts names hidden with invisible or full-width characters", () => {
    const { out } = maskDescs(["Loan to Pe​tras", "Loan to Ｐｅｔｒａｓ"]);
    expect(out).toEqual([`Loan to ${REDACTED}`, `Loan to ${REDACTED}`]);
  });

  // One of each kind: bidi isolates, Mongolian vowel separator, word joiner, Arabic letter mark,
  // a tag character, a variation selector, ZWNJ / ZWJ and the Hangul filler (default-ignorable).
  const INVISIBLE_CHARS = ["⁦", "⁧", "⁨", "⁩", "᠎", "⁠", "؜", "\u{E0041}", "️", "‌", "‍", "ㅤ"];

  it.each(INVISIBLE_CHARS.map((c) => [`U+${c.codePointAt(0)!.toString(16).toUpperCase()}`, c]))(
    "masks a name of allowed words split by an invisible character (%s)",
    (_, c) => {
      const { out, masked, tokenMap } = maskDescs([`Goods from Sun${c}rise`, `Gift to Sun${c}day Trading`], ["Sunrise UAB", "Sunday Trading"]);
      expect(out).toEqual(["Goods from COMPANY_1", "Gift to PERSON_1"]);
      expect(findLeaks(masked, tokenMap)).toEqual([]);
    },
  );

  it.each([["U+2066", "⁦"], ["U+E0020", "\u{E0020}"], ["U+061C", "؜"]])(
    "masks a name whose words an invisible character joins in the name column, written with a space or without (%s)",
    (_, c) => {
      const { out, masked, tokenMap } = maskDescs(
        ["Payment to Home Garden for goods", "Smart Pay top up", "Fast Food invoice", "HomeGarden order"],
        [`Home${c}Garden UAB`, `Smart${c}Pay UAB`, `Fast${c}Food UAB`],
      );
      expect(out).toEqual(["Payment to COMPANY_1 for goods", "COMPANY_2 top up", "COMPANY_3 invoice", "COMPANY_1 order"]);
      expect(checkLeaks(masked, tokenMap).kinds).toEqual([]);
      // The leak check finds both spellings on its own.
      expect(findLeaks("Payment to Home Garden", tokenMap)).toEqual([`Home${c}Garden UAB`]);
      expect(findLeaks("Payment to HomeGarden", tokenMap)).toEqual([`Home${c}Garden UAB`]);
    },
  );

  it("replaces a counterparty name with the same token as the name column (case and diacritics ignored)", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Žydrūnas Šimkus", paymentDesc: "Loan return to ZYDRUNAS simkus, thanks" }),
    ]);
    const [t] = masked.transactions;
    expect(t.counterpartyName).toMatch(/^PERSON_\d+$/);
    expect(t.paymentDesc).toBe(`Loan return to ${t.counterpartyName}, thanks`);
  });

  it("registers every name first: an earlier row's description gets a later row's token, numbered in row order", () => {
    const run = () =>
      maskTransactions([
        tx({ counterpartyName: "Ivan Petrov", paymentDesc: "Loan to Sunday Gold" }),
        tx({ counterpartyName: "Sunday Gold", paymentDesc: "Loan return" }),
        tx({ counterpartyName: "Jonas Jonaitis", paymentDesc: "Gift from Ivan" }),
      ]).masked;
    const first = run();
    expect(first.transactions.map((t) => t.counterpartyName)).toEqual(["PERSON_1", "PERSON_2", "PERSON_3"]);
    expect(first.transactions.map((t) => t.paymentDesc)).toEqual(["Loan to PERSON_2", "Loan return", "Gift from PERSON_1"]);
    // Same input, same tokens.
    const second = run();
    expect(second.transactions.map((t) => [t.counterpartyName, t.paymentDesc])).toEqual(
      first.transactions.map((t) => [t.counterpartyName, t.paymentDesc]),
    );
  });

  it("replaces a name that belongs to another row's counterparty", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov" }),
      tx({ counterpartyName: "UAB Baltijos Prekyba", paymentDesc: "Refund for Ivan Petrov" }),
    ]);
    expect(masked.transactions[1].paymentDesc).toBe(`Refund for ${nameTokenAt(masked, 0)}`);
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

  it("masks the core name and long words of a company with the company token", () => {
    const companies = ["UAB Baltijos Prekyba", "Vitalis Supply s.r.o."];
    const { out, masked } = maskDescs(
      ["Payment to Baltijos Prekyba", "Baltijos invoice", "to baltijos prekyba ltd.", "for Vitalis Supply", "supply of goods"],
      companies,
    );
    const baltijos = nameTokenAt(masked, 0);
    const vitalis = nameTokenAt(masked, 1);
    expect(out).toEqual([
      `Payment to ${baltijos}`,
      `${baltijos} invoice`,
      `to ${baltijos} ltd.`,
      `for ${vitalis}`,
      // "supply" is an allowed word: on its own it identifies nobody, so it is kept.
      "supply of goods",
    ]);
  });

  it("masks an ATM ID as a whole value", () => {
    const { out, masked } = maskDescs(["Cash ATM 3703838", "atm3703838", "terminal 3703838"], ["ATM3703838"]);
    const atm = nameTokenAt(masked, 0);
    // The bare digits are not the ATM ID; as a long number they are redacted anyway.
    expect(out).toEqual([`Cash ATM ${REDACTED}`, atm, `terminal ${REDACTED}`]);
  });

  it("does not mask a short ATM ID's digits elsewhere", () => {
    const { out, masked } = maskDescs(["Order 12 pcs", "cash at ATM12"], ["ATM12"]);
    expect(out).toEqual(["Order 12 pcs", `cash at ${nameTokenAt(masked, 0)}`]);
  });

  it("replaces an IBAN (spaced, dotted or dashed) with the same token as the IBAN column", () => {
    const { masked } = maskTransactions([
      tx({
        counterpartyIban: "LT607300010012345678",
        paymentDesc: "to LT60 7300 0100 1234 5678, LT60.7300.0100.1234.5678 or LT60-7300-0100-1234-5678 please",
      }),
    ]);
    const [t] = masked.transactions;
    expect(t.paymentDesc).toBe(`to ${t.counterpartyIban}, ${t.counterpartyIban} or ${t.counterpartyIban} please`);
  });

  it("masks emails, phones and reference numbers with typed tokens", () => {
    const { out, tokenMap } = maskDescs(["Contact ana.k@example.com or +370 612 34567, Invoice 2231, Order #4821"]);
    expect(out[0]).toBe("Contact EMAIL_1 or PHONE_1, Invoice REF_1, Order #REF_2");
    expect([...tokenMap.entries()].map(([, v]) => v)).toEqual(["ana.k@example.com", "+370 612 34567", "2231", "4821"]);
  });

  it("treats a number shortly after a reference keyword as the reference", () => {
    const { out } = maskDescs(["Contract no. A1234 and invoice INV-2231.", "Order 2 pcs"]);
    expect(out).toEqual(["Contract no. REF_1 and invoice INV-REF_2.", "Order 2 pcs"]);
  });

  it("gives the same reference or email the same token", () => {
    const { out } = maskDescs(["Invoice 2231 from A@B.co", "invoice 2231 again A@b.CO"]);
    expect(out[0]).toBe("Invoice REF_1 from EMAIL_1");
    expect(out[1]).toBe("invoice REF_1 again EMAIL_1");
  });

  it("masks card numbers with or without separators", () => {
    const { out } = maskDescs(["Card 4111 1111 1111 1111, 4111111111111111 and 4111-1111-1111-1111", "card 3782 822463 10005"]);
    expect(out[0]).toBe("Card CARD_1, CARD_1 and CARD_1");
    expect(out[1]).toBe("card CARD_2");
  });

  it("redacts personal codes, unknown account numbers and long digit groups", () => {
    const { out } = maskDescs(["code 39001010001", "to 1234567890 and 12345", "code 390 010 100 01 and 6123 4567"]);
    expect(out).toEqual([
      `code ${REDACTED}`,
      `to ${REDACTED} and ${REDACTED}`,
      `code ${REDACTED} and ${REDACTED}`,
    ]);
  });

  it("uses the column's token for a known account number in the text", () => {
    const { masked } = maskTransactions([tx({ counterpartyIban: "217683821073", paymentDesc: "from 217683821073" })]);
    expect(masked.transactions[0].paymentDesc).toBe(`from ${masked.transactions[0].counterpartyIban}`);
  });

  it("keeps dates written with a month name, although month names alone that are names are redacted", () => {
    const dates = ["15 Jan 2026", "15 January 2026", "Jan 15, 2026", "Jan 15 2026", "January 2026", "1 May 2026"];
    const { out } = maskDescs(dates.map((d) => `Rent for ${d}`));
    expect(out).toEqual(dates.map((d) => `Rent for ${d}`));
    expect(maskDescs(["Gift from Jan", "Gift from May and James"]).out).toEqual([
      `Gift from ${REDACTED}`,
      `Gift from ${REDACTED} and ${REDACTED}`,
    ]);
  });

  it("does not keep a surname through the plural rule", () => {
    // "weeks" is kept on purpose (KEEP_DESPITE_NAME); "wells" is not.
    expect(maskDescs(["2 weeks rent to Wells"]).out[0]).toBe(`2 weeks rent to ${REDACTED}`);
    expect(maskDescs(["flowers for Waters"]).out[0]).toBe(`flowers for ${REDACTED}`);
  });

  it("keeps strict dates and numbers of at most 4 digits", () => {
    // Separate numbers are kept apart by words; numbers joined only by separators count as one.
    const text = "Paid 45.20 EUR on 2026-08-02, then 4500 or 1.5 or 4 500 on 02.08.2026 or 02/08/2026 and 2026-08-02 08:30, Invoice 500 EUR";
    const t = tx({ paymentDesc: text, amount: 4500, counterpartyName: "Ana Kask" });
    const { masked } = maskTransactions([t]);
    expect(masked.transactions[0].paymentDesc).toBe(text);
    expect(masked.transactions[0].amount).toBe(4500);
    expect(masked.transactions[0].date).toBe(toPayloadDate(t.date));
  });

  it("masks the payment type with the same allow-list", () => {
    const { masked } = maskTransactions([
      tx({ paymentType: "ATM_withdrawal" }),
      tx({ paymentType: "card_payment" }),
      tx({ paymentType: "transfer Petrauskas" }),
    ]);
    expect(masked.transactions.map((t) => t.paymentType)).toEqual(["ATM_withdrawal", "card_payment", `transfer ${REDACTED}`]);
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
    ["call 861 234 567 now", "call PHONE_1 now"],
    ["call 800 123 456 now", "call PHONE_1 now"],
  ])("masks %s", (text, expected) => {
    expect(maskDescs([text]).out[0]).toBe(expected);
  });

  it("redacts numbers without a recognised phone format", () => {
    expect(maskDescs(["call 370 612 34567"]).out[0]).toBe(`call ${REDACTED}`);
  });

  it("gives the same number the same token and different numbers different tokens", () => {
    const { out } = maskDescs(["8 612 34567 and 8 612 34567 and 8 612 34568"]);
    expect(out[0]).toBe("PHONE_1 and PHONE_1 and PHONE_2");
  });

  it("leaves short amounts and dates untouched", () => {
    const text = "Paid 4 500 and 8 500 on 2026-08-02 and 2026-08-02 08:30, 02.08.2026 08:30";
    expect(maskDescs([text]).out[0]).toBe(text);
  });
});

describe("explicit payload fields", () => {
  it("drops fields that are not in the masked types", () => {
    const t = { ...tx({ counterpartyName: "Ivan Petrov" }), secretNote: "Ivan Petrov, LT607300010012345678" } as Transaction;
    const summary = buildCounterpartySummary([t]);
    const extraSummary = { ...summary, holderName: "Ivan Petrov" } as Summary;
    const extraFlag = {
      id: "F4", severity: "yellow", reason: "x", rowNumbers: [2], counterpartyKey: null, note: "Ivan",
      reasonTemplate: "keyword", reasonParams: { keywords: ["loan"], hidden: "Ivan" },
    } as unknown as Flag;
    const { masked } = maskCase([t], extraSummary, [extraFlag]);
    const keys = allKeys(masked);
    for (const extra of ["secretNote", "holderName", "note", "hidden"]) expect(keys.has(extra), extra).toBe(false);
    expect(hasWord(JSON.stringify(masked), "Ivan")).toBe(false);
  });

  it("redacts currency and country values that are not codes", () => {
    const { masked } = maskTransactions([tx({ currency: "Ivan Petrov", counterpartyCountry: "Vilnius" })]);
    expect(masked.transactions[0]).toMatchObject({ currency: REDACTED, counterpartyCountry: REDACTED });
  });

  it("keeps flag reasons, limits keywords to AML keywords and masks flag keys", () => {
    const transactions = [
      tx({ counterpartyName: "Ivan Petrov", counterpartyCountry: "RU", amount: 900 }),
      tx({ counterpartyName: "Rasa K.", paymentDesc: "crypto loan" }),
    ];
    const flags = computeFlags(transactions);
    const injected: Flag = {
      id: "F5", severity: "yellow", reason: "r", rowNumbers: [1], counterpartyKey: "nobody", keywords: ["loan", "Ivan"],
      reasonTemplate: "keyword", reasonParams: { keywords: ["loan"] },
    };
    const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), [...flags, injected]);
    expect(masked.flags.slice(0, flags.length).map((f) => f.reason)).toEqual(flags.map((f) => f.reason));
    // Every real flag key is a token (or null for account-level flags); the injected one is redacted.
    const realFlags = masked.flags.slice(0, flags.length);
    expect(realFlags.some((f) => f.counterpartyKey !== null)).toBe(true);
    expect(realFlags.every((f) => f.counterpartyKey === null || /^[A-Z]+_\d+$/.test(f.counterpartyKey))).toBe(true);
    expect(masked.flags.at(-1)).toMatchObject({ counterpartyKey: REDACTED, keywords: ["loan"] });
    const keyword = masked.flags.find((f) => f.id === "F5" && f.rowNumbers[0] === transactions[1].rowNumber)!;
    expect(keyword.keywords).toEqual(["crypto", "loan"]);
    expect(keyword.counterpartyKey).toBe(masked.transactions[1].counterpartyName);
  });

  it("masks excluded (rejected / in progress) rows and account-level flags", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "Ivan Petrov", paymentStatus: "rejected", paymentDesc: "Loan to Ivan" }),
    ]);
    expect(masked.summary.excluded[0]).toMatchObject({ counterpartyName: "PERSON_1", paymentDesc: "Loan to PERSON_1" });
    expect(hasWord(JSON.stringify(masked.summary), "Ivan")).toBe(false);
  });
});

describe("currency never leaks", () => {
  it("drops a currency cell that is not a code everywhere in the payload, also in flag reasons", () => {
    const { masked } = maskTransactions([
      tx({ currency: "PETRAITIS", paymentStatus: "rejected" }),
      tx({ currency: "LT12 3456", counterpartyCountry: "RU" }),
    ]);
    const json = JSON.stringify(masked);
    expect(masked.flags.length).toBeGreaterThan(0);
    expect(hasWord(json, "PETRAITIS")).toBe(false);
    expect(hasCompact(json, "LT12 3456")).toBe(false);
  });

  it("keeps valid currency codes, including crypto codes", () => {
    const { masked } = maskTransactions([tx({ currency: "USDT" }), tx({ currency: "EUR" })]);
    expect(masked.transactions.map((t) => t.currency)).toEqual(["USDT", "EUR"]);
  });

  it("adds up totals of redacted currencies instead of dropping one", () => {
    const { masked } = maskTransactions([
      tx({ currency: "XX1", amount: 100, direction: "IN" }),
      tx({ currency: "YY2", amount: 50, direction: "IN" }),
      tx({ currency: "EUR", amount: 10, direction: "IN" }),
    ]);
    expect(masked.summary.totals.inTotals).toEqual({ [REDACTED]: 150, EUR: 10 });
  });
});

describe("digit runs split by separators", () => {
  it.each([
    "389,010,112,34", "861,234,567", "612 345-67", "961 234\t567", "389–010–112", "389_010_112",
    "389:010:112", "389;010;112", "389*010*112", "389|010|112", "389/010/112", "389 010, 112 34",
    "390'010'100'01", "390\u2010010\u2010100\u201001", "390\u2011010\u2011100\u201101", "390—010—100—01",
    "390−010−100−01", "390·010·100·01", "390+010+100+01", "390\\010\\100\\01", "390~010~100~01",
    "390\u2800010\u2800100\u280001", "390    010    100    01", "390\n\n\n\n010", "390 -- 010 -- 100 -- 01",
    "A39 001 010",
  ])("redacts %j as one number", (number) => {
    expect(maskDescs([`code ${number} end`]).out[0]).toBe(`code ${REDACTED} end`);
  });

  it("keeps short groups and times", () => {
    const text = "items 12-15 and 2 or 3, paid 45.20 at 08:30";
    expect(maskDescs([text]).out[0]).toBe(text);
  });

  it("gives a known account number the column's token, whatever the separators", () => {
    const { masked } = maskTransactions([tx({ counterpartyIban: "61234567", paymentDesc: "call 61,234,567 or 612 345-67" })]);
    const [t] = masked.transactions;
    expect(t.paymentDesc).toBe(`call ${t.counterpartyIban} or ${t.counterpartyIban}`);
  });

  it("is found by the leak check as a known value or as a long number", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyIban: "61234567" })]);
    expect(checkLeaks({ d: "call 61,234,567" }, tokenMap)).toMatchObject({ values: ["61234567"], kinds: ["ACCOUNT"] });
    expect(checkLeaks({ d: "code 389,010,112,34" }, new TokenMap())).toMatchObject({ values: ["38901011234"], kinds: ["NUMBER"] });
    expect(checkLeaks({ d: "code 390'010—100\u201101" }, new TokenMap())).toMatchObject({ kinds: ["NUMBER"] });
    expect(checkLeaks({ d: "on 2026-08-02 08:30, 02.08.2026 10:15, paid 45.20 and 1 234" }, new TokenMap())).toEqual({
      values: [],
      kinds: [],
      locations: [],
    });
  });
});

describe("token-shaped text in the input", () => {
  it("is redacted by the masker", () => {
    const { out } = maskDescs(["see PERSON_1 and ID_39001010001", "ref person_2, IBAN_121000011101001000"]);
    expect(out).toEqual([`see ${REDACTED} and ${REDACTED}`, `ref ${REDACTED}, ${REDACTED}`]);
  });

  it("is not removed by the leak check unless this run issued it", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyIban: "LT607300010012345678" })]);
    expect([...tokenMap.entries()].map(([t]) => t)).toEqual(["IBAN_1"]);
    expect(checkLeaks({ d: "to IBAN_1" }, tokenMap)).toMatchObject({ values: [], kinds: [], locations: [] });
    expect(checkLeaks({ d: "ID_39001010001" }, tokenMap).kinds).toEqual(["NUMBER"]);
    expect(checkLeaks({ d: "IBAN_121000011101001000" }, tokenMap).kinds).toEqual(["NUMBER"]);
  });
});

describe('"(unknown, row N)"', () => {
  it("is kept only where lib/flags.ts generated it", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyName: "" }),
      tx({ counterpartyName: "(unknown, row 5)" }),
      tx({ paymentDesc: "(unknown, row 8612345)" }),
    ]);
    const [generated, named, desc] = masked.transactions;
    expect(generated.counterpartyName).toBe("");
    expect(named.counterpartyName).toMatch(/^PARTY_\d+$/);
    expect(hasCompact(desc.paymentDesc, "8612345")).toBe(false);
    const keys = masked.summary.counterparties.map((cp) => cp.key);
    // Rows 1 and 3 have no name and no IBAN, so their generated keys stay; row 2's name is masked.
    expect(keys.filter((k) => k.startsWith("(unknown"))).toEqual([
      `(unknown, row ${generated.rowNumber})`,
      `(unknown, row ${desc.rowNumber})`,
    ]);
  });
});

describe("numbers in descriptions", () => {
  it.each(["Loan 5000 EUR", "paid €500", "45.20 EUR", "dose 2.5 mg", "x100", "250mg", "items 12-15", "since 2026"])(
    "keeps a number with at most 4 digits: %s",
    (text) => {
      expect(maskDescs([text]).out[0]).toBe(text);
    },
  );

  it("redacts a number with 5 or more digits, even next to a currency or a unit, and never makes it a phone", () => {
    expect(
      maskDescs(["EUR 12000", "0.00012345 BTC", "1 234 567,89 EUR", "paid 4,500.00", "dose 12345 mg", "call 8.612.34567"]).out,
    ).toEqual([`EUR ${REDACTED}`, `${REDACTED} BTC`, `${REDACTED} EUR`, `paid ${REDACTED}`, `dose ${REDACTED} mg`, `call ${REDACTED}`]);
  });

  it("does not let a currency or unit pull more digits into a kept number", () => {
    expect(maskDescs(["EUR 39 001 010 100", "39 001 EUR 010 100", "x12 345 678", "2 pcs 390 010"]).out).toEqual([
      `EUR ${REDACTED}`,
      `${REDACTED} EUR ${REDACTED}`,
      REDACTED,
      `2 pcs ${REDACTED}`,
    ]);
  });
});

describe("reference numbers", () => {
  it.each([
    ["Invoice 123", /^Invoice REF_\d+$/],
    ["Order 12-345", /^Order REF_\d+$/],
    ["contract 12 34 56", /^contract REF_\d+$/],
    ["Order #48", /^Order #REF_\d+$/],
    ["paid #7", /^paid #REF_\d+$/],
    ["paid #4,500.00", /^paid #REF_\d+$/],
    ["ref 7", /^ref REF_\d+$/],
    ["Invoice no. 5", /^Invoice no\. REF_\d+$/],
    ["Nr. 2026118", /^Nr\. REF_\d+$/],
    ["Invoice 2026", /^Invoice REF_\d+$/],
    ["Invoice 4,500.00", /^Invoice REF_\d+$/],
    ["INV-20250312-01", /^INV-REF_\d+$/],
    ["Ref 2025.03.12", /^Ref REF_\d+$/],
    ["Order 1234567 USD", /^Order REF_\d+ USD$/],
    ["Order 12345 pcs", /^Order REF_\d+ pcs$/],
    ["Sąskaita 118", /^Sąskaita REF_\d+$/],
    ["pagal užsakymą 12", /^pagal užsakymą REF_\d+$/],
    ["sutartis 7", /^sutartis REF_\d+$/],
  ])("masks any number after a reference keyword: %s", (text, expected) => {
    expect(maskDescs([text]).out[0]).toMatch(expected);
  });

  it("keeps a standalone strict date after a reference keyword as a date", () => {
    const texts = ["Order 03/2026", "Contract no. 2023-11", "Invoice 2026-08-02", "Invoice 15 Jan 2026", "Ref 02.08.2026 paid"];
    const { out, tokenMap } = maskDescs(texts);
    expect(out).toEqual(texts);
    expect([...tokenMap.entries()].map(([t]) => t).filter((t) => t.startsWith("REF_"))).toEqual([]);
  });

  it("masks a number right after a date that follows a reference keyword", () => {
    // Space, no-break space, ideographic space and line separator all end a run the same way.
    const SEPARATORS = [" ", String.fromCharCode(0xa0), String.fromCharCode(0x3000), String.fromCharCode(0x2028)];
    const cases: [string, RegExp][] = [
      ["Invoice 2026-03 0042", /^Invoice 2026-03 REF_\d+$/],
      ["INV-2026-03-15 0042", /^INV-2026-03-15 REF_\d+$/],
      ["Contract 2026-03-15 12:30 0042", /^Contract 2026-03-15 12:30 REF_\d+$/],
      ["Order 15.03.2026 12 34", /^Order 15\.03\.2026 REF_\d+$/],
      ...SEPARATORS.map((sep): [string, RegExp] => [`Invoice 2026-03-15${sep}0042`, new RegExp(`^Invoice 2026-03-15${sep.normalize("NFKC")}REF_[0-9]+$`)]),
    ];
    const { out, masked, tokenMap } = maskDescs([...cases.map(([text]) => text), "Order 03/2026 2 pcs", "Invoice 2026-03-15 for 0042"]);
    cases.forEach(([text, expected], i) => expect(out[i], JSON.stringify(text)).toMatch(expected));
    // A short quantity with a unit stays; a word in between ends the window.
    expect(out.slice(cases.length)).toEqual(["Order 03/2026 2 pcs", "Invoice 2026-03-15 for 0042"]);
    expect(checkLeaks(masked, tokenMap).kinds).toEqual([]);
  });

  it("does not turn the same date elsewhere into a leak", () => {
    const { masked, tokenMap } = maskDescs(["Order 2026-03-15", "Paid on 2026-03-15", "Contract 03/2026", "Rent 03/2026"]);
    expect(masked.transactions.map((t) => t.paymentDesc)).toEqual(["Order 2026-03-15", "Paid on 2026-03-15", "Contract 03/2026", "Rent 03/2026"]);
    expect(checkLeaks(masked, tokenMap).kinds).toEqual([]);
  });

  it("keeps a short amount with a currency or a short quantity with a unit, and a number that does not follow the keyword", () => {
    const texts = ["Order 2 pcs", "Order 1.5 kg", "Invoice 500 EUR", "Invoice €500", "Sutartis Nr. 4821 EUR", "Invoice for 2026"];
    expect(maskDescs(texts).out).toEqual(texts);
  });
});

describe("dates and years", () => {
  it.each([
    "Rent for 2026", "Rent 03/2026", "rent 08.2026", "salary 2026-08", "on 2026-08-02", "on 2026-08-02 08:30",
    "on 02.08.2026", "on 02/08/2026", "on 15 Jan 2026", "on 15 January 2026", "since January 2026", "on Jan 15, 2026",
    "since 1990",
  ])("keeps %s", (text) => {
    expect(maskDescs([text]).out[0]).toBe(text);
  });

  it("redacts other date formats as long numbers", () => {
    expect(maskDescs(["paid 01/15/2026", "on 2026.08.02", "on 20260802"]).out).toEqual([
      `paid ${REDACTED}`,
      `on ${REDACTED}`,
      `on ${REDACTED}`,
    ]);
  });

  it("treats a date joined to more digits by punctuation as one number: REF after a keyword, else [REDACTED]", () => {
    const { out } = maskDescs([
      "Payment 2026-03-0042", "Paid 15.03.2026.4821", "0042/03/2026",
      "Invoice 2026-03-0042", "Invoice 15.03.2026.4821", "FV 0042/03/2026", "SF 2026-03-0042", "faktūra 2026-03-0042", "Faktura 0042/03/2026",
    ]);
    expect(out.slice(0, 3)).toEqual([`Payment ${REDACTED}`, `Paid ${REDACTED}`, REDACTED]);
    expect(out.slice(3)).toEqual([
      expect.stringMatching(/^Invoice REF_\d+$/), expect.stringMatching(/^Invoice REF_\d+$/), expect.stringMatching(/^FV REF_\d+$/),
      expect.stringMatching(/^SF REF_\d+$/), expect.stringMatching(/^faktūra REF_\d+$/), expect.stringMatching(/^Faktura REF_\d+$/),
    ]);
  });

  it("keeps dates that whitespace separates from other digits", () => {
    const texts = ["Rent 01/2026, 02/2026", "paid 02.08.2026 500 EUR", "paid 500 EUR on 02.08.2026", "on 2026-08-02 08:30 1234"];
    expect(maskDescs(texts).out).toEqual(texts);
  });

  it.each(["born 14.05.2024", "DOB: 2024-05-14", "date of birth 14 May 2024", "gim. 2024-05-14", "gimusi 14/05/2024", "Gimęs 14.05.2024", "born in 2024", "born 05/2024", "dob May 2024"])(
    "redacts every number within 5 words after a birth keyword: %s",
    (text) => {
      const out = maskDescs([text]).out[0];
      expect(out).toMatch(/\[REDACTED\]$/);
      expect(out).not.toMatch(/\d/);
    },
  );

  it("counts the birth window in words", () => {
    // born | on(1) the(2) 14(3) of(4) the(5) | year(6) 2020(7) is outside the window and kept.
    expect(maskDescs(["born on the 14 of the year 2020"]).out[0]).toBe(`${REDACTED} on the ${REDACTED} of the year 2020`);
  });

  it("redacts a full date more than 5 years before the earliest transaction", () => {
    // Transactions are dated 2026-08-02, so the limit is 2021-08-02.
    expect(maskDescs(["paid 14.05.1990", "paid 1990-05-14", "paid 14.05.2023", "paid 2021-08-02", "paid 2021-08-01", "paid 14 May 1990"]).out).toEqual([
      `paid ${REDACTED}`,
      `paid ${REDACTED}`,
      "paid 14.05.2023",
      "paid 2021-08-02",
      `paid ${REDACTED}`,
      `paid ${REDACTED}`,
    ]);
  });
});

describe("units", () => {
  it.each(["Anavar 10mg x100", "dose 2.5 mg", "dose 0.5 ml", "dose 1500 mg", "dose 250 μg", "dose 20ug", "100x", "2 tabs", "5 caps", "3 amps", "10 cc", "dose 1234kg", "Growth hormone 36iu"])(
    "keeps %s",
    (text) => {
      expect(maskDescs([text]).out[0]).toBe(text);
    },
  );

  it("keeps the micro sign unit (written as the identical Greek mu after normalising)", () => {
    expect(maskDescs(["dose 250 µg"]).out[0]).toBe("dose 250 μg");
  });

  it("redacts numbers that are too long for their unit, and a lone x", () => {
    expect(maskDescs(["code 9876x", "code x4321", "dose 12345mg", "dose 2.5555 ml", "x 100"]).out).toEqual([
      `code ${REDACTED}`,
      `code ${REDACTED}`,
      `dose ${REDACTED}`,
      `dose ${REDACTED} ml`,
      `${REDACTED} 100`,
    ]);
  });
});

describe("counterparty names", () => {
  it("made only of generic payment terms are masked in their fields but kept in other text", () => {
    const transactions = [
      tx({ counterpartyName: "Cash", paymentDesc: "Cash deposit at branch" }),
      tx({ counterpartyName: "Transfer", paymentType: "transfer", counterpartyCountry: "RU" }),
      tx({ counterpartyName: "ATM withdrawal", isAtm: true, counterpartyCountry: "RU" }),
      tx({ counterpartyName: "Top up", paymentDesc: "top up" }),
      tx({ counterpartyName: "Ivan Petrov", paymentDesc: "Cash from Ivan" }),
    ];
    const { masked, tokenMap } = maskTransactions(transactions);
    expect(genericCounterpartyNames(transactions)).toEqual(["Cash", "Transfer", "ATM withdrawal", "Top up"]);
    expect(masked.transactions.map((t) => t.counterpartyName)).toEqual(["PARTY_1", "PARTY_2", "PARTY_3", "PARTY_4", "PERSON_1"]);
    expect(masked.transactions[0].paymentDesc).toBe("Cash deposit at branch");
    expect(masked.transactions[1].paymentType).toBe("transfer");
    expect(masked.transactions[3].paymentDesc).toBe("top up");
    expect(masked.transactions[4].paymentDesc).toBe("Cash from PERSON_1");
    expect(masked.flags.some((f) => f.reason.startsWith("ATM withdrawal"))).toBe(true);
    expect(checkLeaks(masked, tokenMap)).toEqual({ values: [], kinds: [], locations: [] });
  });

  it.each([
    ["Sunday Gold", "Loan return to Sunday Gold"],
    ["Solar Energy UAB", "Invoice payment to Solar Energy UAB for panels"],
    ["Royal Bear", "Gift for royal bear"],
    ["Israel Cash", "Rent Israel Cash"],
  ])("made of other ordinary words (%s) are masked as a full phrase everywhere", (name, desc) => {
    const { masked, tokenMap } = maskTransactions([tx({ counterpartyName: name, paymentDesc: desc })]);
    const [t] = masked.transactions;
    expect(t.paymentDesc).toContain(t.counterpartyName);
    expect(hasWord(t.paymentDesc, name)).toBe(false);
    expect(checkLeaks(masked, tokenMap)).toEqual({ values: [], kinds: [], locations: [] });
    // And the leak check looks for them as a phrase.
    expect(checkLeaks({ d: desc }, tokenMap).values).toEqual([name]);
  });

  it("made of ordinary words are matched as whole words by the leak check", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "Market" })]);
    expect(checkLeaks({ d: "supermarket deals" }, tokenMap).values).toEqual([]);
    expect(checkLeaks({ d: "paid the market" }, tokenMap).values).toEqual(["Market"]);
  });
});

describe("lowercase IBANs", () => {
  it("get the IBAN token, also the column's token when the IBAN is known", () => {
    const { masked } = maskTransactions([
      tx({ counterpartyIban: "LT607300010012345678", paymentDesc: "to lt607300010012345678 or de89370400440532013000" }),
    ]);
    const [t] = masked.transactions;
    expect(t.paymentDesc).toBe(`to ${t.counterpartyIban} or IBAN_2`);
  });
});

describe("raw input values never reach the payload (checked without findLeaks)", () => {
  // Reads each CSV itself and checks the serialized payload directly, so a value the masker never
  // recognised (and so never put in the token map) still fails the test. It does not use the
  // masker's allow-list or patterns: only the small word list and strict date pattern below.
  const FILES: [string, ...string[]][] = [
    ["sample-data/demo-case-1-pass-through-uae.csv", "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"],
    ["sample-data/demo-case-2-online-pharma-funnel.csv", "..", "..", "sample-data", "demo-case-2-online-pharma-funnel.csv"],
    ["fixtures/messy-case.csv", "fixtures", "messy-case.csv"],
  ];

  /** Words in these files that may stay in the payload (folded). Reviewed by hand; keep it small. */
  const TEST_ALLOWED = new Set(
    `a and at atm card cash code consulting el for from gift groceries growth hgh hormone invoice loan mail
     mob nr nuoma on or order paid pastas paskolos payment pen pervedimas grazinimas faktura saskaita return
     see services supplies tel terminal testosterone enanthate anavar clenbuterol tren to transfer uz vitamins
     withdrawal call eur uab sro s r o supply mg mcg iu x`.split(/\s+/),
  );
  /**
   * Valid numeric strict dates (month 1-12, day 1-31, year 1900-2099) that stand alone: no digit
   * joined to them by punctuation without whitespace. Removed before looking for numbers.
   */
  const Y = String.raw`(?:19|20)\d\d`;
  const MM = String.raw`(?:0[1-9]|1[0-2])`;
  const DD = String.raw`(?:0[1-9]|[12]\d|3[01])`;
  const M = String.raw`(?:0?[1-9]|1[0-2])`;
  const D = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
  const STRICT_DATE = new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?<!\d[^\s\p{L}\p{N}]*)` +
      `(?:${Y}-${MM}-${DD}(?: (?:[01]\\d|2[0-3]):[0-5]\\d)?|${D}[./]${M}[./]${Y}|${MM}[/.]${Y}|${Y}-${MM})` +
      String.raw`(?![\p{L}\p{N}])(?![^\s\p{L}\p{N}]*\d)`,
    "gu",
  );
  /** Full numeric dates, for the old-date check: [year, month, day] from YYYY-MM-DD, DD.MM.YYYY or DD/MM/YYYY. */
  const fullDate = (s: string): Date | null => {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    const dmy = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
    if (iso) return new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
    if (dmy) return new Date(Date.UTC(+dmy[3], +dmy[2] - 1, +dmy[1]));
    return null;
  };
  /** Dates written with an English month name, for the birth window ("7 Mar 2024", "May 14, 1990"). */
  const TEXT_DATE = /(?:\d{1,2} )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?: \d{1,2},?)? (?:19|20)\d\d/gi;
  /** Birth keywords and window, as the product rule states them (not read from lib/mask-config.ts). */
  const BIRTH_WORDS = new Set(["born", "dob", "birth", "birthday", "gimes", "gimusi", "gim"]);
  const BIRTH_WINDOW_WORDS = 5;
  const OLD_DATE_YEARS = 5;
  const UNIT_WORD = /^(?:\d{1,4}(?:mg|mcg|iu)|x\d{1,3})$/;

  /** Values from the name, IBAN, description, payment type and country cells that must not appear. */
  function rawIdentifiers(csv: string) {
    const rows = Papa.parse<string[]>(csv, { delimitersToGuess: [",", ";"], skipEmptyLines: true }).data;
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const cell = (row: string[], name: string) => (row[header.indexOf(name)] ?? "").trim();
    const words = new Set<string>();
    const numbers = new Set<string>();
    const addWords = (text: string) => {
      for (const w of text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
        if (/^\d+$/.test(w) || UNIT_WORD.test(fold(w)) || TEST_ALLOWED.has(fold(w))) continue;
        // Words under 3 letters ("LT", "W") are also country codes or initials elsewhere in the payload,
        // and token type names ("PERSON" from a fake "PERSON_1") are part of every real token.
        if (w.replace(/\d/g, "").length < 3 && !/\d/.test(w)) continue;
        if (/^(?:PERSON|COMPANY|PARTY|IBAN|ACCOUNT|ATM|EMAIL|PHONE|CARD|REF|ID)$/i.test(w)) continue;
        words.add(w);
      }
    };
    // Digit groups joined across anything that is not a letter or digit, digits next to letters too.
    const addNumbers = (text: string) => {
      for (const run of text.replace(STRICT_DATE, " date ").match(/\d+(?:[^\p{L}\p{N}]+\d+)*/gu) ?? []) {
        const digits = run.replace(/\D/g, "");
        if (digits.length >= 5) numbers.add(digits);
      }
    };
    // Dates of birth: any date within the birth window after a birth keyword, and any full date at
    // least OLD_DATE_YEARS before the earliest transaction in the file.
    const birthDates = new Set<string>();
    const days = rows.slice(1).map((r) => new Date(`${cell(r, "date").slice(0, 10)}T00:00:00Z`)).filter((d) => !Number.isNaN(d.getTime()));
    const earliest = days.length > 0 ? new Date(Math.min(...days.map((d) => d.getTime()))) : null;
    const oldLimit = earliest && new Date(Date.UTC(earliest.getUTCFullYear() - OLD_DATE_YEARS, earliest.getUTCMonth(), earliest.getUTCDate()));
    const addBirthDates = (text: string) => {
      const words = text.split(/\s+/);
      words.forEach((w, i) => {
        if (!BIRTH_WORDS.has(fold(w).replace(/[^\p{L}]/gu, ""))) return;
        const window = words.slice(i + 1, i + 1 + BIRTH_WINDOW_WORDS).join(" ");
        for (const d of [...(window.match(STRICT_DATE) ?? []), ...(window.match(TEXT_DATE) ?? [])]) birthDates.add(d);
      });
      for (const d of text.match(STRICT_DATE) ?? []) {
        const day = fullDate(d);
        if (day && oldLimit && day < oldLimit) birthDates.add(d);
      }
    };
    const wholeValues = new Set<string>();
    for (const row of rows.slice(1)) {
      for (const value of [cell(row, "counterparty_name"), cell(row, "counterparty_iban")]) {
        if (value === "" || value === "-") continue;
        wholeValues.add(value);
        addWords(value);
        addNumbers(value);
      }
      const country = cell(row, "counterparty_country");
      if (country !== "" && !/^[A-Za-z]{2}$/.test(country)) wholeValues.add(country);
      for (const column of ["payment_desc", "payment_type"]) {
        const text = cell(row, column);
        for (const email of text.match(/\S+@\S+/g) ?? []) wholeValues.add(email.replace(/[,.;]$/, ""));
        addWords(text.replace(/\S+@\S+/g, " "));
        addNumbers(text);
        addBirthDates(text);
      }
    }
    return { wholeValues, words, numbers, birthDates };
  }

  /** True when `digits` appear in `text`, with any separators between digits (also JSON escapes such as \t) ignored. */
  const hasDigits = (text: string, digits: string) =>
    new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(
      text.replace(/\\[tnrfb]/g, " ").replace(/(?<=\d)[^\p{L}\p{N}]+(?=\d)/gu, ""),
    );

  it("collects the identifiers it checks (demo 1 and the messy fixture)", () => {
    const demo1 = rawIdentifiers(readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8"));
    expect([...demo1.wholeValues]).toEqual(expect.arrayContaining(["Ivan Petrov", "LT121000011101001000", "ATM3703838"]));
    expect([...demo1.words]).toEqual(expect.arrayContaining(["Petrov", "Jonaitis", "Baltijos", "ATM3703838", "Grocery"]));
    expect([...demo1.words]).not.toContain("Loan");
    expect([...demo1.numbers]).toEqual(expect.arrayContaining(["121000011101001000"]));
    const messy = rawIdentifiers(readFileSync(join(__dirname, "fixtures", "messy-case.csv"), "utf8"));
    expect([...messy.wholeValues]).toEqual(expect.arrayContaining(["Kaunas", "siaures.prekyba@example.com"]));
    expect([...messy.words]).toEqual(expect.arrayContaining(["Petrauskas", "Vilnius", "kodas"]));
    expect([...messy.numbers]).toEqual(expect.arrayContaining(["39001010001", "37061234567", "4111111111111111", "01103"]));
    expect([...messy.birthDates].sort()).toEqual(["03.02.2015", "14.05.1990", "2024-05-14", "7 Mar 2024"]);
  });

  it("does not treat invalid or joined date shapes as dates", () => {
    const desc = "a 3900-10-10 b 99/99/1234 c 1390010-10-01 d 2026-03-0042 e 0042/03/2026 f 2026-08-02 08:30 g 02.08.2026 500 EUR";
    const csv = `date,direction,amount,counterparty_name,payment_desc,payment_status\n2026-08-02,IN,1,A,${desc},accepted`;
    const { numbers } = rawIdentifiers(csv);
    expect([...numbers].sort()).toEqual(["0042032026", "13900101001", "2026030042", "39001010", "99991234"]);
  });

  it("finds digits after a word and across any separator", () => {
    expect(hasDigits(JSON.stringify({ d: "Code 39001010001" }), "39001010001")).toBe(true);
    expect(hasDigits(JSON.stringify({ d: "code 390'010\t100—01" }), "39001010001")).toBe(true);
    expect(hasDigits(JSON.stringify({ d: "code 1390010100011" }), "39001010001")).toBe(false);
  });

  it.each(FILES)("%s", (_, ...path) => {
    const csv = readFileSync(join(__dirname, ...path), "utf8");
    const { masked } = maskTransactions(parseTransactionsCsv(csv).transactions);
    const json = JSON.stringify(masked);
    const { wholeValues, words, numbers, birthDates } = rawIdentifiers(csv);
    expect(words.size + numbers.size).toBeGreaterThan(0);
    // Dates of birth: never in the payload, neither as digits nor as written.
    for (const date of birthDates) {
      expect(fold(json).includes(fold(date)), date).toBe(false);
      if (/^[\d./ :-]+$/.test(date)) expect(hasDigits(json, date.replace(/\D/g, "")), date).toBe(false);
    }
    for (const value of wholeValues) {
      const digits = value.replace(/\D/g, "");
      expect(hasWord(json, value) || (digits.length >= 5 && hasDigits(json, digits)), value).toBe(false);
    }
    for (const word of words) expect(hasWord(json, word), word).toBe(false);
    for (const digits of numbers) expect(hasDigits(json, digits), digits).toBe(false);
  });
});

describe("leak check details", () => {
  it("reports where a leak was found, as paths and types only", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "Ivan Petrov" })]);
    const report = checkLeaks({ transactions: [{ paymentDesc: "to Ivan Petrov" }], "code 39001010001": 1 }, tokenMap);
    expect(report.locations).toEqual([
      { path: ["transactions", 0, "paymentDesc"], kinds: ["PERSON"] },
      { path: ["code 39001010001", "(key)"], kinds: ["NUMBER"] },
    ]);
  });

  it("counts digits next to a currency or unit, so nothing hides inside a kept form", () => {
    expect(checkLeaks({ d: "paid 45.20 EUR, dose 2.5 mg x100" }, new TokenMap())).toEqual({ values: [], kinds: [], locations: [] });
    for (const d of ["0.00012345 BTC", "EUR 3900101.0001", "390 g 0101000.1 EUR", "2 pcs 390 010"]) {
      expect(checkLeaks({ d }, new TokenMap()).kinds, d).toEqual(["NUMBER"]);
    }
  });
});

describe("unmask", () => {
  it("restores tokens in the original text", () => {
    const original = tx({
      counterpartyName: "Ivan Petrov",
      counterpartyIban: "LT607300010012345678",
      paymentDesc: "Paid Ivan Petrov at LT607300010012345678, mail a@b.co, +370 612 34567, Invoice 2231, card 4111 1111 1111 1111",
    });
    const { masked, tokenMap } = maskTransactions([original]);
    const [m] = masked.transactions;
    expect(hasWord(m.paymentDesc, "Ivan")).toBe(false);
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

  it("keeps one full stop when a value ending in a full stop is followed by one", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "Vitalis Supply s.r.o." })]);
    expect(unmask("Sent to COMPANY_1. Then COMPANY_1, again COMPANY_1.", tokenMap)).toBe(
      "Sent to Vitalis Supply s.r.o. Then Vitalis Supply s.r.o., again Vitalis Supply s.r.o.",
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

describe("findLeaks / checkLeaks", () => {
  const base = () =>
    maskTransactions([
      tx({ counterpartyName: "Ivan Petrov", counterpartyIban: "AE070331234567890123456", paymentDesc: "Invoice 22315 to Ivan" }),
      tx({ counterpartyName: "Li", paymentDesc: "x" }),
      tx({ counterpartyName: "UAB Šiaurės Prekyba", paymentDesc: "Invoice 2231" }),
      tx({ counterpartyName: "ATM3703838" }),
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

  it("ignores diacritics, full-width and invisible characters", () => {
    const { tokenMap } = base();
    expect(findLeaks("from Siaures Prekyba", tokenMap)).toEqual(["UAB Šiaurės Prekyba"]);
    expect(findLeaks("from Ｐｅｔｒｏｖ", tokenMap)).toEqual(["Ivan Petrov"]);
    expect(findLeaks("from Iv​an Pet­rov", tokenMap)).toContain("Ivan Petrov");
  });

  it("counts a date joined to more digits by punctuation as one number, and keeps standalone dates", () => {
    for (const s of ["Payment 2026-03-0042", "Paid 15.03.2026.4821", "FV 0042/03/2026"]) {
      expect(findLeakTypes({ d: s }, new TokenMap()), s).toEqual(["NUMBER"]);
    }
    for (const s of ["Rent 01/2026, 02/2026", "paid 02.08.2026 500 EUR", "on 2026-08-02 08:30 1234"]) {
      expect(findLeakTypes({ d: s }, new TokenMap()), s).toEqual([]);
    }
  });

  it("removes every format and default-ignorable character before matching", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "Sunrise UAB" }), tx({ counterpartyName: "Sunday Trading" })]);
    for (const c of ["⁦", "⁩", "᠎", "؜", "\u{E0041}", "️", "‍", "ㅤ"]) {
      expect(findLeaks(`from Sun${c}rise`, tokenMap), `U+${c.codePointAt(0)!.toString(16)}`).toEqual(["Sunrise UAB"]);
      expect(findLeaks(`from Sun${c}day Trading`, tokenMap), `U+${c.codePointAt(0)!.toString(16)}`).toEqual(["Sunday Trading"]);
    }
  });

  it("detects a leaked IBAN or ATM ID, also reformatted", () => {
    const { tokenMap } = base();
    expect(findLeaks({ a: ["x", { b: "ae07 0331 2345 6789 0123 456" }] }, tokenMap)).toContain("AE070331234567890123456");
    expect(findLeaks("AE07.0331.2345.6789.0123.456", tokenMap)).toContain("AE070331234567890123456");
    expect(findLeaks("cash at atm 3703838", tokenMap)).toEqual(["ATM3703838"]);
  });

  it("detects leaks in nested keys, arrays, maps and sets", () => {
    const { tokenMap } = base();
    expect(findLeaks({ list: [{ "Ivan Petrov": 1 }] }, tokenMap)).toContain("Ivan Petrov");
    expect(findLeaks(new Map([["k", new Set(["to Petrov"])]]), tokenMap)).toEqual(["Ivan Petrov"]);
  });

  it("matches values shorter than 4 characters as whole words only", () => {
    const { tokenMap } = base();
    expect(findLeaks("Lisbon and Lithuania", tokenMap)).toEqual([]);
    expect(findLeaks("sent to li today", tokenMap)).toContain("Li");
  });

  it("ignores numeric values under 5 digits, which collide with row numbers and amounts", () => {
    const { tokenMap } = base();
    expect([...tokenMap.entries()].map(([, v]) => v)).toContain("2231");
    expect(findLeaks("row 2231 and 2 231", tokenMap)).toEqual([]);
  });

  it("finds a reference number with or without its keyword, as a whole number", () => {
    const { tokenMap } = base();
    expect(findLeaks("Invoice 22315", tokenMap)).toEqual(["22315"]);
    expect(findLeaks("paid 22315 yesterday", tokenMap)).toEqual(["22315"]);
    // A different, longer number is not that reference, but still a long number.
    expect(checkLeaks("EUR 122315", tokenMap)).toMatchObject({ values: ["122315"], kinds: ["NUMBER"] });
  });

  describe("flag reasons", () => {
    const params = {
      outAmount: 12_000_000, currency: "EUR", outRow: 22315, inAmount: 100_000, windowDays: 3,
      inRows: [22314, 22316, 22317, 22318, 22319, 22320, 22321, 22322, 22323, 22324, 22325, 22326], country: "AE", risk: "red",
    } as const;
    const flag = (over: Record<string, unknown> = {}) => {
      const r = { reasonTemplate: "pass-through" as const, reasonParams: { ...params, inRows: [...params.inRows] } };
      return { id: "F2", severity: "red", reason: renderReason(r), rowNumbers: [22315], counterpartyKey: null, ...r, ...over };
    };

    it("skips digit counting for a reason that equals its rendered template", () => {
      const { tokenMap } = base();
      expect(flag().reason).toContain("22315");
      expect(checkLeaks({ flags: [flag()] }, tokenMap).kinds).toEqual([]);
      // The same text anywhere else is checked as usual.
      expect(checkLeaks({ paymentDesc: flag().reason }, tokenMap).kinds).toEqual(["REF", "NUMBER"]);
    });

    it("reports a REASON leak when the text, the template or a parameter does not match", () => {
      const { tokenMap } = base();
      const bad = [
        flag({ reason: `${flag().reason} Invoice 22315` }),
        flag({ reason: "OUT 1.00 EUR" }),
        flag({ reasonTemplate: "unknown" }),
        flag({ reasonParams: { ...params, note: "Ivan Petrov" } }),
        flag({ reasonParams: { ...params, country: "XX" } }),
        flag({ reasonParams: { ...params, outRow: 1.5 } }),
        flag({ reasonParams: { ...params, currency: "Ivan" } }),
        { id: "F2", severity: "red", reason: "see row 2", rowNumbers: [2], counterpartyKey: null },
      ];
      for (const [i, f] of bad.entries()) {
        const report = checkLeaks({ flags: [f] }, tokenMap);
        expect(report.kinds, `case ${i}`).toContain("REASON");
        expect(report.locations, `case ${i}`).toContainEqual({ path: ["flags", 0, "reason"], kinds: expect.arrayContaining(["REASON"]) });
      }
      // A name in a tampered parameter is found too, and a mismatched reason still gets its digits counted.
      expect(checkLeaks({ flags: [bad[3]] }, tokenMap).kinds).toEqual(expect.arrayContaining(["PERSON", "REASON"]));
      expect(checkLeaks({ flags: [bad[0]] }, tokenMap).values).toContain("22315");
    });

    it("reports a rendered reason whose row numbers exceed the input limit", () => {
      const f = flag({});
      const r = {
        reasonTemplate: "pass-through" as const,
        reasonParams: { ...params, outRow: 38001011234, inRows: [39001011235] },
      };
      const report = checkLeaks({ flags: [{ ...f, ...r, reason: renderReason(r) }] }, new TokenMap());
      expect(report.kinds).toEqual(["NUMBER", "REASON"]);
      expect(report.values).toEqual(expect.arrayContaining(["38001011234", "39001011235"]));
    });

    it("lets a large pass-through flag through: its amounts are not identifiers", () => {
      const transactions = [
        tx({ counterpartyName: "Alpha Trading", direction: "IN", amount: 500, date: new Date(Date.UTC(2026, 7, 1)) }),
        tx({ counterpartyName: "Beta Trading", direction: "OUT", amount: 60_000, date: new Date(Date.UTC(2026, 7, 2)) }),
      ];
      const flags = computeFlags(transactions);
      expect(flags.find((f) => f.id === "F2")?.reason).toContain("More was sent than received");
      const { masked, tokenMap } = maskCase(transactions, buildCounterpartySummary(transactions), flags);
      expect(checkLeaks(masked, tokenMap).kinds).toEqual([]);
    });
  });

  it("reports any number with 5 or more digits as a NUMBER leak, also without a token", () => {
    expect(checkLeaks({ paymentDesc: "code 39001010001" }, new TokenMap())).toMatchObject({ values: ["39001010001"], kinds: ["NUMBER"] });
    expect(checkLeaks({ key: "12345" }, new TokenMap()).kinds).toEqual(["NUMBER"]);
    // A long "row" number in a flag reason is not a row reference (row numbers have at most 6 digits).
    const flag = { id: "F2", severity: "red", reason: "see row 39001010001", rowNumbers: [2], counterpartyKey: null };
    expect(checkLeaks({ flags: [flag] }, new TokenMap()).values).toEqual(["39001010001"]);
    // Not leaks: numbers of at most 4 digits and strict dates (its own pattern, not the masker's).
    const clean = "a 1234 b 45.20 c 2026-08-02 08:30 d 02.08.2026 e 02/08/2026 f 03/2026 g 2026-08 h 15 Jan 2026 i Jan 15, 2026 j January 2026";
    expect(checkLeaks({ d: clean }, new TokenMap())).toEqual({
      values: [],
      kinds: [],
      locations: [],
    });
    for (const d of ["12345678.90", "20260802", "2026.08.02", "0.00012345 BTC", "EUR 39 001 010 100", "A39 001 010", "+370 612 34567", "4111 1111 1111 1111"]) {
      expect(checkLeaks({ d }, new TokenMap()).kinds, d).toEqual(["NUMBER"]);
    }
  });

  it("reports a long number that has a token once, under its token type", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyIban: "217683821073" })]);
    expect(checkLeaks("from 217683821073", tokenMap)).toMatchObject({ values: ["217683821073"], kinds: ["ACCOUNT"] });
  });

  it("ignores numbers, dates and booleans in the payload", () => {
    const { tokenMap } = base();
    expect(findLeaks({ n: 22315, d: new Date(), ok: true, nothing: null }, tokenMap)).toEqual([]);
  });

  it("returns values and token types in one pass", () => {
    const { tokenMap } = base();
    const report = checkLeaks({ a: "ae070331234567890123456", b: "to Ivan Petrov", c: "Siaures" }, tokenMap);
    expect(report.kinds).toEqual(["PERSON", "COMPANY", "IBAN"]);
    // One value per identifier: "Ivan Petrov" once, although the name and its words all match.
    expect(report.values.sort()).toEqual(["AE070331234567890123456", "Ivan Petrov", "UAB Šiaurės Prekyba"]);
    expect(findLeakTypes("clean PERSON_1 text", tokenMap)).toEqual([]);
  });
});

describe("performance", () => {
  /** "a", "b", ..., "z", "ba", ...: letters only, so the names are classified as PERSON. */
  const letters = (i: number) => {
    let s = "";
    do {
      s = String.fromCharCode(97 + (i % 26)) + s;
      i = Math.floor(i / 26);
    } while (i > 0);
    return s;
  };

  it("masks and checks 50,000 rows with 5,000 counterparties in under 10 seconds", { timeout: 60_000 }, () => {
    const transactions: Transaction[] = [];
    for (let r = 0; r < 50_000; r++) {
      const i = r % 5_000;
      const name = `Jon${letters(i)} Pet${letters(i)}`;
      const descs = [`Invoice ${10_000 + r} for ${name}`, `Loan return to Jon${letters(i)}`, "Payment for goods 45.20 EUR", `Order #${r}`];
      transactions.push(
        tx({
          rowNumber: r + 2,
          date: new Date(Date.UTC(2026, 0, 1 + (r % 300))),
          direction: r % 2 ? "OUT" : "IN",
          counterpartyName: name,
          counterpartyIban: `LT${10 + (i % 90)}${String(i).padStart(16, "0")}`,
          paymentDesc: descs[r % descs.length],
        }),
      );
    }
    // Summary and flags are built directly: this test times masking, not lib/summary.ts or lib/flags.ts.
    // The flag reasons contain 5-digit row numbers, which must not be mistaken for reference numbers.
    const flags: Flag[] = transactions
      .filter((t) => t.direction === "OUT")
      .map((t) => {
        const r = {
          reasonTemplate: "pass-through" as const,
          reasonParams: {
            outAmount: 100, currency: "EUR", outRow: t.rowNumber, inAmount: 100, windowDays: 3,
            inRows: [t.rowNumber - 1], country: null, risk: null,
          },
        };
        return { id: "F2", severity: "red", ...r, reason: renderReason(r), rowNumbers: [t.rowNumber - 1, t.rowNumber], counterpartyKey: t.counterpartyIban };
      });
    const byKey = new Map<string, Summary["counterparties"][number]>();
    for (const t of transactions) {
      const key = t.counterpartyIban!;
      const cp = byKey.get(key) ?? {
        key, name: t.counterpartyName, country: "LT", paymentTypes: ["transfer"], inCount: 0, inTotals: {},
        outCount: 0, outTotals: {}, firstDate: t.date, lastDate: t.date, flags: [],
      };
      if (t.direction === "IN") cp.inCount++;
      else cp.outCount++;
      byKey.set(key, cp);
    }
    const summary: Summary = {
      counterparties: [...byKey.values()],
      totals: { inCount: 25_000, inTotals: { EUR: 2_500_000 }, outCount: 25_000, outTotals: { EUR: 2_500_000 } },
      excluded: [],
      accountFlags: [],
    };

    const start = performance.now();
    const { masked, tokenMap } = maskCase(transactions, summary, flags);
    const report = checkLeaks(masked, tokenMap);
    const elapsed = performance.now() - start;

    expect(report.values).toEqual([]);
    expect([...tokenMap.entries()].map(([t]) => t).filter((t) => t.startsWith("PERSON_"))).toHaveLength(5_000);
    expect(elapsed).toBeLessThan(10_000);
  });
});

describe("invalid country codes", () => {
  it("are [REDACTED] in the payload, in transactions and in the summary", () => {
    const { masked } = maskTransactions([tx({ counterpartyName: "Ivan Petrov", counterpartyCountry: "JJ" })]);
    expect(masked.transactions[0].counterpartyCountry).toBe(REDACTED);
    expect(masked.summary.counterparties[0].country).toBe(REDACTED);
  });
});

describe("emails that contain a counterparty name", () => {
  it("become one EMAIL token, not split by the name", () => {
    const { out } = maskDescs(["mail siaures.prekyba@example.com or ona.k@example.org"], ["UAB Šiaurės Prekyba", "Ona Kazlauskienė"]);
    expect(out[0]).toBe("mail EMAIL_1 or EMAIL_2");
  });
});

describe("flag reasons (guard)", () => {
  it("never contain a counterparty name, for every flag type", () => {
    const names = ["Ivan Petrov", "UAB Baltijos Prekyba", "Grocery Store 112", "Ona Kazlauskienė"];
    const day = (d: number) => new Date(Date.UTC(2026, 7, d));
    const transactions: Transaction[] = [
      // F1 (high-risk country), F2 (pass-through), F4 (rejected), F5 (keyword)
      tx({ counterpartyName: names[0], counterpartyCountry: "RU", direction: "IN", amount: 1000, date: day(1) }),
      tx({ counterpartyName: names[1], direction: "OUT", amount: 990, date: day(2), paymentDesc: "loan for Ivan Petrov" }),
      tx({ counterpartyName: names[2], paymentStatus: "rejected" }),
      // F3 (many small inbound payers)
      ...Array.from({ length: 25 }, (_, i) => tx({ counterpartyName: `${names[3]} ${String.fromCharCode(65 + i)}.`, direction: "IN", amount: 50, date: day(3) })),
    ];
    const flags = computeFlags(transactions);
    expect(new Set(flags.map((f) => f.id))).toEqual(new Set(["F1", "F2", "F3", "F4", "F5"]));
    const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), flags);
    for (const reason of [...flags, ...masked.flags].map((f) => f.reason)) {
      for (const name of names) {
        for (const word of [name, ...name.split(" ")].filter((w) => w.length >= 3)) {
          expect(hasWord(reason, word), `${word} in "${reason}"`).toBe(false);
        }
      }
    }
  });
});

describe("small coverage gaps", () => {
  it("finds a bare ATM ID in the leak check through its digits", () => {
    const { tokenMap } = maskTransactions([tx({ counterpartyName: "ATM3703838" })]);
    expect(checkLeaks({ d: "terminal 3703838" }, tokenMap)).toMatchObject({ values: ["ATM3703838"], kinds: ["ATM"] });
  });

  it("masks payment types and countries in the summary too", () => {
    const { masked } = maskTransactions([tx({ counterpartyName: "Ivan Petrov", paymentType: "transfer Petrauskas", counterpartyCountry: "Kaunas" })]);
    const [cp] = masked.summary.counterparties;
    expect(cp.paymentTypes).toEqual([`transfer ${REDACTED}`]);
    expect(cp.country).toBe(REDACTED);
  });
});

describe("TokenMap is never serialized", () => {
  const secrets = ["Ivan Petrov", "LT121000011101001000"];
  const build = () => {
    const rows = [tx({ counterpartyName: secrets[0], counterpartyIban: secrets[1] })];
    return maskCase(rows, buildCounterpartySummary(rows), computeFlags(rows)).tokenMap;
  };

  it("throws on JSON.stringify, directly and nested, without any value in the message", () => {
    const map = build();
    expect(map.size).toBeGreaterThan(0);
    for (const run of [() => JSON.stringify(map), () => JSON.stringify({ x: map }), () => JSON.stringify([{ deep: { map } }])]) {
      let message = "";
      try {
        run();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe("TokenMap must never be serialized or sent");
      for (const secret of secrets) expect(message).not.toContain(secret);
    }
  });

  it("shows no values through String(), template literals, spread, Object.assign or inspect", () => {
    const map = build();
    const shown = [
      String(map),
      `${map}`,
      map + "",
      JSON.stringify({ ...map }),
      JSON.stringify(Object.assign({}, map)),
      JSON.stringify(Object.entries(map)),
      JSON.stringify(Object.keys(map)),
      inspect(map),
    ].join("\n");
    for (const secret of secrets) expect(shown.toLowerCase()).not.toContain(secret.toLowerCase());
    expect(String(map)).toBe(`[TokenMap: ${map.size} entries]`);
  });
});
