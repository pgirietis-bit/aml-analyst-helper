// Checks that every statement in an AI narrative draft is traceable to the submitted data.
// Pure and shared: the server runs it on the masked draft, the browser uses citationParts and the
// line helpers to show the draft with numbered sources (lib/narrative/sources.ts).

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
  | { kind: "missing-minor-trigger" }
  | { kind: "trigger-mismatch"; paragraph: number }
  | { kind: "flag-id-in-text"; paragraph: number }
  | { kind: "strongest-indicator-unknown"; paragraph: number }
  | { kind: "dismissed-flag"; paragraph: number }
  | { kind: "too-many-to-check" }
  | { kind: "missing-card-check" }
  | { kind: "missing-atm-check" }
  | { kind: "wide-citation"; paragraph: number }
  | { kind: "unsupported-conclusion"; paragraph: number }
  | { kind: "card-attempt-wording"; paragraph: number }
  | { kind: "status-mismatch"; paragraph: number }
  | { kind: "too-many-cited-rows" }
  | { kind: "unexpected-trigger-text" }
  | { kind: "false-no-flags-line" }
  | { kind: "empty-trigger" };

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

/** The only sub-headings: not paragraphs, so not checked. */
export const isLabelLine = (t: string) => /^(?:incoming|outgoing):$/i.test(t.replace(/\*\*/g, ""));

/**
 * The words of a line or text as a reader sees them: no Markdown marks (tokens such as COMPANY_1
 * keep their underscore), single spaces, no leading heading, quote or list marker.
 */
const normalise = (text: string) =>
  text
    .replace(/[*`~]/g, "")
    .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[#> ]+/, "")
    .replace(/^(?:[-•+]|\d+[.)]) /, "")
    .replace(/^[#> ]+/, "");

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
 * The section a heading line opens, else null. Only the six section names are headings, written as
 * "## Name", "**Name**" or "Name:". String operations only: no pattern that could backtrack.
 */
export function sectionHeading(line: string): string | null {
  let level = 0;
  while (line[level] === "#") level++;
  const marked = level >= 1 && level <= 6 && (line[level] === " " || line[level] === "\t");
  let name = marked ? line.slice(level).trim() : line;
  const colon = name.endsWith(":");
  if (colon) name = name.slice(0, -1);
  const bold = name.length > 4 && name.startsWith("**") && name.endsWith("**");
  if (bold) name = name.slice(2, -2);
  name = name.trim();
  if (name.endsWith(":")) name = name.slice(0, -1);
  const lower = name.toLowerCase();
  return (marked || bold || colon) && SECTION_NAMES.includes(lower) ? lower : null;
}

/**
 * Reads a draft once: its paragraphs (blank-line blocks, every list item on its own), and what the
 * Trigger section holds. Section headings, "Incoming:" and "Outgoing:" are not paragraphs; any
 * other "#" line is one, and is checked.
 */
function readDraft(text: string): { paragraphs: string[]; emptyTrigger: boolean; otherTriggerText: boolean } {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let section: string | null = null;
  let hasTrigger = false;
  let triggerText = false;
  let otherTriggerText = false;
  const flush = () => {
    const p = current.join(" ").trim();
    if (p !== "") paragraphs.push(p);
    current = [];
  };
  for (const line of text.split(LINE_BREAK)) {
    const t = line.trim();
    const heading = sectionHeading(t);
    if (t === "" || heading !== null) {
      flush();
      section = heading ?? section;
      hasTrigger ||= heading === "trigger";
      continue;
    }
    if (isAnalystLine(t)) {
      // The closing line is its own paragraph even when the model writes it right under the conclusion.
      flush();
      paragraphs.push(t);
      continue;
    }
    if (section === "trigger") {
      triggerText = true;
      if (t !== NO_FLAGS_LINE) otherTriggerText = true;
    }
    if (isLabelLine(t)) {
      flush();
      continue;
    }
    if (t.startsWith("#")) {
      flush();
      paragraphs.push(t);
      continue;
    }
    // List items, red flag lines and checks start their own paragraph, also without a blank line.
    if (/^(?:[-*•]|\d+[.)])\s+/.test(t) || /^(?:(?:Major|Minor) red flag|To check:)/i.test(normalise(t))) flush();
    current.push(t);
  }
  flush();
  return { paragraphs, emptyTrigger: hasTrigger && !triggerText, otherTriggerText };
}

/** The paragraphs of a draft that the checks read. */
export function splitParagraphs(text: string): string[] {
  return readDraft(text).paragraphs;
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

/** A piece of a draft: plain text, or a source bracket (as written) with what it cites. */
export type DraftPart = { text: string; citation: Citation | null };

/**
 * Splits a draft into text and readable source brackets, in order, with the same row budget as the
 * checks. A bracket that cannot be read stays part of the text.
 */
export function citationParts(draft: string): DraftPart[] {
  const parts: DraftPart[] = [];
  const budget: RowBudget = { left: MAX_DRAFT_ROWS, exceeded: false };
  let end = 0;
  for (const m of draft.matchAll(CITATION)) {
    const citation = parseCitationBody(m[1], budget);
    if (!citation) continue;
    if (m.index > end) parts.push({ text: draft.slice(end, m.index), citation: null });
    parts.push({ text: m[0], citation });
    end = m.index + m[0].length;
  }
  if (end < draft.length) parts.push({ text: draft.slice(end), citation: null });
  return parts;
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

/** Accepted outgoing ATM rows (`isAtm`): the rows the ATM "To check:" item is about. Incoming ATM rows are deposits. */
function atmWithdrawalRows(known: KnownData): Set<number> {
  return new Set([...known.rows].filter(([, r]) => r.isAtm && r.direction === "OUT" && r.status === "accepted").map(([n]) => n));
}

/** The row sets computed by code: a bracket that is exactly one of them may be long. */
function codeRowSets(
  known: KnownData,
  flagRows: ReadonlyMap<string, Set<number>>,
  atmRows: ReadonlySet<number>,
): Set<string> {
  const { countries, frequency, redFlags, cardWithdrawalRows } = known.insights;
  const sets: Iterable<number>[] = [
    ...known.firedFlags.map((f) => f.rowNumbers),
    ...flagRows.values(),
    ...[countries.in, countries.out].flatMap((s) => s.byCurrency.flatMap((c) => c.countries.map((x) => x.rowNumbers))),
    ...frequency.map((f) => f.rowNumbers),
    ...[redFlags.major, redFlags.minor].flatMap((f) => (f ? [f.rowNumbers] : [])),
    cardWithdrawalRows,
    atmRows,
  ];
  return new Set(sets.map(rowSetKey));
}

const ALL_FLAG_LABELS = [...new Set(Object.values(flagsConfig.flagLabels).flatMap((l) => Object.values(l)))].sort(
  (a, b) => b.length - a.length,
);

/** A word as the status check reads it, and whether punctuation (. ; , : ! ? brackets) comes right before it. */
type StatusWord = { w: string; brk: boolean };

/** Words of a text as the status check reads them: lower case, "in-progress" and "in_progress" as "in progress". */
function statusWords(text: string): StatusWord[] {
  let t = text.toLowerCase().replace(/in[-_]progress/g, "in progress");
  for (const label of ALL_FLAG_LABELS) t = t.split(label.toLowerCase()).join(" ");
  const words: StatusWord[] = [];
  let brk = false;
  for (const m of t.matchAll(/[\p{L}\p{N}'’_]+|[.;,:!?()]/gu)) {
    if (/^[.;,:!?()]$/.test(m[0])) brk = true;
    else {
      words.push({ w: m[0], brk });
      brk = false;
    }
  }
  return words;
}

const STATUS_PHRASES = Object.entries(flagsConfig.statusClaims.words).flatMap(([status, phrases]) =>
  phrases.map((p) => ({ status, words: p.replace(/-/g, " ").split(" ") })),
);
const NEGATIONS: readonly string[] = flagsConfig.statusClaims.negations;
const WIDE_NEGATIONS: readonly string[] = flagsConfig.statusClaims.wideNegations;
const EXCLUSIONS: readonly string[] = flagsConfig.statusClaims.exclusions;
const QUANTIFIERS: readonly string[] = flagsConfig.statusClaims.quantifiers;
const QUANTIFIER_NEGATIONS: readonly string[] = flagsConfig.statusClaims.quantifierNegations;
const isNear = (w: string) => NEGATIONS.includes(w) || /n['’]t$/.test(w);

/** True when a negation stands before words[i], with no punctuation in between (it would end the clause). */
function isNegated(words: StatusWord[], i: number): boolean {
  for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
    if (words[j + 1].brk) return false;
    const w = words[j].w;
    if (WIDE_NEGATIONS.includes(w) || (j >= i - 2 && isNear(w))) return true;
  }
  return false;
}

/**
 * True when a text states a payment status that the rows it cites do not have (`status-mismatch`).
 * A claim is a status word from `flagsConfig.statusClaims`. It is not checked when it is negated
 * ("not yet completed"), follows "excluding" / "except" (within 5 words) or follows "not all /
 * not every". Otherwise its status must be held by at least one cited row; after a quantifier ("both were rejected") by every cited row, unless the
 * text names more than one status. Only the rows that exist are read.
 */
export function statesWrongStatus(unitText: string, rowStatuses: readonly string[]): boolean {
  if (rowStatuses.length === 0) return false;
  const words = statusWords(normalise(unitText));
  const plain = words.map((x) => x.w);
  const claims: { status: string; quantified: boolean }[] = [];
  for (let i = 0; i < words.length; i++) {
    for (const phrase of STATUS_PHRASES) {
      if (!phrase.words.every((w, k) => plain[i + k] === w)) continue;
      if (isNegated(words, i)) continue;
      // "excluding the rejected and in-progress rows" names rows that are not cited.
      if (plain.slice(Math.max(0, i - 5), i).some((w) => EXCLUSIONS.includes(w))) continue;
      let q = -1;
      for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
        if (QUANTIFIERS.includes(plain[j])) {
          q = j;
          break;
        }
      }
      if (q >= 0 && QUANTIFIER_NEGATIONS.includes(plain[q - 1])) continue;
      claims.push({ status: phrase.status, quantified: q >= 0 });
    }
  }
  const held = new Set(rowStatuses);
  const mixed = new Set(claims.map((c) => c.status)).size > 1;
  return claims.some((c) =>
    c.quantified && !mixed ? rowStatuses.some((s) => s !== c.status) : !held.has(c.status),
  );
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
  const atmRows = atmWithdrawalRows(known);
  const flagRows = rowsByLabel(known.firedFlags);
  // Longest first, so a name that starts with another name is matched whole.
  const labels = [...flagRows.keys()].sort((a, b) => b.length - a.length);
  const wholeSets = codeRowSets(known, flagRows, atmRows);
  const counterpartyTokens = new Set([...known.rows.values()].flatMap((r) => r.tokens));
  const budget: RowBudget = { left: MAX_DRAFT_ROWS, exceeded: false };
  let hasMajorLine = false;
  let hasMinorLine = false;
  let toCheck = 0;
  const cardChecks: { paragraph: number; citesCardRow: boolean }[] = [];
  const atmChecks: { paragraph: number; citesAtmRow: boolean }[] = [];

  const { paragraphs, emptyTrigger, otherTriggerText } = readDraft(draft);

  paragraphs.forEach((paragraph, index) => {
    const n = index + 1;
    const text = normalise(paragraph);
    if (/\bF[1-5]\b/.test(text)) warnings.push({ kind: "flag-id-in-text", paragraph: n });
    // Only when a flag fired: without one there is nothing to dismiss.
    if (!noFlags && DISMISSAL.test(text)) warnings.push({ kind: "dismissed-flag", paragraph: n });
    if (DECISION_WORDING.some((re) => re.test(text))) warnings.push({ kind: "decision-wording", paragraph: n });
    if (isAnalystLine(paragraph)) return;
    const brackets = [...paragraph.matchAll(CITATION)];
    let cited = false;
    let bad = false;
    let wide = false;
    const rows = new Set<number>();
    const tokens = new Set<string>();
    let unitStart = 0;
    let wrongStatus = false;
    for (const b of brackets) {
      const c = parseCitationBody(b[1], budget);
      const unitText = paragraph.slice(unitStart, b.index);
      unitStart = b.index + b[0].length;
      if (!c) {
        // Past the row budget a bracket is not read; that is reported once for the draft.
        if (budget.exceeded) cited = true;
        else bad = true;
        continue;
      }
      cited = true;
      const statuses = c.rows.flatMap((r) => known.rows.get(r)?.status ?? []);
      if (statesWrongStatus(unitText, statuses)) wrongStatus = true;
      for (const r of c.rows) rows.add(r);
      for (const t of c.tokens) tokens.add(t);
      const distinct = new Set(c.rows);
      if (distinct.size > MAX_CITED_ROWS && !wholeSets.has(rowSetKey(distinct))) wide = true;
      for (const r of c.rows) if (!known.rowNumbers.has(r)) unknownRows.add(r);
      for (const t of c.tokens) if (!known.tokens.has(t)) unknownTokens.add(t);
    }
    if (bad) warnings.push({ kind: "bad-citation", paragraph: n });
    if (wrongStatus) warnings.push({ kind: "status-mismatch", paragraph: n });
    const noFlagsLine = noFlags && paragraph === NO_FLAGS_LINE;
    if (!cited && !isNotAvailable(paragraph) && !noFlagsLine) warnings.push({ kind: "uncited-paragraph", paragraph: n });
    if (wide) warnings.push({ kind: "wide-citation", paragraph: n });

    const trigger = /^(Major|Minor) red flag\b\s*[–—:-]?\s*/i.exec(text);
    if (trigger) {
      const isMajor = trigger[1].toLowerCase() === "major";
      if (isMajor) hasMajorLine = true;
      else hasMinorLine = true;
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
      // The prompt's exact phrase, so a card item that mentions cash is not taken for the ATM item.
      if (/\bwithdrew the cash\b/i.test(text)) atmChecks.push({ paragraph: n, citesAtmRow: [...rows].some((r) => atmRows.has(r)) });
    }

    const citesAttempt = [...rows].some((r) => cardRows.has(r) && known.rows.get(r)?.status !== "accepted");
    if (citesAttempt && /\bwithdr(?:awals?|ew|awn)\b/i.test(text) && !/\battempt(?:s|ed)?\b/i.test(text)) {
      warnings.push({ kind: "card-attempt-wording", paragraph: n });
    }
  });

  if (noFlags && otherTriggerText) warnings.push({ kind: "unexpected-trigger-text" });
  if (noFlags && emptyTrigger) warnings.push({ kind: "empty-trigger" });
  const saysNoFlags = normalise(draft).toLowerCase().includes(NO_FLAGS_LINE.toLowerCase());
  if (!noFlags && saysNoFlags) warnings.push({ kind: "false-no-flags-line" });
  if (major && !hasMajorLine) warnings.push({ kind: "missing-trigger" });
  if (minor && !hasMinorLine) warnings.push({ kind: "missing-minor-trigger" });
  if (toCheck > MAX_TO_CHECK) warnings.push({ kind: "too-many-to-check" });
  if (cardRows.size > 0) {
    if (cardChecks.length === 0) warnings.push({ kind: "missing-card-check" });
    else if (!cardChecks.some((c) => c.citesCardRow)) {
      warnings.push({ kind: "unsupported-conclusion", paragraph: cardChecks[0].paragraph });
    }
  }
  if (atmRows.size > 0) {
    if (atmChecks.length === 0) warnings.push({ kind: "missing-atm-check" });
    else if (!atmChecks.some((c) => c.citesAtmRow)) {
      warnings.push({ kind: "unsupported-conclusion", paragraph: atmChecks[0].paragraph });
    }
  }

  // A token anywhere in the text that the data does not have would unmask to nothing.
  for (const t of draft.match(TOKEN_IN_TEXT) ?? []) if (!known.tokens.has(t)) unknownTokens.add(t);
  if (!paragraphs.some(isAnalystLine)) warnings.push({ kind: "missing-analyst-line" });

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
    case "missing-minor-trigger":
      return "A second flag fired, but the draft has no \"Minor red flag\" line.";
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
    case "missing-atm-check":
      return "There are ATM withdrawals, but no \"To check:\" item about the cash withdrawal.";
    case "wide-citation":
      return `Paragraph ${w.paragraph} has a source with more than ${MAX_CITED_ROWS} rows.`;
    case "unsupported-conclusion":
      return `Paragraph ${w.paragraph} has a source that does not support what it names.`;
    case "unexpected-trigger-text":
      return "No flags fired, but the Trigger section has other text. Check it.";
    case "false-no-flags-line":
      return `The draft says "${NO_FLAGS_LINE}", but flags fired.`;
    case "empty-trigger":
      return "No flags fired, but the Trigger section is empty.";
    case "too-many-cited-rows":
      return "The draft cites too many rows. Some sources were not checked.";
    case "status-mismatch":
      return `Paragraph ${w.paragraph} states a payment status that its cited rows do not have.`;
    case "card-attempt-wording":
      return `Paragraph ${w.paragraph} cites a card withdrawal that did not complete without calling it attempted.`;
  }
}
