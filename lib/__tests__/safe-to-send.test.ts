import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeInsights } from "../case-insights";
import { computeFlags } from "../flags";
import { checkLeaks, isPayloadField, KNOWN_FIELDS, maskCase, TokenMap, type AiPayload, type PayloadPath } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { assertSafeToSend, createSafeToSend, isSafeToSend } from "../safe-to-send";
import { buildCounterpartySummary } from "../summary";
import type { ClientProfile } from "../types";

const RAW = ["Ivan Petrov", "Jonas Jonaitis", "Baltijos", "LT121000011101001000"];
const DEMO_FILES = ["demo-case-1-pass-through-uae.csv", "demo-case-2-online-pharma-funnel.csv"];
const PROFILE: ClientProfile = { businessActivity: "Online shop", riskLevel: "medium", country: "lt" };

function load(file: string) {
  const csv = readFileSync(join(__dirname, "..", "..", "sample-data", file), "utf8");
  return parseTransactionsCsv(csv).transactions;
}

function demo(file = DEMO_FILES[0], profile: ClientProfile = PROFILE) {
  const transactions = load(file);
  return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions), profile);
}

const hasRaw = (value: unknown) => RAW.some((raw) => JSON.stringify(value).toLowerCase().includes(raw.toLowerCase()));

describe("createSafeToSend", () => {
  it("returns a frozen SafeToSend whose body is the JSON of the payload", () => {
    const { masked } = demo();
    const result = createSafeToSend(masked);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isSafeToSend(result.value)).toBe(true);
    expect(() => assertSafeToSend(result.value)).not.toThrow();
    expect(result.value.body).toBe(JSON.stringify(result.value.payload));
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(result.value.payload)).toBe(true);
    expect(Object.isFrozen(result.value.payload.transactions[0])).toBe(true);
    expect(hasRaw(result.value.body)).toBe(false);
  });

  it("cannot be built from a payload that fails the leak check", () => {
    const { masked } = demo();
    masked.transactions[2].paymentDesc = "paid to Ivan Petrov";
    const result = createSafeToSend(masked);
    expect(result).toMatchObject({ ok: false, reason: "leaks", leakCount: 1 });
    expect(result).not.toHaveProperty("value");
    expect(hasRaw(result)).toBe(false);
    // A long number with no token is a leak too.
    const withNumber = demo();
    withNumber.masked.transactions[0].paymentDesc = "code 39001010001";
    expect(createSafeToSend(withNumber.masked)).toMatchObject({ ok: false, reason: "leaks" });
  });

  it("is the only way to get a SafeToSend: forged objects are not accepted", () => {
    const { masked } = demo();
    const forged = { payload: masked, body: JSON.stringify(masked) };
    expect(isSafeToSend(forged)).toBe(false);
    expect(isSafeToSend(masked)).toBe(false);
    expect(isSafeToSend(null)).toBe(false);
    expect(() => assertSafeToSend(forged)).toThrow("Payload did not pass the leak check");
    const real = createSafeToSend(masked);
    if (!real.ok) throw new Error("expected a clean demo");
    expect(isSafeToSend({ ...real.value })).toBe(false);
  });

  it("rejects data that JSON.stringify would write differently from what the leak check read", () => {
    const bad: unknown[] = [
      { a: new Date(0) },
      { a: undefined },
      { a: { toJSON: () => ({ name: "Ivan Petrov" }) } },
      { a: new String("Ivan Petrov") },
      { a: new Map([["k", "Ivan Petrov"]]) },
      { a: new Set(["Ivan Petrov"]) },
      { a: new (class Box { v = "x"; })() },
      { get a() { return "Ivan Petrov"; } },
      { a: () => "x" },
      { a: Number.NaN },
      { a: BigInt(10) },
      { a: Object.assign(new Date(0), { toJSON: () => "Ivan Petrov" }) },
    ];
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    bad.push(cycle);
    // Each bad value is put into a real payload, so it is only the data that is rejected.
    for (const value of bad) {
      const { masked } = demo();
      (masked as unknown as Record<string, unknown>).extra = value;
      expect(createSafeToSend(masked)).toEqual({ ok: false, reason: "error", errorType: "TypeError" });
    }
  });

  it("refuses a payload that maskCase did not create, also a copy of a real one", () => {
    const { masked } = demo();
    const handBuilt: AiPayload = {
      profile: { riskLevel: "", country: "", businessActivity: "" },
      summary: { counterparties: [], totals: { inCount: 0, inTotals: {}, outCount: 0, outTotals: {} }, excluded: [], accountFlags: [] },
      flags: [],
      transactions: [],
      insights: computeInsights([], []),
    };
    // A leaking hand-built payload, with names in it, must never become a SafeToSend either.
    const leaking: AiPayload = { ...handBuilt, profile: { ...handBuilt.profile, businessActivity: "Ivan Petrov, LT121000011101001000" } };
    const copies: AiPayload[] = [
      handBuilt,
      leaking,
      { ...masked },
      JSON.parse(JSON.stringify(masked)) as AiPayload,
      structuredClone(masked),
    ];
    for (const payload of copies) {
      const result = createSafeToSend(payload);
      expect(result).toEqual({ ok: false, reason: "not-issued" });
      expect(hasRaw(result)).toBe(false);
    }
    // The real payload still works, also after the copies were refused, and is not frozen by them.
    expect(createSafeToSend(masked).ok).toBe(true);
    expect(Object.isFrozen(copies[2])).toBe(false);
  });

  it("never throws, and failure results hold no original value", () => {
    // A payload nested too deeply overflows the stack inside the check: an error result, no throw.
    const { masked } = demo();
    let deep: unknown[] = [];
    const root = deep;
    for (let i = 0; i < 200_000; i++) {
      const next: unknown[] = [];
      deep.push(next);
      deep = next;
    }
    masked.flags.push(root as never);
    const result = createSafeToSend(masked);
    expect(result).toEqual({ ok: false, reason: "error", errorType: "RangeError" });
    expect(hasRaw(result)).toBe(false);
  });

  it("reports locations with only indexes and known field names, never an object key built from data", () => {
    const { masked } = demo();
    masked.summary.totals.inTotals["Ivan Petrov"] = 1;
    masked.summary.totals.outTotals["Jonas Jonaitis 39001010001"] = 1;
    masked.transactions[1].paymentDesc = "paid to Ivan Petrov";
    const result = createSafeToSend(masked);
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "leaks") return;
    expect(result.locations.length).toBeGreaterThanOrEqual(3);
    expect(hasRaw(result.locations)).toBe(false);
    expect(JSON.stringify(result.locations)).not.toMatch(/39001010001/);
    const fixed = new Set(["(key)", "(data key)", "transactions", "summary", "totals", "inTotals", "outTotals", "paymentDesc"]);
    for (const step of result.locations.flatMap((l) => l.path)) {
      expect(typeof step === "number" || fixed.has(step), String(typeof step === "number" ? "index" : step)).toBe(true);
    }
    expect(result.locations).toContainEqual({ path: ["summary", "totals", "inTotals", "(data key)", "(key)"], kinds: ["PERSON"] });
  });
});

describe("the payload of both demo cases", () => {
  for (const file of DEMO_FILES) {
    describe(file, () => {
      const transactions = load(file);
      const { masked } = demo(file);
      const result = createSafeToSend(masked);
      if (!result.ok) throw new Error(`${file} must pass the leak check`);
      const { body, payload } = result.value;

      it("has a body that means exactly what the checked payload means", () => {
        expect(JSON.parse(body)).toEqual(payload);
      });

      it("holds no original name, IBAN or account number anywhere in the body", () => {
        const lower = body.toLowerCase();
        const compact = lower.replace(/[\s-]/g, "");
        for (const t of transactions) {
          const name = t.counterpartyName.trim();
          if (name && name !== "-") expect(lower, name).not.toContain(name.toLowerCase());
          const iban = (t.counterpartyIban ?? "").trim();
          if (iban && iban !== "-") expect(compact, iban).not.toContain(iban.toLowerCase().replace(/[\s-]/g, ""));
        }
      });

      it("has only valid MaskedFlags, built from a template and parameters", () => {
        const all = [...payload.flags, ...payload.summary.accountFlags, ...payload.summary.counterparties.flatMap((c) => c.flags)];
        expect(all.length).toBeGreaterThan(0);
        const TOKEN_OR_PLACEHOLDER = /^(?:IBAN|ACCOUNT|ATM|PERSON|COMPANY|PARTY)_\d+$|^\[REDACTED\]$|^\(unknown, row \d+\)$/;
        for (const f of all) {
          expect(Object.keys(f), f.id).toEqual(
            expect.arrayContaining(["counterpartyKey", "id", "reason", "reasonParams", "reasonTemplate", "rowNumbers", "severity"]),
          );
          expect(["red", "yellow"]).toContain(f.severity);
          expect(f.rowNumbers.every(Number.isInteger)).toBe(true);
          expect(f.counterpartyKey === null || TOKEN_OR_PLACEHOLDER.test(f.counterpartyKey), String(f.counterpartyKey)).toBe(true);
        }
      });

      it("writes every date as YYYY-MM-DD or YYYY-MM-DDTHH:mm", () => {
        const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/;
        const dates = [
          ...payload.transactions.map((t) => t.date),
          ...payload.summary.excluded.map((t) => t.date),
          ...payload.summary.counterparties.flatMap((c) => [c.firstDate, c.lastDate]),
        ];
        expect(dates.length).toBeGreaterThan(0);
        for (const d of dates) expect(d === null || ISO.test(d), String(d)).toBe(true);
        expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      });

      it("keeps the row numbers", () => {
        expect(payload.transactions.map((t) => t.rowNumber)).toEqual(transactions.map((t) => t.rowNumber));
        const excluded = buildCounterpartySummary(transactions).excluded.map((t) => t.rowNumber);
        expect(payload.summary.excluded.map((t) => t.rowNumber)).toEqual(excluded);
      });
    });
  }

  it("keeps the time of day when the source has one, and drops 00:00", () => {
    expect(demo(DEMO_FILES[1]).masked.transactions[0].date).toBe("2026-09-01T21:55");
    expect(demo(DEMO_FILES[0]).masked.transactions[0].date).toBe("2026-08-02");
  });
});

describe("the masked profile", () => {
  it("keeps a fixed risk level and an ISO country, trimmed and upper-cased", () => {
    expect(demo().masked.profile).toEqual({ riskLevel: "medium", country: "LT", businessActivity: "Online shop" });
  });

  it("redacts a country that is not a code and a risk level that is not fixed", () => {
    const profile = { businessActivity: "", riskLevel: "Ivan Petrov", country: "Vilnius" } as unknown as ClientProfile;
    expect(demo(DEMO_FILES[0], profile).masked.profile).toMatchObject({ riskLevel: "[REDACTED]", country: "[REDACTED]" });
  });

  it("masks a name and an IBAN typed into business activity, also in the body", () => {
    const typed = "Shop run by Marius Kazlauskas, pays to LT601010012345678901 and LT121000011101001000, ref Invoice 884211";
    const { masked } = demo(DEMO_FILES[0], { ...PROFILE, businessActivity: typed });
    const result = createSafeToSend(masked);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const body = result.value.body.toLowerCase();
    for (const raw of ["marius", "kazlauskas", "601010012345678901", "884211", "lt121000011101001000"]) {
      expect(body, raw).not.toContain(raw);
    }
    expect(masked.profile.businessActivity).toMatch(/IBAN_\d+/);
    expect(masked.profile.businessActivity).toContain("Shop run by");
    expect(masked.profile.businessActivity).toContain("[REDACTED]");
  });

  it("has no account holder name field: only the fixed profile fields are sent", () => {
    expect(Object.keys(demo().masked.profile)).toEqual(["riskLevel", "country", "businessActivity"]);
    expect(Object.keys(demo().masked).sort()).toEqual(["flags", "insights", "profile", "summary", "transactions"]);
  });
});

describe("the strict date check in the leak check", () => {
  const withDate = (date: string): AiPayload => {
    const { masked } = demo();
    masked.transactions[0].date = date;
    return masked;
  };
  const kinds = (date: string) => checkLeaks(withDate(date), new TokenMap()).kinds;

  it("accepts exactly YYYY-MM-DD and YYYY-MM-DDTHH:mm", () => {
    for (const d of ["2026-08-02", "2026-08-02T08:30", "2026-12-31T23:59", "2024-02-29"]) expect(kinds(d), d).toEqual([]);
  });

  it("still catches an 8-digit value written with dashes in another format, and anything looser", () => {
    const bad = ["2026-13-02", "2026-02-30", "02-08-2026", "20-26-08-02", "2026-08-02 08:30", "2026-08-02T08:30:15", "2026-08-02T08:30Z", "2026-08-02t08:30", "20260802", "39-00-10-10-01"];
    for (const d of bad) expect(kinds(d), d).toContain("DATE");
    expect(kinds("39-00-10-10-01")).toContain("NUMBER");
    expect(kinds("39001010001")).toEqual(expect.arrayContaining(["DATE", "NUMBER"]));
  });

  it("reports any value that is not a string at a date path, and allows null only where the type does", () => {
    const run = (mutate: (m: AiPayload) => void) => {
      const { masked } = demo();
      mutate(masked);
      return checkLeaks(masked, new TokenMap()).kinds;
    };
    const set = (o: unknown, key: string, value: unknown) => {
      (o as Record<string, unknown>)[key] = value;
    };
    for (const bad of [20260802, true, {}, [], { a: "2026-08-02" }, ["2026-08-02"], new Date(0), undefined]) {
      expect(run((m) => set(m.transactions[0], "date", bad)), String(bad)).toContain("DATE");
      expect(run((m) => set(m.summary.counterparties[0], "firstDate", bad)), String(bad)).toContain("DATE");
      expect(run((m) => set(m.summary.counterparties[0], "lastDate", bad)), String(bad)).toContain("DATE");
      expect(run((m) => m.summary.excluded.push({ ...m.transactions[0], date: bad as never })), String(bad)).toContain("DATE");
    }
    // null: not allowed in a transaction date, allowed in firstDate and lastDate.
    expect(run((m) => set(m.transactions[0], "date", null))).toContain("DATE");
    expect(run((m) => set(m.summary.counterparties[0], "firstDate", null))).toEqual([]);
    expect(run((m) => set(m.summary.counterparties[0], "lastDate", null))).toEqual([]);
    // The same value at any other path is not a date field.
    expect(run((m) => set(m.profile, "date", 20260802))).toEqual([]);
  });

  it("reads only the fixed date paths as dates, never the same key elsewhere", () => {
    const run = (mutate: (m: AiPayload) => void) => {
      const { masked } = demo();
      mutate(masked);
      return checkLeaks(masked, new TokenMap()).kinds;
    };
    const loose = (o: unknown) => o as Record<string, unknown>;
    // Free text keeps its own date rule (seconds are allowed there), so the same string is clean
    // at any other path, and a DATE leak only at a real date path.
    const loose15 = "2026-08-02T08:30:15";
    expect(run((m) => { m.transactions[0].paymentDesc = loose15; })).toEqual([]);
    expect(run((m) => { loose(m.profile).date = loose15; })).toEqual([]);
    expect(run((m) => { loose(m.summary.totals).firstDate = loose15; })).toEqual([]);
    expect(run((m) => { loose(m.transactions[0]).other = { date: loose15 }; })).toEqual([]);
    expect(run((m) => { m.transactions[0].date = loose15; })).toEqual(["DATE"]);
    expect(run((m) => { m.summary.excluded.push({ ...m.transactions[0], date: loose15 }); })).toEqual(["DATE"]);
    expect(run((m) => { m.summary.counterparties[0].firstDate = loose15; })).toEqual(["DATE"]);
    // Other keys named like a date field are never read as dates: a 5+-digit number there is still a NUMBER.
    expect(run((m) => { loose(m.transactions[0]).other = { date: "39001010001" }; })).toEqual(["NUMBER"]);
    // A valid date at a date path is clean.
    expect(run((m) => { m.summary.counterparties[0].lastDate = "2026-08-02T08:30"; })).toEqual([]);
    expect(run((m) => { m.summary.excluded.push({ ...m.transactions[0], date: "2026-08-02" }); })).toEqual([]);
  });
});

describe("insights in the leak check", () => {
  it("covers insights, and reports locations with the insight field names", () => {
    const { masked } = demo();
    masked.insights.topCounterparties.in[0] = "Ivan Petrov";
    masked.insights.countries.in.byCurrency[0].countries[0].country = "Ivan Petrov";
    const result = createSafeToSend(masked);
    if (result.ok || result.reason !== "leaks") throw new Error("expected leaks");
    expect(result.locations.map((l) => l.path)).toEqual([
      ["insights", "countries", "in", "byCurrency", 0, "countries", 0, "country"],
      ["insights", "topCounterparties", "in", 0],
    ]);
    expect(hasRaw(result)).toBe(false);
  });

  it("accepts the configured red flag labels and reports any other as a REASON leak", () => {
    expect(createSafeToSend(demo().masked).ok).toBe(true);
    for (const change of [{ label: "Pass-through of funds" }, { id: "F9" as never }, { severity: "green" as never }]) {
      const { masked } = demo();
      Object.assign(masked.insights.redFlags.major!, change);
      const result = createSafeToSend(masked);
      if (result.ok || result.reason !== "leaks") throw new Error("expected leaks");
      expect(result.locations).toEqual([{ path: ["insights", "redFlags", "major", "label"], kinds: ["REASON"] }]);
    }
  });

  it("still searches an altered label for names", () => {
    const { masked } = demo();
    masked.insights.redFlags.minor!.label = "Ivan Petrov";
    const result = createSafeToSend(masked);
    if (result.ok || result.reason !== "leaks") throw new Error("expected leaks");
    expect(result.locations.flatMap((l) => l.kinds)).toEqual(["REASON", "PERSON"]);
    expect(hasRaw(result)).toBe(false);
  });
});

describe("payees named like our own field names and flag labels", () => {
  const HEADER = "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status";
  /** A pass-through to a medium-risk country, so both red flags and their labels are in the payload. */
  function caseWith(name: string, description = "x") {
    const csv = [
      HEADER,
      `2026-03-01,IN,900,EUR,${name},-,LT,transfer,x,accepted`,
      `2026-03-02,OUT,900,EUR,${name},-,AE,transfer,${description},accepted`,
    ].join("\n");
    const transactions = parseTransactionsCsv(csv).transactions;
    return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions), PROFILE);
  }
  const leaksOf = (masked: AiPayload) => {
    const result = createSafeToSend(masked);
    if (result.ok || result.reason !== "leaks") throw new Error("expected leaks");
    return result.locations.map((l) => `${l.path.join(".")} ${l.kinds.join(",")}`);
  };

  it.each(["John Major", "Minor", "Label"])("%s does not block the case", (name) => {
    const { masked } = caseWith(name);
    expect(masked.insights.redFlags.minor).not.toBeNull();
    expect(createSafeToSend(masked).ok).toBe(true);
  });

  // Known limitation, present before insights (masking spec §11): other fixed text is still searched.
  it.each([
    ["Medium", ["flags.0.reason PERSON", "profile.riskLevel PERSON"]],
    ["Through", ["flags.1.reasonTemplate PERSON"]],
  ])("%s is still blocked by other fixed text, not by a label or field name", (name, expected) => {
    const found = leaksOf(caseWith(name).masked);
    expect(found).toEqual(expect.arrayContaining(expected));
    expect(found.filter((f) => f.startsWith("insights") || f.includes("(key)"))).toEqual([]);
  });

  it("still finds such a name in a value", () => {
    const { masked } = caseWith("Label");
    masked.transactions[0].paymentDesc = "Label";
    expect(leaksOf(masked)).toEqual(["transactions.0.paymentDesc PERSON"]);
  });

  it("still finds a name in an unknown key", () => {
    for (const [name, key] of [["John Major", "John Major"], ["Label", "my label"]]) {
      const { masked } = caseWith(name);
      (masked.insights as unknown as Record<string, unknown>)[key] = 1;
      expect(leaksOf(masked)).toEqual(["insights.(data key).(key) PERSON"]);
    }
  });

  it.each(["Label", "Minor"])("still finds %s as a field-named key at an unexpected path", (name) => {
    const key = name.toLowerCase();
    const places: [(p: AiPayload) => object, string][] = [
      [(p) => p.profile, `profile.${key}.(key)`],
      [(p) => p.transactions[0], `transactions.0.${key}.(key)`],
      [(p) => p.summary.totals.inTotals, `summary.totals.inTotals.${key}.(key)`],
      [(p) => p.insights, `insights.${key}.(key)`],
    ];
    for (const [target, path] of places) {
      const { masked } = caseWith(name);
      (target(masked) as Record<string, unknown>)[key] = 1;
      expect(leaksOf(masked)).toEqual([`${path} PERSON`]);
    }
  });

  it.each(DEMO_FILES)("lists every field of the %s payload at its place", (file) => {
    const misplaced: string[] = [];
    const walk = (value: unknown, path: PayloadPath) => {
      if (value === null || typeof value !== "object") return;
      for (const [k, v] of Object.entries(value)) {
        const step = Array.isArray(value) ? Number(k) : k;
        if (typeof step === "string" && KNOWN_FIELDS.has(step) && !isPayloadField(path, step)) misplaced.push([...path, step].join("."));
        walk(v, [...path, step]);
      }
    };
    walk(demo(file).masked, []);
    expect(misplaced).toEqual([]);
  });

  it("still finds a name in a tampered label", () => {
    const { masked } = caseWith("Label");
    masked.insights.redFlags.major!.label = "Label";
    expect(leaksOf(masked)).toEqual(["insights.redFlags.major.label REASON", "insights.redFlags.major.label PERSON"]);
  });
});
