import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildAiView } from "../ai-view";
import { NARRATIVE_SECTIONS } from "../narrative/prompt";
import {
  buildSources,
  citeCounts,
  COPY_LABEL,
  copyWithSources,
  counterpartySource,
  describeSource,
  MAX_SOURCE_ROWS,
  parseMarked,
  plainCopy,
  sourceRows,
  toBlocks,
  writeToClipboard,
  type Source,
} from "../narrative/sources";
import { parseTransactionsCsv } from "../parse-csv";
import { sendNarrativeRequest } from "../send-narrative";
import { buildCounterpartySummary } from "../summary";

const ROOT = join(__dirname, "..", "..");
const NAMES: Record<string, string> = { COMPANY_1: "Vitalis Supply s.r.o.", PERSON_2: "Jonas Petraitis" };
const unmask = (text: string) => text.replace(/\b(?:COMPANY|PERSON)_\d+\b/g, (t) => NAMES[t] ?? t);
const LABEL = "AI-generated draft – review required\n\n";
const rowsSource = (rows: number[]): Source => ({ number: 1, rows, tokens: [], profile: false });

describe("buildSources", () => {
  it("gives one number to the same set of rows, tokens and profile, by first appearance", () => {
    const { sources, markedText } = buildSources(
      "A [rows 8, 9]. B [rows 4-5]. C [rows 4, 5]. D [rows 5 and 4; rows 4]. E [COMPANY_1]. F [profile]. G [rows 4-5; COMPANY_1].",
      unmask,
    );
    expect(markedText).toBe("A [1]. B [2]. C [2]. D [2]. E [3]. F [4]. G [5].");
    expect(sources).toEqual([
      { number: 1, rows: [8, 9], tokens: [], profile: false },
      { number: 2, rows: [4, 5], tokens: [], profile: false },
      { number: 3, rows: [], tokens: ["COMPANY_1"], profile: false },
      { number: 4, rows: [], tokens: [], profile: true },
      { number: 5, rows: [4, 5], tokens: ["COMPANY_1"], profile: false },
    ]);
  });

  it("restores names in the text and keeps an unreadable bracket as text", () => {
    const { sources, markedText } = buildSources("COMPANY_1 paid [row x] and [REDACTED] [rows 2].", unmask);
    expect(markedText).toBe("Vitalis Supply s.r.o. paid [row x] and [REDACTED] [1].");
    expect(sources).toHaveLength(1);
  });

  it("reports bracketed numbers that are in the draft text itself", () => {
    expect(buildSources("See note [1] here [rows 2].", unmask).strayNumbers).toBe(true);
    expect(buildSources("COMPANY_9 [rows 2].", () => "Firm [7] ").strayNumbers).toBe(true);
    expect(buildSources("Nothing here [rows 2] [profile].", unmask).strayNumbers).toBe(false);
  });
});

describe("markers and the read view", () => {
  it("splits known markers and leaves unknown numbers as text", () => {
    const { parts, unknown } = parseMarked("a [1] b [3] c [01] d [0]", 2);
    expect(parts).toEqual([
      { type: "text", text: "a ", bold: false },
      { type: "source", number: 1 },
      { type: "text", text: " b [3] c [01] d [0]", bold: false },
    ]);
    expect(unknown).toEqual(["[3]", "[01]", "[0]"]);
    expect(parseMarked("no markers at all", 2).unknown).toEqual([]);
  });

  it("builds headings, labels, bullets and bold, with the sources of each block", () => {
    const blocks = toBlocks("## Trigger\n\n**Major red flag** – Pass-through. Text. [1]\nIncoming:\n- one [2] [1]\n# Other", 2);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "label", "bullet", "paragraph"]);
    expect(blocks.map((b) => b.sources)).toEqual([[], [1], [], [2, 1], []]);
    expect(blocks[1].inline[0]).toEqual({ type: "text", text: "Major red flag", bold: true });
    expect(blocks[4].inline).toEqual([{ type: "text", text: "# Other", bold: false }]);
  });

  it("keeps a lone ** as written", () => {
    expect(toBlocks("a **b** c ** d", 0)[0].inline.map((p) => (p.type === "text" ? p.text : ""))).toEqual(["a ", "b", " c ** d"]);
  });

  it("counts how often each source is cited now", () => {
    expect([...citeCounts("[1] x [2] y [1] [9]", 2)]).toEqual([[1, 2], [2, 1]]);
  });
});

describe("copies", () => {
  const sources: Source[] = [
    { number: 1, rows: [2, 3, 4, 5, 8, 9, 12], tokens: [], profile: false },
    { number: 2, rows: [], tokens: ["PERSON_2"], profile: false },
    { number: 3, rows: [], tokens: [], profile: true },
  ];
  const text = "## Summary\n\n**Major red flag** – x [1]. Y [2] [3]\n[1] Starts the line. Note [7].";

  it("Copy gives plain text without markers", () => {
    expect(plainCopy(text, 3)).toBe(LABEL + "Summary\n\nMajor red flag – x. Y\nStarts the line. Note [7].");
  });

  it("Copy stays fast on a very long run of spaces and tabs", () => {
    const blank = " \t".repeat(200_000);
    const start = performance.now();
    expect(plainCopy(`a${blank}b [1]${blank}`, 3)).toBe(`${LABEL}a${blank}b${blank}`);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("Copy with sources keeps the markers and lists the sources, rows as ranges", () => {
    expect(copyWithSources(text, sources, unmask)).toBe(
      LABEL +
      "Summary\n\nMajor red flag – x [1]. Y [2] [3]\n[1] Starts the line. Note [7].\n\n" +
        "Sources\n[1] Rows 2–5, 8–9, 12\n[2] Jonas Petraitis\n[3] Client profile",
    );
  });

  it("lists only the sources still cited, and none when every marker was deleted", () => {
    expect(copyWithSources("Only [2].", sources, unmask)).toBe(LABEL + "Only [2].\n\nSources\n[2] Jonas Petraitis");
    expect(copyWithSources("No markers.", sources, unmask)).toBe(LABEL + "No markers.");
  });

  it("starts both copies with the AI label and a blank line, also with no text left", () => {
    expect(COPY_LABEL).toBe("AI-generated draft – review required");
    for (const copy of [plainCopy("", 3), copyWithSources("", sources, unmask)]) expect(copy).toBe(LABEL);
  });

  it("keeps every section heading on its own line in both copies", () => {
    for (const heading of [(name: string) => `## ${name}`, (name: string) => `**${name}**`]) {
      // No blank line between a heading and its text: the heading must still stand alone.
      const draft = NARRATIVE_SECTIONS.map((name) => `${heading(name)}\nText [1].`).join("\n\n");
      for (const copy of [plainCopy(draft, 3), copyWithSources(draft, sources, unmask)]) {
        const lines = copy.split("\n");
        for (const name of NARRATIVE_SECTIONS) expect(lines).toContain(name);
      }
    }
  });

  it("caps the rows of a source that cites about 5,000 rows", () => {
    const ranges = Array.from({ length: 10 }, (_, i) => `${i * 500 + 2}-${i * 500 + 501}`).join(", ");
    const built = buildSources(`All [rows ${ranges}].`, unmask);
    expect(built.sources[0].rows).toHaveLength(5000);
    expect(copyWithSources(built.markedText, built.sources, unmask)).toBe(
      `${LABEL}All [1].\n\nSources\n[1] Rows 2–101 and ${5000 - MAX_SOURCE_ROWS} more rows`,
    );
    const listed = sourceRows(built.sources[0], new Map());
    expect(listed.rows).toHaveLength(MAX_SOURCE_ROWS);
    expect(listed.more).toBe(4900);
    expect(describeSource(built.sources[0], unmask).length).toBeLessThan(600);
  });

  it("describes a source for the panel as a list of rows", () => {
    expect(describeSource(rowsSource([2, 3, 8, 9]), unmask)).toBe("Rows 2, 3, 8, 9");
    expect(describeSource(rowsSource([7]), unmask)).toBe("Row 7");
  });

  it("stays fast while editing a draft that cites thousands of rows", () => {
    const brackets = Array.from({ length: 200 }, (_, i) => `Line ${i} [rows ${i * 25 + 2}-${i * 25 + 26}].`).join("\n");
    const built = buildSources(brackets, unmask);
    const start = performance.now();
    for (let i = 0; i < 100; i++) parseMarked(`${built.markedText}${i}`, built.sources.length);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("row numbers and counterparties", () => {
  it("looks rows up by CSV row number, as the analyst sees them", () => {
    const csv = readFileSync(join(ROOT, "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
    const byRow = new Map(parseTransactionsCsv(csv).transactions.map((t) => [t.rowNumber, t]));
    const [source] = buildSources("x [rows 10]. y [rows 9999].", unmask).sources;
    const { rows } = sourceRows(source, byRow);
    expect(rows[0].rowNumber).toBe(10);
    expect(rows[0].row?.paymentType.toLowerCase()).toContain("card");
    // Row 10 is line 10 of the file: the header is row 1.
    const line = csv.split(/\r?\n/)[9];
    expect(line).toContain(rows[0].row!.paymentType);
    expect(line).toContain(rows[0].row!.counterpartyName);
    expect(sourceRows(rowsSource([9999]), byRow).rows[0].row).toBeUndefined();
  });

  it("finds a cited token's counterparties, and says when the data has no such token", () => {
    const cp = { key: "IBAN_3", name: "COMPANY_1", inCount: 1, inTotals: { EUR: 5 }, outCount: 0, outTotals: {} };
    expect(counterpartySource("COMPANY_1", [cp], unmask)).toMatchObject({ known: true, value: "Vitalis Supply s.r.o.", matches: [cp] });
    expect(counterpartySource("IBAN_3", [cp], unmask)).toMatchObject({ known: true, matches: [cp] });
    expect(counterpartySource("PERSON_2", [cp], unmask)).toMatchObject({ known: true, matches: [] });
    expect(counterpartySource("PERSON_9", [cp], unmask)).toMatchObject({ known: false });
  });
});

describe("writeToClipboard", () => {
  it("is true only when the text was written", async () => {
    expect(await writeToClipboard("a", { writeText: async () => {} })).toBe(true);
    expect(await writeToClipboard("a", { writeText: async () => Promise.reject(new Error("denied")) })).toBe(false);
    expect(await writeToClipboard("a", undefined)).toBe(false);
  });
});

describe("editing stays in the browser (spec §7.2)", () => {
  it("edit, done and both copies make no request; a later send posts exactly safe.body", async () => {
    const csv = readFileSync(join(ROOT, "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
    const transactions = parseTransactionsCsv(csv).transactions;
    const view = buildAiView(transactions, buildCounterpartySummary(transactions), { businessActivity: "", riskLevel: "", country: "" });
    if (view.status !== "clean") throw new Error("expected clean");
    const fetchStub = vi.fn(async () => new Response(JSON.stringify({ ok: true, draft: "d", warnings: [], model: "m" })));
    vi.stubGlobal("fetch", fetchStub);
    try {
      const built = buildSources("Payments in [rows 2].", view.unmask);
      const edited = `${built.markedText} ANALYST-ONLY NOTE [1]`;
      toBlocks(edited, built.sources.length);
      expect(plainCopy(edited, built.sources.length)).toContain("ANALYST-ONLY NOTE");
      expect(copyWithSources(edited, built.sources, view.unmask)).toContain("ANALYST-ONLY NOTE");
      expect(await writeToClipboard(edited, { writeText: async () => {} })).toBe(true);
      expect(fetchStub).not.toHaveBeenCalled();

      await sendNarrativeRequest(view.safe);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      const [, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
      expect(init.body).toBe(view.safe.body);
      expect(init.body).not.toContain("ANALYST-ONLY NOTE");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the editing code uses no network, storage or console API", () => {
    for (const file of ["lib/narrative/sources.ts", "lib/narrative/panel-state.ts","app/protected/new-case/narrative-panel.tsx"]) {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source, file).not.toMatch(/\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|indexedDB|document\.cookie|console\./);
    }
  });
});
