import { maskConfig, WORD_CHAR, type MaskConfig } from "./mask-config";
import type { Flag, Summary, Transaction } from "./types";

// Browser-only, pure functions. Nothing here sends, stores or logs data.
// The token map (token -> real value) must stay in browser memory: never send or persist it.

export type TokenKind =
  | "PERSON"
  | "COMPANY"
  | "PARTY"
  | "IBAN"
  | "ACCOUNT"
  | "ATM"
  | "EMAIL"
  | "PHONE"
  | "ID"
  | "CARD"
  | "REF";

const TOKEN_KINDS: TokenKind[] = [
  "PERSON", "COMPANY", "PARTY", "IBAN", "ACCOUNT", "ATM", "EMAIL", "PHONE", "ID", "CARD", "REF",
];

/** token (e.g. "PERSON_1") -> first-seen original value. */
export type TokenMap = Record<string, string>;

export type MaskedTransaction = Omit<Transaction, "counterpartyName" | "counterpartyIban" | "paymentDesc"> & {
  counterpartyName: string;
  counterpartyIban: string | null;
  paymentDesc: string;
};

export type MaskedSummary = Omit<Summary, "excluded"> & { excluded: MaskedTransaction[] };

export type MaskedCase = {
  transactions: MaskedTransaction[];
  summary: MaskedSummary;
  flags: Flag[];
};

// ---------- helpers ----------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Name key: trimmed, whitespace collapsed, lower case. */
const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
/** Identifier key: no spaces or dashes, lower case. */
const compact = (s: string) => s.replace(/[\s-]/g, "").toLowerCase();
const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** Placeholder the summary uses for rows without name and IBAN; it identifies nobody. */
const UNKNOWN_KEY = /^\(unknown, row \d+\)$/;

const isEmpty = (s: string) => {
  const t = s.trim();
  return t === "" || t === "-" || UNKNOWN_KEY.test(t);
};

const IBAN_SHAPE = /^[a-z]{2}\d{2}[a-z0-9]{10,30}$/i;
const ATM_NAME = /^ATM\s?\d+$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOTTED_DATE = /^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/;
const GROUPED_AMOUNT = /^\d{1,3}(?:\s\d{3})+(?:[.,]\d{1,2})?$/;
const COMPACT_DATE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;

const nameWordRe = /^\p{Lu}\p{L}*(?:['’-]\p{L}+)*$/u;
const initialRe = /^\p{Lu}\.?$/u;

/** Regexes for the company forms: the first ignores case, the second matches the exact spelling. */
function companyFormRegexes(config: MaskConfig, flags: string): RegExp[] {
  const around = `(?<![${WORD_CHAR}])`;
  const after = `(?![${WORD_CHAR}])`;
  const build = (forms: string[], f: string) =>
    new RegExp(`${around}(?:${forms.map((x) => escapeRe(x).replace(/\s+/g, "\\s+")).join("|")})${after}`, f);
  return [build(config.companyForms, `i${flags}u`), build(config.companyFormsCaseSensitive, `${flags}u`)];
}

function hasCompanyForm(name: string, config: MaskConfig): boolean {
  return companyFormRegexes(config, "").some((re) => re.test(name));
}

/** The company name without its company form: "UAB Baltijos Prekyba" -> "Baltijos Prekyba". */
function companyCore(name: string, config: MaskConfig): string {
  let core = name;
  for (const re of companyFormRegexes(config, "g")) core = core.replace(re, " ");
  return core.replace(/\s+/g, " ").replace(/^[\s,;:.\-–]+|[\s,;:.\-–]+$/g, "");
}

/** Capitalised letter-only words of a company's core name that are long enough to mask on their own. */
function companyWords(core: string, config: MaskConfig): string[] {
  return core
    .split(/[\s'’-]+/)
    .filter((w) => w.length >= config.minCompanyWordLength && /^\p{Lu}\p{L}+$/u.test(w));
}

/** Words of a name that looks personal: 1-3 capitalised letter-only words, optionally ending with an initial. */
function personWords(name: string): string[] | null {
  const words = name.trim().split(/\s+/);
  if (words.length > 1 && initialRe.test(words[words.length - 1])) words.pop();
  if (words.length < 1 || words.length > 3) return null;
  return words.every((w) => nameWordRe.test(w)) ? words : null;
}

function classifyName(name: string, config: MaskConfig): TokenKind {
  if (ATM_NAME.test(name.trim())) return "ATM";
  if (hasCompanyForm(name, config)) return "COMPANY";
  return personWords(name) ? "PERSON" : "PARTY";
}

/** Words of a PERSON name (and the pieces of hyphenated words) that are masked on their own in text. */
function personParts(name: string, config: MaskConfig): string[] {
  const words = personWords(name) ?? [];
  const parts = new Set<string>();
  for (const w of words) {
    for (const piece of [w, ...w.split(/['’-]/)]) {
      if (piece.length >= config.minNamePartLength && /^\p{Lu}/u.test(piece)) parts.add(piece);
    }
  }
  return [...parts];
}

/** Regex that matches `value` as a whole word (not inside a longer word, not next to a decimal part). */
function wholeWordRe(value: string): RegExp {
  const core = value.trim().split(/\s+/).map(escapeRe).join("\\s+");
  return new RegExp(`(?<![${WORD_CHAR}])(?<!\\d[.,])${core}(?![${WORD_CHAR}])(?![.,]\\d)`, "iu");
}

// ---------- masker ----------

type Entry = { text: string; wholeWord: boolean; pattern: string };

class Masker {
  private counters = new Map<TokenKind, number>();
  private byKey = new Map<string, string>();
  /** Lookup used to turn a matched name / IBAN / ATM ID back into its token. */
  private known = new Map<string, string>();
  readonly tokenMap: TokenMap = {};
  private regex: RegExp | null = null;
  private groupKinds: (TokenKind | "KNOWN")[] = [];

  constructor(private config: MaskConfig = maskConfig) {}

  private token(kind: TokenKind, original: string, key: string): string {
    const k = `${kind}|${key}`;
    const existing = this.byKey.get(k);
    if (existing) return existing;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const token = `${kind}_${n}`;
    this.byKey.set(k, token);
    this.tokenMap[token] = original.trim();
    return token;
  }

  /** Registers a counterparty name; returns its token, or null for an empty name. */
  registerName(name: string): string | null {
    if (isEmpty(name)) return null;
    const kind = classifyName(name, this.config);
    const token = this.token(kind, name, normName(name));
    this.known.set(normName(name), token);
    return token;
  }

  /** Registers an IBAN or account number; returns its token, or null when there is none. */
  registerIban(value: string | null): string | null {
    if (value === null || isEmpty(value)) return null;
    const key = compact(value);
    const token = this.token(IBAN_SHAPE.test(key) ? "IBAN" : "ACCOUNT", value, key);
    this.known.set(key, token);
    return token;
  }

  /** Call after all names and IBANs are registered: builds the text matcher. */
  prepare(): void {
    const { config } = this;
    // Parts of names are masked on their own too: words of PERSON names, and the core name
    // (without company form) and long words of COMPANY names. Full values and IBANs always win.
    const partials = new Map<string, { token: string; wholeWord: boolean }>();
    const addPartial = (value: string, token: string, wholeWord: boolean) => {
      const key = normName(value);
      if (key !== "" && !this.known.has(key) && !partials.has(key)) partials.set(key, { token, wholeWord });
    };
    for (const [token, original] of Object.entries(this.tokenMap)) {
      if (token.startsWith("PERSON_")) {
        for (const part of personParts(original, config)) addPartial(part, token, true);
      } else if (token.startsWith("COMPANY_")) {
        const core = companyCore(original, config);
        addPartial(core, token, core.length < config.minSubstringLength);
        for (const word of companyWords(core, config)) addPartial(word, token, true);
      }
    }

    const entries: Entry[] = [];
    const seen = new Set<string>();
    for (const [token, original] of Object.entries(this.tokenMap)) {
      const kind = token.slice(0, token.lastIndexOf("_")) as TokenKind;
      if (kind === "PERSON" || kind === "COMPANY" || kind === "PARTY" || kind === "ATM") {
        const key = normName(original);
        if (seen.has(`n|${key}`)) continue;
        seen.add(`n|${key}`);
        const core = original.trim().split(/\s+/).map(escapeRe).join("\\s+");
        entries.push({ text: key, wholeWord: key.length < config.minSubstringLength, pattern: core });
      } else if (kind === "IBAN" || kind === "ACCOUNT") {
        const key = compact(original);
        if (seen.has(`i|${key}`)) continue;
        seen.add(`i|${key}`);
        const core = [...key].map(escapeRe).join("[ -]?");
        entries.push({ text: key, wholeWord: key.length < config.minSubstringLength, pattern: core });
      }
    }
    for (const [key, { token, wholeWord }] of partials) {
      this.known.set(key, token);
      const core = key.split(" ").map(escapeRe).join("\\s+");
      entries.push({ text: key, wholeWord, pattern: core });
    }
    entries.sort((a, b) => b.text.length - a.text.length);

    const boundary = (e: Entry) =>
      e.wholeWord ? `(?<![${WORD_CHAR}])(?:${e.pattern})(?![${WORD_CHAR}])` : `(?:${e.pattern})`;

    const w = WORD_CHAR;
    const notDigitBefore = String.raw`(?<!\d)(?<!\d[.,])`;
    const notDigitAfter = String.raw`(?!\d)(?![.,]\d)`;
    const refWords = config.refKeywords.map(escapeRe).join("|");
    const ref =
      String.raw`(?<=(?:(?<![${w}])(?:${refWords})\.?[ \t]*(?:(?:no|nr|num|number)\b\.?[ \t]*)?[:#№-]?[ \t]*|#[ \t]?))` +
      String.raw`(?=[a-z0-9/_-]*\d)[a-z0-9][a-z0-9/_-]*(?![.,]\d)`;

    // Order matters: at the same position the first matching pattern wins.
    const patterns: { kind: TokenKind | "KNOWN"; source: string }[] = [
      { kind: "EMAIL", source: config.patterns.email },
      ...(entries.length > 0 ? [{ kind: "KNOWN" as const, source: entries.map(boundary).join("|") }] : []),
      { kind: "CARD", source: config.patterns.card },
      { kind: "IBAN", source: config.patterns.ibanCompact },
      { kind: "IBAN", source: config.patterns.ibanSpaced },
      { kind: "PHONE", source: config.patterns.phone },
      { kind: "REF", source: ref },
      { kind: "ID", source: `${notDigitBefore}\\d{${config.personalCodeDigits}}${notDigitAfter}` },
      { kind: "ACCOUNT", source: `${notDigitBefore}\\d{${config.minAccountDigits},}${notDigitAfter}` },
    ];
    this.groupKinds = patterns.map((p) => p.kind);
    this.regex = new RegExp(patterns.map((p) => `(${p.source})`).join("|"), "giu");
  }

  /** Replaces every identifier in free text; the words around it are kept. */
  maskText(text: string): string {
    if (!this.regex) throw new Error("prepare() must be called before maskText()");
    if (isEmpty(text)) return text;
    const n = this.groupKinds.length;
    return text.replace(this.regex, (...args: unknown[]) => {
      const m = args[0] as string;
      const idx = (args.slice(1, 1 + n) as (string | undefined)[]).findIndex((g) => g !== undefined);
      const kind = this.groupKinds[idx];
      switch (kind) {
        case "KNOWN":
          return this.known.get(normName(m)) ?? this.known.get(compact(m)) ?? m;
        case "EMAIL":
          return this.token("EMAIL", m, m.toLowerCase());
        case "CARD":
          return this.token("CARD", m, digitsOnly(m));
        case "IBAN":
          return this.token("IBAN", m, compact(m));
        case "PHONE":
          // Local formats start like dates or amounts sometimes: "02.08.2026", "80 000 000".
          if (!m.startsWith("+") && (ISO_DATE.test(m) || DOTTED_DATE.test(m) || GROUPED_AMOUNT.test(m))) return m;
          return this.token("PHONE", m, digitsOnly(m));
        case "REF":
          // A date after "Invoice" is a date, not a reference number.
          return ISO_DATE.test(m) || DOTTED_DATE.test(m) ? m : this.token("REF", m, m.toLowerCase());
        case "ID":
          return this.token("ID", m, m);
        default:
          return COMPACT_DATE.test(m) ? m : this.token("ACCOUNT", m, m);
      }
    });
  }

  maskName(name: string): string {
    if (isEmpty(name)) return name;
    return this.known.get(normName(name)) ?? this.registerName(name) ?? name;
  }

  maskIban(iban: string | null): string | null {
    if (iban === null || isEmpty(iban)) return null;
    return this.known.get(compact(iban)) ?? this.registerIban(iban);
  }

  /** counterpartyKey is an IBAN, a lower-case name, or "(unknown, row N)". */
  maskKey(key: string): string {
    if (UNKNOWN_KEY.test(key)) return key;
    return this.known.get(compact(key)) ?? this.known.get(normName(key)) ?? this.maskText(key);
  }
}

// ---------- public API ----------

/**
 * Replaces every identifier (names, IBANs, account numbers, ATM IDs, emails, phones,
 * personal codes, card numbers, reference numbers) with a token. The same value always
 * gets the same token. Amounts, dates, currencies, countries, directions, payment types,
 * statuses, row numbers, flag ids/severities and the words of payment_desc are kept.
 */
export function maskCase(
  transactions: Transaction[],
  summary: Summary,
  flags: Flag[],
): { masked: MaskedCase; tokenMap: TokenMap } {
  const m = new Masker();

  // Register all column values first, in row order, so token numbers are stable.
  const rows = [...transactions, ...summary.excluded];
  for (const t of rows) {
    m.registerName(t.counterpartyName);
    m.registerIban(t.counterpartyIban);
  }
  for (const cp of summary.counterparties) m.registerName(cp.name);
  m.prepare();

  const maskTx = (t: Transaction): MaskedTransaction => ({
    ...t,
    counterpartyName: m.maskName(t.counterpartyName),
    counterpartyIban: m.maskIban(t.counterpartyIban),
    paymentDesc: m.maskText(t.paymentDesc),
  });

  const maskFlag = (f: Flag): Flag => ({
    ...f,
    reason: m.maskText(f.reason),
    counterpartyKey: f.counterpartyKey === null ? null : m.maskKey(f.counterpartyKey),
    ...(f.keywords ? { keywords: f.keywords.map((k) => m.maskText(k)) } : {}),
  });

  const masked: MaskedCase = {
    transactions: transactions.map(maskTx),
    summary: {
      ...summary,
      counterparties: summary.counterparties.map((cp) => ({
        ...cp,
        key: m.maskKey(cp.key),
        name: m.maskName(cp.name),
        flags: cp.flags.map(maskFlag),
      })),
      excluded: summary.excluded.map(maskTx),
      accountFlags: summary.accountFlags.map(maskFlag),
    },
    flags: flags.map(maskFlag),
  };

  return { masked, tokenMap: m.tokenMap };
}

const TOKEN_RE = new RegExp(`(?<![${WORD_CHAR}])(?:${TOKEN_KINDS.join("|")})_\\d+(?![${WORD_CHAR}])`, "gu");

/**
 * Puts the original values back. A word of a name that was masked on its own
 * ("Loan return to Jonas") comes back as the full name, since it shares the token.
 */
export function unmask(text: string, tokenMap: TokenMap): string {
  return text.replace(TOKEN_RE, (token) => tokenMap[token] ?? token);
}

type Needle = { value: string; kind: string; test: (haystack: string, stripped: string) => boolean };

const STRIPPED_KINDS = new Set<string>(["IBAN", "ACCOUNT", "CARD", "PHONE", "ID"]);

function buildNeedles(tokenMap: TokenMap, config: MaskConfig): Needle[] {
  const needles: Needle[] = [];
  const seen = new Set<string>();
  const add = (value: string, wholeWord: boolean, kind: string) => {
    const key = `${wholeWord ? "w" : "s"}|${value.toLowerCase()}`;
    if (value.trim() === "" || seen.has(key)) return;
    seen.add(key);
    if (wholeWord) {
      const re = wholeWordRe(value);
      needles.push({ value, kind, test: (h) => re.test(h) });
      return;
    }
    const lower = value.toLowerCase();
    const strippedNeedle = STRIPPED_KINDS.has(kind) ? compact(value) : "";
    needles.push({
      value,
      kind,
      test: (h, stripped) =>
        h.toLowerCase().includes(lower) || (strippedNeedle.length >= 6 && stripped.includes(strippedNeedle)),
    });
  };

  for (const [token, original] of Object.entries(tokenMap)) {
    const kind = token.slice(0, token.lastIndexOf("_"));
    const value = original.trim();
    // Reference numbers are short and common; match them as whole words only.
    add(value, value.length < config.minSubstringLength || kind === "REF", kind);
    if (kind === "PERSON") for (const part of personParts(value, config)) add(part, true, kind);
    if (kind === "COMPANY") {
      const core = companyCore(value, config);
      if (core !== "") add(core, core.length < config.minSubstringLength, kind);
      for (const word of companyWords(core, config)) add(word, true, kind);
    }
  }
  return needles;
}

function collectStrings(payload: unknown, out: string[], seen: WeakSet<object>): void {
  if (typeof payload === "string") {
    out.push(payload);
  } else if (Array.isArray(payload)) {
    if (seen.has(payload)) return;
    seen.add(payload);
    for (const item of payload) collectStrings(item, out, seen);
  } else if (payload !== null && typeof payload === "object" && !(payload instanceof Date)) {
    if (seen.has(payload)) return;
    seen.add(payload);
    for (const [k, v] of Object.entries(payload)) {
      out.push(k);
      collectStrings(v, out, seen);
    }
  }
}

function scanLeaks(payload: unknown, tokenMap: TokenMap): Needle[] {
  const needles = buildNeedles(tokenMap, maskConfig);
  const strings: string[] = [];
  collectStrings(payload, strings, new WeakSet());
  const leaks = new Set<Needle>();
  for (const s of strings) {
    const stripped = compact(s);
    for (const n of needles) if (!leaks.has(n) && n.test(s, stripped)) leaks.add(n);
  }
  return [...leaks];
}

/**
 * Returns the original values (and single words of person names) that still appear
 * anywhere in the payload: all strings and keys, deep, case-insensitive. Values of 3
 * characters or fewer, reference numbers and single name words match whole words only.
 * An empty list means the payload is clean. Run this last, before anything is sent.
 */
export function findLeaks(payload: unknown, tokenMap: TokenMap): string[] {
  return scanLeaks(payload, tokenMap).map((n) => n.value);
}

/**
 * Like findLeaks, but returns only the token types of the leaked values (e.g. ["PERSON", "IBAN"]),
 * so a leak can be reported without handling the raw values.
 */
export function findLeakTypes(payload: unknown, tokenMap: TokenMap): TokenKind[] {
  const kinds = new Set(scanLeaks(payload, tokenMap).map((n) => n.kind));
  return TOKEN_KINDS.filter((k) => kinds.has(k));
}
