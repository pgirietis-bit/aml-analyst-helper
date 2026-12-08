import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { maskCase, TOKEN_KINDS, type AiPayload } from "../mask";
import { maskConfig, MONTHS, UNITS } from "../mask-config";
import {
  NARRATIVE_LIMITS,
  SERVER_COMPANY_FORMS,
  SERVER_DATE_SOURCE,
  SERVER_MONTHS,
  SERVER_REF_KEYWORDS,
  SERVER_TOKEN_KINDS,
  SERVER_UNITS,
  validateNarrativePayload,
} from "../narrative/validate-payload";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
import type { ClientProfile } from "../types";

const DEMO_FILES = ["demo-case-1-pass-through-uae.csv", "demo-case-2-online-pharma-funnel.csv"];
const PROFILE: ClientProfile = { businessActivity: "Online shop of Jonas Petraitis, LT601010012345678901", riskLevel: "medium", country: "lt" };
const HEADER = "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status";

function maskCsv(csv: string, profile: ClientProfile = PROFILE): AiPayload {
  const transactions = parseTransactionsCsv(csv).transactions;
  return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions), profile).masked;
}
const demo = (file: string) => maskCsv(readFileSync(join(__dirname, "..", "..", "sample-data", file), "utf8"));
/** A mutable deep copy of a masked payload, for tampering. */
const copy = (p: AiPayload) => JSON.parse(JSON.stringify(p));
const errorsOf = (body: unknown) => {
  const r = validateNarrativePayload(body);
  return r.ok ? [] : r.errors;
};

/** Descriptions that exercise every masking rule that keeps something (dates, units, REF, plurals, LT words). */
const TRICKY_DESCRIPTIONS = [
  "Invoice 2231 for consulting services",
  "Order #4821, 2 pcs",
  "Rent 01/2026, 02/2026",
  "paid 02.08.2026 500 EUR",
  "Payment 15 Jan 2026",
  "Payment Jan 15, 2026 for supplies",
  "Invoice 2026-03-15 0042",
  "Testosterone 250mg x10",
  "HGH pen 2.5 mg, vitamins",
  "Loan return to Jonas",
  "Sąskaita nr 12345 už paslaugas",
  "Transfer to LT121000011101001000",
  "Call +370 612 34567 or jonas@example.com",
  "Card 4111 1111 1111 1111 refund",
  "Personal code 39001010000",
  "Born 1985-04-12, salary",
  "Gift card Amazon",
  "Cash deposit ATM",
];

function trickyCsv(): string {
  const rows = TRICKY_DESCRIPTIONS.map(
    (d, i) => `2026-03-${String((i % 27) + 1).padStart(2, "0")},IN,${100 + i},EUR,Jonas Petraitis,LT60101001234567890${i % 10},LT,transfer,"${d}",accepted`,
  );
  return [HEADER, ...rows, `2026-03-28,OUT,90,EUR,ATM3703838,-,RU,ATM,ATM3703838 withdrawal,accepted`].join("\n");
}

describe("validateNarrativePayload accepts what maskCase produces", () => {
  it.each(DEMO_FILES)("%s", (file) => {
    const payload = demo(file);
    const result = validateNarrativePayload(copy(payload));
    expect(result.ok ? [] : result.errors).toEqual([]);
    if (!result.ok) return;
    const rows = [...payload.transactions, ...payload.summary.excluded].map((t) => t.rowNumber);
    expect([...result.value.rowNumbers].sort((a, b) => a - b)).toEqual([...new Set(rows)].sort((a, b) => a - b));
    expect(result.value.tokens.size).toBeGreaterThan(0);
    expect(result.value.insights).toEqual(payload.insights);
    expect(result.value.firedFlags.map((f) => f.rowNumbers)).toEqual(payload.flags.map((f) => f.rowNumbers));
    expect([...result.value.rows.keys()]).toEqual(payload.transactions.map((t) => t.rowNumber));
    for (const t of payload.transactions) expect(result.value.rows.get(t.rowNumber)?.status).toBe(t.paymentStatus);
  });

  it("descriptions with dates, units, references, plurals, Lithuanian words and identifiers", () => {
    expect(errorsOf(copy(maskCsv(trickyCsv())))).toEqual([]);
  });

  it("the messy test fixture", () => {
    const csv = readFileSync(join(__dirname, "fixtures", "messy-case.csv"), "utf8");
    expect(errorsOf(copy(maskCsv(csv)))).toEqual([]);
  });
});

describe("validateNarrativePayload refuses", () => {
  const base = () => copy(demo(DEMO_FILES[0]));

  it("a raw (unmasked) payload built from the original transactions", () => {
    const transactions = parseTransactionsCsv(readFileSync(join(__dirname, "..", "..", "sample-data", DEMO_FILES[0]), "utf8")).transactions;
    const raw = {
      profile: { riskLevel: "medium", country: "LT", businessActivity: "Online shop of Jonas Petraitis" },
      summary: { counterparties: [], totals: { inCount: 0, inTotals: {}, outCount: 0, outTotals: {} }, excluded: [], accountFlags: [] },
      flags: [],
      transactions: transactions.map((t) => ({ ...t, date: t.date.toISOString().slice(0, 10) })),
    };
    const errors = errorsOf(raw);
    expect(errors.some((e) => e.includes("counterpartyName: must be a token"))).toBe(true);
  });

  it("anything that is not a payload object", () => {
    for (const body of [null, "text", 42, [], { profile: {} }]) expect(validateNarrativePayload(body).ok).toBe(false);
  });

  it("an unknown or missing field", () => {
    const p = base();
    p.transactions[0].extra = "x";
    expect(errorsOf(p)).toContain("transactions[0]: has an unknown field");
    const q = base();
    delete q.profile.country;
    expect(errorsOf(q)).toContain("profile: is missing a field");
    const r = base();
    r.tokenMap = {};
    expect(errorsOf(r)).toContain("payload: has an unknown field");
  });

  it("a name instead of a token, in every identifier field", () => {
    const p = base();
    p.transactions[0].counterpartyName = "Jonas Petraitis";
    p.transactions[0].counterpartyIban = "LT601010012345678901";
    p.summary.counterparties[0].name = "Jonas Petraitis";
    p.summary.counterparties[0].key = "jonas petraitis";
    p.flags[0].counterpartyKey = "jonas petraitis";
    const errors = errorsOf(p);
    expect(errors).toContain("transactions[0].counterpartyName: must be a token");
    expect(errors).toContain("transactions[0].counterpartyIban: must be a token");
    expect(errors).toContain("summary.counterparties[0].name: must be a token");
    expect(errors).toContain("summary.counterparties[0].key: must be a token");
    expect(errors).toContain("flags[0].counterpartyKey: must be a token");
  });

  it("an IBAN, personal code, phone or long number in free text", () => {
    for (const text of ["to LT601010012345678901", "code 39001010000", "call 8 612 34567", "ref 1234 5678", "EUR 39 001 010"]) {
      const p = base();
      p.transactions[0].paymentDesc = text;
      expect(errorsOf(p)).toContain("transactions[0].paymentDesc: contains a number with more than 4 digits");
    }
  });

  it("a word that is not on the allow-list (a name or address) in free text", () => {
    for (const text of ["Loan return to Jonas", "Gedimino prospektas", "for James"]) {
      const p = base();
      p.transactions[0].paymentDesc = text;
      expect(errorsOf(p)).toContain("transactions[0].paymentDesc: contains a word that is not on the allow-list");
    }
    const q = base();
    q.profile.businessActivity = "Shop of Petraitis";
    expect(errorsOf(q)).toContain("profile.businessActivity: contains a word that is not on the allow-list");
  });

  it("letters mixed with digits that are not a unit", () => {
    const p = base();
    p.transactions[0].paymentDesc = "code AB12";
    expect(errorsOf(p)).toContain("transactions[0].paymentDesc: contains a word that mixes letters and digits");
  });

  it("an email address in free text", () => {
    const p = base();
    p.transactions[0].paymentDesc = "jonas@example.com";
    expect(validateNarrativePayload(p).ok).toBe(false);
  });

  it("a token-like value with an unknown kind", () => {
    const p = base();
    p.transactions[0].counterpartyName = "NAME_1";
    expect(errorsOf(p)).toContain("transactions[0].counterpartyName: must be a token");
  });

  it("a flag reason that does not match its template (free text smuggled into a reason)", () => {
    const p = base();
    p.flags[0].reason = `${p.flags[0].reason} Jonas Petraitis`;
    expect(errorsOf(p)).toContain("flags[0].reason: does not match its template");
  });

  it("invalid codes, dates, enums, row numbers and duplicates", () => {
    const p = base();
    p.transactions[0].currency = "Jonas";
    p.transactions[0].counterpartyCountry = "Lithuania";
    p.transactions[0].date = "2026-02-30";
    p.transactions[0].direction = "SIDEWAYS";
    p.transactions[1].rowNumber = p.transactions[0].rowNumber;
    p.profile.riskLevel = "very high";
    const errors = errorsOf(p);
    expect(errors).toContain("transactions[0].currency: must be a currency code");
    expect(errors).toContain("transactions[0].counterpartyCountry: must be a country code");
    expect(errors).toContain("transactions[0].date: is not a real date");
    expect(errors).toContain("transactions[0].direction: has a value that is not allowed");
    expect(errors).toContain("transactions[1].rowNumber: is a duplicate");
    expect(errors).toContain("profile.riskLevel: has a value that is not allowed");
  });

  it("a currency key in totals that is not a currency code", () => {
    const p = base();
    p.summary.totals.inTotals = { "Jonas Petraitis": 5 };
    expect(errorsOf(p)).toContain("summary.totals.inTotals.(key): must be a currency code");
  });

  it("too many transactions or a field that is too long", () => {
    const p = base();
    p.transactions = Array.from({ length: NARRATIVE_LIMITS.maxTransactions + 1 }, () => p.transactions[0]);
    expect(errorsOf(p)).toContain("transactions: has too many items");
    const q = base();
    q.transactions[0].paymentDesc = "a ".repeat(NARRATIVE_LIMITS.maxTextLength);
    expect(errorsOf(q)).toContain("transactions[0].paymentDesc: is too long");
  });

  it("never puts a value from the payload into an error message", () => {
    const p = base();
    p.transactions[0].counterpartyName = "Jonas Petraitis";
    p.transactions[0].paymentDesc = "Petraitis LT601010012345678901";
    p.summary.totals.inTotals = { Petraitis: 1 };
    const text = errorsOf(p).join("\n");
    expect(text).not.toMatch(/jonas|petraitis|LT60/i);
  });
});

describe("mirrored masking constants stay in sync with lib/mask-config.ts", () => {
  it("token kinds", () => expect(SERVER_TOKEN_KINDS).toEqual(TOKEN_KINDS));
  it("reference keywords", () => expect(SERVER_REF_KEYWORDS).toEqual(maskConfig.refKeywords));
  it("company forms", () => expect(SERVER_COMPANY_FORMS).toEqual([...maskConfig.companyForms, ...maskConfig.companyFormsCaseSensitive]));
  it("units", () => expect(SERVER_UNITS).toEqual(UNITS));
  it("months", () => expect(SERVER_MONTHS).toEqual(MONTHS));
  it("date pattern", () => expect(SERVER_DATE_SOURCE).toBe(maskConfig.patterns.date));
});

/** Parsed JSON that a test changes freely. */
type Json = ReturnType<typeof JSON.parse>;

describe("validateNarrativePayload recomputes insights", () => {
  const refused = (change: (payload: Json) => void) => {
    const payload = copy(demo(DEMO_FILES[0]));
    change(payload);
    const result = validateNarrativePayload(payload);
    if (result.ok) throw new Error("expected a refusal");
    return result;
  };

  it.each<[string, (p: Json) => void, string]>([
    ["a changed rowCount", (p) => (p.insights.frequency[0].rowCount += 1), "frequency[0].rowCount"],
    ["an extra field", (p) => (p.insights.countries.in.note = "x"), "countries.in.(unknown field)"],
    ["a missing field", (p) => delete p.insights.frequency, "frequency"],
    ["a token that is not in the transactions", (p) => (p.insights.topCounterparties.in[0] = "PERSON_999"), "topCounterparties.in[0]"],
    ["a reordered list", (p) => p.insights.cardWithdrawalRows.reverse(), "cardWithdrawalRows[0]"],
    ["insights of the wrong type", (p) => (p.insights = null), "(root)"],
  ])("refuses %s", (_name, change, path) => {
    expect(refused(change)).toEqual({
      ok: false,
      errors: ["insights: does not match the transactions and flags"],
      insightsMismatch: path,
    });
  });

  it("refuses a payload without insights", () => {
    expect(refused((p) => delete p.insights).errors).toEqual(["payload: is missing a field"]);
  });
});

describe("validateNarrativePayload checks flags against the transactions", () => {
  const base = () => copy(demo(DEMO_FILES[0]));

  it.each([
    ["a row that is not a transaction", (b: ReturnType<typeof base>) => b.flags[0].rowNumbers.push(1999), "is not a transaction row"],
    ["such a row in an account or counterparty flag", (b: ReturnType<typeof base>) => b.summary.counterparties.flatMap((c: { flags: unknown[] }) => c.flags).concat(b.summary.accountFlags)[0].rowNumbers.push(1999), "is not a transaction row"],
    ["an unknown id", (b: ReturnType<typeof base>) => (b.flags[0].id = "F9"), "flags[0].id"],
    ["an unknown severity", (b: ReturnType<typeof base>) => (b.flags[0].severity = "green"), "flags[0].severity"],
  ])("refuses %s", (_name, tamper, reason) => {
    const body = base();
    tamper(body);
    expect(errorsOf(body).join("\n")).toContain(reason);
  });
});
