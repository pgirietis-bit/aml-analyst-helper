import { isCurrencyCode } from "./currency-codes";
import { counterpartyKey, isUnknownCounterparty } from "./flags";
import { flagsConfig } from "./flags-config";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES } from "./mask-allowlist";
import { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } from "./mask-allowlist-lt";
import { maskConfig, WORD_CHAR, type MaskConfig } from "./mask-config";
import type {
  CurrencyTotals,
  Direction,
  Flag,
  FlagId,
  PaymentStatus,
  Severity,
  Summary,
  Transaction,
} from "./types";

// Browser-only, pure functions. Nothing here sends, stores or logs data.
// The token map (token -> real value) must stay in browser memory: never send or persist it.

export const TOKEN_KINDS = [
  "PERSON", "COMPANY", "PARTY", "IBAN", "ACCOUNT", "ATM", "EMAIL", "PHONE", "ID", "CARD", "REF",
] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/** Replaces every description word that is not allowed (see maskText). */
export const REDACTED = "[REDACTED]";

/** token (e.g. "PERSON_1") -> first-seen original value. */
export type TokenMap = Record<string, string>;

// The masked types list every field explicitly: maskCase builds them field by field,
// so a field added to Transaction or Summary later is not sent unless it is added here.

export type MaskedTransaction = {
  rowNumber: number;
  date: Date;
  direction: Direction;
  amount: number;
  currency: string;
  counterpartyName: string;
  counterpartyIban: string | null;
  counterpartyCountry: string;
  paymentType: string;
  paymentDesc: string;
  paymentStatus: PaymentStatus;
  isAtm: boolean;
};

export type MaskedFlag = {
  id: FlagId;
  severity: Severity;
  reason: string;
  rowNumbers: number[];
  counterpartyKey: string | null;
  keywords?: string[];
};

export type MaskedCounterparty = {
  key: string;
  name: string;
  country: string;
  paymentTypes: string[];
  inCount: number;
  inTotals: CurrencyTotals;
  outCount: number;
  outTotals: CurrencyTotals;
  firstDate: Date | null;
  lastDate: Date | null;
  flags: MaskedFlag[];
};

export type MaskedSummary = {
  counterparties: MaskedCounterparty[];
  totals: { inCount: number; inTotals: CurrencyTotals; outCount: number; outTotals: CurrencyTotals };
  excluded: MaskedTransaction[];
  accountFlags: MaskedFlag[];
};

export type MaskedCase = {
  transactions: MaskedTransaction[];
  summary: MaskedSummary;
  flags: MaskedFlag[];
};

// ---------- text normalisation ----------

/** Soft hyphen, zero-width and direction marks: invisible, but they split words. */
const INVISIBLE = /[­​-‏‪-‮⁠-⁤﻿]/g;
const SPECIAL_LETTERS: Record<string, string> = { ł: "l", ø: "o", đ: "d", ß: "ss", æ: "ae", œ: "oe", ı: "i", þ: "th" };

/** Full-width and compatibility characters folded (NFKC), invisible characters removed. */
const cleanText = (s: string) => s.normalize("NFKC").replace(INVISIBLE, "");

/** Printable ASCII only: nothing to normalise. */
const PLAIN_ASCII = /^[\x20-\x7e]*$/;

/** Lower case without diacritics: "Šarūnas" -> "sarunas". */
function fold(s: string): string {
  if (PLAIN_ASCII.test(s)) return s.toLowerCase();
  return cleanText(s)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[łøđßæœıþ]/g, (c) => SPECIAL_LETTERS[c]);
}

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
/** Folded words of a text: "Žaneta  Šimkutė-Ona" -> ["zaneta", "simkute", "ona"]. */
const foldWords = (s: string) => fold(s).match(WORD_RE) ?? [];
/** Key for a name: its folded words joined by single spaces. */
const foldKey = (s: string) => foldWords(s).join(" ");
/** Key for an identifier: folded letters and digits only. */
const compactAll = (s: string) => fold(s).replace(/[^\p{L}\p{N}]/gu, "");
const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** An empty cell: nothing to mask. */
const isEmpty = (s: string) => {
  const t = s.trim();
  return t === "" || t === "-";
};

/** "jan" -> "[Jj][Aa][Nn]", for case-insensitive parts of the case-sensitive detector regex. */
const anyCase = (w: string) => [...w].map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join("");

// ---------- allow-list ----------

let allowedCache: Set<string> | null = null;

/** Folded allow-list: English + Lithuanian lists, AML keywords, reference keywords, company forms, country names. */
function allowedWords(config: MaskConfig = maskConfig): Set<string> {
  if (allowedCache) return allowedCache;
  const set = new Set<string>();
  const add = (s: string, minLength = 1) => {
    for (const w of foldWords(s)) if (w.length >= minLength) set.add(w);
  };
  for (const w of [...ALLOWLIST_EN, ...ALLOWLIST_LT]) add(w);
  for (const w of flagsConfig.keywords) add(w);
  for (const w of config.refKeywords) add(w);
  // Company forms are not identifying ("UAB", "Ltd"); single letters from "s.r.o." are left out.
  for (const w of [...config.companyForms, ...config.companyFormsCaseSensitive]) add(w, 2);
  for (const w of Object.values(flagsConfig.countryNames)) add(w);
  // Config words (e.g. country names) can also be names: names always win.
  for (const w of NAME_WORDS) set.delete(w);
  allowedCache = set;
  return set;
}

/** Folded name words from all exclusion lists. */
const NAME_WORDS = new Set([...EXCLUDED_AS_NAMES, ...EXCLUDED_AS_NAMES_LT].flatMap(foldWords));

/**
 * True when a folded word is allowed, also as a plural of an allowed word ("vitamins", "boxes",
 * "supplies"). The plural rule never allows a name: "james" is not allowed although "jam" is.
 */
function isAllowed(w: string): boolean {
  const set = allowedWords();
  if (set.has(w)) return true;
  if (NAME_WORDS.has(w)) return false;
  if (w.length > 3 && w.endsWith("ies") && set.has(`${w.slice(0, -3)}y`)) return true;
  if (w.length > 3 && w.endsWith("es") && set.has(w.slice(0, -2))) return true;
  return w.length > 2 && w.endsWith("s") && set.has(w.slice(0, -1));
}

/** Whether a single description word would be kept by the allow-list (case and diacritics ignored). */
export function isAllowedWord(word: string): boolean {
  const w = foldWords(word);
  return w.length === 1 && isAllowed(w[0]);
}

const AML_KEYWORDS = new Set(flagsConfig.keywords.flatMap(foldWords));
const AML_KEYWORD_PHRASES = new Set(flagsConfig.keywords.map((k) => k.toLowerCase()));

/** A single word that is allowed on its own identifies nobody, so it is not masked as part of a name. */
const isIdentifyingWord = (w: string) => !isAllowed(w) && !AML_KEYWORDS.has(w);

// ---------- name classification ----------

const IBAN_SHAPE = /^[a-z]{2}\d{2}[a-z0-9]{10,30}$/i;
const ATM_NAME = /^ATM\s?\d+$/i;
const nameWordRe = /^\p{Lu}\p{L}*(?:['’-]\p{L}+)*$/u;
const initialRe = /^\p{Lu}\.?$/u;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

/** Capitalised letter-only words of a company's core name that are long enough to get the token on their own. */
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

/** Capitalised words of a PERSON name (and hyphen / apostrophe pieces) that get the name's token on their own. */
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

/** Text pieces that are a known name, matched on folded words (not as one regex). */
type NameNode = { next: Map<string, NameNode>; token?: string; full?: boolean };

// ---------- masker ----------

class Masker {
  private counters = new Map<TokenKind, number>();
  private byKey = new Map<string, string>();
  readonly tokenMap: TokenMap = {};
  /** foldKey(full name) -> token. */
  private nameKeys = new Map<string, string>();
  /** compactAll(IBAN / account / ATM ID, or its digits) -> token. */
  private ids = new Map<string, string>();
  /** Word trie of known names, name parts and company cores. */
  private names: NameNode = { next: new Map() };
  private textCache = new Map<string, string>();
  private detect: RegExp;
  private unitRe: RegExp;
  private refKeywords: Set<string>;

  constructor(private config: MaskConfig = maskConfig) {
    const p = config.patterns;
    // Order matters: at the same position the first pattern wins.
    // Token-shaped text already in the input ("PERSON_1", "ID_39001010001") is not one of our
    // tokens: it is redacted, so the leak check never has to trust anything token-shaped.
    const fakeToken = `(?<![\\p{L}\\p{N}_])(?:${[...TOKEN_KINDS, "ID"].map(anyCase).join("|")})_\\d+(?![\\p{L}\\p{N}_])`;
    this.detect = new RegExp(
      [
        `(?<fake>${fakeToken})`,
        `(?<email>${p.email})`,
        `(?<date>${p.date})`,
        `(?<iban>${p.iban})`,
        `(?<card>${p.card})`,
        `(?<amount>${p.amount})`,
        `(?<phone>${p.phone})`,
        `(?<digits>${p.digitRun})`,
      ].join("|"),
      "gu",
    );
    this.unitRe = new RegExp(config.unitPattern, "iu");
    this.refKeywords = new Set(config.refKeywords.flatMap(foldWords));
  }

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

  /** Adds a word sequence to the name trie. A full name wins over a part of another name. */
  private addName(words: string[], token: string, full: boolean): void {
    if (words.length === 0) return;
    if (!full && words.length === 1 && !isIdentifyingWord(words[0])) return;
    let node = this.names;
    for (const w of words) {
      let next = node.next.get(w);
      if (!next) {
        next = { next: new Map() };
        node.next.set(w, next);
      }
      node = next;
    }
    if (node.token === undefined || (full && !node.full)) {
      node.token = token;
      node.full = full;
    }
  }

  /** Registers a counterparty name; returns its token, or null for an empty name. */
  registerName(name: string): string | null {
    if (isEmpty(name)) return null;
    const key = foldKey(name);
    if (key === "") return null;
    const existing = this.nameKeys.get(key);
    if (existing) return existing;
    // Without a name, the summary uses the IBAN as the counterparty name: keep its IBAN token.
    const asId = this.ids.get(compactAll(name));
    if (asId) return asId;

    const { config } = this;
    const kind = classifyName(name, config);
    const token = this.token(kind, name, key);
    this.nameKeys.set(key, token);
    this.addName(key.split(" "), token, true);

    if (kind === "ATM") {
      // "ATM3703838" may be written "ATM 3703838" or just "3703838" in a description.
      const digits = digitsOnly(name);
      this.ids.set(compactAll(name), token);
      this.ids.set(digits, token);
      this.addName(["atm", digits], token, true);
    } else if (kind === "PERSON") {
      for (const part of personParts(name, config)) this.addName(foldWords(part), token, false);
    } else if (kind === "COMPANY") {
      const core = companyCore(name, config);
      this.addName(foldWords(core), token, false);
      for (const w of companyWords(core, config)) this.addName(foldWords(w), token, false);
    }
    return token;
  }

  /** Registers an IBAN or account number; returns its token, or null when there is none. */
  registerIban(value: string | null): string | null {
    if (value === null || isEmpty(value)) return null;
    const key = compactAll(value);
    if (key === "") return null;
    const existing = this.ids.get(key);
    if (existing) return existing;
    const token = this.token(IBAN_SHAPE.test(key) ? "IBAN" : "ACCOUNT", value, key);
    this.ids.set(key, token);
    return token;
  }

  /**
   * Masks free text (fail closed). Emails, IBANs, card and phone numbers become typed tokens;
   * dates and amounts are kept. The rest is split into words, and each word is kept only if it
   * is a known name (-> its token), a short number, a product unit, or an allowed word.
   * Every other word becomes [REDACTED]. Punctuation is kept.
   */
  maskText(text: string): string {
    if (isEmpty(text)) return text;
    const cached = this.textCache.get(text);
    if (cached !== undefined) return cached;

    const clean = cleanText(text);
    const state = { refWindow: 0 };
    let out = "";
    let last = 0;
    for (const m of clean.matchAll(this.detect)) {
      out += this.maskWords(clean.slice(last, m.index), state);
      out += this.maskDetected(m, state);
      last = m.index! + m[0].length;
    }
    out += this.maskWords(clean.slice(last), state);
    this.textCache.set(text, out);
    return out;
  }

  private maskDetected(m: RegExpMatchArray, state: { refWindow: number }): string {
    const g = m.groups!;
    const s = m[0];
    if (g.fake !== undefined) return REDACTED;
    if (g.email !== undefined) return this.token("EMAIL", s, fold(s));
    if (g.date !== undefined || g.amount !== undefined) return s;
    const known = this.ids.get(compactAll(s)) ?? this.ids.get(digitsOnly(s));
    if (known) return known;
    if (g.iban !== undefined) return this.token("IBAN", s, compactAll(s));
    if (g.card !== undefined) return this.token("CARD", s, digitsOnly(s));
    if (g.phone !== undefined) return this.token("PHONE", s, digitsOnly(s));
    // Other digit groups (split by any separator) count as one number: long ones identify
    // something, short ones are handled word by word.
    return digitsOnly(s).length >= this.config.minRedactedDigitRun ? REDACTED : this.maskWords(s, state);
  }

  private maskWords(segment: string, state: { refWindow: number }): string {
    if (segment === "") return "";
    const spans = [...segment.matchAll(WORD_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
    const folded = spans.map((s) => fold(segment.slice(s.start, s.end)));
    let out = "";
    let pos = 0;
    let i = 0;
    while (i < spans.length) {
      // Longest known name starting at this word.
      let node = this.names.next.get(folded[i]);
      let j = i;
      let hitEnd = -1;
      let hitToken = "";
      while (node) {
        if (node.token) {
          hitEnd = j;
          hitToken = node.token;
        }
        j++;
        node = j < spans.length ? node.next.get(folded[j]) : undefined;
      }
      if (hitEnd >= 0) {
        out += segment.slice(pos, spans[i].start) + hitToken;
        pos = spans[hitEnd].end;
        i = hitEnd + 1;
        continue;
      }
      const word = segment.slice(spans[i].start, spans[i].end);
      out += segment.slice(pos, spans[i].start) + this.maskWord(word, folded[i], state);
      pos = spans[i].end;
      i++;
    }
    return out + segment.slice(pos);
  }

  private maskWord(word: string, f: string, state: { refWindow: number }): string {
    const afterRefKeyword = state.refWindow > 0;
    if (state.refWindow > 0) state.refWindow--;

    const known = this.ids.get(f);
    if (known) return known;
    if (/^\d+$/.test(f)) {
      if (f.length <= this.config.maxKeptIntegerDigits) return word;
      return afterRefKeyword ? this.token("REF", word, f) : REDACTED;
    }
    if (afterRefKeyword && /\d/.test(f)) return this.token("REF", word, f);
    if (this.unitRe.test(f)) return word;
    if (isAllowed(f)) {
      if (this.refKeywords.has(f)) state.refWindow = this.config.refWindow;
      return word;
    }
    return REDACTED;
  }

  maskName(name: string): string {
    if (isEmpty(name)) return name;
    return this.nameKeys.get(foldKey(name)) ?? this.ids.get(compactAll(name)) ?? this.registerName(name) ?? REDACTED;
  }

  maskIban(iban: string | null): string | null {
    if (iban === null || isEmpty(iban)) return null;
    return this.ids.get(compactAll(iban)) ?? this.registerIban(iban) ?? REDACTED;
  }

  /** counterpartyKey is an IBAN or a lower-case name ("(unknown, row N)" is handled by maskCase). */
  maskKey(key: string): string {
    return this.ids.get(compactAll(key)) ?? this.nameKeys.get(foldKey(key)) ?? REDACTED;
  }
}

// ---------- public API ----------

const COUNTRY = /^[A-Z]{2}$/;
/** Country codes are kept only in their expected shape (or empty when the column is missing). */
const maskCountry = (s: string) => (s === "" || COUNTRY.test(s) ? s : REDACTED);
/** Currencies are kept only when they are a known code (or empty when the column is missing). */
const maskCurrency = (s: string) => (s === "" || isCurrencyCode(s) ? s : REDACTED);
/** Totals per currency; amounts of currencies that are redacted are added up, never dropped. */
function maskTotals(totals: CurrencyTotals): CurrencyTotals {
  const out: CurrencyTotals = {};
  for (const [currency, amount] of Object.entries(totals)) {
    const key = maskCurrency(currency);
    out[key] = (out[key] ?? 0) + amount;
  }
  return out;
}
const copyDate = (d: Date | null) => (d ? new Date(d.getTime()) : null);

/**
 * Masks a case for sending to AI. Columns: names, IBANs, account numbers and ATM IDs become
 * tokens (the same value always gets the same token). Descriptions and payment types keep only
 * allowed words (see Masker.maskText). Amounts, dates, currencies, countries, directions,
 * statuses, row numbers and flag ids / severities / reasons are kept. The result is built
 * field by field, so fields that are not listed here are never included.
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
  // "(unknown, row N)" keys that lib/flags.ts generated for rows without name and IBAN. Only
  // these exact values, and only as a counterparty key or summary name, are kept as they are.
  const generatedKeys = new Set(rows.filter(isUnknownCounterparty).map(counterpartyKey));
  const maskCounterpartyKey = (key: string) => (generatedKeys.has(key) ? key : m.maskKey(key));
  for (const cp of summary.counterparties) if (!generatedKeys.has(cp.key)) m.registerName(cp.name);

  const maskTx = (t: Transaction): MaskedTransaction => ({
    rowNumber: t.rowNumber,
    date: new Date(t.date.getTime()),
    direction: t.direction,
    amount: t.amount,
    currency: maskCurrency(t.currency),
    counterpartyName: m.maskName(t.counterpartyName),
    counterpartyIban: m.maskIban(t.counterpartyIban),
    counterpartyCountry: maskCountry(t.counterpartyCountry),
    paymentType: m.maskText(t.paymentType),
    paymentDesc: m.maskText(t.paymentDesc),
    paymentStatus: t.paymentStatus,
    isAtm: t.isAtm,
  });

  // Flag reasons are written by lib/flags.ts from amounts, row numbers and config words only;
  // keywords are limited to the configured AML keywords.
  const maskFlag = (f: Flag): MaskedFlag => ({
    id: f.id,
    severity: f.severity,
    reason: f.reason,
    rowNumbers: [...f.rowNumbers],
    counterpartyKey: f.counterpartyKey === null ? null : maskCounterpartyKey(f.counterpartyKey),
    ...(f.keywords ? { keywords: f.keywords.filter((k) => AML_KEYWORD_PHRASES.has(k.toLowerCase())) } : {}),
  });

  const masked: MaskedCase = {
    transactions: transactions.map(maskTx),
    summary: {
      counterparties: summary.counterparties.map((cp) => ({
        key: maskCounterpartyKey(cp.key),
        name: generatedKeys.has(cp.key) && cp.name === cp.key ? cp.key : m.maskName(cp.name),
        country: maskCountry(cp.country),
        paymentTypes: cp.paymentTypes.map((p) => m.maskText(p)),
        inCount: cp.inCount,
        inTotals: maskTotals(cp.inTotals),
        outCount: cp.outCount,
        outTotals: maskTotals(cp.outTotals),
        firstDate: copyDate(cp.firstDate),
        lastDate: copyDate(cp.lastDate),
        flags: cp.flags.map(maskFlag),
      })),
      totals: {
        inCount: summary.totals.inCount,
        inTotals: maskTotals(summary.totals.inTotals),
        outCount: summary.totals.outCount,
        outTotals: maskTotals(summary.totals.outTotals),
      },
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
 * [REDACTED] words cannot be restored.
 */
export function unmask(text: string, tokenMap: TokenMap): string {
  return text.replace(TOKEN_RE, (token) => tokenMap[token] ?? token);
}

// ---------- leak check ----------

/** Aho-Corasick matcher: finds all needles in a text in one pass over its characters. */
class MultiMatcher {
  private static readonly K = 0x10000;
  private next = new Map<number, number>();
  private kids: number[][] = [[]];
  private fail: number[] = [0];
  private dict: number[] = [0];
  private outs: (number[] | undefined)[] = [undefined];

  add(pattern: string, id: number): void {
    let s = 0;
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern.charCodeAt(i);
      let t = this.next.get(s * MultiMatcher.K + c);
      if (t === undefined) {
        t = this.fail.length;
        this.next.set(s * MultiMatcher.K + c, t);
        this.kids[s].push(c);
        this.kids.push([]);
        this.fail.push(0);
        this.dict.push(0);
        this.outs.push(undefined);
      }
      s = t;
    }
    (this.outs[s] ??= []).push(id);
  }

  build(): void {
    const queue: number[] = [0];
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q];
      for (const c of this.kids[u]) {
        const v = this.next.get(u * MultiMatcher.K + c)!;
        if (u !== 0) {
          let f = this.fail[u];
          let t = this.next.get(f * MultiMatcher.K + c);
          while (t === undefined && f !== 0) {
            f = this.fail[f];
            t = this.next.get(f * MultiMatcher.K + c);
          }
          this.fail[v] = t ?? 0;
        }
        const f = this.fail[v];
        this.dict[v] = this.outs[f] ? f : this.dict[f];
        queue.push(v);
      }
    }
  }

  search(text: string, found: (id: number, end: number) => void): void {
    let s = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      let t = this.next.get(s * MultiMatcher.K + c);
      while (t === undefined && s !== 0) {
        s = this.fail[s];
        t = this.next.get(s * MultiMatcher.K + c);
      }
      s = t ?? 0;
      for (let o = this.outs[s] ? s : this.dict[s]; o !== 0; o = this.dict[o]) {
        for (const id of this.outs[o]!) found(id, i);
      }
    }
  }
}

/** Words of a folded text separated by single spaces, with a space at both ends for whole-word needles. */
const wordForm = (folded: string) => ` ${(folded.match(WORD_RE) ?? []).join(" ")} `;
/** Folded text with letters and digits only, so "61,234,567" and "61234567" compare equal. */
const compactForm = (folded: string) => folded.replace(/[^\p{L}\p{N}]/gu, "");

/** Characters that may split one number: space, tab, , . - – _ : ; * | / ( ). */
const DIGIT_SEPARATOR = maskConfig.digitSeparator;

const COMPACT_KINDS = new Set<string>(["IBAN", "ACCOUNT", "CARD", "PHONE", "ID", "ATM"]);

/**
 * Row references that lib/flags.ts writes into flag reasons: "row 12", "rows 2, 5", "rows 1, 2 and 4 more".
 * Row numbers have at most 6 digits (input limit), so a longer number is never removed by this.
 */
const ROW_REFERENCE = /\brows? \d{1,6}(?!\d)(?:, \d{1,6}(?!\d))*(?: and \d{1,6} more)?/g;

/** A flag as built by maskCase: only its `reason` gets the row references removed. */
const isFlagLike = (o: object) => "reason" in o && "severity" in o && "rowNumbers" in o;

function collectStrings(payload: unknown, out: string[], seen: WeakSet<object>): void {
  if (typeof payload === "string") {
    out.push(payload);
    return;
  }
  if (payload === null || typeof payload !== "object" || payload instanceof Date) return;
  if (seen.has(payload)) return;
  seen.add(payload);
  if (payload instanceof Map) {
    for (const [k, v] of payload) {
      collectStrings(k, out, seen);
      collectStrings(v, out, seen);
    }
  } else if (Array.isArray(payload) || payload instanceof Set) {
    for (const item of payload) collectStrings(item, out, seen);
  } else {
    const flag = isFlagLike(payload);
    for (const [k, v] of Object.entries(payload)) {
      out.push(k);
      if (flag && k === "reason" && typeof v === "string") out.push(v.replace(ROW_REFERENCE, " "));
      else collectStrings(v, out, seen);
    }
  }
}

/** Token types, plus NUMBER for a long plain number that has no token. */
export type LeakKind = TokenKind | "NUMBER";
const LEAK_KINDS: LeakKind[] = [...TOKEN_KINDS, "NUMBER"];

export type LeakReport = {
  /** Original values found in the payload, one per identifier (also when only a word of it was found). */
  values: string[];
  /** Types of those values, without the values. */
  kinds: LeakKind[];
};

/**
 * Last check before anything is sent: looks for every original value in the token map
 * anywhere in the payload (all strings and object keys, deep). Comparison ignores case,
 * diacritics, full-width and invisible characters. Also checked: words and core names of
 * person and company names (whole words), and IBAN / account / card / phone / ATM values
 * with separators removed. Whole-word only: values shorter than 4 characters, reference
 * numbers and name words. Not checked: purely numeric values under 5 digits, and single
 * name words that are allowed words on their own. The "row N" references that flag reasons
 * contain are ignored.
 *
 * Independently of the token map, any plain number with 8 or more digits (not the integer
 * part of an amount like 12345678.90) is a leak of type NUMBER: for example a personal code.
 */
export function checkLeaks(payload: unknown, tokenMap: TokenMap, config: MaskConfig = maskConfig): LeakReport {
  type Needle = { value: string; kind: TokenKind };
  const needles: Needle[] = [];
  const words = new MultiMatcher();
  const compact = new MultiMatcher();
  const added = new Set<string>();

  /** Adds `text` (a value, or a word or core name of it) as a needle that reports `original`. */
  const add = (text: string, original: string, kind: TokenKind, wholeWord: boolean, part: boolean) => {
    const w = foldWords(text);
    if (w.length === 0) return;
    const joined = w.join("");
    if (/^\d+$/.test(joined) && joined.length < config.minLeakNeedleDigits) return;
    if (part && w.length === 1 && !isIdentifyingWord(w[0])) return;
    const plain = w.join(" ");
    const pattern = wholeWord || plain.length < config.minSubstringLength ? ` ${plain} ` : plain;
    const c = COMPACT_KINDS.has(kind) ? compactForm(fold(text)) : "";
    const key = `${pattern}|${c}`;
    if (added.has(key)) return;
    added.add(key);
    const id = needles.length;
    needles.push({ value: original.trim(), kind });
    words.add(pattern, id);
    if (c.length >= 6 && !(/^\d+$/.test(c) && c.length < config.minLeakNeedleDigits)) compact.add(c, id);
  };

  for (const [token, original] of Object.entries(tokenMap)) {
    const kind = token.slice(0, token.lastIndexOf("_")) as TokenKind;
    add(original, original, kind, kind === "REF", false);
    if (kind === "PERSON") for (const part of personParts(original, config)) add(part, original, kind, true, true);
    if (kind === "COMPANY") {
      const core = companyCore(original, config);
      add(core, original, kind, false, true);
      for (const word of companyWords(core, config)) add(word, original, kind, true, true);
    }
    if (kind === "ATM") add(digitsOnly(original), original, kind, true, true);
  }
  words.build();
  compact.build();

  // Dates and amounts are blanked out first (same patterns as the masker); any other digit run
  // split by separators counts as one number.
  const datesAndAmounts = new RegExp(`${config.patterns.date}|${config.patterns.amount}`, "gu");
  const digitRun = new RegExp(`(?<!\\d)\\d+(?:${DIGIT_SEPARATOR}{1,3}\\d+)*`, "gu");
  const strings: string[] = [];
  collectStrings(payload, strings, new WeakSet());
  const hits = new Set<number>();
  const numbers = new Set<string>();
  // Each distinct string once. Our own tokens are removed first: they identify nobody, and
  // "REF_10000" would otherwise read as the words "ref 10000".
  for (const s of new Set(strings)) {
    // Only tokens this masking run issued are removed; other token-shaped text is checked as is.
    const folded = fold(s.replace(TOKEN_RE, (t) => (tokenMap[t] !== undefined ? " " : t)));
    words.search(wordForm(folded), (id) => hits.add(id));
    compact.search(compactForm(folded), (id) => hits.add(id));
    for (const run of folded.replace(datesAndAmounts, " # ").match(digitRun) ?? []) {
      const digits = digitsOnly(run);
      if (digits.length >= config.minLeakPlainDigits) numbers.add(digits);
    }
  }

  const found = [...hits].sort((a, b) => a - b).map((id) => needles[id]);
  const values = [...new Set(found.map((n) => n.value))];
  // A long number that is also a registered value is reported once, under its token type.
  const known = new Set(values.map(digitsOnly));
  const unknownNumbers = [...numbers].filter((n) => !known.has(n));
  const kinds = new Set<LeakKind>(found.map((n) => n.kind));
  if (unknownNumbers.length > 0) kinds.add("NUMBER");
  return { values: [...values, ...unknownNumbers], kinds: LEAK_KINDS.filter((k) => kinds.has(k)) };
}

/** The original values still present in the payload (see checkLeaks). Empty means clean. */
export function findLeaks(payload: unknown, tokenMap: TokenMap): string[] {
  return checkLeaks(payload, tokenMap).values;
}

/** Only the types of leaked values (see checkLeaks), so a leak can be reported without the values. */
export function findLeakTypes(payload: unknown, tokenMap: TokenMap): LeakKind[] {
  return checkLeaks(payload, tokenMap).kinds;
}
