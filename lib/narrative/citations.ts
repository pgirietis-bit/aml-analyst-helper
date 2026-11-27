// Checks that every statement in an AI narrative draft is traceable to the submitted data.
// Pure and shared: the server runs it on the masked draft, the browser uses parseCitations to show
// the cited rows under the draft.

import { ANALYST_DECISION_LINE } from "./prompt";
import { SERVER_TOKEN_KINDS } from "./validate-payload";

/** Token kinds, from the server mirror of lib/mask.ts (kept in sync by narrative-validate.test.ts). */
const TOKEN_KINDS = SERVER_TOKEN_KINDS.join("|");
const TOKEN = new RegExp(`^(?:${TOKEN_KINDS})_\\d{1,6}$`);
const TOKEN_IN_TEXT = new RegExp(`(?<![A-Za-z0-9_])(?:${TOKEN_KINDS})_\\d{1,6}(?![A-Za-z0-9_])`, "g");
/** A bracket that starts like a citation: "[row", "[rows", "[profile" or "[TOKEN_n". [REDACTED] is not one. */
const CITATION = new RegExp(`\\[(\\s*(?:rows?\\b|profile\\b|(?:${TOKEN_KINDS})_\\d)[^\\]\\n]*)\\]`, "gi");
/** One "rows ..." part: numbers and ranges separated by commas or "and". */
const ROWS_PART = /^rows?\s+(.+)$/i;
const ROW_ITEM = /^(\d{1,6})(?:\s*[-–]\s*(\d{1,6}))?$/;
/** A range longer than this is not expanded (reported instead). */
const MAX_RANGE = 500;

export type Citation = { rows: number[]; tokens: string[]; profile: boolean };

export type CitationWarning =
  | { kind: "unknown-row"; row: number }
  | { kind: "unknown-token"; token: string }
  | { kind: "bad-citation"; paragraph: number }
  | { kind: "uncited-paragraph"; paragraph: number }
  | { kind: "missing-analyst-line" }
  | { kind: "decision-wording"; paragraph: number };

/** Wording that would decide the case for the analyst. */
const DECISION_WORDING = [
  /\b(?:should|must|will|recommend(?:ed)?(?: to)?|we)\s+(?:be\s+)?(?:close|closed|escalate|escalated|report|reported)\b/i,
  /\bcase\s+(?:is|was|can be)\s+(?:closed|escalated|resolved)\b/i,
  /\bauto[- ]?(?:close|closed|resolve|resolved)\b/i,
  /\bfile\s+(?:a|an)\s+(?:SAR|STR)\b/i,
];

/** Parses the inside of one citation bracket. Returns null when a part is not understood. */
function parseCitationBody(body: string): Citation | null {
  const rows: number[] = [];
  const tokens: string[] = [];
  let profile = false;
  for (const rawPart of body.split(";")) {
    const part = rawPart.trim();
    if (part === "") continue;
    if (/^profile$/i.test(part)) {
      profile = true;
      continue;
    }
    const rowsMatch = ROWS_PART.exec(part);
    if (rowsMatch) {
      for (const rawItem of rowsMatch[1].split(/\s*(?:,|\band\b)\s*/i)) {
        const item = rawItem.trim();
        if (item === "") continue;
        const m = ROW_ITEM.exec(item);
        if (!m) return null;
        const from = Number(m[1]);
        const to = m[2] === undefined ? from : Number(m[2]);
        if (to < from || to - from > MAX_RANGE) return null;
        for (let r = from; r <= to; r++) rows.push(r);
      }
      continue;
    }
    for (const rawItem of part.split(",")) {
      const item = rawItem.trim();
      if (!TOKEN.test(item)) return null;
      tokens.push(item);
    }
  }
  return rows.length + tokens.length > 0 || profile ? { rows, tokens, profile } : null;
}

const isAnalystLine = (p: string) => p.replace(/[*_]/g, "").trim() === ANALYST_DECISION_LINE;

/** A short sub-heading such as "Incoming:" or "Outgoing payments:" (at most 3 words, ending with a colon). */
const isLabelLine = (t: string) => /^[\p{L}][\p{L} ]{0,40}:$/u.test(t) && t.split(/\s+/).length <= 3;

/** Splits a draft into paragraphs: blank-line blocks, and every list item on its own. Headings and short labels are dropped. */
export function splitParagraphs(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const p = current.join(" ").trim();
    if (p !== "") out.push(p);
    current = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "" || /^#{1,6}\s/.test(t) || /^\*\*[^*]+\*\*:?$/.test(t) || isLabelLine(t)) {
      flush();
      continue;
    }
    if (isAnalystLine(t)) {
      // The closing line is its own paragraph even when the model writes it right under the conclusion.
      flush();
      out.push(t);
      continue;
    }
    if (/^(?:[-*•]|\d+[.)])\s+/.test(t)) flush();
    current.push(t);
  }
  flush();
  return out;
}

/** Every citation in a text, in order. Brackets that look like citations but cannot be read are skipped. */
export function parseCitations(text: string): Citation[] {
  const out: Citation[] = [];
  for (const m of text.matchAll(CITATION)) {
    const c = parseCitationBody(m[1]);
    if (c) out.push(c);
  }
  return out;
}

/** All distinct row numbers cited in a text, sorted. */
export function citedRows(text: string): number[] {
  return [...new Set(parseCitations(text).flatMap((c) => c.rows))].sort((a, b) => a - b);
}

const isNotAvailable = (p: string) => /not available in the provided data/i.test(p);

/**
 * Checks a masked draft against the submitted data. Warnings never contain draft text, only row
 * numbers, tokens (already masked) and paragraph numbers (1-based, headings not counted).
 */
export function checkCitations(
  draft: string,
  known: { rowNumbers: ReadonlySet<number>; tokens: ReadonlySet<string> },
): CitationWarning[] {
  const warnings: CitationWarning[] = [];
  const unknownRows = new Set<number>();
  const unknownTokens = new Set<string>();

  splitParagraphs(draft).forEach((paragraph, index) => {
    const n = index + 1;
    if (DECISION_WORDING.some((re) => re.test(paragraph))) warnings.push({ kind: "decision-wording", paragraph: n });
    if (isAnalystLine(paragraph)) return;
    const brackets = [...paragraph.matchAll(CITATION)];
    let cited = false;
    let bad = false;
    for (const b of brackets) {
      const c = parseCitationBody(b[1]);
      if (!c) {
        bad = true;
        continue;
      }
      cited = true;
      for (const r of c.rows) if (!known.rowNumbers.has(r)) unknownRows.add(r);
      for (const t of c.tokens) if (!known.tokens.has(t)) unknownTokens.add(t);
    }
    if (bad) warnings.push({ kind: "bad-citation", paragraph: n });
    if (!cited && !isNotAvailable(paragraph)) warnings.push({ kind: "uncited-paragraph", paragraph: n });
  });

  // A token anywhere in the text that the data does not have would unmask to nothing.
  for (const t of draft.match(TOKEN_IN_TEXT) ?? []) if (!known.tokens.has(t)) unknownTokens.add(t);
  if (!splitParagraphs(draft).some(isAnalystLine)) warnings.push({ kind: "missing-analyst-line" });

  for (const row of [...unknownRows].sort((a, b) => a - b)) warnings.push({ kind: "unknown-row", row });
  for (const token of [...unknownTokens].sort()) warnings.push({ kind: "unknown-token", token });
  return warnings;
}

/** A short English sentence for one warning (shown in the UI). */
export function describeWarning(w: CitationWarning): string {
  switch (w.kind) {
    case "unknown-row":
      return `Row ${w.row} is cited but does not exist in the submitted data.`;
    case "unknown-token":
      return `${w.token} appears in the draft but not in the submitted data.`;
    case "bad-citation":
      return `Paragraph ${w.paragraph} has a source in brackets that could not be read.`;
    case "uncited-paragraph":
      return `Paragraph ${w.paragraph} has no source (row numbers, counterparty token or profile).`;
    case "missing-analyst-line":
      return "The draft does not end with the statement that the analyst makes the final decision.";
    case "decision-wording":
      return `Paragraph ${w.paragraph} contains wording that decides the case. Only the analyst decides.`;
  }
}
