import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { maskCase, TokenMap } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { assertSafeToSend, createSafeToSend, isSafeToSend, type SafeToSendResult } from "../safe-to-send";
import { buildCounterpartySummary } from "../summary";

const RAW = ["Ivan Petrov", "Jonas Jonaitis", "Baltijos", "LT121000011101001000"];

function demo() {
  const csv = readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
  const transactions = parseTransactionsCsv(csv).transactions;
  return maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions));
}

const hasRaw = (value: unknown) => RAW.some((raw) => JSON.stringify(value).toLowerCase().includes(raw.toLowerCase()));

describe("createSafeToSend", () => {
  it("returns a frozen SafeToSend whose body is the JSON of the payload", () => {
    const { masked, tokenMap } = demo();
    const result = createSafeToSend(masked, tokenMap);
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
    const { masked, tokenMap } = demo();
    masked.transactions[2].paymentDesc = "paid to Ivan Petrov";
    const result = createSafeToSend(masked, tokenMap);
    expect(result).toMatchObject({ ok: false, reason: "leaks", leakCount: 1 });
    expect(result).not.toHaveProperty("value");
    expect(hasRaw(result)).toBe(false);
    // A long number with no token is a leak too.
    const withNumber = demo();
    withNumber.masked.transactions[0].paymentDesc = "code 39001010001";
    expect(createSafeToSend(withNumber.masked, withNumber.tokenMap)).toMatchObject({ ok: false, reason: "leaks" });
  });

  it("is the only way to get a SafeToSend: forged objects are not accepted", () => {
    const { masked, tokenMap } = demo();
    const forged = { payload: masked, body: JSON.stringify(masked) };
    expect(isSafeToSend(forged)).toBe(false);
    expect(isSafeToSend(masked)).toBe(false);
    expect(isSafeToSend(null)).toBe(false);
    expect(() => assertSafeToSend(forged)).toThrow("Payload did not pass the leak check");
    const real = createSafeToSend(masked, tokenMap);
    if (!real.ok) throw new Error("expected a clean demo");
    expect(isSafeToSend({ ...real.value })).toBe(false);
  });

  it("rejects data that JSON.stringify would write differently from what the leak check read", () => {
    const { tokenMap } = demo();
    const bad: unknown[] = [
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
    for (const payload of bad) {
      const result: SafeToSendResult<unknown> = createSafeToSend(payload, tokenMap);
      expect(result).toEqual({ ok: false, reason: "error", errorType: "TypeError" });
    }
  });

  it("never throws, and failure results hold no original value", () => {
    class ThrowingMap extends TokenMap {
      override entries(): never {
        throw new Error("cannot read Ivan Petrov at LT121000011101001000");
      }
    }
    const { masked } = demo();
    const result = createSafeToSend(masked, new ThrowingMap());
    expect(result).toEqual({ ok: false, reason: "error", errorType: "Error" });
    expect(hasRaw(result)).toBe(false);
  });

  it("reports locations with only indexes and known field names, never an object key built from data", () => {
    const { masked, tokenMap } = demo();
    masked.summary.totals.inTotals["Ivan Petrov"] = 1;
    masked.summary.totals.outTotals["Jonas Jonaitis 39001010001"] = 1;
    masked.transactions[1].paymentDesc = "paid to Ivan Petrov";
    const result = createSafeToSend(masked, tokenMap);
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
