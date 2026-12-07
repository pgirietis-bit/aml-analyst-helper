// Browser only: importing this module from server code fails the build, so raw data is never
// sent to a server to be masked.
import "client-only";

import { computeInsights, type CaseInsights } from "./case-insights";
import { isCountryCode } from "./country-codes";
import { isCurrencyCode } from "./currency-codes";
import { copyReason, counterpartyKey, isUnknownCounterparty, isValidReason, renderReason } from "./flags";
import { flagsConfig } from "./flags-config";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES } from "./mask-allowlist";
import { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } from "./mask-allowlist-lt";
import { maskConfig, MONTHS, WORD_CHAR, type MaskConfig } from "./mask-config";
import type {
  ClientProfile,
  CurrencyTotals,
  Direction,
  Flag,
  FlagId,
  FlagReason,
  PaymentStatus,
  RiskLevel,
  Severity,
  Summary,
  Transaction,
} from "./types";

// Browser-only, pure functions. Nothing here sends, stores or logs data.
// The token map (token -> real value) must stay in browser memory: never send or persist it.

export const TOKEN_KINDS = [
  "PERSON", "COMPANY", "PARTY", "IBAN", "ACCOUNT", "ATM", "EMAIL", "PHONE", "CARD", "REF",
] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/** Replaces every description word that is not allowed (see maskText). */
export const REDACTED = "[REDACTED]";

/** token (e.g. "PERSON_1") -> first-seen original value. */
/**
 * token -> original value. Lives only in browser memory and must never be serialized or sent.
 * The values are in a private field, so spreading or copying the object gives nothing, and
 * JSON.stringify (directly or nested in another object) throws a fixed message without values.
 */
export class TokenMap {
  readonly #map = new Map<string, string>();

  constructor(entries?: Iterable<readonly [string, string]>) {
    if (entries) for (const [token, original] of entries) this.#map.set(token, original);
  }

  get size(): number {
    return this.#map.size;
  }

  get(token: string): string | undefined {
    return this.#map.get(token);
  }

  has(token: string): boolean {
    return this.#map.has(token);
  }

  set(token: string, original: string): void {
    this.#map.set(token, original);
  }

  entries(): IterableIterator<[string, string]> {
    return this.#map.entries();
  }

  toJSON(): never {
    throw new Error("TokenMap must never be serialized or sent");
  }

  toString(): string {
    return `[TokenMap: ${this.#map.size} entries]`;
  }

  [Symbol.toPrimitive](): string {
    return this.toString();
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toString();
  }
}

// The masked types list every field explicitly: maskCase builds them field by field,
// so a field added to Transaction or Summary later is not sent unless it is added here.

/**
 * A date in the payload: `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` (UTC, as parsed) when the source has a
 * time of day. Never a Date object or a locale format.
 */
export type PayloadDate = string;

export type MaskedTransaction = {
  rowNumber: number;
  date: PayloadDate;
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

/** The reason is sent with its template id and parameters, so the leak check can verify it. */
export type MaskedFlag = FlagReason & {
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
  firstDate: PayloadDate | null;
  lastDate: PayloadDate | null;
  flags: MaskedFlag[];
};

export type MaskedSummary = {
  counterparties: MaskedCounterparty[];
  totals: { inCount: number; inTotals: CurrencyTotals; outCount: number; outTotals: CurrencyTotals };
  excluded: MaskedTransaction[];
  accountFlags: MaskedFlag[];
};

/** The client profile as it is sent: only fixed values, a country code or masked text. */
export type MaskedProfile = {
  riskLevel: RiskLevel | typeof REDACTED;
  /** An ISO 3166-1 alpha-2 code (plus XK), empty, or [REDACTED]. */
  country: string;
  /** Free text, masked like a payment description. */
  businessActivity: string;
};

/**
 * Everything that is sent to AI: the masked profile, summary, flags, transactions and the
 * statistics computed from the masked transactions and flags (lib/case-insights.ts). It is
 * built only by maskCase and only becomes sendable through createSafeToSend (lib/safe-to-send.ts).
 */
export type AiPayload = {
  profile: MaskedProfile;
  summary: MaskedSummary;
  flags: MaskedFlag[];
  transactions: MaskedTransaction[];
  insights: CaseInsights;
};

// ---------- text normalisation ----------

/**
 * Every Unicode format character (Cf: soft hyphen, zero-width, direction marks and isolates, tag
 * characters, ...), every default-ignorable code point (variation selectors, fillers, ...) and the
 * Mongolian vowel separator: invisible, but they would split words ("Sun⁦rise").
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}᠎]/gu;
const SPECIAL_LETTERS: Record<string, string> = { ł: "l", ø: "o", đ: "d", ß: "ss", æ: "ae", œ: "oe", ı: "i", þ: "th" };

/** Invisible characters removed (before and after NFKC), full-width and compatibility characters folded. */
const cleanText = (s: string) => s.replace(INVISIBLE, "").normalize("NFKC").replace(INVISIBLE, "");

/**
 * A name as written, and, when it contains invisible characters, also with each of them read as
 * a space: "Home⁦Garden UAB" -> also "Home Garden UAB".
 */
const nameVariants = (name: string) => {
  const spaced = name.normalize("NFKC").replace(INVISIBLE, " ");
  return spaced === name.normalize("NFKC") ? [name] : [name, spaced];
};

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

const MONTH_INDEX = new Map(MONTHS.map((m) => [m, ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m.slice(0, 3)) + 1]));

/**
 * The day a kept date stands for, or null when it is not a full date (day, month and year):
 * "1990-05-14", "14.05.1990", "14/05/1990", "14 May 1990", "May 14, 1990" are full; "May 1990",
 * "05/1990", "1990-05" and "1990" are not. Numeric dates are day-first.
 */
function parseFullDate(text: string): Date | null {
  const t = text.trim();
  const make = (y: number, m: number, d: number) =>
    m >= 1 && m <= 12 && d >= 1 && d <= 31 ? new Date(Date.UTC(y, m - 1, d)) : null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return make(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (m) return make(+m[3], +m[2], +m[1]);
  const year = /\d{4}/.exec(t);
  const month = (t.toLowerCase().match(/\p{L}+/gu) ?? []).map((w) => MONTH_INDEX.get(w)).find((i) => i !== undefined);
  const day = year ? /(?<!\d)(\d{1,2})(?!\d)/.exec(t.replace(year[0], " ")) : null;
  return year && month && day ? make(+year[0], month, +day[1]) : null;
}

/** What the previous words set up for the next ones. */
type TextState = {
  /** A reference keyword or "#" came right before: the next number is a reference (REF_n). */
  ref: boolean;
  /** Words left in the window after a birth keyword: every number in it is [REDACTED]. */
  birth: number;
};

/** Text pieces that are a known name, matched on folded words (not as one regex). */
type NameNode = { next: Map<string, NameNode>; token?: string; full?: boolean };

const GENERIC_NAME_WORDS = new Set(maskConfig.genericNameWords);

/** True for a counterparty name made only of generic payment terms ("Cash", "ATM withdrawal"). */
const isGenericName = (name: string) => {
  const words = foldWords(name);
  return words.length > 0 && words.every((w) => GENERIC_NAME_WORDS.has(w));
};

// ---------- masker ----------

class Masker {
  private counters = new Map<TokenKind, number>();
  private byKey = new Map<string, string>();
  readonly tokenMap = new TokenMap();
  /** foldKey(full name) -> token. */
  private nameKeys = new Map<string, string>();
  /** compactAll(IBAN / account / ATM ID) -> token. */
  private ids = new Map<string, string>();
  /** Word trie of known names, name parts and company cores. */
  private names: NameNode = { next: new Map() };
  private textCache = new Map<string, string>();
  private detect: RegExp;
  private emailRe: RegExp;
  private unitWordRe: RegExp;
  private unitRe: RegExp;
  private currencyRe: RegExp;
  private refKeywords: Set<string>;
  private birthKeywords: Set<string>;
  /** Full dates before this day are [REDACTED] (likely a date of birth); null when unknown. */
  private oldDateLimit: Date | null = null;

  /** `earliestDate` is the earliest transaction date in the file, for the old-date rule. */
  constructor(private config: MaskConfig = maskConfig, earliestDate: Date | null = null) {
    const p = config.patterns;
    // Token-shaped text already in the input ("PERSON_1", "ID_39001010001") is not one of our
    // tokens: it is redacted, so the leak check never has to trust anything token-shaped. "ID"
    // is no longer a token type but is still caught here, as text from older outputs may use it.
    const fakeToken = `(?<![\\p{L}\\p{N}_])(?:${[...TOKEN_KINDS, "ID"].map(anyCase).join("|")})_\\d+(?![\\p{L}\\p{N}_])`;
    // Order matters: at the same position the first pattern wins.
    this.detect = new RegExp(
      [
        `(?<fake>${fakeToken})`,
        `(?<email>${p.email})`,
        `(?<date>${p.date})`,
        `(?<iban>${p.iban})`,
        `(?<card>${p.card})`,
        `(?<phone>${p.phone})`,
        `(?<number>${p.number})`,
      ].join("|"),
      "gu",
    );
    this.emailRe = new RegExp(p.email, "gu");
    this.unitWordRe = new RegExp(config.unitWordPattern, "iu");
    this.unitRe = new RegExp(config.unitPattern, "iu");
    this.currencyRe = new RegExp(config.currencyPattern, "u");
    this.refKeywords = new Set(config.refKeywords.flatMap(foldWords));
    this.birthKeywords = new Set(config.birthKeywords.flatMap(foldWords));
    if (earliestDate) {
      const limit = new Date(earliestDate.getTime());
      limit.setUTCFullYear(limit.getUTCFullYear() - config.maxDateAgeYears);
      this.oldDateLimit = limit;
    }
  }

  private token(kind: TokenKind, original: string, key: string): string {
    const k = `${kind}|${key}`;
    const existing = this.byKey.get(k);
    if (existing) return existing;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const token = `${kind}_${n}`;
    this.byKey.set(k, token);
    this.tokenMap.set(token, original.trim());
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
    // A name made only of generic payment terms ("Cash", "ATM withdrawal") is masked in the
    // counterparty fields but not searched for in other text, where the same words are evidence.
    // Every other name, even one made of ordinary words ("Sunday Gold"), is masked everywhere.
    const generic = isGenericName(name);
    const classified = classifyName(name, config);
    const kind = generic && classified === "PERSON" ? "PARTY" : classified;
    const token = this.token(kind, name, key);
    this.nameKeys.set(key, token);
    if (generic) return token;

    if (kind === "ATM") {
      // Whole values only: "ATM3703838" (or "ATM 3703838"), never the bare digits ("Order 12 pcs").
      this.addName(key.split(" "), token, true);
      this.ids.set(compactAll(name), token);
      return token;
    }
    // An invisible character inside the name may join two words ("Home⁦Garden") or be part of
    // one ("Sun⁦rise"): the name is registered both ways, so either spelling is masked.
    for (const variant of nameVariants(name)) {
      this.addName(foldWords(variant), token, true);
      if (kind === "PERSON") {
        for (const part of personParts(variant, config)) this.addName(foldWords(part), token, false);
      } else if (kind === "COMPANY") {
        const core = companyCore(variant, config);
        this.addName(foldWords(core), token, false);
        for (const w of companyWords(core, config)) this.addName(foldWords(w), token, false);
      }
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
   * Masks free text (fail closed).
   * 1. Known names (and their words / company cores) become their token, wherever they appear.
   * 2. Emails, IBANs, card and phone numbers become typed tokens; strict dates are kept.
   * 3. Every other number (digit groups joined across anything that is not a letter or digit) is
   *    kept only with at most `maxKeptDigits` digits, else [REDACTED]. A number after a reference
   *    keyword or "#" is REF_n; a number after a birth keyword is [REDACTED].
   * 4. Remaining words are kept only if they are allowed words; everything else is [REDACTED].
   */
  maskText(text: string): string {
    if (isEmpty(text)) return text;
    const cached = this.textCache.get(text);
    if (cached !== undefined) return cached;

    const clean = cleanText(text);
    const state: TextState = { ref: false, birth: 0 };
    let out = "";
    let last = 0;
    for (const hit of this.findNames(clean)) {
      out += this.maskRest(clean.slice(last, hit.start), state);
      out += hit.token;
      this.nextWord(state);
      last = hit.end;
    }
    out += this.maskRest(clean.slice(last), state);
    this.textCache.set(text, out);
    return out;
  }

  /** Known names in the text: the longest match at each word, left to right. */
  private findNames(text: string): { start: number; end: number; token: string }[] {
    // Words inside an email address are left to the email detector, so the address becomes one
    // EMAIL token instead of being split by a name in it ("ona.k@example.org").
    const emails = [...text.matchAll(this.emailRe)].map((m) => [m.index!, m.index! + m[0].length]);
    const inEmail = (i: number) => emails.some(([a, b]) => i >= a && i < b);
    const spans = [...text.matchAll(WORD_RE)]
      .map((m) => ({ start: m.index!, end: m.index! + m[0].length }))
      .filter((s) => !inEmail(s.start));
    const folded = spans.map((s) => fold(text.slice(s.start, s.end)));
    const hits: { start: number; end: number; token: string }[] = [];
    let i = 0;
    while (i < spans.length) {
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
        hits.push({ start: spans[i].start, end: spans[hitEnd].end, token: hitToken });
        i = hitEnd + 1;
      } else i++;
    }
    return hits;
  }

  /** A word (or number, date, name) was processed: the reference and birth windows move on. */
  private nextWord(state: TextState): void {
    state.ref = false;
    if (state.birth > 0) state.birth--;
  }

  /** Masks text that contains no known names (see maskText). */
  private maskRest(segment: string, state: TextState): string {
    if (segment === "") return "";
    let out = "";
    let last = 0;
    for (const m of segment.matchAll(this.detect)) {
      const before = segment.slice(last, m.index);
      out += this.maskWords(before, state);
      if (/#\s*$/.test(before)) state.ref = true;
      const end = m.index! + m[0].length;
      out += this.maskDetected(m, state, segment.slice(Math.max(0, m.index! - 12), m.index), segment.slice(end, end + 12));
      last = end;
    }
    return out + this.maskWords(segment.slice(last), state);
  }

  /** True for a full date long before the transactions in the file (likely a date of birth). */
  private isOldDate(date: string): boolean {
    const day = parseFullDate(date);
    return day !== null && this.oldDateLimit !== null && day < this.oldDateLimit;
  }

  /** At most `maxKeptDigits` digits, and any letters only as a unit or "x" ("250mg", "x100"). */
  private isKeptNumber(s: string): boolean {
    if (digitsOnly(s).length > this.config.maxKeptDigits) return false;
    return (s.match(WORD_RE) ?? []).every((w) => /^\d+$/.test(w) || this.unitWordRe.test(fold(w)));
  }

  /** A currency code or symbol right before or after the number ("500 EUR", "€500"). */
  private nextToCurrency(before: string, after: string): boolean {
    const prev = /(\S+)\s?$/.exec(before)?.[1] ?? "";
    const next = /^\s?(\S+)/.exec(after)?.[1] ?? "";
    const strip = (s: string) => s.replace(/^[^\p{L}€$£]+|[^\p{L}€$£]+$/gu, "");
    return this.currencyRe.test(strip(prev)) || this.currencyRe.test(strip(next)) || /[€$£]$/.test(before);
  }

  /** A unit word right after the number ("2 pcs"). */
  private followedByUnit(after: string): boolean {
    const next = /^\s?(\p{L}+)/u.exec(after)?.[1] ?? "";
    return next !== "" && this.unitRe.test(next);
  }

  private maskDetected(m: RegExpMatchArray, state: TextState, before: string, after: string): string {
    const g = m.groups!;
    const s = m[0];
    const afterRefKeyword = state.ref;
    const inBirthWindow = state.birth > 0;
    this.nextWord(state);
    if (g.fake !== undefined) return REDACTED;
    if (g.email !== undefined) return this.token("EMAIL", s, fold(s));
    const known = this.ids.get(compactAll(s)) ?? this.ids.get(digitsOnly(s));
    if (known) return known;
    if (g.iban !== undefined) return this.token("IBAN", s, compactAll(s));
    if (g.card !== undefined) return this.token("CARD", s, digitsOnly(s));
    if (inBirthWindow) return REDACTED;
    // A standalone strict date is a date, also after a reference keyword ("Order 03/2026"): dates
    // are not identifiers, so they never become REF values (or leak-check needles). It does not end
    // the keyword window, so a number right after it is still the reference ("Invoice 2026-03 0042").
    if (g.date !== undefined) {
      if (afterRefKeyword) state.ref = true;
      return this.isOldDate(s) ? REDACTED : s;
    }
    if (afterRefKeyword) {
      // Not a reference: a short amount next to a currency ("Invoice 500 EUR"), or a short
      // quantity with a unit ("Order 2 pcs").
      const short = g.number !== undefined && this.isKeptNumber(s);
      if (short && (this.nextToCurrency(before, after) || this.followedByUnit(after))) return s;
      return this.token("REF", s, digitsOnly(s) || fold(s));
    }
    if (g.phone !== undefined) return this.token("PHONE", s, digitsOnly(s));
    return this.isKeptNumber(s) ? s : REDACTED;
  }

  private maskWords(segment: string, state: TextState): string {
    if (segment === "") return "";
    let out = "";
    let pos = 0;
    for (const m of segment.matchAll(WORD_RE)) {
      const sep = segment.slice(pos, m.index);
      if (sep.includes("#")) state.ref = true;
      out += sep + this.maskWord(m[0], fold(m[0]), state);
      pos = m.index! + m[0].length;
    }
    return out + segment.slice(pos);
  }

  private maskWord(word: string, f: string, state: TextState): string {
    this.nextWord(state);
    const known = this.ids.get(f);
    if (known) return known;
    if (this.birthKeywords.has(f)) {
      state.birth = this.config.birthWindowWords;
      return isAllowed(f) ? word : REDACTED;
    }
    if (this.unitRe.test(f)) return word;
    if (isAllowed(f)) {
      if (this.refKeywords.has(f)) state.ref = true;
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

/** Country codes are kept only when they are an ISO 3166 code (or empty when unknown). */
const maskCountry = (s: string) => (s === "" || isCountryCode(s) ? s : REDACTED);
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

/**
 * A date as written in the payload: `YYYY-MM-DDTHH:mm` (UTC), or `YYYY-MM-DD` when the time is
 * 00:00 (the source has no time). Seconds are dropped. An invalid date throws, so masking fails closed.
 */
export function toPayloadDate(d: Date): PayloadDate {
  const [day, time] = d.toISOString().slice(0, 16).split("T");
  return time === "00:00" ? day : `${day}T${time}`;
}
const payloadDateOrNull = (d: Date | null) => (d ? toPayloadDate(d) : null);

const RISK_LEVELS: ReadonlySet<string> = new Set(["", "low", "medium", "high"]);
const EMPTY_PROFILE: ClientProfile = { businessActivity: "", riskLevel: "", country: "" };

/**
 * Each payload maskCase returns, with the token map of the same run. Module-private: the map never
 * leaves this file, and a payload that maskCase did not create (hand-built, copied, cloned) is not here.
 */
const issuedPayloads = new WeakMap<object, TokenMap>();

/**
 * Runs the leak check on a payload that maskCase created, with the token map of that same run.
 * Returns null for any other object: such a payload has no map to check it against, so it must
 * never be sent. Used by createSafeToSend only.
 */
export function checkIssuedPayload(payload: AiPayload): LeakReport | null {
  const tokenMap = issuedPayloads.get(payload);
  return tokenMap === undefined ? null : checkLeaks(payload, tokenMap);
}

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
  profile: ClientProfile = EMPTY_PROFILE,
): { masked: AiPayload; tokenMap: TokenMap } {
  const rows = [...transactions, ...summary.excluded];
  const earliest = rows.reduce<Date | null>((min, t) => (min === null || t.date < min ? t.date : min), null);
  const m = new Masker(maskConfig, earliest);

  // Register all column values first, in row order, so token numbers are stable.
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
    date: toPayloadDate(t.date),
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

  // Flag reasons are rendered by lib/flags.ts from a template and validated parameters only; the
  // leak check renders them again and compares. Keywords are limited to the configured AML keywords.
  const maskFlag = (f: Flag): MaskedFlag => ({
    id: f.id,
    severity: f.severity,
    ...copyReason(f),
    reason: f.reason,
    rowNumbers: [...f.rowNumbers],
    counterpartyKey: f.counterpartyKey === null ? null : maskCounterpartyKey(f.counterpartyKey),
    ...(f.keywords ? { keywords: f.keywords.filter((k) => AML_KEYWORD_PHRASES.has(k.toLowerCase())) } : {}),
  });

  const payload: Omit<AiPayload, "insights"> = {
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
        firstDate: payloadDateOrNull(cp.firstDate),
        lastDate: payloadDateOrNull(cp.lastDate),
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
    // Last, so the profile's tokens are numbered after those of the rows. The country is trimmed and
    // upper-cased (a typed "lt" is "LT"); anything else than a code is [REDACTED].
    profile: {
      riskLevel: RISK_LEVELS.has(profile.riskLevel) ? profile.riskLevel : REDACTED,
      country: maskCountry(profile.country.trim().toUpperCase()),
      businessActivity: m.maskText(profile.businessActivity),
    },
  };
  // From the masked rows and flags only, and before the payload is issued, so the leak check covers it.
  const masked: AiPayload = { ...payload, insights: computeInsights(payload.transactions, payload.flags) };

  issuedPayloads.set(masked, m.tokenMap);
  return { masked, tokenMap: m.tokenMap };
}

/**
 * Counterparty names made only of generic payment terms ("Cash", "ATM withdrawal"): masked in the
 * counterparty fields but kept where the words appear in other text. Raw values for a UI note
 * only; kept apart from maskCase so they are never in the same object as the payload.
 */
export function genericCounterpartyNames(transactions: Transaction[]): string[] {
  const names = new Map<string, string>();
  for (const t of transactions) {
    if (!isEmpty(t.counterpartyName) && isGenericName(t.counterpartyName)) {
      const key = foldKey(t.counterpartyName);
      if (!names.has(key)) names.set(key, t.counterpartyName.trim());
    }
  }
  return [...names.values()];
}

const TOKEN_RE = new RegExp(`(?<![${WORD_CHAR}])(?:${TOKEN_KINDS.join("|")})_\\d+(?![${WORD_CHAR}])`, "gu");

/**
 * Puts the original values back. A word of a name that was masked on its own
 * ("Loan return to Jonas") comes back as the full name, since it shares the token.
 * [REDACTED] words cannot be restored.
 */
export function unmask(text: string, tokenMap: TokenMap): string {
  return text.replace(TOKEN_RE, (token: string, offset: number) => {
    const value = tokenMap.get(token);
    if (value === undefined) return token;
    // "COMPANY_1." with "Vitalis Supply s.r.o." would read "s.r.o..": keep one full stop.
    return value.endsWith(".") && text[offset + token.length] === "." ? value.slice(0, -1) : value;
  });
}

// ---------- leak check ----------

const TRANSACTION_FIELDS = [
  "rowNumber", "date", "direction", "amount", "currency", "counterpartyName", "counterpartyIban",
  "counterpartyCountry", "paymentType", "paymentDesc", "paymentStatus", "isAtm",
];
const FLAG_FIELDS = ["id", "severity", "reason", "reasonTemplate", "reasonParams", "rowNumbers", "counterpartyKey", "keywords"];
const COUNTRY_STATS_FIELDS = ["countryCount", "byCurrency", "unknownCount", "invalidCount"];
const RED_FLAG_FIELDS = ["id", "severity", "label", "rowNumbers"];

/** The flags are in three places; some of their reason parameters share a name with a payload field. */
const flagPaths = (path: string): [string, string[]][] => [
  [path, FLAG_FIELDS],
  [`${path}.reasonParams`, ["amount", "currency", "country", "direction", "keywords"]],
];

/** The field names of the masked payload by the path of their object (array indexes written as `#`). */
const FIELD_PATHS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  (
    [
      ["", ["profile", "summary", "flags", "transactions", "insights"]],
      ["profile", ["riskLevel", "country", "businessActivity"]],
      ["transactions.#", TRANSACTION_FIELDS],
      ["summary", ["counterparties", "totals", "excluded", "accountFlags"]],
      ["summary.excluded.#", TRANSACTION_FIELDS],
      ["summary.totals", ["inCount", "inTotals", "outCount", "outTotals"]],
      ["summary.counterparties.#", [
        "key", "name", "country", "paymentTypes", "inCount", "inTotals", "outCount", "outTotals", "firstDate", "lastDate", "flags",
      ]],
      ...flagPaths("flags.#"),
      ...flagPaths("summary.accountFlags.#"),
      ...flagPaths("summary.counterparties.#.flags.#"),
      ["insights", ["countries", "frequency", "topCounterparties", "redFlags", "cardWithdrawalRows"]],
      ["insights.countries", ["in", "out"]],
      ...["in", "out"].flatMap((direction): [string, string[]][] => [
        [`insights.countries.${direction}`, COUNTRY_STATS_FIELDS],
        [`insights.countries.${direction}.byCurrency.#`, ["currency", "countries", "moreCountries"]],
        [`insights.countries.${direction}.byCurrency.#.countries.#`, ["country", "total", "rowCount", "rowNumbers"]],
      ]),
      ["insights.frequency.#", [
        "counterpartyKey", "direction", "shortestDays", "medianDays", "longestDays", "rowCount", "rowNumbers",
      ]],
      ["insights.topCounterparties", ["in", "out"]],
      ["insights.redFlags", ["major", "minor"]],
      ["insights.redFlags.major", RED_FLAG_FIELDS],
      ["insights.redFlags.minor", RED_FLAG_FIELDS],
    ] as [string, string[]][]
  ).map(([path, fields]) => [path, new Set(fields)]),
);

/** Names of all fields of the masked payload. Any other key in a path could be a leaked value (lib/safe-to-send.ts). */
export const KNOWN_FIELDS: ReadonlySet<string> = new Set([...FIELD_PATHS.values()].flatMap((fields) => [...fields]));

const pathShape = (path: PayloadPath) => path.map((step) => (typeof step === "number" ? "#" : step)).join(".");

/**
 * True when `key` is a field of the object at `path`. Only then is the key our own word, in which
 * names are not searched; the same word anywhere else could be a value used as a key.
 */
export const isPayloadField = (path: PayloadPath, key: string) => FIELD_PATHS.get(pathShape(path))?.has(key) ?? false;

/** The token types that are names. */
const NAME_KINDS = new Set<TokenKind>(["PERSON", "COMPANY", "PARTY"]);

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

/**
 * Dates the leak check accepts. Written separately from the masker's patterns on purpose, so a
 * mistake in lib/mask-config.ts cannot hide a leak: YYYY-MM-DD [HH:MM[:SS]], DD.MM.YYYY,
 * DD/MM/YYYY, MM/YYYY, MM.YYYY, YYYY-MM, "15 jan 2026", "jan 15, 2026", "january 2026" (folded text).
 * Only a date that stands alone counts: a digit joined to it by punctuation without whitespace
 * ("2026-03-0042", "0042/03/2026") makes the whole run one number.
 */
const LEAK_CHECK_DATE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?<!\d[^\s\p{L}\p{N}]*)` +
    String.raw`(?:(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[ t](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?z?)?` +
    String.raw`|(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:19|20)\d\d` +
    String.raw`|(?:0?[1-9]|[12]\d|3[01]) (?:${MONTHS.join("|")}) (?:19|20)\d\d` +
    String.raw`|(?:${MONTHS.join("|")}) (?:0?[1-9]|[12]\d|3[01]),? (?:19|20)\d\d` +
    String.raw`|(?:${MONTHS.join("|")}) (?:19|20)\d\d` +
    String.raw`|(?:19|20)\d\d-(?:0[1-9]|1[0-2])` +
    String.raw`|(?:0[1-9]|1[0-2])[/.](?:19|20)\d\d)(?![\p{L}\p{N}])(?![^\s\p{L}\p{N}]*\d)`,
  "gu",
);

/** Digit groups joined across any characters that are not letters or digits ("390'010 100—01"). */
const LEAK_CHECK_NUMBER = /\d+(?:[^\p{L}\p{N}]+\d+)*/gu;

/**
 * Invisible characters the leak check removes before matching. Written separately from the
 * masker's list on purpose: format characters, default-ignorable code points, U+180E.
 */
const LEAK_CHECK_IGNORABLE = new RegExp(String.raw`[\p{Cf}\p{Default_Ignorable_Code_Point}\u{180E}]`, "gu");

const COMPACT_KINDS = new Set<TokenKind>(["IBAN", "ACCOUNT", "CARD", "PHONE", "ATM"]);

/** An object that looks like a flag: its `reason` must be a rendered template (see isRenderedReason). */
const isFlagLike = (o: object) => "reason" in o && "severity" in o && "rowNumbers" in o;

/**
 * True when a flag's `reason` is exactly the text rendered from its template id and validated
 * parameters (lib/flags.ts), so it can only contain numbers, row numbers, codes and fixed words.
 */
const isRenderedReason = (o: object) => {
  const reason = (o as { reason?: unknown }).reason;
  return typeof reason === "string" && isValidReason(o) && renderReason(o) === reason;
};

/** The two objects in `insights` that carry a flag label. */
const isRedFlagPath = (path: PayloadPath) =>
  path.length === 3 && path[0] === "insights" && path[1] === "redFlags" && (path[2] === "major" || path[2] === "minor");

/** True when a red flag's `label` is exactly the configured string for its id and severity. */
const isConfiguredLabel = (o: object) => {
  const { id, severity, label } = o as { id?: unknown; severity?: unknown; label?: unknown };
  return (
    typeof id === "string" && Object.prototype.hasOwnProperty.call(flagsConfig.flagLabels, id) &&
    (severity === "red" || severity === "yellow") && label === flagsConfig.flagLabels[id as FlagId][severity]
  );
};

/**
 * How a string is checked: "text" for everything; "fixed" for a field name as a key at its place or a
 * verified red flag label (our own words: names are not searched); "reason" for a verified flag
 * reason (no digit counting, names are still searched); "bad-reason" marks a reason or label that is
 * not its rendered template or configured string.
 */
type StringMode = "text" | "fixed" | "reason" | "bad-reason" | "date" | "bad-date";

/**
 * The payload fields that hold a date, by their full path (array indexes written as `#`), and
 * whether `null` is allowed there (the type of `firstDate` and `lastDate`). A string at exactly one
 * of these paths is read as a date; any other value there is a DATE leak. The same key anywhere
 * else is free text.
 */
const DATE_PATHS: ReadonlyMap<string, "required" | "nullable"> = new Map([
  ["transactions.#.date", "required"],
  ["summary.excluded.#.date", "required"],
  ["summary.counterparties.#.firstDate", "nullable"],
  ["summary.counterparties.#.lastDate", "nullable"],
]);
const datePathKind = (path: PayloadPath) => DATE_PATHS.get(pathShape(path));

/** Exactly `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`, a real calendar day, nothing else (upper-case T, no seconds, no zone). */
const STRICT_PAYLOAD_DATE = /^((?:19|20)\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):[0-5]\d)?$/;
function isStrictPayloadDate(s: string): boolean {
  const m = STRICT_PAYLOAD_DATE.exec(s);
  if (!m) return false;
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return day.getUTCMonth() === +m[2] - 1 && day.getUTCDate() === +m[3];
}

/** Where a string is in the payload: object keys and array indexes; "(key)" marks an object key itself. */
export type PayloadPath = (string | number)[];

/**
 * Calls `visit` for every string in the payload (values and object keys, deep). The path array is
 * reused while walking: copy it if you keep it.
 */
function walkStrings(
  payload: unknown,
  visit: (s: string, path: PayloadPath, mode: StringMode) => void,
  path: PayloadPath = [],
  seen: WeakSet<object> = new WeakSet(),
): void {
  const dateKind = datePathKind(path);
  // Only a string (or null where the type allows it) may stand in a date field; a number, object
  // or array there is reported as a DATE leak, and its children are still walked below.
  if (dateKind !== undefined && typeof payload !== "string" && !(payload === null && dateKind === "nullable")) {
    visit("", path, "bad-date");
  }
  if (typeof payload === "string") {
    visit(payload, path, dateKind !== undefined ? "date" : "text");
    return;
  }
  if (payload === null || typeof payload !== "object" || payload instanceof Date) return;
  if (seen.has(payload)) return;
  seen.add(payload);
  const child = (key: string | number, value: unknown) => {
    path.push(key);
    walkStrings(value, visit, path, seen);
    path.pop();
  };
  if (payload instanceof Map) {
    let i = 0;
    for (const [k, v] of payload) {
      child(`(map key ${i})`, k);
      child(i++, v);
    }
  } else if (Array.isArray(payload) || payload instanceof Set) {
    let i = 0;
    for (const item of payload) child(i++, item);
  } else {
    // The field of this object that must be our own fixed text, and whether it is.
    const fixedField = isRedFlagPath(path) ? "label" : isFlagLike(payload) ? "reason" : null;
    const verified = fixedField !== null && (fixedField === "label" ? isConfiguredLabel(payload) : isRenderedReason(payload));
    for (const [k, v] of Object.entries(payload)) {
      const keyMode = isPayloadField(path, k) ? "fixed" : "text";
      path.push(k, "(key)");
      visit(k, path, keyMode);
      path.length -= 2;
      if (k === fixedField) {
        path.push(k);
        if (verified) visit(v as string, path, fixedField === "label" ? "fixed" : "reason");
        else {
          visit("", path, "bad-reason");
          walkStrings(v, visit, path, seen);
        }
        path.pop();
      } else child(k, v);
    }
  }
}

/**
 * Token types, NUMBER for a long plain number that has no token, REASON for a flag reason that is not
 * its rendered template, DATE for a string in a date field that is not exactly a payload date.
 */
export type LeakKind = TokenKind | "NUMBER" | "REASON" | "DATE";
const LEAK_KINDS: LeakKind[] = [...TOKEN_KINDS, "NUMBER", "REASON", "DATE"];

export type LeakReport = {
  /** Original values found in the payload, one per identifier (also when only a word of it was found). */
  values: string[];
  /** Types of those values, without the values. */
  kinds: LeakKind[];
  /** Where they were found: payload paths and types, never the values. */
  locations: { path: PayloadPath; kinds: LeakKind[] }[];
};

/**
 * Last check before anything is sent: looks for every original value in the token map
 * anywhere in the payload (all strings and object keys, deep). Comparison ignores case,
 * diacritics, full-width and invisible characters. Also checked: words and core names of
 * person and company names (whole words), and IBAN / account / card / phone / ATM values with
 * all separators removed (from `minLeakCompactLength` characters). Whole-word only: values
 * shorter than `minSubstringLength`, reference numbers and name words. Not checked: purely
 * numeric values under `minLeakNeedleDigits` digits, names and single name words made only of
 * allowed words, and tokens this masking run issued.
 *
 * Independently of the token map, any number (digit groups joined across anything that is not a
 * letter or digit) with at least `minLeakPlainDigits` digits is a leak of type NUMBER, unless it is
 * a standalone strict date (own pattern, see LEAK_CHECK_DATE): for example a personal code.
 *
 * Field names used as keys at their place in the payload, and verified red flag labels, are not
 * searched for names.
 *
 * Flag reasons: each must equal the text rendered from its template id and validated parameters
 * (lib/flags.ts). Then its digits are not counted (names are still searched); otherwise it is a
 * leak of type REASON.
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
    if (c.length >= config.minLeakCompactLength && !(/^\d+$/.test(c) && c.length < config.minLeakNeedleDigits)) {
      compact.add(c, id);
    }
  };

  for (const [token, original] of tokenMap.entries()) {
    const kind = token.slice(0, token.lastIndexOf("_")) as TokenKind;
    // A name made only of generic payment terms ("Cash") is not searched for: those words are
    // evidence. A name made only of allowed words ("Sunday Gold") is searched for as whole words.
    const isName = kind === "PERSON" || kind === "COMPANY" || kind === "PARTY";
    if (isName && isGenericName(original)) continue;
    // Also with each invisible character read as a space ("Home⁦Garden" -> "Home Garden").
    const spaced = original.normalize("NFKC").replace(LEAK_CHECK_IGNORABLE, " ");
    for (const text of new Set([original, spaced])) {
      const ordinaryWords = isName && foldWords(text).every((w) => !isIdentifyingWord(w));
      add(text, original, kind, kind === "REF" || ordinaryWords, false);
      if (kind === "PERSON") for (const part of personParts(text, config)) add(part, original, kind, true, true);
      if (kind === "COMPANY") {
        const core = companyCore(text, config);
        add(core, original, kind, false, true);
        for (const word of companyWords(core, config)) add(word, original, kind, true, true);
      }
    }
    if (kind === "ATM") add(digitsOnly(original), original, kind, true, true);
  }
  words.build();
  compact.build();

  // Strict dates are blanked out first (own pattern, not the masker's); any other digit groups,
  // joined across anything that is not a letter or digit, count as one number.

  /** Needle ids and long numbers found in one string; `badReason` for a flag reason that is not its template. */
  const scan = (s: string, mode: StringMode) => {
    const ids = new Set<number>();
    const numbers: string[] = [];
    // A date field: exactly a payload date is clean. Anything else is a DATE leak and is also
    // checked as ordinary text, so a name or a long number in it is still reported.
    let badDate = false;
    if (mode === "bad-date") return { ids, numbers, badReason: false, badDate: true };
    if (mode === "date") {
      if (isStrictPayloadDate(s)) return { ids, numbers, badReason: false, badDate };
      badDate = true;
      mode = "text";
    }
    // Only tokens this masking run issued are removed (a letter in their place keeps the digits
    // around them apart); other token-shaped text is checked as is.
    const visible = s.replace(LEAK_CHECK_IGNORABLE, "");
    let folded = fold(visible.replace(TOKEN_RE, (t) => (tokenMap.has(t) ? " x " : t)));
    // A verified reason holds only template words, codes, amounts and row numbers: its digits are
    // neither counted nor matched against numeric values (a row number may equal a reference).
    if (mode === "reason") folded = folded.replace(/\d/g, " ");
    words.search(wordForm(folded), (id) => ids.add(id));
    compact.search(compactForm(folded), (id) => ids.add(id));
    // "Major" or "Label" as a payee must not match our own field name or flag label.
    if (mode === "fixed") for (const id of ids) if (NAME_KINDS.has(needles[id].kind)) ids.delete(id);
    if (mode === "text") {
      for (const run of folded.replace(LEAK_CHECK_DATE, " x ").match(LEAK_CHECK_NUMBER) ?? []) {
        const digits = digitsOnly(run);
        if (digits.length >= config.minLeakPlainDigits) numbers.push(digits);
      }
    }
    return { ids, numbers, badReason: mode === "bad-reason", badDate };
  };

  // Each distinct string is scanned once per mode.
  const results = new Map<string, ReturnType<typeof scan>>();
  const resultKey = (s: string, mode: StringMode) => `${mode}\u0000${s}`;
  walkStrings(payload, (s, _path, mode) => {
    const key = resultKey(s, mode);
    if (!results.has(key)) results.set(key, scan(s, mode));
  });

  const hits = new Set<number>();
  const numbers = new Set<string>();
  let badReason = false;
  let badDate = false;
  for (const r of results.values()) {
    r.ids.forEach((id) => hits.add(id));
    r.numbers.forEach((n) => numbers.add(n));
    if (r.badReason) badReason = true;
    if (r.badDate) badDate = true;
  }
  const found = [...hits].sort((a, b) => a - b).map((id) => needles[id]);
  const values = [...new Set(found.map((n) => n.value))];
  // A long number that is also a registered value is reported once, under its token type.
  const known = new Set(values.map(digitsOnly));
  const isUnknownNumber = (n: string) => !known.has(n);
  const unknownNumbers = [...numbers].filter(isUnknownNumber);
  const kinds = new Set<LeakKind>(found.map((n) => n.kind));
  if (unknownNumbers.length > 0) kinds.add("NUMBER");
  if (badReason) kinds.add("REASON");
  if (badDate) kinds.add("DATE");

  // Only when something leaked: walk again to say where (paths and types, never values).
  const locations: LeakReport["locations"] = [];
  if (kinds.size > 0) {
    walkStrings(payload, (s, path, mode) => {
      const r = results.get(resultKey(s, mode))!;
      const here = new Set<LeakKind>([...r.ids].map((id) => needles[id].kind));
      if (r.numbers.some(isUnknownNumber)) here.add("NUMBER");
      if (r.badReason) here.add("REASON");
      if (r.badDate) here.add("DATE");
      if (here.size > 0) locations.push({ path: [...path], kinds: LEAK_KINDS.filter((k) => here.has(k)) });
    });
  }
  return { values: [...values, ...unknownNumbers], kinds: LEAK_KINDS.filter((k) => kinds.has(k)), locations };
}

/** The original values still present in the payload (see checkLeaks). Empty means clean. */
export function findLeaks(payload: unknown, tokenMap: TokenMap): string[] {
  return checkLeaks(payload, tokenMap).values;
}

/** Only the types of leaked values (see checkLeaks), so a leak can be reported without the values. */
export function findLeakTypes(payload: unknown, tokenMap: TokenMap): LeakKind[] {
  return checkLeaks(payload, tokenMap).kinds;
}
