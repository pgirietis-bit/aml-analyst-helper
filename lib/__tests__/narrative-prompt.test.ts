import { describe, expect, it } from "vitest";
import { checkCitations } from "../narrative/citations";
import { ANALYST_DECISION_LINE, NARRATIVE_SECTIONS, NARRATIVE_SYSTEM_PROMPT } from "../narrative/prompt";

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

  it("asks for flag names instead of flag ids", () => {
    for (const name of ["High-risk country", "Medium-risk country", "Pass-through", "Many small inbound", "Rejected / pending", "Keyword"]) {
      expect(NARRATIVE_SYSTEM_PROMPT).toContain(`"${name}"`);
    }
    expect(NARRATIVE_SYSTEM_PROMPT).toMatch(/never by their id/);
  });

  it("a draft that follows the prompt passes the citation check", () => {
    const draft = `## Summary
Funds received from COMPANY_1 were forwarded to PERSON_2 within one day; major red flag: pass-through, minor red flag: rejected transaction [rows 2, 3, 4, 9].

## Customer
Risk level medium, country LT [profile].
Business activity: not available in the provided data

## Trigger
Pass-through (red) and Rejected / pending (yellow) [rows 4, 9].

## Activity and analysis
From 2026-03-01 to 2026-03-10 the account received EUR 9,800.00 and sent EUR 9,500.00 [rows 2, 3, 4].

## Counterparty review
- COMPANY_1 (LT): 2 incoming payments, EUR 9,800.00, 2026-03-01 to 2026-03-02 [rows 2, 3; COMPANY_1].
- PERSON_2 (AE): 1 outgoing payment, EUR 9,500.00, 2026-03-03 [row 4; PERSON_2].

## Draft conclusion
The pass-through to AE and the rejected withdrawal suggest further review [rows 4, 9].
- To check: source of funds for the incoming payments [rows 2, 3].
${ANALYST_DECISION_LINE}`;
    const known = { rowNumbers: new Set([2, 3, 4, 9]), tokens: new Set(["COMPANY_1", "PERSON_2"]) };
    expect(checkCitations(draft, known)).toEqual([]);
  });
});
