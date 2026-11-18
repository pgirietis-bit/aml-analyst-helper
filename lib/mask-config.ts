// Lists, limits and patterns used by lib/mask.ts. Change them here without
// touching the masking logic. Patterns are regex sources compiled in mask.ts with
// the "u" flag (case-sensitive). They are kept as strings because TypeScript checks
// regex literals against the ES2017 target and rejects lookbehind and \p{...}.

import { CURRENCY_CODES } from "./currency-codes";
import { deepFreeze } from "./deep-freeze";

const R = String.raw;

/** Letters, digits and "_" – a match next to one of these is not a whole word. */
export const WORD_CHAR = R`\p{L}\p{N}_`;

/** One character that may split a number ("61,234,567", "612 345-67", "389–010"). */
const SEP = R`[\s,.\-–_:;*|/()]`;
/** The same separators without whitespace. */
const SEP_TIGHT = R`[,.\-–_:;*|/()]`;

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
const MONTH = `(?:${MONTHS.map(anyCase).join("|")})\\.?`;
const DAY_OF_MONTH = R`(?:0?[1-9]|[12]\d|3[01])`;
const DAY = R`${DAY_OF_MONTH}(?:st|nd|rd|th)?`;
const MONTH_NUM = R`(?:0?[1-9]|1[0-2])`;
const MONTH_2 = R`(?:0[1-9]|1[0-2])`;
const DAY_2 = R`(?:0[1-9]|[12]\d|3[01])`;
const YEAR = R`(?:19|20)\d{2}`;
const TIME = R`(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?`;

/**
 * Dates kept in descriptions. Full dates: 2026-08-02 [08:30], 02.08.2026 [08:30], 2/8/2026,
 * 01/15/2026, 2026/08/02, 2026.08.02, 20260802, 15 Jan 2026, Jan 15, 2026. Partial dates:
 * January 2026, 2026-08, 03/2026, 08.2026. (A year on its own is kept by mask.ts.)
 * Full forms come first so that "2026-08-02" is not cut to "2026-08".
 */
const DATE =
  START +
  `(?:${YEAR}-${MONTH_2}-${DAY_2}(?:[ T]${TIME}Z?)?` +
  `|${DAY_OF_MONTH}[./]${MONTH_NUM}[./]${YEAR}(?: ${TIME})?` +
  `|${MONTH_NUM}/${DAY_OF_MONTH}/${YEAR}` +
  `|${YEAR}[/.]${MONTH_2}[/.]${DAY_2}` +
  `|${YEAR}${MONTH_2}${DAY_2}` +
  `|${DAY}[ .-]?${MONTH}[ ,.-]+${YEAR}` +
  `|${MONTH} ${DAY},? ${YEAR}` +
  `|${MONTH}[ ,]+${YEAR}` +
  `|${YEAR}-${MONTH_2}` +
  `|${MONTH_2}[/.]${YEAR})` +
  END;

/** An amount with a decimal part, which a run of digit groups must not swallow ("80 000, 45.20"). */
const DECIMAL_AMOUNT = R`\d{1,7}[.,]\d{1,2}(?![\p{L}\p{N}]|${SEP}\d)`;

/**
 * A number with at most 7 digits before the decimal point, plain or in thousands groups:
 * "5000", "12 000", "4,500.00", "1 234 567,89", "0.00012345".
 */
const NUMBER_7 = (sep: string, decimals: number) =>
  R`(?:\d(?:${sep}\d{3}){2}|\d{1,3}(?:${sep}\d{3})?|\d{1,7})(?:[.,]\d{1,${decimals}})?`;

/** Currency codes that are also kept in lower or mixed case ("5000 eur"); all others only in upper case. */
const COMMON_CURRENCIES = ["eur", "usd", "gbp", "chf", "pln", "sek", "nok", "dkk", "czk", "huf", "ron", "btc", "eth", "usdt", "usdc"];
const CURRENCY =
  `(?:${[...CURRENCY_CODES].sort((a, b) => b.length - a.length).join("|")}` +
  `|${COMMON_CURRENCIES.sort((a, b) => b.length - a.length).map(anyCase).join("|")}|[€$£])`;

/** Units kept after a quantity ("250mg", "2.5 ml", "1500 mg", "2 pcs"). Longer spellings first. */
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

  /** In the leak check (checkLeaks / findLeaks), values shorter than this are matched as whole words only. */
  minSubstringLength: 4,
  /** A capitalised word (or hyphen / apostrophe piece) of a PERSON name gets the name's token on its own from this many letters. */
  minNamePartLength: 3,
  /** A capitalised word of a company's core name gets the company's token on its own from this many letters. */
  minCompanyWordLength: 4,

  /** Plain integers in a description with at most this many digits are kept ("2", "x 100"); a year 1900-2099 too. */
  maxKeptIntegerDigits: 3,
  /** A group of digit blocks ("390 010 100 01", "61,234,567") with at least this many digits in total is [REDACTED]. */
  minRedactedDigitRun: 5,
  /** Characters that may split one number: space, tab, , . - – _ : ; * | / ( ). */
  digitSeparator: SEP,
  /** findLeaks ignores purely numeric original values with fewer digits (they collide with row numbers and amounts). */
  minLeakNeedleDigits: 5,
  /** findLeaks reports any plain number with at least this many digits, even without a token (e.g. a personal code). */
  minLeakPlainDigits: 8,
  /** findLeaks compares IBAN / account / card / phone / ATM values without separators from this many characters. */
  minLeakCompactLength: 6,

  /**
   * Words after which the next number is a reference number (REF_n), whatever its length:
   * "Invoice 2231", "Order #4821", "Contract no. 12-345", "Sąskaita Nr. 118". "#" counts as well.
   * Not a reference: a number next to a currency ("Invoice 500 EUR") or with a unit ("Order 2 pcs").
   */
  refKeywords: [
    "invoice", "inv", "order", "contract", "agreement", "reference", "ref", "receipt", "booking", "no", "nr",
    "sąskaita", "sąskaitos", "sąskaitą", "užsakymas", "užsakymo", "užsakymą", "sutartis", "sutarties", "sutartį",
  ],

  /** A full date after one of these words is a date of birth and is [REDACTED]. */
  birthKeywords: ["born", "dob", "birth", "birthday", "gimęs", "gimusi", "gim"],
  /** A full date this many years or more before the earliest transaction in the file is [REDACTED]. */
  maxDateAgeYears: 5,

  /** Product units on one word ("250mg", "36iu"): at most 4 digits. Matched case-insensitively. */
  unitPattern: `^\\d{1,4}${UNIT}$`,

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
    // An amount next to a currency code or symbol, kept as-is: "Loan 5000 EUR", "EUR 12000", "€5000",
    // "0.00012345 BTC". At most 7 digits before the decimal point, up to 8 after.
    currencyAmount:
      R`(?<![\p{L}\p{N}.,])(?<!\d${SEP})` +
      `(?:${CURRENCY} ?${NUMBER_7(R`[  .,]`, 8)}|${NUMBER_7(R`[  .,]`, 8)} ?${CURRENCY})` +
      END,
    // A quantity with a unit, kept as-is: "250mg", "2.5 ml", "1500 mg", "2 pcs" (at most 4 digits before
    // and 3 after the decimal point), and "x100", "100x", "× 100" (at most 3 digits).
    quantity:
      R`(?<![\p{L}\p{N}.,])(?<!\d${SEP})(?:\d{1,4}(?:[.,]\d{1,3})? ?${UNIT}|[x×] ?\d{1,3}|\d{1,3} ?[x×])` + END,
    // Other amounts kept as-is: with a decimal part ("45.20", "4,500.00", "1 234,56"), or one thousands
    // group without decimals ("4 500", "4,500"). At most 7 digits before the decimal point.
    amount:
      R`(?<![\p{L}\p{N}.,])(?:` +
      // With a decimal part: a list such as "45.20, 30.10" stays readable.
      R`(?<!\d${SEP})(?:` +
      R`(?:\d(?:[  ]\d{3}){2}|\d{1,3}[  ]\d{3})[.,]\d{1,2}` +
      R`|(?:\d(?:,\d{3}){2}|\d{1,3},\d{3})\.\d{1,2}` +
      R`|(?:\d(?:\.\d{3}){2}|\d{1,3}\.\d{3}),\d{1,2}` +
      R`|\d{1,7}[.,]\d{1,2})` +
      R`(?![\p{L}\p{N}]|${SEP}\d)` +
      // One thousands group without decimals: not next to more digits, even across ", ".
      R`|\d{1,3}[  .,]\d{3}(?![\p{L}\p{N}]|${SEP}{1,3}\d))`,
    // Phones: "+370 612 34567", "+44 (20) 7946 0958", or local "8 612 34567", "(0) 612-34567", "0612-34567".
    // 8-15 digits in groups separated by spaces, dashes or parentheses (never dots, so a decimal number
    // is never a phone). A local number starts with 0 or 8 and has at least one separator.
    phone:
      R`(?<![${WORD_CHAR}+])(?:\+\d(?:[\s()-]{0,2}\d){7,14}|(?<!\d[\s.,-])(?=\(|\d+[\s()-]\d)\(?[08]\)?(?:[\s()-]{0,2}\d){7,14})(?!\d)(?![.,]\d)(?!:\d)`,
    // Any other group of digit blocks split by separators ("390 010 100 01", "61,234,567",
    // "612 345-67") is one number: [REDACTED] when long enough. It never runs into a date, and after
    // a list separator such as ", " it stops before a decimal amount ("80 000, 45.20").
    digitRun:
      START +
      R`\d+(?:(?:${SEP_TIGHT}{1,3}|\s{1,2}|${SEP_TIGHT}{1,2}\s{1,2}(?!${DECIMAL_AMOUNT}))(?!${DATE})\d+)+` +
      END,
  },
});

export type MaskConfig = typeof maskConfig;
