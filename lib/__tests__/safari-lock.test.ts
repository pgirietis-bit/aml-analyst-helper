import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { maskCase } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { createSafeToSend } from "../safe-to-send";
import { buildCounterpartySummary } from "../summary";
import type { ClientProfile } from "../types";

// Locks the exact output of flags and masking for both demo cases, so a change in the code (for
// example a regex rewritten for browser compatibility) cannot silently change a result. The golden
// files hold the flags and the masked payload of the fictional demo files only (the flags file has the
// demo IBANs as counterparty keys, as computeFlags returns them; the payload body is masked).
//
// A failing test means a result changed. Check the diff; only if the change is intended, review it
// and regenerate with:  WRITE_GOLDEN=1 npx vitest run lib/__tests__/safari-lock.test.ts

const GOLDEN_DIR = join(__dirname, "__golden__");
const PROFILE: ClientProfile = { businessActivity: "Online shop", riskLevel: "medium", country: "LT" };
const CASES = [
  { name: "demo-case-1", file: "demo-case-1-pass-through-uae.csv" },
  { name: "demo-case-2", file: "demo-case-2-online-pharma-funnel.csv" },
];

/** Compares with a golden file (line endings ignored, so a CRLF checkout on Windows still matches). */
function expectGolden(name: string, actual: string) {
  const path = join(GOLDEN_DIR, name);
  if (process.env.WRITE_GOLDEN === "1") {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(path, actual, "utf8");
  }
  expect(existsSync(path), `missing golden file ${name}`).toBe(true);
  expect(readFileSync(path, "utf8").replace(/\r\n/g, "\n")).toBe(actual);
}

describe("golden output of the demo cases", () => {
  for (const { name, file } of CASES) {
    describe(name, () => {
      const csv = readFileSync(join(__dirname, "..", "..", "sample-data", file), "utf8");
      const transactions = parseTransactionsCsv(csv).transactions;
      const flags = computeFlags(transactions);
      const { masked, tokenMap } = maskCase(transactions, buildCounterpartySummary(transactions), flags, PROFILE);
      const result = createSafeToSend(masked, tokenMap);

      it("passes the leak check", () => {
        expect(result.ok).toBe(true);
      });

      it("raises exactly the locked flags", () => {
        expect(flags.length).toBeGreaterThan(0);
        expectGolden(`${name}.flags.json`, `${JSON.stringify(flags, null, 2)}\n`);
      });

      it("sends exactly the locked payload body", () => {
        if (!result.ok) throw new Error("the demo case must pass the leak check");
        // The golden file is the same JSON, indented so a change can be reviewed line by line.
        expect(JSON.stringify(JSON.parse(result.value.body))).toBe(result.value.body);
        expectGolden(`${name}.body.json`, `${JSON.stringify(JSON.parse(result.value.body), null, 2)}\n`);
      });
    });
  }
});
