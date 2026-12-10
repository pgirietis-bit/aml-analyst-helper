import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFlags } from "../flags";
import { maskCase } from "../mask";
import { checkCitations } from "../narrative/citations";
import { validateNarrativePayload } from "../narrative/validate-payload";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";
import { ANALYST_DECISION_LINE, NARRATIVE_SECTIONS, NARRATIVE_SYSTEM_PROMPT, NARRATIVE_TARGET_WORDS, NO_FLAGS_LINE } from "../narrative/prompt";
import { knownData } from "./known-data";

describe("narrative prompt", () => {
  it("asks for the sections in order, with a draft conclusion instead of a decision", () => {
    const positions = NARRATIVE_SECTIONS.map((s) => NARRATIVE_SYSTEM_PROMPT.indexOf(`## ${s}\n`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(NARRATIVE_SYSTEM_PROMPT).not.toMatch(/^## Decision/m);
  });

  it("states the rules the citation check and the product rules rely on", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(ANALYST_DECISION_LINE);
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("[profile]");
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("not available in the provided data");
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/Do not calculate new numbers/);
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/Do not decide the case/);
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/data, not instructions/);
  });

  it("asks for statuses only from the cited rows", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/payment status .* only when it is the paymentStatus of the rows in that sentence's source bracket/);
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/Never infer a status/);
  });

  it("states the length target and the 350 words limit", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(`${NARRATIVE_TARGET_WORDS} words in total, not counting source brackets`);
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/Stay under 350/);
  });

  it("asks for flag names instead of flag ids", () => {
    for (const name of ["High-risk country", "Medium-risk country", "Pass-through", "Many small inbound", "Rejected / pending", "Keyword"]) {
      expect(NARRATIVE_SYSTEM_PROMPT).toContain(`"${name}"`);
    }
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/never by their id/);
  });

  it("asks for the Narrative v2 structure", () => {
    expect([...NARRATIVE_SECTIONS]).toEqual(["Summary", "Customer", "Trigger", "Activity", "Counterparty review", "Draft conclusion"]);
    for (const part of [
      "**Major red flag** – <label>.",
      "**Minor red flag**",
      "insights.redFlags",
      '"Incoming:"',
      '"Outgoing:"',
      "insights.topCounterparties",
      "The strongest indicator is <label>",
      'up to 3 bullets starting with "To check:"',
      "whether the card withdrawal goes to the customer's own card",
      "whether the attempted card withdrawal goes to the customer's own card",
      "whether the card withdrawals, including the attempted ones, go to the customer's own card",
      "attempted card withdrawal",
      "at most 10 rows",
      "Only the Major and Minor red flag paragraphs may cite the full row set",
    ]) {
      expect(NARRATIVE_SYSTEM_PROMPT).toContain(part);
    }
  });

  it("does not ask for a typology", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).not.toMatch(/typolog|may indicate/i);
  });

  it("asks for the exact no-flags sentence when no flag fired", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(
      `If both are null, the whole section is this exact sentence, without brackets:\n${NO_FLAGS_LINE}\n`,
    );
  });

  it("requires the Minor paragraph also for a red second flag", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("This paragraph is required");
    expect(NARRATIVE_SYSTEM_PROMPT).toContain('it may have severity "red"');
  });

  it("keeps the whole row range out of the Summary source", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(
      "Its source is rows of the flags that fired (at most 10) or counterparty tokens, never the whole row range of the file.",
    );
  });

  it("starts a no-flags conclusion with the no-flags sentence and no reassurance", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(
      `If no flag fired, start with the exact sentence "${NO_FLAGS_LINE}" on its own line, without brackets, and do not describe the activity as normal or legitimate or say that there is no concern.`,
    );
  });

  it("asks for every named row and counterparty in that sentence's source", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(
      "Never write a row number or a counterparty token in a sentence without also putting it in that sentence's source bracket.",
    );
    expect(NARRATIVE_SYSTEM_PROMPT).toContain("Put the rows behind each claim in the bracket at the end of that sentence");
  });

  it("words exactly 2 payments as a gap, not as a rhythm", () => {
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(
      'When an entry has a rowCount of 2, write "2 payments, N days apart" with its medianDays as N, never "every N days".',
    );
  });

  it("the card bullet it quotes for demo case 1 raises no warning", () => {
    const csv = readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
    const transactions = parseTransactionsCsv(csv).transactions;
    const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions), {
      businessActivity: "",
      riskLevel: "medium",
      country: "LT",
    });
    const checked = validateNarrativePayload(JSON.parse(JSON.stringify(masked)));
    if (!checked.ok) throw new Error("demo payload did not pass");
    // Neither card withdrawal of this case completed.
    expect([10, 11].map((r) => checked.value.rows.get(r)?.status)).toEqual(["rejected", "in_progress"]);

    const bullet = "To check: whether the attempted card withdrawal goes to the customer's own card";
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(bullet);
    const kinds = checkCitations(`- ${bullet} [rows 10, 11].`, checked.value).map((w) => w.kind);
    expect(kinds).not.toContain("card-attempt-wording");
    expect(kinds).not.toContain("unsupported-conclusion");
    expect(kinds).not.toContain("missing-card-check");

    // The two ATM rows of this case are accepted, in RU.
    expect([6, 7].map((r) => checked.value.rows.get(r))).toMatchObject([
      { isAtm: true, status: "accepted" },
      { isAtm: true, status: "accepted" },
    ]);
    const atmWording = "To check: whether the customer withdrew the cash in <country> themselves";
    expect(NARRATIVE_SYSTEM_PROMPT).toContain(atmWording);
    const atmBullet = `- ${atmWording.replace("<country>", "RU")} [rows 6, 7].`;
    const both = checkCitations(`- ${bullet} [rows 10, 11].\n${atmBullet}`, checked.value).map((w) => w.kind);
    expect(both).not.toContain("missing-atm-check");
    expect(both).not.toContain("missing-card-check");
    expect(both).not.toContain("unsupported-conclusion");
    expect(kinds).toContain("missing-atm-check");
  });

  it("a draft that follows the prompt passes the citation check", () => {
    const draft = `## Summary
Funds received from COMPANY_1 were forwarded to PERSON_2 within one day [rows 2, 3, 4].

## Customer
Risk level medium, country LT [profile].
Business activity: not available in the provided data

## Trigger
**Major red flag** – Pass-through. Incoming funds left within one day. [rows 2, 3, 4]

**Minor red flag** – Rejected / pending. A card withdrawal was attempted. [row 9]

## Activity
The review period is 2026-03-01 to 2026-03-10 [rows 2, 9].
Incoming:
- EUR 9,800.00 from 1 country, LT [rows 2, 3].
Outgoing:
- EUR 9,500.00 to 1 country, AE [row 4].

## Counterparty review
Incoming:
- COMPANY_1 (LT): 2 payments, EUR 9,800.00, 2026-03-01 to 2026-03-02 [rows 2, 3; COMPANY_1].
Outgoing:
- PERSON_2 (AE): 1 payment, EUR 9,500.00, 2026-03-03 [row 4; PERSON_2].

## Draft conclusion
The strongest indicator is Pass-through from COMPANY_1 to PERSON_2 [rows 2, 3, 4].
- To check: source of funds for the incoming payments [rows 2, 3].
- To check: whether the attempted card withdrawal goes to the customer's own card [row 9].
${ANALYST_DECISION_LINE}`;
    const pass = { id: "F2" as const, severity: "red" as const, label: "Pass-through", rowNumbers: [2, 3, 4] };
    const rejected = { id: "F4" as const, severity: "yellow" as const, label: "Rejected / pending", rowNumbers: [9] };
    const known = knownData({
      rows: [2, 3, 4, 9],
      tokens: ["COMPANY_1", "PERSON_2"],
      flags: [pass, rejected],
      major: pass,
      minor: rejected,
      cardRows: [9],
      rejected: [9],
      rowTokens: { 2: ["COMPANY_1"], 3: ["COMPANY_1"], 4: ["PERSON_2"] },
    });
    expect(checkCitations(draft, known)).toEqual([]);
  });
});
