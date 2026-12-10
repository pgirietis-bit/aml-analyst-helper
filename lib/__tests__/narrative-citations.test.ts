import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkCitations,
  citedRows,
  describeWarning,
  parseCitations,
  splitParagraphs,
  type CitationWarning,
} from "../narrative/citations";
import { ANALYST_DECISION_LINE, NO_FLAGS_LINE } from "../narrative/prompt";
import { validateNarrativePayload } from "../narrative/validate-payload";
import { knownData } from "./known-data";

const known = knownData();

const GOOD = `## Customer
The client profile risk level is medium and the country is LT [rows 2, 3].

## Summary
Two inbound transfers from COMPANY_1 were followed by outbound transfers within one day [rows 2, 3; COMPANY_1].

## Counterparty review
- COMPANY_1 sent 2 transfers totalling 9 800.00 EUR [rows 2-3].
- PERSON_2 received 9 500.00 EUR [row 4; PERSON_2].

## Activity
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
    expect(splitParagraphs("## Summary\nfirst\nline\n\n- one\n- two\n1. three")).toEqual(["first line", "- one", "- two", "1. three"]);
  });

  it("splitParagraphs treats \"Incoming:\" and \"Outgoing:\" as headings, not uncited paragraphs", () => {
    expect(splitParagraphs("Incoming:\n- one [row 2]\n**Outgoing:**\n- two [row 3]")).toEqual(["- one [row 2]", "- two [row 3]"]);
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
  rejected: [9],
  rowTokens: { 2: ["COMPANY_1"], 4: ["PERSON_2"] },
});
const MAJOR_LINE = "**Major red flag** – Pass-through. Funds left within one day. [rows 2, 3]";
const MINOR_LINE = "**Minor red flag** – Rejected / pending. One payment was rejected. [row 9]";
const BOTH_LINES = `${MAJOR_LINE}
${MINOR_LINE}`;
const draftOf = (...paragraphs: string[]) => [...paragraphs, ANALYST_DECISION_LINE].join("\n\n");
const kinds = (warnings: CitationWarning[]) => warnings.map((w) => w.kind);
const check = (known_: ReturnType<typeof knownData>, ...paragraphs: string[]) => kinds(checkCitations(draftOf(...paragraphs), known_));

describe("red flag lines", () => {
  it("accepts lines that match the computed flags, also without a blank line between them", () => {
    expect(check(flagged, MAJOR_LINE, MINOR_LINE)).toEqual([]);
    expect(check(flagged, `${MAJOR_LINE}\n${MINOR_LINE}`)).toEqual([]);
  });

  it("missing-trigger: a major flag without its line; not without a major flag", () => {
    expect(check(flagged, MINOR_LINE)).toEqual(["missing-trigger"]);
    expect(check(knownData(), "Activity [row 2].")).toEqual([]);
  });

  it("missing-minor-trigger: a second flag without its line, also a red one", () => {
    expect(check(flagged, MAJOR_LINE)).toEqual(["missing-minor-trigger"]);
    const redMinor = knownData({ flags: [PASS], major: PASS, minor: { ...REJECTED, severity: "red" } });
    expect(check(redMinor, MAJOR_LINE)).toEqual(["missing-minor-trigger"]);
    expect(check(flagged, MAJOR_LINE, MINOR_LINE)).toEqual([]);
    expect(check(knownData({ flags: [PASS], major: PASS }), MAJOR_LINE)).toEqual([]);
  });

  it("trigger-mismatch: another label, or a line for a flag that is null", () => {
    expect(check(flagged, MAJOR_LINE.replace("Pass-through", "Keyword"), MINOR_LINE)).toEqual(["trigger-mismatch"]);
    expect(check(flagged, MAJOR_LINE, MINOR_LINE.replace("Rejected / pending", "Pass-through"))).toEqual(["trigger-mismatch"]);
    const majorOnly = knownData({ flags: [PASS], major: PASS, rejected: [9] });
    expect(check(majorOnly, MAJOR_LINE, MINOR_LINE)).toEqual(["trigger-mismatch"]);
    expect(check(majorOnly, MAJOR_LINE)).toEqual([]);
  });

  it("flag-id-in-text", () => {
    expect(check(knownData(), "F2 fired [row 2].")).toEqual(["flag-id-in-text"]);
    expect(check(knownData(), "Product F25 was paid [row 2].")).toEqual([]);
  });
});

describe("draft conclusion", () => {
  const strongest = (text: string) => check(flagged, BOTH_LINES, text);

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

  const atm = knownData({ atmRows: [6, 7] });
  const ATM_CHECK = "- To check: whether the customer withdrew the cash in RU themselves [rows 6, 7].";

  it("missing-atm-check: accepted ATM rows without a check about the cash", () => {
    expect(check(atm, ATM_CHECK)).toEqual([]);
    expect(check(atm, "- To check: source of funds [row 2].")).toEqual(["missing-atm-check"]);
    expect(check(knownData(), "- To check: source of funds [row 2].")).toEqual([]);
  });

  it("missing-atm-check: one item lists every ATM country", () => {
    const known_ = knownData({ atmRows: [6, 7, 8] });
    expect(check(known_, "- To check: whether the customer withdrew the cash in RU and LT themselves [rows 6, 7, 8].")).toEqual([]);
  });

  it("missing-atm-check: only accepted ATM rows need the item", () => {
    expect(check(knownData({ atmRows: [6], rejected: [6] }), "- To check: source of funds [row 2].")).toEqual([]);
  });

  it("unsupported-conclusion: the ATM check cites no ATM row", () => {
    expect(check(atm, ATM_CHECK.replace("[rows 6, 7]", "[row 2]"))).toEqual(["unsupported-conclusion"]);
  });

  it("missing-atm-check: an incoming ATM row (a deposit) needs no item", () => {
    expect(check(knownData({ atmRows: [6], incoming: [6] }), "- To check: source of funds [row 2].")).toEqual([]);
  });

  it("unsupported-conclusion: the ATM check cites only an incoming ATM row", () => {
    const known_ = knownData({ atmRows: [6, 7], incoming: [6] });
    expect(check(known_, ATM_CHECK.replace("[rows 6, 7]", "[row 6]"))).toEqual(["unsupported-conclusion"]);
    expect(check(known_, ATM_CHECK.replace("[rows 6, 7]", "[row 7]"))).toEqual([]);
  });

  it("card and ATM items together raise no warning; a card item about cash is not the ATM item", () => {
    const both = knownData({ cardRows: [10, 11], atmRows: [6, 7] });
    expect(check(both, CARD_CHECK, ATM_CHECK)).toEqual([]);
    const cashCard = "- To check: whether the cash sent by card goes to the customer's own card [rows 10, 11].";
    expect(check(both, cashCard)).toEqual(["missing-atm-check"]);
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

  it("is not raised for exactly the accepted ATM rows", () => {
    const known_ = knownData({ rows, atmRows: range(2, 13) });
    expect(check(known_, "- To check: whether the customer withdrew the cash in RU themselves [rows 2-13].")).toEqual([]);
  });
});

describe("wide-citation on demo case 2", () => {
  const body = JSON.parse(readFileSync(join(__dirname, "__golden__", "demo-case-2.body.json"), "utf8"));
  const checked = validateNarrativePayload(body);
  if (!checked.ok) throw new Error("demo payload did not pass");
  const { major, minor } = checked.value.insights.redFlags;
  const wide = (rows: string) =>
    kinds(checkCitations(`**Major red flag** – Many small inbound. Text. [${rows}]`, checked.value)).includes("wide-citation");

  it("accepts exactly the rows of the major and minor flag, listed or as ranges", () => {
    expect([major!.rowNumbers.length, minor!.rowNumbers.length]).toEqual([46, 37]);
    expect(wide(`rows ${major!.rowNumbers.join(", ")}`)).toBe(false);
    expect(wide("rows 2-10, 12-19, 21-27, 29-34, 36-42, 44-49, 51-53")).toBe(false);
    expect(wide(`rows ${minor!.rowNumbers.join(", ")}`)).toBe(false);
  });

  it("reports the whole row range and a set that is one row short", () => {
    expect(wide("rows 2-53")).toBe(true);
    expect(wide(`rows ${major!.rowNumbers.slice(1).join(", ")}`)).toBe(true);
  });
});

describe("no-flags line", () => {
  const none = knownData();
  const draft = (trigger: string, summary = "Regular payments [row 2].") =>
    `## Summary\n${summary}\n\n## Trigger\n${trigger}\n\n## Activity\nPayments were received [row 2].\n\n## Draft conclusion\nNo indicators were found [row 2].\n${ANALYST_DECISION_LINE}`;
  const found = (text: string, known_ = none) => kinds(checkCitations(text, known_));

  it("is accepted without a source only as the exact sentence and only without flags", () => {
    expect(found(draft(NO_FLAGS_LINE))).toEqual([]);
    expect(found(draft(`${NO_FLAGS_LINE.slice(0, -1)} here.`))).toEqual(["uncited-paragraph", "unexpected-trigger-text"]);
    expect(found(draft(`**${NO_FLAGS_LINE}**`))).toContain("uncited-paragraph");
    expect(check(flagged, BOTH_LINES, NO_FLAGS_LINE)).toEqual(["uncited-paragraph", "false-no-flags-line"]);
  });

  it.each([
    "Nothing was triggered [row 2].",
    `${NO_FLAGS_LINE}\n\nBut see this [row 2].`,
    `${NO_FLAGS_LINE} [row 2]`,
    `${NO_FLAGS_LINE}\nNotes:`,
    `${NO_FLAGS_LINE}\n## Notes [row 2]`,
  ])("reports other text in the Trigger section: %s", (trigger) => {
    expect(found(draft(trigger))).toContain("unexpected-trigger-text");
  });

  it("does not report Trigger text when a flag fired", () => {
    expect(found(draft(MAJOR_LINE), flagged)).not.toContain("unexpected-trigger-text");
  });

  it("may be written in Summary, Trigger and the Draft conclusion without a warning", () => {
    const text = `## Summary\n${NO_FLAGS_LINE}\n\n## Trigger\n${NO_FLAGS_LINE}\n\n## Draft conclusion\n${NO_FLAGS_LINE}\n- To check: the source of funds [row 2].\n${ANALYST_DECISION_LINE}`;
    expect(found(text)).toEqual([]);
  });
});

describe("new warning messages", () => {
  it("hold paragraph numbers only", () => {
    for (const kind of ["trigger-mismatch", "flag-id-in-text", "strongest-indicator-unknown", "dismissed-flag", "wide-citation", "unsupported-conclusion", "card-attempt-wording"] as const) {
      expect(describeWarning({ kind, paragraph: 3 })).toMatch(/^Paragraph 3 /);
    }
    for (const kind of ["missing-trigger", "missing-minor-trigger", "too-many-to-check", "missing-card-check"] as const) {
      expect(describeWarning({ kind })).not.toBe("");
    }
  });
});

describe("headings", () => {
  it("only the six section names are headings", () => {
    const names = ["Summary", "Customer", "Trigger", "Activity", "Counterparty review", "Draft conclusion"];
    for (const name of names) expect(splitParagraphs(`## ${name}\n**${name}**\n**${name}:**\n${name}:`)).toEqual([]);
    expect(splitParagraphs("## Activity and analysis\n\n## 3. Trigger\n\n**Activity (no concerns)**")).toHaveLength(3);
  });

  it("checks any other # line like a paragraph", () => {
    const warnings = checkCitations(draftOf("## This case should be closed [row 999]", "### No source here"), knownData());
    expect(warnings).toContainEqual({ kind: "decision-wording", paragraph: 1 });
    expect(warnings).toContainEqual({ kind: "unknown-row", row: 999 });
    expect(warnings).toContainEqual({ kind: "uncited-paragraph", paragraph: 2 });
  });

  it("checks a bold sentence like any paragraph, and keeps the bold labels", () => {
    const warnings = checkCitations(draftOf("**This case should be closed [row 999].**"), knownData());
    expect(warnings).toContainEqual({ kind: "decision-wording", paragraph: 1 });
    expect(splitParagraphs("**Incoming:**\n**Outgoing**:")).toEqual([]);
  });
});

describe("a draft cannot make the checks expensive", () => {
  it("reads crafted drafts quickly", () => {
    const spaces = " ".repeat(20_000);
    const drafts = [
      `## ${spaces}x\u2028y`,
      `## x${spaces}\u2029y`,
      `**Trigger**${spaces}x`,
      `**${":".repeat(20_000)}x**`,
      "Trigger:\n".repeat(2_500),
      "## x\n".repeat(4_000),
      "[row ".repeat(4_000),
      "[".repeat(20_000),
      `a${"_".repeat(20_000)}b`,
      `[rows 1${spaces}x]`,
      `[rows ${spaces}1\u2028]`,
    ];
    const start = performance.now();
    for (const draft of drafts) checkCitations(draft, knownData());
    // Generous for a slow CI machine; an earlier heading pattern needed minutes for one such line.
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

describe("lines and formatting that must not hide wording", () => {
  const found = (line: string, known_ = knownData()) => check(known_, line);

  it.each(["File a SAR:", "Must be reported:", "**Not suspicious:**", "Outgoing payments:"])("checks the short line %s", (line) => {
    expect(found(line, flagged)).toContain("uncited-paragraph");
  });

  it.each(["File a **SAR** [row 2].", "File  a _SAR_ [row 2].", "The case `should be` closed [row 2]."])(
    "reads decision wording through marks and spaces: %s",
    (line) => {
      expect(found(line)).toContain("decision-wording");
    },
  );

  it.each(["This is not **suspicious** [row 2].", "A false   positive [row 2].", "> A __false positive__ [row 2]."])(
    "reads dismissal wording through marks and spaces: %s",
    (line) => {
      expect(found(line, flagged)).toContain("dismissed-flag");
    },
  );

  it("keeps the underscore of a token", () => {
    expect(found("**COMPANY_1** paid [row 2; COMPANY_1].")).toEqual([]);
  });

  it("checks a red flag line written as a heading", () => {
    expect(found("### Major red flag – High-risk country [row 2]")).toContain("trigger-mismatch");
  });
});

describe("no-flags sentence and Trigger section", () => {
  it("false-no-flags-line: the sentence while flags fired, however written", () => {
    expect(check(flagged, BOTH_LINES, `${NO_FLAGS_LINE} [row 2]`)).toEqual(["false-no-flags-line"]);
    expect(check(flagged, BOTH_LINES, "**No rule-based**  flags fired. [row 2]")).toEqual(["false-no-flags-line"]);
    expect(check(flagged, BOTH_LINES)).toEqual([]);
  });

  it("empty-trigger: only without flags", () => {
    expect(check(knownData(), "## Trigger", "## Activity\nPaid [row 2].")).toEqual(["empty-trigger"]);
    expect(check(knownData(), `## Trigger\n${NO_FLAGS_LINE}`)).toEqual([]);
    expect(check(flagged, MAJOR_LINE, "## Trigger", "## Activity\nPaid [row 2].")).not.toContain("empty-trigger");
    expect(describeWarning({ kind: "empty-trigger" })).not.toBe("");
    expect(describeWarning({ kind: "false-no-flags-line" })).not.toBe("");
  });
});

describe("status-mismatch", () => {
  const demo = (n: 1 | 2) => {
    const body = JSON.parse(readFileSync(join(__dirname, "__golden__", `demo-case-${n}.body.json`), "utf8"));
    const checked = validateNarrativePayload(body);
    if (!checked.ok) throw new Error("demo payload did not pass");
    return checked.value;
  };
  const demo1 = demo(1);
  const demo2 = demo(2);
  const flagged = (data: typeof demo1, text: string) =>
    checkCitations(text, data).some((w) => w.kind === "status-mismatch");

  it("demo 1 rows are as expected", () => {
    expect([9, 10, 11].map((r) => demo1.rows.get(r)?.status)).toEqual(["accepted", "rejected", "in_progress"]);
  });

  it("warns on the real bug: 'the accepted one' citing a rejected and an in-progress row", () => {
    expect(flagged(demo1, "The accepted one went to the customer's card. [rows 10, 11]")).toBe(true);
  });

  it.each([
    "One was rejected and one is in progress. [rows 10, 11]",
    "The withdrawal was declined. [row 10]",
    "The withdrawal is pending. [row 11]",
    "The completed transfer went to the UAE. [row 9]",
    "One withdrawal failed and one is still processing. [rows 10, 11]",
  ])("accepts a status the cited rows have: %s", (text) => {
    expect(flagged(demo1, text)).toBe(false);
  });

  it("demo 2 (all accepted): completed passes, rejected warns", () => {
    expect(flagged(demo2, "The payments were completed. [rows 2-9]")).toBe(false);
    expect(flagged(demo2, "The payment was rejected. [row 5]")).toBe(true);
  });

  it.each([
    "The withdrawal was not accepted. [row 10]",
    "The withdrawal was not yet completed. [row 11]",
    "It never went through. [row 10]",
    "It wasn't approved. [row 10]",
  ])("does not check a negated claim: %s", (text) => {
    expect(flagged(demo1, text)).toBe(false);
  });

  it("does not check statuses named as excluded (found in a real draft)", () => {
    expect(flagged(demo1, "Total 11,145.20 EUR, excluding the rejected and in-progress rows. [rows 3-9]")).toBe(false);
    expect(flagged(demo1, "All payments except the pending one were accepted. [rows 3-9]")).toBe(false);
    expect(flagged(demo1, "The payments were rejected, excluding row 9. [rows 3-9]")).toBe(true);
    // Known limitation (spec 6.3): a claim after these words is not checked, right or wrong.
    expect(flagged(demo1, "Both were excluded, excluding the accepted ones. [rows 10, 11]")).toBe(false);
  });

  it.each([
    "Neither was accepted. [rows 10, 11]",
    "None of them was accepted. [rows 10, 11]",
    "No card withdrawal was accepted. [rows 10, 11]",
    "Nor was it completed. [row 10]",
  ])("does not check a claim after neither / none / no / nor: %s", (text) => {
    expect(flagged(demo1, text)).toBe(false);
  });

  it("a negation does not reach across punctuation", () => {
    expect(flagged(demo1, "No issues; the payment was accepted. [row 10]")).toBe(true);
    expect(flagged(demo1, "None, the payment was accepted. [row 10]")).toBe(true);
    expect(flagged(demo1, "Not sure. It was accepted. [row 10]")).toBe(true);
  });

  it("a negation further than its window is not read", () => {
    expect(flagged(demo1, "None of the other three payments was accepted. [row 10]")).toBe(true);
    expect(flagged(demo1, "Not one of them was accepted. [row 10]")).toBe(true);
  });

  it("reads in_progress like in progress", () => {
    expect(flagged(demo1, "The payment is in_progress. [row 9]")).toBe(true);
    expect(flagged(demo1, "The payment is in_progress. [row 11]")).toBe(false);
  });

  it("accepts mixed statuses that are both named", () => {
    expect(flagged(demo1, "One payment was accepted and one was rejected. [rows 9, 10]")).toBe(false);
    expect(flagged(demo1, "Accepted and rejected payments. [rows 9, 10]")).toBe(false);
  });

  describe("quantifiers", () => {
    it("every cited row must have the status after both / all / every / each", () => {
      expect(flagged(demo1, "Both were rejected. [rows 10, 11]")).toBe(true);
      expect(flagged(demo1, "All payments were completed. [rows 2-11]")).toBe(true);
      expect(flagged(demo1, "Each withdrawal was declined. [rows 10, 11]")).toBe(true);
      expect(flagged(demo1, "All payments were accepted. [rows 2-9]")).toBe(false);
      expect(flagged(demo1, "Both were not accepted. [rows 10, 11]")).toBe(false);
    });

    it("reads a quantifier with 3 words between it and the status word, not with 4", () => {
      expect(flagged(demo1, "Both withdrawals were then rejected. [rows 10, 11]")).toBe(true);
      expect(flagged(demo1, "Both of the withdrawals were rejected. [rows 10, 11]")).toBe(false);
    });

    it("is skipped when the unit names more than one status", () => {
      expect(flagged(demo1, "Both accepted and rejected payments. [rows 9, 10]")).toBe(false);
    });

    it("is skipped after 'not all / not every / not both / not each'", () => {
      expect(flagged(demo1, "Not all were accepted. [rows 9, 10]")).toBe(false);
      expect(flagged(demo1, "Not every payment was completed. [rows 9, 10]")).toBe(false);
      expect(flagged(demo1, "Not both were rejected. [rows 10, 11]")).toBe(false);
      expect(flagged(demo1, "Not each was declined. [rows 10, 11]")).toBe(false);
    });

    it("counts only a quantifier within 3 words before the status word", () => {
      expect(flagged(demo1, "All of the payments to the same recipient were rejected. [rows 10, 11]")).toBe(false);
      expect(flagged(demo1, "All payments were accepted. [row 9] Row 10 was declined. [row 10]")).toBe(false);
    });
  });

  it("checks each claim against the bracket that ends its own unit", () => {
    expect(flagged(demo1, "Row 9 was accepted [row 9]. Row 10 was rejected [row 10].")).toBe(false);
    expect(flagged(demo1, "Row 9 was rejected [row 9]. Row 10 was accepted [row 10].")).toBe(true);
  });

  it("does nothing without a citation, with a token or profile citation, or with unknown rows only", () => {
    expect(flagged(demo1, "The payment was accepted.")).toBe(false);
    expect(flagged(demo1, "The payment was accepted. [COMPANY_1]")).toBe(false);
    expect(flagged(demo1, "The client was approved. [profile]")).toBe(false);
    expect(flagged(demo1, "The payment was accepted. [row 999]")).toBe(false);
  });

  it("does not read a flag name such as 'Rejected / pending' as a claim", () => {
    const rejectedFlag = knownData({
      rows: [2],
      flags: [{ label: "Rejected / pending", rowNumbers: [2] }],
      major: { id: "F4", label: "Rejected / pending", severity: "yellow", rowNumbers: [2] } as never,
    });
    const text = "**Major red flag** – Rejected / pending. The account has a flag. [row 2]";
    expect(checkCitations(text, rejectedFlag).some((w) => w.kind === "status-mismatch")).toBe(false);
  });

  it("reads whole words only", () => {
    expect(flagged(demo1, "The acceptedness of pendingX payments. [row 9]")).toBe(false);
    expect(flagged(demo1, "COMPANY_1 failed_1 is a token. [row 9]")).toBe(false);
  });

  it("keeps the example drafts free of the warning and describes it without draft text", () => {
    expect(checkCitations(GOOD, known).some((w) => w.kind === "status-mismatch")).toBe(false);
    const w: CitationWarning = { kind: "status-mismatch", paragraph: 3 };
    expect(describeWarning(w)).toBe("Paragraph 3 states a payment status that its cited rows do not have.");
  });
});
