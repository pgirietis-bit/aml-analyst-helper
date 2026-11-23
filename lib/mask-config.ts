// Lists, limits and patterns used by lib/mask.ts. Change them here without
// touching the masking logic. Patterns are regex sources compiled in mask.ts with
// the "u" flag (case-sensitive). They are kept as strings because TypeScript checks
// regex literals against the ES2017 target and rejects lookbehind and \p{...}.
//
// The leak check in lib/mask.ts deliberately does NOT use these patterns: it has its own
// strict date pattern, so a mistake here cannot hide a leak from it.

// Browser only: importing this module from server code fails the build.
import "client-only";

import { CURRENCY_CODES } from "./currency-codes";
import { deepFreeze } from "./deep-freeze";

const R = String.raw;

/** Letters, digits and "_" – a match next to one of these is not a whole word. */
export const WORD_CHAR = R`\p{L}\p{N}_`;

/** Not preceded / followed by a letter or digit. */
const START = R`(?<![\p{L}\p{N}])`;
const END = R`(?![\p{L}\p{N}])`;

/** "jan" -> "[Jj][Aa][Nn]": parts of the case-sensitive detector regex that ignore case. */
const anyCase = (w: string) => [...w].map((c) => (/\p{L}/u.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join("");

/** English month names and abbreviations; full names first so "January" is not cut to "Jan". */
export const MONTHS = deepFreeze([
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december", "sept", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
]);
const MONTH = `(?:${MONTHS.map(anyCase).join("|")})`;
const DAY = R`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH_NUM = R`(?:0?[1-9]|1[0-2])`;
const MONTH_2 = R`(?:0[1-9]|1[0-2])`;
const DAY_2 = R`(?:0[1-9]|[12]\d|3[01])`;
const YEAR = R`(?:19|20)\d{2}`;

/**
 * A date stands alone: no digit is joined to it through punctuation without whitespace, before or
 * after. "2026-03-0042", "15.03.2026.4821" and "0042/03/2026" are one number, not a date; in
 * "Rent 01/2026, 02/2026" and "02.08.2026 500 EUR" whitespace ends the run and the dates stay.
 */
const DATE_START = START + R`(?<!\d[^\p{L}\p{N}\s]*)`;
const DATE_END = END + R`(?![^\p{L}\p{N}\s]*\d)`;

/**
 * The only dates kept in descriptions (a year 1900-2099 on its own is kept as a short number):
 * YYYY-MM-DD (optionally with a time), DD.MM.YYYY, DD/MM/YYYY, MM/YYYY, MM.YYYY, YYYY-MM, and with
 * a month name and a 4-digit year: "15 Jan 2026", "15 January 2026", "January 2026", "Jan 15, 2026".
 * Only standalone dates (see DATE_START / DATE_END). Full forms come first so that "2026-08-02" is
 * not cut to "2026-08".
 */
const DATE =
  DATE_START +
  `(?:${YEAR}-${MONTH_2}-${DAY_2}(?:[ T](?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?Z?)?` +
  `|${DAY}[./]${MONTH_NUM}[./]${YEAR}` +
  `|${DAY} ${MONTH} ${YEAR}` +
  `|${MONTH} ${DAY},? ${YEAR}` +
  `|${MONTH} ${YEAR}` +
  `|${YEAR}-${MONTH_2}` +
  `|${MONTH_2}[/.]${YEAR})` +
  DATE_END;

/** Currency codes and symbols; a reference keyword does not apply to "500 EUR" or "€500". */
const COMMON_CURRENCIES = ["eur", "usd", "gbp", "chf", "pln", "sek", "nok", "dkk", "czk", "huf", "ron", "btc", "eth", "usdt", "usdc"];
const CURRENCY =
  `(?:${[...CURRENCY_CODES].sort((a, b) => b.length - a.length).join("|")}` +
  `|${[...COMMON_CURRENCIES].sort((a, b) => b.length - a.length).map(anyCase).join("|")}|[€$£])`;

/** Units of a quantity ("250mg", "2 pcs"). Longer spellings first. */
export const UNITS = deepFreeze(["mcg", "µg", "μg", "ug", "mg", "kg", "ml", "iu", "cc", "pcs", "tabs", "tab", "caps", "amps", "amp", "g", "l"]);
const UNIT = `(?:${UNITS.map(anyCase).join("|")})`;

/** Countries that use IBANs (ISO 13616 registry). */
const IBAN_COUNTRIES = (
  "AD AE AL AT AZ BA BE BG BH BI BR BY CH CR CY CZ DE DJ DK DO EE EG ES FI FK FO FR GB GE GI GL GR GT HN " +
  "HR HU IE IL IQ IS IT JO KW KZ LB LC LI LT LU LV LY MC MD ME MK MN MR MT MU NI NL NO OM PK PL PS PT QA " +
  "RO RS RU SA SC SD SE SI SK SM SO ST SV TL TN TR UA VA VG XK YE"
).split(" ");

/** Frozen: no importer can weaken masking or the leak check at runtime. */
export const maskConfig = deepFreeze({
  /** A name containing one of these as a whole word is a COMPANY. Matched case-insensitively. */
  companyForms: [
    "UAB", "MB", "SIA", "OÜ", "OU", "Ltd", "Ltd.", "Limited", "GmbH", "LLC", "LLP", "PLC", "Inc", "Inc.",
    "Corp", "Corp.", "s.r.o.", "sro", "Sp. z o.o.", "Sp. z o. o.", "SARL", "B.V.", "BV", "JSC", "OOO", "AG", "Oy",
  ],
  /** Short forms that are also ordinary words or names, so only the exact (upper-case) spelling counts. */
  companyFormsCaseSensitive: ["AS", "AB", "SA", "OY", "SRL", "SpA", "NV"],

  /**
   * Counterparty names made only of these words ("Cash", "ATM withdrawal", "Top up") are generic
   * payment terms: masked in the counterparty fields, but kept where the words appear in other
   * text, and not searched for by the leak check. Every other name is masked everywhere.
   */
  genericNameWords: ["cash", "transfer", "atm", "withdrawal", "deposit", "payment", "fee", "top", "up", "card", "refund"],

  /** In the leak check (checkLeaks / findLeaks), values shorter than this are matched as whole words only. */
  minSubstringLength: 4,
  /** A capitalised word (or hyphen / apostrophe piece) of a PERSON name gets the name's token on its own from this many letters. */
  minNamePartLength: 3,
  /** A capitalised word of a company's core name gets the company's token on its own from this many letters. */
  minCompanyWordLength: 4,

  /**
   * A number in a description (digit groups joined across any characters that are not letters or
   * digits, decimals included) is kept only with at most this many digits; otherwise [REDACTED].
   */
  maxKeptDigits: 4,
  /** findLeaks ignores purely numeric original values with fewer digits (they collide with row numbers and amounts). */
  minLeakNeedleDigits: 5,
  /** The leak check reports any number (digit groups joined across separators) with at least this many digits. */
  minLeakPlainDigits: 5,
  /** findLeaks compares IBAN / account / card / phone / ATM values without separators from this many characters. */
  minLeakCompactLength: 6,

  /**
   * Words after which the next number is a reference number (REF_n), whatever its length or shape
   * ("Invoice 2231", "Order #4821", "INV-20250312-01", "Invoice 2026-03-0042"). "#" counts as well.
   * Not a reference: a standalone strict date ("Order 03/2026"), at most 4 digits with a currency
   * right next to it ("Invoice 500 EUR") or directly followed by a unit ("Order 2 pcs").
   */
  refKeywords: [
    "invoice", "inv", "order", "contract", "agreement", "reference", "ref", "receipt", "booking", "no", "nr",
    "fv", "sf", "faktura", "faktūra",
    "sąskaita", "sąskaitos", "sąskaitą", "užsakymas", "užsakymo", "užsakymą", "sutartis", "sutarties", "sutartį",
  ],

  /** After one of these words, every number in the next `birthWindowWords` words is [REDACTED]. */
  birthKeywords: ["born", "dob", "birth", "birthday", "gimęs", "gimusi", "gim"],
  birthWindowWords: 5,
  /** A full date this many years or more before the earliest transaction in the file is [REDACTED]. */
  maxDateAgeYears: 5,

  /** One word with a unit, kept within the digit limit: "250mg", "36iu", "x100", "100x" (x: at most 3 digits). */
  unitWordPattern: `^(?:\\d{1,4}${UNIT}|x\\d{1,3}|\\d{1,3}x)$`,
  /** A unit word on its own ("pcs" in "2 pcs"). */
  unitPattern: `^${UNIT}$`,
  /** A currency code or symbol on its own. */
  currencyPattern: `^${CURRENCY}$`,

  /** Detectors run on the whole description before it is split into words. Order matters (see mask.ts). */
  patterns: {
    email: R`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`,
    date: DATE,
    // A known IBAN country code, then groups of 4 separated by nothing, a space, "." or "-" (upper case),
    // or written together in any case ("lt121000011101001000").
    iban:
      START +
      `(?:(?:${IBAN_COUNTRIES.join("|")})\\d{2}(?:[ .-]?[A-Z0-9]{4}){2,7}(?:[ .-]?[A-Z0-9]{1,4})?` +
      `|(?:${IBAN_COUNTRIES.map(anyCase).join("|")})\\d{2}[A-Za-z0-9]{11,30})` +
      END,
    // 13-19 digits, plain or in groups separated by a space or "-". Dates (2026-08-02) never match.
    card:
      R`(?<!\d)(?<!\d[.,])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){3}(?:[ -]?\d{1,3})?|\d{4}(?:[ -]\d{4}){2}[ -]\d{1,3}|\d{4}[ -]\d{6}[ -]\d{4,5})(?![\d]|[.,]\d)`,
    // Phones: "+370 612 34567", "+44 (20) 7946 0958", or local "8 612 34567", "(0) 612-34567", "0612-34567".
    // 8-15 digits in groups separated by spaces, dashes or parentheses. A local number starts with 0 or 8
    // and has at least one separator.
    phone:
      R`(?<![${WORD_CHAR}+])(?:\+\d(?:[\s()-]{0,2}\d){7,14}|(?<!\d[\s.,-])(?=\(|\d+[\s()-]\d)\(?[08]\)?(?:[\s()-]{0,2}\d){7,14})(?!\d)(?![.,]\d)(?!:\d)`,
    // Any other number: digit groups joined across any characters that are not letters or digits,
    // including words that mix letters and digits ("A39 001 010", "250mg"). It never runs into a date.
    number: START + `\\p{L}*\\d[\\p{L}\\p{N}]*(?:[^\\p{L}\\p{N}]+(?!${DATE})\\d[\\p{L}\\p{N}]*)*`,
  },
});

export type MaskConfig = typeof maskConfig;
