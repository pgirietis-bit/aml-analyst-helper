// Numbered sources for the narrative draft (docs/specs/narrative-v2.md §7). Pure: it gets the masked
// draft and an `unmask` function, and never sees the token map. Nothing here sends, stores or logs.

import type { CurrencyTotals } from "../types";
import { citationParts, isLabelLine, sectionHeading } from "./citations";

/** Most rows listed for one source, in the panel and in "Copy with sources". */
export const MAX_SOURCE_ROWS = 100;
/** Most citation warnings listed. */
export const MAX_SHOWN_WARNINGS = 50;
/** The first line of everything copied: pasted elsewhere, the text must still say what it is. */
export const COPY_LABEL = "AI-generated draft – review required";
export const STRAY_NUMBERS_WARNING = "The draft text contains bracketed numbers that are not sources – check citations.";

export type Source = { number: number; rows: number[]; tokens: string[]; profile: boolean };

export type DraftSources = {
  sources: Source[];
  /** The draft with names restored and every source bracket written as "[n]". */
  markedText: string;
  /** The draft's own text already had a "[<number>]", which could be taken for a source. */
  strayNumbers: boolean;
};

type Unmask = (text: string) => string;

/** Numbers the sources of a masked draft by first appearance: same rows, tokens and profile = same source. */
export function buildSources(maskedDraft: string, unmask: Unmask): DraftSources {
  const sources: Source[] = [];
  const byKey = new Map<string, number>();
  let markedText = "";
  let strayNumbers = false;
  for (const part of citationParts(maskedDraft)) {
    if (!part.citation) {
      const text = unmask(part.text);
      strayNumbers ||= /\[\d+\]/.test(text);
      markedText += text;
      continue;
    }
    const rows = [...new Set(part.citation.rows)].sort((a, b) => a - b);
    const tokens = [...new Set(part.citation.tokens)].sort();
    const { profile } = part.citation;
    const key = `${rows.join(",")}|${tokens.join(",")}|${profile}`;
    let number = byKey.get(key);
    if (number === undefined) {
      number = sources.length + 1;
      byKey.set(key, number);
      sources.push({ number, rows, tokens, profile });
    }
    markedText += `[${number}]`;
  }
  return { sources, markedText, strayNumbers };
}

export type Inline = { type: "text"; text: string; bold: boolean } | { type: "source"; number: number };

const MARKER = /\[(\d+)\]/g;
const isSourceNumber = (digits: string, count: number) => !digits.startsWith("0") && Number(digits) <= count;

/** Splits text at the "[n]" markers of known sources; `unknown` holds other bracketed numbers, which stay text. */
export function parseMarked(text: string, count: number): { parts: Inline[]; unknown: string[] } {
  const parts: Inline[] = [];
  const unknown = new Set<string>();
  let end = 0;
  for (const m of text.matchAll(MARKER)) {
    if (!isSourceNumber(m[1], count)) {
      unknown.add(m[0]);
      continue;
    }
    if (m.index > end) parts.push({ type: "text", text: text.slice(end, m.index), bold: false });
    parts.push({ type: "source", number: Number(m[1]) });
    end = m.index + m[0].length;
  }
  if (end < text.length) parts.push({ type: "text", text: text.slice(end), bold: false });
  return { parts, unknown: [...unknown] };
}

/** How many times each source is cited in the text as it is now. */
export function citeCounts(text: string, count: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (const p of parseMarked(text, count).parts) {
    if (p.type === "source") counts.set(p.number, (counts.get(p.number) ?? 0) + 1);
  }
  return counts;
}

export type Block = {
  kind: "heading" | "label" | "bullet" | "paragraph";
  inline: Inline[];
  /** The sources cited in this block, for highlighting. */
  sources: number[];
};

/** "**bold**" pairs and source markers. A "**" without a partner stays as written. */
function inlineParts(line: string, count: number): Inline[] {
  const pieces = line.split("**");
  if (pieces.length % 2 === 0) {
    const last = pieces.pop()!;
    pieces[pieces.length - 1] += `**${last}`;
  }
  return pieces.flatMap((piece, i) =>
    parseMarked(piece, count).parts.map((p) => (p.type === "text" ? { ...p, bold: i % 2 === 1 } : p)),
  );
}

/** The read view: one block per non-empty line (headings, "Incoming:" / "Outgoing:", bullets, text). */
export function toBlocks(text: string, count: number): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split(/\r\n|[\r\n\u2028\u2029]/)) {
    let line = raw.trim();
    if (line === "") continue;
    let kind: Block["kind"] = "paragraph";
    if (sectionHeading(line) !== null) {
      kind = "heading";
      line = line.replace(/^#+/, "").replaceAll("**", "").trim().replace(/:$/, "");
    } else if (isLabelLine(line)) {
      kind = "label";
      line = line.replaceAll("**", "");
    } else if (/^[-*•]\s+/.test(line)) {
      kind = "bullet";
      line = line.replace(/^[-*•]\s+/, "");
    }
    const inline = inlineParts(line, count);
    blocks.push({ kind, inline, sources: inline.flatMap((p) => (p.type === "source" ? [p.number] : [])) });
  }
  return blocks;
}

const labelled = (text: string) => `${COPY_LABEL}\n\n${text}`;

/** No Markdown heading or bold marks. */
const plainText = (text: string) => text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replaceAll("**", "");

/** "Copy": plain text without the source markers. Unknown numbers are the analyst's text and stay. */
export function plainCopy(text: string, count: number): string {
  const body = plainText(text)
    .split("\n")
    .map((line) => {
      const { parts } = parseMarked(line, count);
      let out = "";
      // A marker goes with the space before it. Trimmed apart from the match: a pattern that starts
      // with spaces takes quadratic time on a long run of them.
      for (const part of parts) out = part.type === "text" ? out + part.text : out.trimEnd();
      // A line that started with a marker would now start with a space.
      const first = /^\s*\[(\d+)\]/.exec(line);
      return first && isSourceNumber(first[1], count) ? out.trimStart() : out;
    })
    .join("\n");
  return labelled(body);
}

/** "2–5, 8–9, 12" for sorted distinct row numbers. */
function ranges(rows: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const from = rows[i];
    while (rows[i + 1] === rows[i] + 1) i++;
    out.push(rows[i] === from ? `${from}` : `${from}–${rows[i]}`);
  }
  return out.join(", ");
}

/**
 * What a source covers, e.g. "Rows 2, 3; <name>; Client profile". At most MAX_SOURCE_ROWS rows are
 * listed; `asRanges` writes consecutive rows as "2–3".
 */
export function describeSource(source: Source, unmask: Unmask, asRanges = false): string {
  const parts: string[] = [];
  if (source.rows.length > 0) {
    const shown = source.rows.slice(0, MAX_SOURCE_ROWS);
    const more = source.rows.length - shown.length;
    const list = asRanges ? ranges(shown) : shown.join(", ");
    parts.push(`${source.rows.length === 1 ? "Row" : "Rows"} ${list}${more > 0 ? ` and ${more} more rows` : ""}`);
  }
  parts.push(...new Set(source.tokens.map(unmask)));
  if (source.profile) parts.push("Client profile");
  return parts.join("; ");
}

/** "Copy with sources": the text with "[n]", then the sources it still cites. */
export function copyWithSources(text: string, sources: Source[], unmask: Unmask): string {
  const cited = citeCounts(text, sources.length);
  const list = sources.filter((s) => cited.has(s.number)).map((s) => `[${s.number}] ${describeSource(s, unmask, true)}`);
  const body = plainText(text);
  return labelled(list.length === 0 ? body : `${body.trimEnd()}\n\nSources\n${list.join("\n")}`);
}

/** The rows of a source that are listed, looked up by CSV row number; `row` is undefined when not in the data. */
export function sourceRows<T>(source: Source, byRow: ReadonlyMap<number, T>): { rows: { rowNumber: number; row: T | undefined }[]; more: number } {
  const shown = source.rows.slice(0, MAX_SOURCE_ROWS);
  return { rows: shown.map((rowNumber) => ({ rowNumber, row: byRow.get(rowNumber) })), more: source.rows.length - shown.length };
}

/** The fields of a masked summary counterparty that a token source shows. */
export type CounterpartyTotals = {
  key: string;
  name: string;
  inCount: number;
  inTotals: CurrencyTotals;
  outCount: number;
  outTotals: CurrencyTotals;
};

/**
 * A cited token: its restored value and the counterparties it names (as key or name). `known` is
 * false when the data has no such token.
 */
export function counterpartySource(token: string, counterparties: readonly CounterpartyTotals[], unmask: Unmask) {
  const value = unmask(token);
  const matches = counterparties.filter((c) => c.key === token || c.name === token);
  return { value, known: value !== token || matches.length > 0, matches };
}

/** Writes to the clipboard; false when it is unavailable or refuses, so the page can say so. */
export async function writeToClipboard(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined): Promise<boolean> {
  if (!clipboard?.writeText) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
