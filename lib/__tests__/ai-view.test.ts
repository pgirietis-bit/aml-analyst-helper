import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildAiView, describePath, errorTypeOf, logMaskingError, type AiView } from "../ai-view";
import { computeFlags } from "../flags";
import { maskCase } from "../mask";
import type { ClientProfile } from "../types";
import { isSafeToSend } from "../safe-to-send";
import { maskConfig } from "../mask-config";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
import type { Transaction } from "../types";

// Fail-closed behaviour of the "What AI sees" tab, tested on the pure function behind it.

const PROFILE: ClientProfile = { businessActivity: "", riskLevel: "", country: "" };

function demo() {
  const csv = readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
  const transactions = parseTransactionsCsv(csv).transactions;
  return { transactions, summary: buildCounterpartySummary(transactions) };
}

const RAW_NAMES = ["Ivan Petrov", "Jonas Jonaitis", "Baltijos", "LT121000011101001000"];

/** True when no raw name or IBAN from the demo appears anywhere in the view. */
const isRawFree = (view: AiView) => {
  const json = JSON.stringify(view);
  return RAW_NAMES.every((raw) => !json.toLowerCase().includes(raw.toLowerCase()));
};

describe("buildAiView", () => {
  it("returns a clean, deep-frozen payload when the leak check passes", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE);
    expect(view.status).toBe("clean");
    if (view.status !== "clean") return;
    expect(Object.isFrozen(view.masked)).toBe(true);
    expect(Object.isFrozen(view.masked.transactions[0])).toBe(true);
    expect(Object.isFrozen(view.masked.summary.counterparties[0].flags)).toBe(true);
    expect(() => {
      (view.masked.transactions[0] as { paymentDesc: string }).paymentDesc = "Ivan Petrov";
    }).toThrow(TypeError);
    // The view holds no token map and no raw value: only an unmask closure.
    expect(Object.keys(view)).toEqual(["status", "masked", "safe", "unmask"]);
    expect(typeof view.unmask).toBe("function");
    expect(() => JSON.stringify(view)).not.toThrow();
    expect(isSafeToSend(view.safe)).toBe(true);
    expect(view.safe.payload).toBe(view.masked);
    expect(isRawFree(view)).toBe(true);
  });

  it("unmask puts the original values back into a text, without exposing the map", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE);
    if (view.status !== "clean") throw new Error("expected clean");
    const token = view.masked.transactions[0].counterpartyName;
    const original = transactions[0].counterpartyName.trim();
    expect(view.unmask(`Paid to ${token} [row 2].`)).toBe(`Paid to ${original} [row 2].`);
    // An unknown token stays as it is; [REDACTED] cannot be restored.
    expect(view.unmask("PERSON_999 [REDACTED]")).toBe("PERSON_999 [REDACTED]");
    expect(isRawFree(view)).toBe(true);
  });

  it("returns the blocked state without masking when the parser blocks the file", () => {
    const csv = readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
    const [header, ...rows] = csv.split(/\r?\n/);
    for (const changed of [header.replace("counterparty_name", "Counterparty Name"), `${header},counterparty_name`]) {
      const parsed = parseTransactionsCsv([changed, ...rows.map((r) => (r && changed.endsWith(",counterparty_name") ? `${r},` : r))].join("\n"));
      expect(parsed.aiBlockedReasons).toHaveLength(1);
      const maskSpy = vi.fn(maskCase);
      const view = buildAiView(parsed.transactions, buildCounterpartySummary(parsed.transactions), PROFILE, parsed.aiBlockedReasons, {
        maskCase: maskSpy,
        computeFlags,
      });
      expect(view).toEqual({ status: "blocked", reasons: parsed.aiBlockedReasons });
      expect(maskSpy).not.toHaveBeenCalled();
      expect(isRawFree(view)).toBe(true);
    }
  });

  it("returns no payload when the leak check finds an original value, only where and of what type", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE, [], {
      computeFlags,
      // Masks as usual, then puts a raw name back into the third row's description.
      maskCase: (...args: Parameters<typeof maskCase>) => {
        const result = maskCase(...args);
        result.masked.transactions[2].paymentDesc = "paid to Ivan Petrov";
        return result;
      },
    });
    expect(view.status).toBe("leaks");
    if (view.status !== "leaks") return;
    expect(view).not.toHaveProperty("masked");
    expect(view.leakCount).toBe(1);
    expect(view.places).toEqual([{ rows: [transactions[2].rowNumber], field: "description", kinds: ["PERSON"] }]);
    expect(isRawFree(view)).toBe(true);
  });

  it("returns only the error type when masking throws, never the message", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE, [], {
      computeFlags,
      maskCase: () => {
        throw new TypeError("cannot read Ivan Petrov at LT121000011101001000");
      },
    });
    expect(view).toEqual({ status: "error", errorType: "TypeError" });
    expect(isRawFree(view)).toBe(true);
  });

  it("returns the error state when the leak check itself throws", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE, [], {
      computeFlags,
      // A payload nested too deeply overflows the stack inside the check.
      maskCase: (...args: Parameters<typeof maskCase>) => {
        const result = maskCase(...args);
        let deep: unknown[] = [];
        const root = deep;
        for (let i = 0; i < 200_000; i++) {
          const next: unknown[] = [];
          deep.push(next);
          deep = next;
        }
        result.masked.flags.push(root as never);
        return result;
      },
    });
    expect(view).toEqual({ status: "error", errorType: "RangeError" });
  });

  it("cannot be given a payload from a replaced maskCase: a payload maskCase did not create is an error", () => {
    const { transactions, summary } = demo();
    const real = maskCase(transactions, summary, computeFlags(transactions), PROFILE);
    const view = buildAiView(transactions, summary, PROFILE, [], {
      computeFlags,
      // The same masked content, copied: it has no token map of its own, so it cannot be checked.
      maskCase: () => ({ masked: structuredClone(real.masked), tokenMap: real.tokenMap }),
    });
    expect(view).toEqual({ status: "error", errorType: "Error" });
  });
});

describe("describePath", () => {
  it("names the profile and date fields instead of 'unknown field'", () => {
    const { transactions, summary } = demo();
    const { masked } = maskCase(transactions, summary, computeFlags(transactions), PROFILE);
    expect(describePath(["profile", "businessActivity"], masked).field).toBe("business activity");
    expect(describePath(["profile", "riskLevel"], masked).field).toBe("risk level");
    expect(describePath(["profile", "country"], masked).field).toBe("country");
    expect(describePath(["transactions", 0, "date"], masked)).toEqual({ rows: [transactions[0].rowNumber], field: "date" });
    expect(describePath(["summary", "counterparties", 0, "firstDate"], masked).field).toBe("summary first date");
    expect(describePath(["summary", "counterparties", 0, "lastDate"], masked).field).toBe("summary last date");
  });

  it("turns payload paths into rows and readable fields", () => {
    const transactions: Transaction[] = [
      {
        rowNumber: 7, date: new Date(), direction: "OUT", amount: 1, currency: "EUR", counterpartyName: "A",
        counterpartyIban: null, counterpartyCountry: "RU", paymentType: "transfer", paymentDesc: "x",
        paymentStatus: "rejected", isAtm: false,
      },
    ];
    const summary = buildCounterpartySummary(transactions);
    const { masked } = maskCase(transactions, summary, computeFlags(transactions));
    expect(describePath(["transactions", 0, "paymentDesc"], masked)).toEqual({ rows: [7], field: "description" });
    expect(describePath(["summary", "excluded", 0, "counterpartyName"], masked)).toEqual({ rows: [7], field: "counterparty name" });
    expect(describePath(["flags", 0, "reason"], masked)).toEqual({ rows: [7], field: "flag reason" });
    expect(describePath(["summary", "counterparties", 0, "name"], masked)).toEqual({ rows: [], field: "summary counterparty name" });
    expect(describePath(["transactions", 0, "paymentDesc", "(key)"], masked)).toEqual({
      rows: [7],
      field: "name of a field in description",
    });
  });

  it("uses only fixed field labels, never a step of the path", () => {
    const { transactions, summary } = demo();
    const { masked } = maskCase(transactions, summary, computeFlags(transactions));
    expect(describePath(["summary", "totals", "inTotals", "Ivan Petrov", "(key)"], masked)).toEqual({
      rows: [],
      field: "summary name of a field in IN totals",
    });
    expect(describePath(["transactions", 0, "Ivan Petrov"], masked).field).toBe("unknown field");
    expect(describePath(["Ivan Petrov", "(key)"], masked).field).toBe("name of an unknown field");
    expect(describePath(["flags", 0, "reasonParams", "kind"], masked).field).toBe("flag reason parameters");
  });

  it("never shows a leaked object key in the leak report", () => {
    const { transactions, summary } = demo();
    const view = buildAiView(transactions, summary, PROFILE, [], {
      maskCase: (...args: Parameters<typeof maskCase>) => {
        const result = maskCase(...args);
        result.masked.summary.totals.inTotals["Ivan Petrov"] = 1;
        return result;
      },
      computeFlags,
    });
    expect(view.status).toBe("leaks");
    expect(isRawFree(view)).toBe(true);
  });
});

describe("mask config", () => {
  it("is frozen, so nothing can weaken masking at runtime", () => {
    expect(Object.isFrozen(maskConfig)).toBe(true);
    expect(Object.isFrozen(maskConfig.patterns)).toBe(true);
    expect(() => {
      (maskConfig as { minLeakPlainDigits: number }).minLeakPlainDigits = 99;
    }).toThrow(TypeError);
    expect(() => (maskConfig.refKeywords as string[]).push("x")).toThrow(TypeError);
  });
});

describe("lists that control masking", () => {
  it("are frozen", async () => {
    const { CURRENCY_CODES, isCurrencyCode } = await import("../currency-codes");
    const { COUNTRY_CODES } = await import("../country-codes");
    const { flagsConfig } = await import("../flags-config");
    const { ALLOWLIST_EN, EXCLUDED_AS_NAMES, KEEP_DESPITE_NAME } = await import("../mask-allowlist");
    const { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } = await import("../mask-allowlist-lt");
    for (const list of [CURRENCY_CODES, COUNTRY_CODES, ALLOWLIST_EN, EXCLUDED_AS_NAMES, KEEP_DESPITE_NAME, ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT]) {
      expect(() => (list as string[]).push("jonaitis")).toThrow(TypeError);
    }
    expect(() => {
      (flagsConfig.countryNames as Record<string, string>).RU = "Petras Petraitis";
    }).toThrow(TypeError);
    expect(isCurrencyCode("ZILVINAS")).toBe(false);
  });
});

describe("error type and logging", () => {
  it("shows only built-in error names, never a custom name or the message", () => {
    const { transactions, summary } = demo();
    const custom = new Error("cannot read Ivan Petrov");
    custom.name = "Jonas Jonaitis LT121000011101001000";
    const view = buildAiView(transactions, summary, PROFILE, [], {
      computeFlags,
      maskCase: () => {
        throw custom;
      },
    });
    expect(view).toEqual({ status: "error", errorType: "UnknownError" });
    expect(errorTypeOf(new TypeError("x"))).toBe("TypeError");
    expect(errorTypeOf("a string")).toBe("UnknownError");
  });

  it("logs only the error type and stack frames, and only in development", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new TypeError("cannot read Ivan Petrov at LT121000011101001000");
    try {
      logMaskingError(error);
      expect(spy).not.toHaveBeenCalled();
      vi.stubEnv("NODE_ENV", "development");
      logMaskingError(error);
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = String(spy.mock.calls[0][0]);
      expect(logged).toMatch(/^Masking failed: TypeError\n\s+at /);
      expect(logged).not.toMatch(/Ivan|Petrov|LT12/);
    } finally {
      vi.unstubAllEnvs();
      spy.mockRestore();
    }
  });
});

describe("describePath for insights", () => {
  it("names the statistics fields and their rows", () => {
    const { transactions, summary } = demo();
    const { masked } = maskCase(transactions, summary, computeFlags(transactions), PROFILE);
    expect(describePath(["insights", "topCounterparties", "in", 0], masked).field).toBe("top counterparties");
    expect(describePath(["insights", "redFlags", "major", "label"], masked)).toEqual({
      rows: masked.insights.redFlags.major!.rowNumbers,
      field: "flag label",
    });
    expect(describePath(["insights", "countries", "in", "byCurrency", 0, "countries", 0, "total"], masked)).toEqual({
      rows: masked.insights.countries.in.byCurrency[0].countries[0].rowNumbers,
      field: "total",
    });
    expect(describePath(["insights", "cardWithdrawalRows"], masked).field).toBe("card withdrawal rows");
  });
});
