import { describe, expect, it } from "vitest";
import {
  checkCitations,
  citedRows,
  describeWarning,
  parseCitations,
  splitParagraphs,
  withNoFlagsLine,
  type CitationWarning,
} from "../narrative/citations";
import { ANALYST_DECISION_LINE, NO_FLAGS_LINE } from "../narrative/prompt";
import { knownData } from "./known-data";

const known = knownData();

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

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const PASS = { id: "F2" as const, severity: "red" as const, label: "Pass-through", rowNumbers: [2, 3] };
const REJECTED = { id: "F4" as const, severity: "yellow" as const, label: "Rejected / pending", rowNumbers: [9] };
const flagged = knownData({
  flags: [PASS, REJECTED],
  major: PASS,
  minor: REJECTED,
  rowTokens: { 2: ["COMPANY_1"], 4: ["PERSON_2"] },
});
const MAJOR_LINE = "**Major red flag** – Pass-through. Funds left within one day. [rows 2, 3]";
const MINOR_LINE = "**Minor red flag** – Rejected / pending. One payment was rejected. [row 9]";
const draftOf = (...paragraphs: string[]) => [...paragraphs, ANALYST_DECISION_LINE].join("\n\n");
const kinds = (warnings: CitationWarning[]) => warnings.map((w) => w.kind);
const check = (known_: ReturnType<typeof knownData>, ...paragraphs: string[]) => kinds(checkCitations(draftOf(...paragraphs), known_));

describe("red flag lines", () => {
  it("accepts lines that match the computed flags, also without a blank line between them", () => {
    expect(check(flagged, MAJOR_LINE, MINOR_LINE)).toEqual([]);
    expect(check(flagged, `${MAJOR_LINE}\n${MINOR_LINE}`)).toEqual([]);
  });

  it("missing-trigger: a major flag without its line; not without a major flag", () => {
    expect(check(flagged, "Activity [row 2].")).toEqual(["missing-trigger"]);
    expect(check(knownData(), "Activity [row 2].")).toEqual([]);
  });

  it("trigger-mismatch: another label, or a line for a flag that is null", () => {
    expect(check(flagged, MAJOR_LINE.replace("Pass-through", "Keyword"))).toEqual(["trigger-mismatch"]);
    expect(check(flagged, MAJOR_LINE, MINOR_LINE.replace("Rejected / pending", "Pass-through"))).toEqual(["trigger-mismatch"]);
    const majorOnly = knownData({ flags: [PASS], major: PASS });
    expect(check(majorOnly, MAJOR_LINE, MINOR_LINE)).toEqual(["trigger-mismatch"]);
    expect(check(majorOnly, MAJOR_LINE)).toEqual([]);
  });

  it("flag-id-in-text", () => {
    expect(check(knownData(), "F2 fired [row 2].")).toEqual(["flag-id-in-text"]);
    expect(check(knownData(), "Product F25 was paid [row 2].")).toEqual([]);
  });
});

describe("draft conclusion", () => {
  const strongest = (text: string) => check(flagged, MAJOR_LINE, text);

  it("strongest-indicator-unknown: only for a name that is not a fired flag", () => {
    expect(strongest("The strongest indicator is Keyword [row 2].")).toEqual(["strongest-indicator-unknown"]);
    expect(strongest("The strongest indicator is the Pass-through of funds [rows 2, 3].")).toEqual([]);
    expect(check(knownData(), "The strongest indicator is Pass-through [row 2].")).toEqual(["strongest-indicator-unknown"]);
  });

  it("unsupported-conclusion: no row of the named flag is cited", () => {
    expect(strongest("The strongest indicator is Pass-through [row 9].")).toEqual(["unsupported-conclusion"]);
    expect(strongest("The strongest indicator is Pass-through [rows 3, 9].")).toEqual([]);
  });

  it("unsupported-conclusion: a named counterparty is neither cited nor on a cited row", () => {
    expect(strongest("The strongest indicator is Pass-through to PERSON_2 [row 3].")).toEqual(["unsupported-conclusion"]);
    expect(strongest("The strongest indicator is Pass-through to PERSON_2 [row 3; PERSON_2].")).toEqual([]);
    expect(strongest("The strongest indicator is Pass-through from COMPANY_1 [rows 2, 3].")).toEqual([]);
  });

  it("dismissed-flag: whole words, any case, only when a flag fired", () => {
    expect(strongest("This is a False Positive [row 2].")).toEqual(["dismissed-flag"]);
    expect(strongest("This is not suspicious [row 2].")).toEqual(["dismissed-flag"]);
    expect(strongest("The casino concern is noted [row 2].")).toEqual([]);
    expect(check(knownData(), "No concerns were identified [row 2].")).toEqual([]);
  });

  it("unsupported-conclusion: a token that is no counterparty needs no source", () => {
    const known_ = knownData({ flags: [PASS], major: PASS, tokens: ["REF_1"] });
    expect(check(known_, MAJOR_LINE, "The strongest indicator is Pass-through with reference REF_1 [row 2].")).toEqual([]);
  });

  it("too-many-to-check: more than 3 items", () => {
    const items = (n: number) => range(1, n).map(() => "- To check: source of funds [row 2].").join("\n");
    expect(check(knownData(), items(4))).toEqual(["too-many-to-check"]);
    expect(check(knownData(), items(3))).toEqual([]);
  });

  const card = knownData({ cardRows: [10, 11] });
  const CARD_CHECK = "- To check: whether the card withdrawal goes to the customer's own card [rows 10, 11].";

  it("missing-card-check: card rows without a check about the card", () => {
    expect(check(card, "- To check: source of funds [row 2].")).toEqual(["missing-card-check"]);
    expect(check(card, CARD_CHECK)).toEqual([]);
    expect(check(knownData(), "- To check: source of funds [row 2].")).toEqual([]);
  });

  it("unsupported-conclusion: the card check cites no card withdrawal row", () => {
    expect(check(card, CARD_CHECK.replace("[rows 10, 11]", "[row 2]"))).toEqual(["unsupported-conclusion"]);
    expect(check(card, CARD_CHECK, "- To check: the card payments [row 2].")).toEqual([]);
  });

  it("card-attempt-wording: a card row that did not complete is called attempted", () => {
    const rejected = knownData({ cardRows: [10], rejected: [10] });
    const bullet = (text: string) => `- To check: whether the ${text} goes to the customer's own card [row 10].`;
    expect(check(rejected, bullet("card withdrawal"))).toEqual(["card-attempt-wording"]);
    expect(check(rejected, bullet("attempted card withdrawal"))).toEqual([]);
    expect(check(knownData({ cardRows: [10] }), bullet("card withdrawal"))).toEqual([]);
  });
});

describe("wide-citation", () => {
  const rows = range(2, 40);
  const cite = (known_: ReturnType<typeof knownData>, source: string) => check(known_, `Payments were received ${source}.`);

  it("is raised for more than 10 rows, not for 10", () => {
    expect(cite(knownData({ rows }), "[rows 2-12]")).toEqual(["wide-citation"]);
    expect(cite(knownData({ rows }), "[rows 2-11]")).toEqual([]);
  });

  it("is not raised for exactly the rows of a fired flag, one flag or one label", () => {
    const known_ = knownData({
      rows,
      flags: [
        { label: "Keyword", rowNumbers: range(2, 13) },
        { label: "Keyword", rowNumbers: range(20, 31) },
      ],
    });
    expect(cite(known_, "[rows 2-13]")).toEqual([]);
    expect(cite(known_, "[rows 2-13, 20-31]")).toEqual([]);
    expect(cite(known_, "[rows 2-14]")).toEqual(["wide-citation"]);
    expect(cite(known_, "[rows 2-12]")).toEqual(["wide-citation"]);
  });

  it("is not raised for exactly the rows of an insights entry", () => {
    const cardRows = range(2, 13);
    const known_ = knownData({ rows, cardRows });
    expect(check(known_, "- To check: the card [rows 2-13].")).toEqual([]);
    expect(check(known_, "- To check: the card [rows 2-14].")).toEqual(["wide-citation"]);
  });
});

describe("no-flags line", () => {
  const none = knownData();
  const withFlags = flagged.insights;
  const occurrences = (text: string) => text.split(NO_FLAGS_LINE).length - 1;
  const section = (name: string, body: string) => `## ${name}\n${body}`;
  const build = (summary: string, trigger: string | null) =>
    [
      section("Summary", summary),
      ...(trigger === null ? [] : [section("Trigger", trigger)]),
      section("Activity", "Payments were received [row 2]."),
      section("Draft conclusion", `No indicators were found [row 2].\n${ANALYST_DECISION_LINE}`),
    ].join("\n\n");
  const EXPECTED = build("Regular payments [row 2].", NO_FLAGS_LINE);

  it("is accepted without a source only as the exact sentence and only without flags", () => {
    expect(checkCitations(EXPECTED, none)).toEqual([]);
    expect(check(none, `${NO_FLAGS_LINE.slice(0, -1)} here.`)).toEqual(["uncited-paragraph"]);
    expect(check(none, `**${NO_FLAGS_LINE}** Nothing else.`)).toEqual(["uncited-paragraph"]);
    expect(check(flagged, MAJOR_LINE, NO_FLAGS_LINE)).toEqual(["uncited-paragraph"]);
  });

  it.each([
    ["an empty section", ""],
    ["other text", "Nothing was triggered [row 2].\n\n**Major red flag** – Keyword. Text. [row 2]"],
    ["the line itself", NO_FLAGS_LINE],
    ["the line twice, bold and cited", `**${NO_FLAGS_LINE}**\n- ${NO_FLAGS_LINE} [row 2]`],
  ])("replaces a Trigger section with %s", (_name, trigger) => {
    expect(withNoFlagsLine(build("Regular payments [row 2].", trigger), none.insights)).toBe(EXPECTED);
  });

  it("ends up once when the model also writes it elsewhere", () => {
    for (const summary of [
      `Regular payments [row 2].\n${NO_FLAGS_LINE}`,
      `Regular payments [row 2]. ${NO_FLAGS_LINE}`,
      `${NO_FLAGS_LINE} Regular payments [row 2].`,
      `Regular payments [row 2].\n- **${NO_FLAGS_LINE}** [row 2].`,
    ]) {
      const out = withNoFlagsLine(build(summary, NO_FLAGS_LINE), none.insights);
      expect(occurrences(out)).toBe(1);
      expect(out).toContain("Regular payments [row 2].");
      expect(checkCitations(out, none)).toEqual([]);
    }
  });

  it("is inserted when the model leaves the section out", () => {
    expect(withNoFlagsLine(build("Regular payments [row 2].", null), none.insights)).toBe(EXPECTED);
    const bare = withNoFlagsLine(`Text [row 2].\n${ANALYST_DECISION_LINE}`, none.insights);
    expect(bare).toBe(`Text [row 2].\n\n## Trigger\n${NO_FLAGS_LINE}\n\n${ANALYST_DECISION_LINE}`);
  });

  it("leaves a draft unchanged when a flag fired", () => {
    const draft = build("Text [row 2].", MAJOR_LINE);
    expect(withNoFlagsLine(draft, withFlags)).toBe(draft);
  });
});

describe("new warning messages", () => {
  it("hold paragraph numbers only", () => {
    for (const kind of ["trigger-mismatch", "flag-id-in-text", "strongest-indicator-unknown", "dismissed-flag", "wide-citation", "unsupported-conclusion", "card-attempt-wording"] as const) {
      expect(describeWarning({ kind, paragraph: 3 })).toMatch(/^Paragraph 3 /);
    }
    for (const kind of ["missing-trigger", "too-many-to-check", "missing-card-check"] as const) {
      expect(describeWarning({ kind })).not.toBe("");
    }
  });
});

describe("headings written in other ways", () => {
  const none = knownData().insights;
  const rest = `Payments were received [row 2].\n${ANALYST_DECISION_LINE}`;

  it.each(["Activity:", "Activity", "**Activity**", "3. Activity", "## 4. Activity"])(
    "keeps the section that starts with %s after Trigger",
    (heading) => {
      const out = withNoFlagsLine(`## Trigger\nNothing here.\n\n${heading}\n${rest}`, none);
      expect(out).toBe(`## Trigger\n${NO_FLAGS_LINE}\n\n${heading}\n${rest}`);
    },
  );

  it.each(["## 3. Trigger", "## Trigger (rule-based flags)", "**Trigger:**", "Trigger:", "## Trigger – flags"])(
    "recognises %s as the Trigger section",
    (heading) => {
      const out = withNoFlagsLine(`${heading}\nNothing here.\n\n## Activity\n${rest}`, none);
      expect(out).toBe(`## Trigger\n${NO_FLAGS_LINE}\n\n## Activity\n${rest}`);
    },
  );
});

describe("a draft cannot make the checks expensive", () => {
  it("reads long crafted lines quickly", () => {
    const spaces = " ".repeat(20_000);
    const drafts = [
      `## ${spaces}x\u2028y`,
      `## ${spaces}x\ry`,
      `## x${spaces}\u2029y`,
      `**Trigger**${spaces}x`,
      "[row ".repeat(4_000),
      "[".repeat(20_000),
      `[rows 1${spaces}x]`,
      `[rows ${spaces}1\u2028]`,
      `${NO_FLAGS_LINE} ${"[".repeat(20_000)}`,
      "(".repeat(20_000),
    ];
    const known_ = knownData();
    const start = performance.now();
    for (const draft of drafts) checkCitations(withNoFlagsLine(draft, known_.insights), known_);
    // Generous for a slow CI machine; the old heading pattern needed minutes for one such line.
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("stops reading rows at the per-draft cap and says so once", () => {
    const brackets = (n: number) => Array.from({ length: n }, () => "Paid [rows 1-500].").join("\n\n");
    expect(check(knownData(), brackets(10))).not.toContain("too-many-cited-rows");

    const warnings = checkCitations(draftOf(brackets(1_000)), knownData());
    expect(warnings.filter((w) => w.kind === "too-many-cited-rows")).toHaveLength(1);
    expect(warnings.filter((w) => w.kind === "unknown-row")).toHaveLength(20);
    expect(warnings.some((w) => w.kind === "bad-citation" || w.kind === "uncited-paragraph")).toBe(false);
    expect(parseCitations(brackets(1_000)).flatMap((c) => c.rows)).toHaveLength(5_000);
    expect(describeWarning({ kind: "too-many-cited-rows" })).not.toBe("");
  });
});

describe("no-flags line: text that cannot be placed for certain", () => {
  const none = knownData();
  const tail = `## Counterparty review\n- COMPANY_1 paid once [row 2].\n\n## Draft conclusion\nNo indicators were found [row 2].\n${ANALYST_DECISION_LINE}`;

  it.each(["- Activity", "Activity and analysis", "**Activity and analysis**", "## Activity and analysis", "*Activity*"])(
    "keeps everything under %s and warns",
    (heading) => {
      const model = `Nothing here [row 2].\n\n${heading}\nPayments were received [row 3].`;
      for (const draft of [`## Trigger\n${model}\n\n${tail}`, `## Trigger\n${model}\n\n## Activity\nMore [row 2].\n\n${tail}`]) {
        const out = withNoFlagsLine(draft, none.insights);
        expect(out.startsWith(`## Trigger\n${NO_FLAGS_LINE}\n\n${model}`)).toBe(true);
        expect(out).toContain(tail);
        expect(kinds(checkCitations(out, none))).toContain("unexpected-trigger-text");
      }
    },
  );

  it("keeps the text when no Activity heading follows it", () => {
    const out = withNoFlagsLine(`## Trigger\nNothing here [row 2].\n\n${tail}`, none.insights);
    expect(out).toBe(`## Trigger\n${NO_FLAGS_LINE}\n\nNothing here [row 2].\n\n${tail}`);
    expect(kinds(checkCitations(out, none))).toEqual(["unexpected-trigger-text"]);
  });

  it("does not warn when only the line is there", () => {
    const out = withNoFlagsLine(`## Trigger\n\n${tail}`, none.insights);
    expect(out).toBe(`## Trigger\n${NO_FLAGS_LINE}\n\n${tail}`);
    expect(checkCitations(out, none)).toEqual([]);
  });
});

describe("bold lines", () => {
  it("checks a bold sentence like any paragraph", () => {
    const warnings = checkCitations(draftOf("**This case should be closed [row 999].**", "**No source here.**"), knownData());
    expect(warnings).toContainEqual({ kind: "decision-wording", paragraph: 1 });
    expect(warnings).toContainEqual({ kind: "unknown-row", row: 999 });
    expect(warnings).toContainEqual({ kind: "uncited-paragraph", paragraph: 2 });
  });

  it("treats only exact section names and short labels as headings", () => {
    expect(splitParagraphs("**Summary**\n**Draft conclusion:**\n**Incoming:**\n**Outgoing**:")).toEqual([]);
    expect(splitParagraphs("**Activity and analysis**\n\n**Activity (no concerns)**")).toHaveLength(2);
  });
});
