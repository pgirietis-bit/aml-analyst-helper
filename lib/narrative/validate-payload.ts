// Server-side re-check of the masked payload sent to /api/narrative.
//
// The browser masks the case and runs the leak check with the token map (lib/mask.ts,
// lib/safe-to-send.ts). The server cannot see the token map and must not trust the browser, so it
// checks again what it can check without it:
//   - the exact shape: only known fields, the right types, enums, ISO codes, sizes;
//   - every identifier field holds only a token (PERSON_1, IBAN_2, ...), a placeholder or nothing;
//   - every free-text field (descriptions, payment types, business activity) contains only tokens,
//     [REDACTED], allowed words, numbers of at most 4 digits and strict standalone dates;
//   - every flag reason is exactly the text rendered from its template and parameters;
//   - `insights` is exactly what lib/case-insights.ts computes from the transactions and flags.
// Error messages hold only paths and fixed words, never a value from the payload.
//
// The word lists, the date pattern and the token kinds mirror lib/mask.ts and lib/mask-config.ts
// (which are browser-only). lib/__tests__/narrative-validate.test.ts fails if they drift apart.

import { computeInsights, firstDifferencePath, type CaseInsights } from "../case-insights";
import { isCountryCode } from "../country-codes";
import { isCurrencyCode, CURRENCY_CODES } from "../currency-codes";
import { flagLabel, isValidReason, renderReason } from "../flags";
import { flagsConfig } from "../flags-config";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES } from "../mask-allowlist";
import { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } from "../mask-allowlist-lt";
import { MAX_INPUT_ROWS } from "../parse-csv";

// ---------- limits ----------

export const NARRATIVE_LIMITS = Object.freeze({
  /** Largest request body accepted, in bytes. */
  maxBodyBytes: 1_000_000,
  /** Most transactions one case may send to AI (excluded rows are also listed in `transactions`). */
  maxTransactions: 2_000,
  /** Longest free-text field, in characters. */
  maxTextLength: 2_000,
  /** Most flags or counterparties in one payload. */
  maxItems: 5_000,
});

// ---------- mirrored masking constants (kept in sync by tests) ----------

export const SERVER_TOKEN_KINDS = ["PERSON", "COMPANY", "PARTY", "IBAN", "ACCOUNT", "ATM", "EMAIL", "PHONE", "CARD", "REF"] as const;
export const REDACTED = "[REDACTED]";

/** Mirrors maskConfig.refKeywords. */
export const SERVER_REF_KEYWORDS = [
  "invoice", "inv", "order", "contract", "agreement", "reference", "ref", "receipt", "booking", "no", "nr",
  "fv", "sf", "faktura", "faktūra",
  "sąskaita", "sąskaitos", "sąskaitą", "užsakymas", "užsakymo", "užsakymą", "sutartis", "sutarties", "sutartį",
];
/** Mirrors maskConfig.companyForms + companyFormsCaseSensitive. */
export const SERVER_COMPANY_FORMS = [
  "UAB", "MB", "SIA", "OÜ", "OU", "Ltd", "Ltd.", "Limited", "GmbH", "LLC", "LLP", "PLC", "Inc", "Inc.",
  "Corp", "Corp.", "s.r.o.", "sro", "Sp. z o.o.", "Sp. z o. o.", "SARL", "B.V.", "BV", "JSC", "OOO", "AG", "Oy",
  "AS", "AB", "SA", "OY", "SRL", "SpA", "NV",
];
/** Mirrors UNITS in lib/mask-config.ts. */
export const SERVER_UNITS = ["mcg", "µg", "μg", "ug", "mg", "kg", "ml", "iu", "cc", "pcs", "tabs", "tab", "caps", "amps", "amp", "g", "l"];
/** Mirrors MONTHS in lib/mask-config.ts. */
export const SERVER_MONTHS = [
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december", "sept", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const COMMON_CURRENCIES = ["eur", "usd", "gbp", "chf", "pln", "sek", "nok", "dkk", "czk", "huf", "ron", "btc", "eth", "usdt", "usdc"];

const R = String.raw;
const START = R`(?<![\p{L}\p{N}])`;
const END = R`(?![\p{L}\p{N}])`;
const anyCase = (w: string) => [...w].map((c) => (/\p{L}/u.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join("");
const MONTH = `(?:${SERVER_MONTHS.map(anyCase).join("|")})`;
const DAY = R`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH_NUM = R`(?:0?[1-9]|1[0-2])`;
const MONTH_2 = R`(?:0[1-9]|1[0-2])`;
const DAY_2 = R`(?:0[1-9]|[12]\d|3[01])`;
const YEAR = R`(?:19|20)\d{2}`;
const DATE_START = START + R`(?<!\d[^\p{L}\p{N}\s]*)`;
const DATE_END = END + R`(?![^\p{L}\p{N}\s]*\d)`;

/** Mirrors maskConfig.patterns.date: the only dates the masker keeps in free text. */
export const SERVER_DATE_SOURCE =
  DATE_START +
  `(?:${YEAR}-${MONTH_2}-${DAY_2}(?:[ T](?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?Z?)?` +
  `|${DAY}[./]${MONTH_NUM}[./]${YEAR}` +
  `|${DAY} ${MONTH} ${YEAR}` +
  `|${MONTH} ${DAY},? ${YEAR}` +
  `|${MONTH} ${YEAR}` +
  `|${YEAR}-${MONTH_2}` +
  `|${MONTH_2}[/.]${YEAR})` +
  DATE_END;

// ---------- text folding (mirrors fold in lib/mask.ts) ----------

const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}᠎]/gu;
const SPECIAL_LETTERS: Record<string, string> = { ł: "l", ø: "o", đ: "d", ß: "ss", æ: "ae", œ: "oe", ı: "i", þ: "th" };
const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;

function fold(s: string): string {
  return s
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[łøđßæœıþ]/g, (c) => SPECIAL_LETTERS[c]);
}
const foldWords = (s: string) => fold(s).match(WORD_RE) ?? [];

// ---------- allowed words (mirrors allowedWords / isAllowed in lib/mask.ts) ----------

const NAME_WORDS = new Set([...EXCLUDED_AS_NAMES, ...EXCLUDED_AS_NAMES_LT].flatMap(foldWords));

const ALLOWED: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  const add = (s: string, minLength = 1) => {
    for (const w of foldWords(s)) if (w.length >= minLength) set.add(w);
  };
  for (const w of [...ALLOWLIST_EN, ...ALLOWLIST_LT]) add(w);
  for (const w of flagsConfig.keywords) add(w);
  for (const w of SERVER_REF_KEYWORDS) add(w);
  for (const w of SERVER_COMPANY_FORMS) add(w, 2);
  for (const w of Object.values(flagsConfig.countryNames)) add(w);
  for (const w of NAME_WORDS) set.delete(w);
  return set;
})();

/** Words that are never identifying on their own: units, months and currency codes. */
const EXTRA_WORDS: ReadonlySet<string> = new Set(
  [...SERVER_UNITS, ...SERVER_MONTHS, ...COMMON_CURRENCIES, ...CURRENCY_CODES, "x"].flatMap(foldWords),
);
const AML_KEYWORDS = new Set(flagsConfig.keywords.flatMap(foldWords));

function isAllowedWord(w: string): boolean {
  if (ALLOWED.has(w) || EXTRA_WORDS.has(w) || AML_KEYWORDS.has(w)) return true;
  if (NAME_WORDS.has(w)) return false;
  if (w.length > 3 && w.endsWith("ies") && ALLOWED.has(`${w.slice(0, -3)}y`)) return true;
  if (w.length > 3 && w.endsWith("es") && ALLOWED.has(w.slice(0, -2))) return true;
  return w.length > 2 && w.endsWith("s") && ALLOWED.has(w.slice(0, -1));
}

// ---------- patterns ----------

const TOKEN_BODY = `(?:${SERVER_TOKEN_KINDS.join("|")})_\\d{1,6}`;
const TOKEN_EXACT = new RegExp(`^${TOKEN_BODY}$`);
/** A token inside text, as a whole word ("_" counts as a word character here). */
const TOKEN_IN_TEXT = new RegExp(`(?<![\\p{L}\\p{N}_])${TOKEN_BODY}(?![\\p{L}\\p{N}_])`, "gu");
const REDACTED_IN_TEXT = /\[REDACTED\]/g;
const DATE_IN_TEXT = new RegExp(SERVER_DATE_SOURCE, "gu");
/** Digit groups joined across any characters that are not letters or digits (as in lib/mask-config.ts). */
const NUMBER_RUN = /\p{L}*\d[\p{L}\p{N}]*(?:[^\p{L}\p{N}]+\d[\p{L}\p{N}]*)*/gu;
const PAYLOAD_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/;
const UNKNOWN_KEY = /^\(unknown, row (\d{1,6})\)$/;
const MAX_ROW = MAX_INPUT_ROWS + 1;

export const isToken = (s: string) => TOKEN_EXACT.test(s);

// ---------- result ----------

export type ValidPayload = {
  /** Every row number in the payload (transactions and excluded rows). */
  rowNumbers: ReadonlySet<number>;
  /** Every token that appears anywhere in the payload. */
  tokens: ReadonlySet<string>;
  transactionCount: number;
  /** The statistics, computed here (equal to the ones in the payload). */
  insights: CaseInsights;
  /** Every flag of the payload: its display name and rows. */
  firedFlags: readonly { label: string; rowNumbers: readonly number[] }[];
  /** Status, direction, ATM marker and counterparty tokens of every transaction, by row number. */
  rows: ReadonlyMap<number, { status: string; direction: string; isAtm: boolean; tokens: readonly string[] }>;
};

export type ValidationResult =
  | { ok: true; value: ValidPayload }
  /** `insightsMismatch`: the first differing field of `insights` (field names and indexes only). */
  | { ok: false; errors: string[]; insightsMismatch?: string };

/** Stops collecting after this many errors: one is enough to refuse, a few help debugging. */
const MAX_ERRORS = 20;

class Checker {
  errors: string[] = [];
  rowNumbers = new Set<number>();
  tokens = new Set<string>();
  /** Row numbers of `transactions` only: every flag row must be one of them. */
  transactionRows = new Set<number>();

  fail(path: string, what: string) {
    if (this.errors.length < MAX_ERRORS) this.errors.push(`${path}: ${what}`);
  }

  object(v: unknown, path: string, required: string[], optional: string[] = []): v is Record<string, unknown> {
    if (v === null || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) {
      this.fail(path, "must be an object");
      return false;
    }
    const keys = Object.keys(v);
    for (const k of keys) {
      if (!required.includes(k) && !optional.includes(k)) this.fail(path, "has an unknown field");
    }
    for (const k of required) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) this.fail(path, "is missing a field");
    }
    return true;
  }

  array(v: unknown, path: string, max: number): v is unknown[] {
    if (!Array.isArray(v)) {
      this.fail(path, "must be an array");
      return false;
    }
    if (v.length > max) {
      this.fail(path, "has too many items");
      return false;
    }
    return true;
  }

  number(v: unknown, path: string) {
    if (typeof v !== "number" || !Number.isFinite(v)) this.fail(path, "must be a finite number");
  }

  count(v: unknown, path: string) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_INPUT_ROWS) this.fail(path, "must be a count");
  }

  row(v: unknown, path: string): number | null {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_ROW) {
      this.fail(path, "must be a row number");
      return null;
    }
    return v;
  }

  oneOf(v: unknown, allowed: readonly unknown[], path: string) {
    if (!allowed.includes(v)) this.fail(path, "has a value that is not allowed");
  }

  date(v: unknown, path: string, nullable = false) {
    if (nullable && v === null) return;
    const m = typeof v === "string" ? PAYLOAD_DATE.exec(v) : null;
    if (!m) return this.fail(path, "must be a date (YYYY-MM-DD or YYYY-MM-DDTHH:mm)");
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) this.fail(path, "is not a real date");
  }

  currency(v: unknown, path: string) {
    if (typeof v !== "string" || !(v === "" || v === REDACTED || isCurrencyCode(v))) this.fail(path, "must be a currency code");
  }

  country(v: unknown, path: string) {
    if (typeof v !== "string" || !(v === "" || v === REDACTED || isCountryCode(v))) this.fail(path, "must be a country code");
  }

  token(v: string) {
    this.tokens.add(v);
  }

  /** A name or key field: a token, [REDACTED], empty, "-" or (when allowed) the unknown-row placeholder. */
  identifier(v: unknown, path: string, opts: { unknownKey?: boolean; nullable?: boolean } = {}) {
    if (opts.nullable && v === null) return;
    if (typeof v !== "string") return this.fail(path, "must be a string");
    if (isToken(v)) return this.token(v);
    if (v === "" || v === "-" || v === REDACTED) return;
    const unknown = UNKNOWN_KEY.exec(v);
    if (opts.unknownKey && unknown && Number(unknown[1]) <= MAX_ROW) return;
    this.fail(path, "must be a token");
  }

  /** Free text after masking: tokens, [REDACTED], allowed words, short numbers and strict dates only. */
  text(v: unknown, path: string) {
    if (typeof v !== "string") return this.fail(path, "must be a string");
    if (v.length > NARRATIVE_LIMITS.maxTextLength) return this.fail(path, "is too long");
    for (const t of v.match(TOKEN_IN_TEXT) ?? []) this.token(t);
    // A letter placeholder ends a digit run, as a date or token ends it in the masker.
    const stripped = v.replace(TOKEN_IN_TEXT, " T ").replace(REDACTED_IN_TEXT, " T ").replace(DATE_IN_TEXT, " T ");
    for (const run of stripped.match(NUMBER_RUN) ?? []) {
      const digits = run.replace(/\D/g, "").length;
      if (digits > 4) {
        this.fail(path, "contains a number with more than 4 digits");
        break;
      }
    }
    const words = stripped.replace(/(?<![\p{L}\p{N}])T(?![\p{L}\p{N}])/gu, " ");
    for (const w of foldWords(words)) {
      if (/\d/.test(w)) {
        const letters = w.replace(/\d/g, "");
        if (letters !== "" && letters !== "x" && !SERVER_UNITS.includes(letters)) {
          this.fail(path, "contains a word that mixes letters and digits");
          break;
        }
      } else if (!isAllowedWord(w)) {
        this.fail(path, "contains a word that is not on the allow-list");
        break;
      }
    }
  }

  totals(v: unknown, path: string) {
    if (v === null || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) {
      return this.fail(path, "must be an object");
    }
    for (const [k, amount] of Object.entries(v)) {
      if (!(k === "" || k === REDACTED || isCurrencyCode(k))) this.fail(`${path}.(key)`, "must be a currency code");
      this.number(amount, `${path}.(value)`);
    }
  }

  transaction(v: unknown, path: string, seen: Set<number>) {
    const fields = [
      "rowNumber", "date", "direction", "amount", "currency", "counterpartyName", "counterpartyIban",
      "counterpartyCountry", "paymentType", "paymentDesc", "paymentStatus", "isAtm",
    ];
    if (!this.object(v, path, fields)) return;
    const row = this.row(v.rowNumber, `${path}.rowNumber`);
    if (row !== null) {
      if (seen.has(row)) this.fail(`${path}.rowNumber`, "is a duplicate");
      seen.add(row);
      this.rowNumbers.add(row);
    }
    this.date(v.date, `${path}.date`);
    this.oneOf(v.direction, ["IN", "OUT"], `${path}.direction`);
    this.number(v.amount, `${path}.amount`);
    this.currency(v.currency, `${path}.currency`);
    this.identifier(v.counterpartyName, `${path}.counterpartyName`);
    this.identifier(v.counterpartyIban, `${path}.counterpartyIban`, { nullable: true });
    this.country(v.counterpartyCountry, `${path}.counterpartyCountry`);
    this.text(v.paymentType, `${path}.paymentType`);
    this.text(v.paymentDesc, `${path}.paymentDesc`);
    this.oneOf(v.paymentStatus, ["accepted", "rejected", "in_progress"], `${path}.paymentStatus`);
    if (typeof v.isAtm !== "boolean") this.fail(`${path}.isAtm`, "must be a boolean");
  }

  flag(v: unknown, path: string) {
    const fields = ["id", "severity", "reason", "reasonTemplate", "reasonParams", "rowNumbers", "counterpartyKey"];
    if (!this.object(v, path, fields, ["keywords"])) return;
    this.oneOf(v.id, ["F1", "F2", "F3", "F4", "F5"], `${path}.id`);
    this.oneOf(v.severity, ["red", "yellow"], `${path}.severity`);
    const reason = { reasonTemplate: v.reasonTemplate, reasonParams: v.reasonParams };
    if (!isValidReason(reason)) this.fail(`${path}.reasonParams`, "is not a valid reason");
    else if (v.reason !== renderReason(reason)) this.fail(`${path}.reason`, "does not match its template");
    if (this.array(v.rowNumbers, `${path}.rowNumbers`, MAX_INPUT_ROWS)) {
      v.rowNumbers.forEach((r, i) => {
        const row = this.row(r, `${path}.rowNumbers[${i}]`);
        if (row !== null && !this.transactionRows.has(row)) this.fail(`${path}.rowNumbers[${i}]`, "is not a transaction row");
      });
    }
    this.identifier(v.counterpartyKey, `${path}.counterpartyKey`, { unknownKey: true, nullable: true });
    if (v.keywords !== undefined && this.array(v.keywords, `${path}.keywords`, flagsConfig.keywords.length)) {
      for (const k of v.keywords) this.oneOf(k, flagsConfig.keywords, `${path}.keywords`);
    }
  }

  counterparty(v: unknown, path: string) {
    const fields = [
      "key", "name", "country", "paymentTypes", "inCount", "inTotals", "outCount", "outTotals", "firstDate", "lastDate", "flags",
    ];
    if (!this.object(v, path, fields)) return;
    this.identifier(v.key, `${path}.key`, { unknownKey: true });
    this.identifier(v.name, `${path}.name`, { unknownKey: true });
    this.country(v.country, `${path}.country`);
    if (this.array(v.paymentTypes, `${path}.paymentTypes`, NARRATIVE_LIMITS.maxItems)) {
      v.paymentTypes.forEach((t, i) => this.text(t, `${path}.paymentTypes[${i}]`));
    }
    this.count(v.inCount, `${path}.inCount`);
    this.totals(v.inTotals, `${path}.inTotals`);
    this.count(v.outCount, `${path}.outCount`);
    this.totals(v.outTotals, `${path}.outTotals`);
    this.date(v.firstDate, `${path}.firstDate`, true);
    this.date(v.lastDate, `${path}.lastDate`, true);
    this.flags(v.flags, `${path}.flags`);
  }

  flags(v: unknown, path: string) {
    if (this.array(v, path, NARRATIVE_LIMITS.maxItems)) v.forEach((f, i) => this.flag(f, `${path}[${i}]`));
  }

  payload(v: unknown) {
    if (!this.object(v, "payload", ["profile", "summary", "flags", "transactions", "insights"])) return;

    if (this.object(v.profile, "profile", ["riskLevel", "country", "businessActivity"])) {
      this.oneOf(v.profile.riskLevel, ["", "low", "medium", "high", REDACTED], "profile.riskLevel");
      this.country(v.profile.country, "profile.country");
      this.text(v.profile.businessActivity, "profile.businessActivity");
    }

    let total = 0;
    if (this.array(v.transactions, "transactions", NARRATIVE_LIMITS.maxTransactions)) {
      total += v.transactions.length;
      const seen = new Set<number>();
      v.transactions.forEach((t, i) => this.transaction(t, `transactions[${i}]`, seen));
      this.transactionRows = seen;
    }

    if (this.object(v.summary, "summary", ["counterparties", "totals", "excluded", "accountFlags"])) {
      const s = v.summary;
      if (this.array(s.counterparties, "summary.counterparties", NARRATIVE_LIMITS.maxItems)) {
        s.counterparties.forEach((c, i) => this.counterparty(c, `summary.counterparties[${i}]`));
      }
      if (this.object(s.totals, "summary.totals", ["inCount", "inTotals", "outCount", "outTotals"])) {
        this.count(s.totals.inCount, "summary.totals.inCount");
        this.totals(s.totals.inTotals, "summary.totals.inTotals");
        this.count(s.totals.outCount, "summary.totals.outCount");
        this.totals(s.totals.outTotals, "summary.totals.outTotals");
      }
      if (this.array(s.excluded, "summary.excluded", NARRATIVE_LIMITS.maxTransactions)) {
        const seen = new Set<number>();
        s.excluded.forEach((t, i) => this.transaction(t, `summary.excluded[${i}]`, seen));
      }
      this.flags(s.accountFlags, "summary.accountFlags");
    }

    this.flags(v.flags, "flags");
    return total;
  }
}

/**
 * Validates a parsed request body. Never throws; on failure returns only paths and fixed reasons.
 * Row numbers must be unique within `transactions` and within `summary.excluded` (an excluded row
 * is also listed in `transactions`).
 */
export function validateNarrativePayload(body: unknown): ValidationResult {
  const c = new Checker();
  let total = 0;
  try {
    total = c.payload(body) ?? 0;
  } catch {
    return { ok: false, errors: ["payload: could not be checked"] };
  }
  if (c.errors.length > 0) return { ok: false, errors: c.errors };
  let checked: Pick<ValidPayload, "insights" | "firedFlags" | "rows">;
  // Only now, when the transactions and flags have the right shape: the statistics are computed
  // again and must be the same text, so no number, token, field or order can differ.
  try {
    const { transactions, flags, insights } = body as Record<"transactions" | "flags" | "insights", unknown>;
    const [rows, raised] = [transactions, flags] as Parameters<typeof computeInsights>;
    const computed = computeInsights(rows, raised);
    if (JSON.stringify(insights) !== JSON.stringify(computed)) {
      return {
        ok: false,
        errors: ["insights: does not match the transactions and flags"],
        insightsMismatch: firstDifferencePath(insights, computed) ?? "(root)",
      };
    }
    checked = {
      insights: computed,
      firedFlags: raised.map((f) => ({ label: flagLabel(f), rowNumbers: f.rowNumbers })),
      rows: new Map(
        rows.map((t) => [
          t.rowNumber,
          {
            status: t.paymentStatus,
            direction: t.direction,
            isAtm: t.isAtm,
            tokens: [t.counterpartyName, t.counterpartyIban].filter((v): v is string => v !== null && isToken(v)),
          },
        ]),
      ),
    };
  } catch {
    return { ok: false, errors: ["insights: could not be checked"] };
  }
  return { ok: true, value: { rowNumbers: c.rowNumbers, tokens: c.tokens, transactionCount: total, ...checked } };
}
