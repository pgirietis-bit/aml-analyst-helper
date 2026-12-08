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
const CITATION = new RegExp(`\\[(\\s*(?:rows?\\b|profile\\b|(?:${TOKEN_KINDS})_\\d)[^\\[\\]\\n]*)\\]`, "gi");
/** One "rows ..." part: numbers and ranges separated by commas or "and". */
const ROWS_PART = /^rows?\s+(.+)$/i;
const ROW_ITEM = /^(\d{1,6})(?:\s*[-–]\s*(\d{1,6}))?$/;
/** A range longer than this is not expanded (reported instead). */
const MAX_RANGE = 500;
/** Most row numbers read from one draft, ranges included. The model's text must not set the cost. */
const MAX_DRAFT_ROWS = 5_000;
/** Most unknown rows, and most unknown tokens, reported for one draft. */
const MAX_UNKNOWN_WARNINGS = 20;
/** Every line break, so no line holds one. */
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;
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
  | { kind: "card-attempt-wording"; paragraph: number }
  | { kind: "too-many-cited-rows" }
  | { kind: "unexpected-trigger-text" };

/** What the draft is checked against: taken from the checked payload. */
export type KnownData = Pick<ValidPayload, "rowNumbers" | "tokens" | "insights" | "firedFlags" | "rows">;

/** Wording that would decide the case for the analyst. */
const DECISION_WORDING = [
  /\b(?:should|must|will|recommend(?:ed)?(?: to)?|we)\s+(?:be\s+)?(?:close|closed|escalate|escalated|report|reported)\b/i,
  /\bcase\s+(?:is|was|can be)\s+(?:closed|escalated|resolved)\b/i,
  /\bauto[- ]?(?:close|closed|resolve|resolved)\b/i,
  /\bfile\s+(?:a|an)\s+(?:SAR|STR)\b/i,
];

/** How many more row numbers may be read from one draft. */
type RowBudget = { left: number; exceeded: boolean };

/**
 * Parses the inside of one citation bracket. Returns null when a part is not understood, or when
 * the draft's row budget runs out (then `budget.exceeded` is set).
 */
function parseCitationBody(body: string, budget: RowBudget): Citation | null {
  const rows: number[] = [];
  const tokens: string[] = [];
  let profile = false;
  // Single spaces, so the patterns below cannot backtrack over long runs of white space.
  for (const rawPart of body.replace(/\s+/g, " ").split(";")) {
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
        budget.left -= to - from + 1;
        if (budget.left < 0) {
          budget.exceeded = true;
          return null;
        }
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

const SECTION_NAMES: readonly string[] = NARRATIVE_SECTIONS.map((s) => s.toLowerCase());

/**
 * The name of a heading line, lower case and without its number or "(...)" note, else null. Any
 * "#" line is a heading; a bold or plain line only when it is a section name ("Activity:").
 */
function headingName(line: string): string | null {
  const trimmed = line.trim();
  const marked = /^#{1,6}\s+(\S.*)$/.exec(trimmed);
  const name = (marked ? marked[1] : trimmed)
    .replace(/\*\*|__/g, "")
    .trim()
    .replace(/^\d{1,2}[.)]\s*/, "")
    .replace(/:$/, "")
    .replace(/\([^()]*\)$/, "")
    .trim()
    .replace(/:$/, "")
    .toLowerCase();
  return marked || SECTION_NAMES.includes(name) ? name : null;
}

/** The no-flags sentence where a sentence starts, with a source the model may have added. */
const NO_FLAGS_SENTENCE = new RegExp(
  `(^\\s*(?:(?:[-*•]|\\d+[.)])\\s+)?[*_]*|[.!?\\]][*_]*\\s+)${escapeRegExp(NO_FLAGS_LINE)}[*_]*(?:\\s*\\[[^\\]\\n]*\\]\\.?)?`,
  "gi",
);

/** The sections that follow Trigger. */
const LATER_SECTIONS = SECTION_NAMES.slice(SECTION_NAMES.indexOf("trigger") + 1);

const isTriggerHeading = (name: string | null) => name !== null && /^trigger(?:\s*[–—:-].*)?$/.test(name);

/** Only a recognised section heading ends the Trigger section. */
const endsTrigger = (line: string) => {
  const name = headingName(line);
  return name !== null && name !== "trigger" && SECTION_NAMES.includes(name);
};

/** Where the section that starts at `lines[from]` ends. */
function triggerEnd(lines: string[], from: number): number {
  let end = from + 1;
  while (end < lines.length && !endsTrigger(lines[end])) end++;
  return end;
}

/** A line that could be a later section's heading written in a way that is not recognised. */
const looksLikeLaterSection = (line: string) => {
  const text = plain(line).replace(/^[#*_>\s]+/, "").toLowerCase();
  return LATER_SECTIONS.some((s) => text.startsWith(s));
};

/**
 * When no flag fired, writes NO_FLAGS_LINE as the Trigger section and removes the model's own
 * copies of that sentence, so the draft holds it once. Otherwise the draft is returned unchanged.
 *
 * Other text under Trigger is replaced only when it certainly belongs there: the Activity heading
 * follows it and no line looks like a later section. Else it is kept under the line, and
 * checkCitations reports it.
 */
export function withNoFlagsLine(draft: string, insights: Pick<CaseInsights, "redFlags">): string {
  if (insights.redFlags.major || insights.redFlags.minor) return draft;

  const lines = draft.split(LINE_BREAK).flatMap((line) => {
    const rest = line.replace(NO_FLAGS_SENTENCE, "$1");
    // Nothing but a list marker, bold marks or a source is left: drop the line.
    if (rest !== line && plain(rest.replace(/\[[^[\]]*\]/g, "")).replace(/[-*•_.\s]/g, "") === "") return [];
    return [rest.trimEnd()];
  });

  const out: string[] = [];
  let placed = false;
  const place = () => {
    if (out.length > 0 && out[out.length - 1] !== "") out.push("");
    out.push("## Trigger", NO_FLAGS_LINE, "");
    placed = true;
  };
  for (let i = 0; i < lines.length; ) {
    if (!isTriggerHeading(headingName(lines[i]))) {
      out.push(lines[i++]);
      continue;
    }
    const end = triggerEnd(lines, i);
    const body = lines.slice(i + 1, end);
    const text = body.filter((line) => line !== "" && !isAnalystLine(line.trim()));
    const certain =
      text.length === 0 || (headingName(lines[end] ?? "") === "activity" && !text.some(looksLikeLaterSection));
    if (!placed) place();
    // The analyst line stays even if the model put it here.
    for (const line of body) if (!certain || isAnalystLine(line.trim())) out.push(line);
    i = end;
  }

  if (!placed) {
    let at = out.findIndex((line) => LATER_SECTIONS.includes(headingName(line) ?? ""));
    if (at < 0) at = out.findIndex((line) => isAnalystLine(line.trim()));
    const after = at < 0 ? [] : out.splice(at);
    place();
    out.push(...after);
  }
  return out.join("\n").trimEnd();
}

/** True when a Trigger section holds more than the no-flags line. */
function hasOtherTriggerText(draft: string): boolean {
  const lines = draft.split(LINE_BREAK);
  return lines.some(
    (line, i) =>
      isTriggerHeading(headingName(line)) &&
      splitParagraphs(lines.slice(i + 1, triggerEnd(lines, i)).join("\n")).some(
        (p) => p !== NO_FLAGS_LINE && !isAnalystLine(p),
      ),
  );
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
  for (const line of text.split(LINE_BREAK)) {
    const t = line.trim();
    // A bold line is a heading only when it is a section name or a short label such as "**Incoming:**".
    const bold = /^\*\*([^*]+)\*\*(:?)$/.exec(t);
    const unbolded = bold ? `${bold[1].trim()}${bold[2]}` : t;
    const boldSection = bold !== null && SECTION_NAMES.includes(unbolded.replace(/:+$/, "").toLowerCase());
    if (t === "" || /^#{1,6}\s/.test(t) || boldSection || isLabelLine(unbolded)) {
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
  const budget: RowBudget = { left: MAX_DRAFT_ROWS, exceeded: false };
  for (const m of text.matchAll(CITATION)) {
    const c = parseCitationBody(m[1], budget);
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
function rowsByLabel(flags: KnownData["firedFlags"]): Map<string, Set<number>> {
  const byLabel = new Map<string, Set<number>>();
  for (const f of flags) {
    let rows = byLabel.get(f.label);
    if (!rows) byLabel.set(f.label, (rows = new Set()));
    for (const r of f.rowNumbers) rows.add(r);
  }
  return byLabel;
}

/** The row sets computed by code: a bracket that is exactly one of them may be long. */
function codeRowSets(known: KnownData, flagRows: ReadonlyMap<string, Set<number>>): Set<string> {
  const { countries, frequency, redFlags, cardWithdrawalRows } = known.insights;
  const sets: Iterable<number>[] = [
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
  const counterpartyTokens = new Set([...known.rows.values()].flatMap((r) => r.tokens));
  const budget: RowBudget = { left: MAX_DRAFT_ROWS, exceeded: false };
  let hasMajorLine = false;
  let toCheck = 0;
  const cardChecks: { paragraph: number; citesCardRow: boolean }[] = [];

  splitParagraphs(draft).forEach((paragraph, index) => {
    const n = index + 1;
    const text = plain(paragraph);
    if (/\bF[1-5]\b/.test(paragraph)) warnings.push({ kind: "flag-id-in-text", paragraph: n });
    // Only when a flag fired: without one there is nothing to dismiss.
    if (!noFlags && DISMISSAL.test(paragraph)) warnings.push({ kind: "dismissed-flag", paragraph: n });
    if (DECISION_WORDING.some((re) => re.test(paragraph))) warnings.push({ kind: "decision-wording", paragraph: n });
    if (isAnalystLine(paragraph)) return;
    const brackets = [...paragraph.matchAll(CITATION)];
    let cited = false;
    let bad = false;
    let wide = false;
    const rows = new Set<number>();
    const tokens = new Set<string>();
    for (const b of brackets) {
      const c = parseCitationBody(b[1], budget);
      if (!c) {
        // Past the row budget a bracket is not read; that is reported once for the draft.
        if (budget.exceeded) cited = true;
        else bad = true;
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
        const ofFlag = flagRows.get(label)!;
        const citesFlag = [...rows].some((r) => ofFlag.has(r));
        // Counterparty tokens only: a reference token from a description needs no citation of its own.
        const onCitedRows = new Set([...rows].flatMap((r) => known.rows.get(r)?.tokens ?? []));
        const unsupportedToken = (paragraph.match(TOKEN_IN_TEXT) ?? []).some(
          (t) => counterpartyTokens.has(t) && !tokens.has(t) && !onCitedRows.has(t),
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

  if (noFlags && hasOtherTriggerText(draft)) warnings.push({ kind: "unexpected-trigger-text" });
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

  if (budget.exceeded) warnings.push({ kind: "too-many-cited-rows" });
  for (const row of [...unknownRows].sort((a, b) => a - b).slice(0, MAX_UNKNOWN_WARNINGS)) {
    warnings.push({ kind: "unknown-row", row });
  }
  for (const token of [...unknownTokens].sort().slice(0, MAX_UNKNOWN_WARNINGS)) warnings.push({ kind: "unknown-token", token });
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
    case "unexpected-trigger-text":
      return "No flags fired, but the Trigger section has other text. It was kept: check it.";
    case "too-many-cited-rows":
      return "The draft cites too many rows. Some sources were not checked.";
    case "card-attempt-wording":
      return `Paragraph ${w.paragraph} cites a card withdrawal that did not complete without calling it attempted.`;
  }
}
