// Checks that every statement in an AI narrative draft is traceable to the submitted data.
// Pure and shared: the server runs it on the masked draft, the browser uses parseCitations to show
// the cited rows under the draft.

import type { CaseInsights } from "../case-insights";
import { flagsConfig } from "../flags-config";
import { ANALYST_DECISION_LINE, NARRATIVE_SECTIONS, NO_FLAGS_LINE } from "./prompt";
import { SERVER_TOKEN_KINDS, type ValidPayload } from "./validate-payload";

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
/** A bracket with more rows is reported, unless it is a whole row set computed by code. */
const MAX_CITED_ROWS = 10;
const MAX_TO_CHECK = 3;

export type Citation = { rows: number[]; tokens: string[]; profile: boolean };

export type CitationWarning =
  | { kind: "unknown-row"; row: number }
  | { kind: "unknown-token"; token: string }
  | { kind: "bad-citation"; paragraph: number }
  | { kind: "uncited-paragraph"; paragraph: number }
  | { kind: "missing-analyst-line" }
  | { kind: "decision-wording"; paragraph: number }
  | { kind: "missing-trigger" }
  | { kind: "trigger-mismatch"; paragraph: number }
  | { kind: "flag-id-in-text"; paragraph: number }
  | { kind: "strongest-indicator-unknown"; paragraph: number }
  | { kind: "dismissed-flag"; paragraph: number }
  | { kind: "too-many-to-check" }
  | { kind: "missing-card-check" }
  | { kind: "wide-citation"; paragraph: number }
  | { kind: "unsupported-conclusion"; paragraph: number }
  | { kind: "card-attempt-wording"; paragraph: number };

/** What the draft is checked against: taken from the checked payload. */
export type KnownData = Pick<ValidPayload, "rowNumbers" | "tokens" | "insights" | "firedFlags" | "rows">;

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

/** A line or paragraph without bold marks and a leading list marker. */
const plain = (p: string) => p.replace(/\*\*|__/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `text` begins with the flag name `label`, as a whole word. */
const startsWithLabel = (text: string, label: string) =>
  new RegExp(`^${escapeRegExp(label)}(?![\\p{L}\\p{N}])`, "iu").test(text);

const DISMISSAL = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${flagsConfig.dismissalPhrases.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`,
  "iu",
);

/** The name of a heading line ("## Trigger", or a bold section name like "**Trigger**"), else null. */
function headingName(line: string): string | null {
  const m = /^\s*(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*:?)\s*$/.exec(line);
  if (!m) return null;
  const name = (m[1] ?? m[2]).replace(/\*/g, "").replace(/:\s*$/, "").trim().toLowerCase();
  // Other bold lines are text, not headings.
  return m[1] !== undefined || NARRATIVE_SECTIONS.some((s) => s.toLowerCase() === name) ? name : null;
}

/** The no-flags sentence where a sentence starts, with a source the model may have added. */
const NO_FLAGS_SENTENCE = new RegExp(
  `(^\\s*(?:(?:[-*•]|\\d+[.)])\\s+)?[*_]*|[.!?\\]][*_]*\\s+)${escapeRegExp(NO_FLAGS_LINE)}[*_]*(?:\\s*\\[[^\\]\\n]*\\]\\.?)?`,
  "gi",
);

/**
 * When no flag fired, makes the Trigger section exactly NO_FLAGS_LINE and removes that sentence
 * everywhere else, so the draft holds it once. Otherwise the draft is returned unchanged.
 */
export function withNoFlagsLine(draft: string, insights: Pick<CaseInsights, "redFlags">): string {
  if (insights.redFlags.major || insights.redFlags.minor) return draft;

  const kept: string[] = [];
  let inTrigger = false;
  let at: number | null = null; // where the model's Trigger section was
  for (const line of draft.split(/\r?\n/)) {
    const heading = headingName(line);
    if (heading !== null) inTrigger = heading === "trigger";
    if (inTrigger) {
      // The analyst line stays even if the model put it here.
      if (isAnalystLine(line.trim())) kept.push(line);
      else at ??= kept.length;
      continue;
    }
    const rest = line.replace(NO_FLAGS_SENTENCE, "$1");
    // Nothing but a list marker, bold marks or a source is left: drop the line.
    if (rest !== line && plain(rest.replace(/\[[^\]]*\]/g, "")).replace(/[-*•_.\s]/g, "") === "") continue;
    kept.push(rest.trimEnd());
  }

  if (at === null) {
    const later = NARRATIVE_SECTIONS.slice(NARRATIVE_SECTIONS.indexOf("Trigger") + 1).map((s) => s.toLowerCase());
    let index = kept.findIndex((line) => later.includes(headingName(line) ?? ""));
    if (index < 0) index = kept.findIndex((line) => isAnalystLine(line.trim()));
    at = index < 0 ? kept.length : index;
  }
  const before = kept.slice(0, at);
  if (before.length > 0 && before[before.length - 1].trim() !== "") before.push("");
  return [...before, "## Trigger", NO_FLAGS_LINE, "", ...kept.slice(at)].join("\n").trimEnd();
}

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
    // List items, red flag lines and checks start their own paragraph, also without a blank line.
    if (/^(?:[-*•]|\d+[.)])\s+/.test(t) || /^(?:(?:Major|Minor) red flag|To check:)/i.test(plain(t))) flush();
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

const rowSetKey = (rows: Iterable<number>) => [...new Set(rows)].sort((a, b) => a - b).join(",");

/** All rows of the fired flags, by flag name. */
function rowsByLabel(flags: KnownData["firedFlags"]): Map<string, number[]> {
  const byLabel = new Map<string, number[]>();
  for (const f of flags) byLabel.set(f.label, [...(byLabel.get(f.label) ?? []), ...f.rowNumbers]);
  return byLabel;
}

/** The row sets computed by code: a bracket that is exactly one of them may be long. */
function codeRowSets(known: KnownData, flagRows: ReadonlyMap<string, number[]>): Set<string> {
  const { countries, frequency, redFlags, cardWithdrawalRows } = known.insights;
  const sets: (readonly number[])[] = [
    ...known.firedFlags.map((f) => f.rowNumbers),
    ...flagRows.values(),
    ...[countries.in, countries.out].flatMap((s) => s.byCurrency.flatMap((c) => c.countries.map((x) => x.rowNumbers))),
    ...frequency.map((f) => f.rowNumbers),
    ...[redFlags.major, redFlags.minor].flatMap((f) => (f ? [f.rowNumbers] : [])),
    cardWithdrawalRows,
  ];
  return new Set(sets.map(rowSetKey));
}

/**
 * Checks a masked draft against the submitted data. Warnings never contain draft text, only row
 * numbers, tokens (already masked) and paragraph numbers (1-based, headings not counted).
 */
export function checkCitations(draft: string, known: KnownData): CitationWarning[] {
  const warnings: CitationWarning[] = [];
  const unknownRows = new Set<number>();
  const unknownTokens = new Set<string>();

  const { major, minor } = known.insights.redFlags;
  const noFlags = !major && !minor;
  const cardRows = new Set(known.insights.cardWithdrawalRows);
  const flagRows = rowsByLabel(known.firedFlags);
  // Longest first, so a name that starts with another name is matched whole.
  const labels = [...flagRows.keys()].sort((a, b) => b.length - a.length);
  const wholeSets = codeRowSets(known, flagRows);
  let hasMajorLine = false;
  let toCheck = 0;
  const cardChecks: { paragraph: number; citesCardRow: boolean }[] = [];

  splitParagraphs(draft).forEach((paragraph, index) => {
    const n = index + 1;
    const text = plain(paragraph);
    if (/\bF[1-5]\b/.test(paragraph)) warnings.push({ kind: "flag-id-in-text", paragraph: n });
    if (DISMISSAL.test(paragraph)) warnings.push({ kind: "dismissed-flag", paragraph: n });
    if (DECISION_WORDING.some((re) => re.test(paragraph))) warnings.push({ kind: "decision-wording", paragraph: n });
    if (isAnalystLine(paragraph)) return;
    const brackets = [...paragraph.matchAll(CITATION)];
    let cited = false;
    let bad = false;
    let wide = false;
    const rows = new Set<number>();
    const tokens = new Set<string>();
    for (const b of brackets) {
      const c = parseCitationBody(b[1]);
      if (!c) {
        bad = true;
        continue;
      }
      cited = true;
      for (const r of c.rows) rows.add(r);
      for (const t of c.tokens) tokens.add(t);
      const distinct = new Set(c.rows);
      if (distinct.size > MAX_CITED_ROWS && !wholeSets.has(rowSetKey(distinct))) wide = true;
      for (const r of c.rows) if (!known.rowNumbers.has(r)) unknownRows.add(r);
      for (const t of c.tokens) if (!known.tokens.has(t)) unknownTokens.add(t);
    }
    if (bad) warnings.push({ kind: "bad-citation", paragraph: n });
    const noFlagsLine = noFlags && paragraph === NO_FLAGS_LINE;
    if (!cited && !isNotAvailable(paragraph) && !noFlagsLine) warnings.push({ kind: "uncited-paragraph", paragraph: n });
    if (wide) warnings.push({ kind: "wide-citation", paragraph: n });

    const trigger = /^(Major|Minor) red flag\b\s*[–—:-]?\s*/i.exec(text);
    if (trigger) {
      const isMajor = trigger[1].toLowerCase() === "major";
      if (isMajor) hasMajorLine = true;
      const expected = isMajor ? major : minor;
      if (!expected || !startsWithLabel(text.slice(trigger[0].length), expected.label)) {
        warnings.push({ kind: "trigger-mismatch", paragraph: n });
      }
    }

    const strongest = /\bstrongest indicator is\s+(?:the\s+)?["'“‘]?/i.exec(text);
    if (strongest) {
      const after = text.slice(strongest.index + strongest[0].length);
      const label = labels.find((l) => startsWithLabel(after, l));
      if (label === undefined) {
        warnings.push({ kind: "strongest-indicator-unknown", paragraph: n });
      } else {
        const citesFlag = flagRows.get(label)!.some((r) => rows.has(r));
        const unsupportedToken = (paragraph.match(TOKEN_IN_TEXT) ?? []).some(
          (t) => !tokens.has(t) && ![...rows].some((r) => known.rows.get(r)?.tokens.includes(t)),
        );
        if (!citesFlag || unsupportedToken) warnings.push({ kind: "unsupported-conclusion", paragraph: n });
      }
    }

    if (/^To check:/i.test(text)) {
      toCheck++;
      if (/\bcards?\b/i.test(text)) cardChecks.push({ paragraph: n, citesCardRow: [...rows].some((r) => cardRows.has(r)) });
    }

    const citesAttempt = [...rows].some((r) => cardRows.has(r) && known.rows.get(r)?.status !== "accepted");
    if (citesAttempt && /\bwithdr(?:awals?|ew|awn)\b/i.test(text) && !/\battempt(?:s|ed)?\b/i.test(text)) {
      warnings.push({ kind: "card-attempt-wording", paragraph: n });
    }
  });

  if (major && !hasMajorLine) warnings.push({ kind: "missing-trigger" });
  if (toCheck > MAX_TO_CHECK) warnings.push({ kind: "too-many-to-check" });
  if (cardRows.size > 0) {
    if (cardChecks.length === 0) warnings.push({ kind: "missing-card-check" });
    else if (!cardChecks.some((c) => c.citesCardRow)) {
      warnings.push({ kind: "unsupported-conclusion", paragraph: cardChecks[0].paragraph });
    }
  }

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
    case "missing-trigger":
      return "A flag fired, but the draft has no \"Major red flag\" line.";
    case "trigger-mismatch":
      return `Paragraph ${w.paragraph} names a red flag that does not match the flags computed for this case.`;
    case "flag-id-in-text":
      return `Paragraph ${w.paragraph} uses a flag id instead of the flag name.`;
    case "strongest-indicator-unknown":
      return `Paragraph ${w.paragraph} names a strongest indicator that is not a flag that fired.`;
    case "dismissed-flag":
      return `Paragraph ${w.paragraph} contains wording that dismisses a flag. Only the analyst decides.`;
    case "too-many-to-check":
      return `The draft has more than ${MAX_TO_CHECK} "To check:" items.`;
    case "missing-card-check":
      return "There are card withdrawals, but no \"To check:\" item about the card.";
    case "wide-citation":
      return `Paragraph ${w.paragraph} has a source with more than ${MAX_CITED_ROWS} rows.`;
    case "unsupported-conclusion":
      return `Paragraph ${w.paragraph} has a source that does not support what it names.`;
    case "card-attempt-wording":
      return `Paragraph ${w.paragraph} cites a card withdrawal that did not complete without calling it attempted.`;
  }
}
