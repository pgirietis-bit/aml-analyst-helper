import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OUT_OF_SCOPE_NOTE, OutOfScopeNote } from "../../app/protected/new-case/out-of-scope-note";

const SENTENCE = "This tool does not check sanctions, PEP or adverse-media lists, KYC documents or blockchain data.";
const page = readFileSync(join(__dirname, "..", "..", "app", "protected", "new-case", "page.tsx"), "utf8");

describe("out-of-scope note", () => {
  it("renders the fixed sentence and nothing else", () => {
    expect(OUT_OF_SCOPE_NOTE).toBe(SENTENCE);
    expect(renderToStaticMarkup(<OutOfScopeNote />)).toBe(`<p class="text-sm text-muted-foreground">${SENTENCE}</p>`);
  });

  // page.tsx is a Next page and cannot export TopSummary, so the mount is checked in the source:
  // the note is imported and rendered once, after the overall risk box and before the tiles.
  it("is rendered by TopSummary under the overall risk, once", () => {
    expect(page).toContain('import { OutOfScopeNote } from "./out-of-scope-note";');
    expect(page.match(/<OutOfScopeNote \/>/g)).toHaveLength(1);
    const risk = page.indexOf("Overall risk: ${risk}");
    const note = page.indexOf("<OutOfScopeNote />");
    const tiles = page.indexOf("{tiles.map(");
    expect(risk).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(risk);
    expect(note).toBeLessThan(tiles);
  });

  it("is not part of the AI payload, the draft copies or the CSV export", () => {
    for (const file of ["lib/mask.ts", "lib/narrative/prompt.ts", "lib/narrative/sources.ts", "lib/csv-export.ts"]) {
      const source = readFileSync(join(__dirname, "..", "..", file), "utf8");
      expect(source, file).not.toContain("does not check sanctions");
      expect(source, file).not.toContain("out-of-scope-note");
    }
  });
});
