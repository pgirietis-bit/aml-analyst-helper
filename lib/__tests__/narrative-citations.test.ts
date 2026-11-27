import { describe, expect, it } from "vitest";
import { checkCitations, citedRows, describeWarning, parseCitations, splitParagraphs } from "../narrative/citations";
import { ANALYST_DECISION_LINE } from "../narrative/prompt";

const known = { rowNumbers: new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), tokens: new Set(["COMPANY_1", "PERSON_2", "IBAN_3"]) };

const GOOD = `## Client profile
The client profile risk level is medium and the country is LT [rows 2, 3].

## Alert trigger
Two inbound transfers from COMPANY_1 were followed by outbound transfers within one day [rows 2, 3; COMPANY_1].

## Counterparty overview
- COMPANY_1 sent 2 transfers totalling 9 800.00 EUR [rows 2-3].
- PERSON_2 received 9 500.00 EUR [row 4; PERSON_2].

## Red flags with evidence
- Pass-through: 97% of inbound funds forwarded within 3 days [rows 2, 3, 4].
- Expected monthly turnover: not available in the provided data.

## Draft conclusion
The indicators above suggest further review [rows 2-4].
${ANALYST_DECISION_LINE}`;

describe("checkCitations", () => {
  it("accepts a draft where every paragraph is cited with known rows and tokens", () => {
    expect(checkCitations(GOOD, known)).toEqual([]);
  });

  it("catches a made-up row number", () => {
    const draft = GOOD.replace("[row 4; PERSON_2]", "[row 44; PERSON_2]");
    expect(checkCitations(draft, known)).toEqual([{ kind: "unknown-row", row: 44 }]);
  });

  it("catches a made-up row inside a range", () => {
    const draft = GOOD.replace("[rows 2-3]", "[rows 9-12]");
    expect(checkCitations(draft, known)).toEqual([{ kind: "unknown-row", row: 12 }]);
  });

  it("catches an uncited paragraph", () => {
    const draft = GOOD.replace(" [rows 2, 3].", ".");
    expect(checkCitations(draft, known)).toEqual([{ kind: "uncited-paragraph", paragraph: 1 }]);
  });

  it("catches an uncited bullet", () => {
    const draft = GOOD.replace(" [rows 2, 3, 4].", ".");
    expect(checkCitations(draft, known)).toEqual([{ kind: "uncited-paragraph", paragraph: 5 }]);
  });

  it("catches a token that is not in the data, cited or in plain text", () => {
    const draft = GOOD.replace("[rows 2-4].", "[rows 2-4; COMPANY_9]. PERSON_7 is unrelated [row 2].");
    expect(checkCitations(draft, known)).toEqual([
      { kind: "unknown-token", token: "COMPANY_9" },
      { kind: "unknown-token", token: "PERSON_7" },
    ]);
  });

  it("catches a citation it cannot read", () => {
    const draft = GOOD.replace("[rows 2, 3].", "[rows two and three].");
    expect(checkCitations(draft, known)).toEqual([
      { kind: "bad-citation", paragraph: 1 },
      { kind: "uncited-paragraph", paragraph: 1 },
    ]);
  });

  it("catches a missing analyst-decision line", () => {
    const draft = GOOD.replace(ANALYST_DECISION_LINE, "");
    expect(checkCitations(draft, known)).toEqual([{ kind: "missing-analyst-line" }]);
  });

  it("catches wording that decides the case", () => {
    for (const phrase of ["The case should be closed", "We recommend to escalate", "The case is closed", "File a SAR", "auto-close"]) {
      const draft = GOOD.replace("The indicators above suggest further review", phrase);
      expect(checkCitations(draft, known)).toContainEqual({ kind: "decision-wording", paragraph: 7 });
    }
  });

  it("does not treat [REDACTED] as a citation", () => {
    const draft = GOOD.replace("[rows 2, 3].", "[REDACTED].");
    expect(checkCitations(draft, known)).toEqual([{ kind: "uncited-paragraph", paragraph: 1 }]);
  });

  it("accepts [profile] as the source of profile facts, alone or with rows", () => {
    const draft = GOOD.replace("[rows 2, 3].", "[profile].").replace("[rows 2-3].", "[rows 2-3; profile].");
    expect(checkCitations(draft, known)).toEqual([]);
    expect(parseCitations("[profile]")).toEqual([{ rows: [], tokens: [], profile: true }]);
  });

  it("refuses ranges that are reversed or huge", () => {
    expect(parseCitations("[rows 9-2]")).toEqual([]);
    expect(parseCitations("[rows 2-9000]")).toEqual([]);
  });
});

describe("helpers", () => {
  it("splitParagraphs drops headings and splits list items", () => {
    expect(splitParagraphs("## A\nfirst\nline\n\n- one\n- two\n1. three")).toEqual(["first line", "- one", "- two", "1. three"]);
  });

  it("splitParagraphs treats short labels like \"Incoming:\" as headings, not uncited paragraphs", () => {
    expect(splitParagraphs("Incoming:\n- one [row 2]\nOutgoing payments:\n- two [row 3]")).toEqual(["- one [row 2]", "- two [row 3]"]);
    // A real sentence ending with a colon stays a paragraph and still needs a source.
    expect(splitParagraphs("The account received these four payments:")).toEqual(["The account received these four payments:"]);
  });

  it("citedRows lists every cited row once, sorted", () => {
    expect(citedRows(GOOD)).toEqual([2, 3, 4]);
  });

  it("describeWarning never repeats draft text", () => {
    expect(describeWarning({ kind: "uncited-paragraph", paragraph: 3 })).toBe("Paragraph 3 has no source (row numbers, counterparty token or profile).");
  });
});
