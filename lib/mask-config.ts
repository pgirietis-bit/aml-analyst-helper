// Lists, limits and patterns used by lib/mask.ts. Change them here without
// touching the masking logic. Patterns are regex sources compiled in mask.ts with
// the "u" flag (case-sensitive). They are kept as strings because TypeScript checks
// regex literals against the ES2017 target and rejects lookbehind and \p{...}.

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

/** English month names and abbreviations; full names first so "January" is not cut to "Jan". */
const MONTHS = [
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december", "sept", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
/** "jan" -> "[Jj][Aa][Nn]": the detector regex is case-sensitive (IBANs must be upper case). */
const anyCase = (w: string) => [...w].map((c) => `[${c.toUpperCase()}${c}]`).join("");
const MONTH = `(?:${MONTHS.map(anyCase).join("|")})\\.?`;
const DAY = R`(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?`;
const YEAR = R`(?:19|20)\d{2}`;

/** A date as kept in descriptions (see patterns.date). */
const DATE =
      START +
      R`(?:\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?Z?)?` +
      R`|(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:19|20)\d{2}(?: (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?` +
      R`|(?:19|20)\d{2}/(?:0[1-9]|1[0-2])/(?:0[1-9]|[12]\d|3[01])` +
      `|${DAY}[ .-]?${MONTH}[ ,.-]+${YEAR}` +
      `|${MONTH} ${DAY},? ${YEAR}` +
      `|${MONTH}[ ,]+${YEAR})` +
      END;

/** An amount with a decimal part, which a run of digit groups must not swallow ("80 000, 45.20"). */
const DECIMAL_AMOUNT = R`\d+[.,]\d{1,2}(?![\p{L}\p{N}]|${SEP}\d)`;

export const maskConfig = {
  /** A name containing one of these as a whole word is a COMPANY. Matched case-insensitively. */
  companyForms: [
    "UAB", "MB", "SIA", "OÜ", "OU", "Ltd", "Ltd.", "Limited", "GmbH", "LLC", "LLP", "PLC", "Inc", "Inc.",
    "Corp", "Corp.", "s.r.o.", "sro", "Sp. z o.o.", "Sp. z o. o.", "SARL", "B.V.", "BV", "JSC", "OOO", "AG", "Oy",
  ],
  /** Short forms that are also ordinary words or names, so only the exact (upper-case) spelling counts. */
  companyFormsCaseSensitive: ["AS", "AB", "SA", "OY", "SRL", "SpA", "NV"],

  /** In findLeaks, values shorter than this are matched as whole words only. */
  minSubstringLength: 4,
  /** A capitalised word (or hyphen / apostrophe piece) of a PERSON name gets the name's token on its own from this many letters. */
  minNamePartLength: 3,
  /** A capitalised word of a company's core name gets the company's token on its own from this many letters. */
  minCompanyWordLength: 4,

  /** Plain integers in a description with at most this many digits are kept ("2 pcs", "x 100"). */
  maxKeptIntegerDigits: 3,
  /** A group of digit blocks ("390 010 100 01", "61,234,567") with at least this many digits in total is [REDACTED]. */
  minRedactedDigitRun: 5,
  /** Characters that may split one number: space, tab, , . - – _ : ; * | / ( ). */
  digitSeparator: SEP,
  /** findLeaks ignores purely numeric original values with fewer digits (they collide with row numbers and amounts). */
  minLeakNeedleDigits: 5,
  /** findLeaks reports any plain number with at least this many digits, even without a token (e.g. a personal code). */
  minLeakPlainDigits: 8,

  /** Words that introduce a reference number: "Invoice 2231", "Order #4821", "Contract no. 12". */
  refKeywords: ["invoice", "inv", "order", "contract", "agreement", "reference", "ref", "receipt", "booking"],
  /** How many words after a reference keyword a number is still treated as the reference (REF_n). */
  refWindow: 3,

  /** Product units kept in descriptions: "250mg", "36iu", "40mcg", "x100", "10x". Matched on one word, case-insensitive. */
  unitPattern: R`^(?:\d{1,4}(?:mg|mcg|ug|g|kg|ml|l|iu|ui|cc|pcs|pc|tab|tabs|caps|amp|amps|x)|x\d{1,4})$`,

  /** Detectors run on the whole description before it is split into words. Order matters (see mask.ts). */
  patterns: {
    email: R`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`,
    // 2026-08-02, 2026-08-02 08:30[:00], 02.08.2026, 2/8/2026, 2026/08/02, and with a month name:
    // 15 Jan 2026, 15-Jan-2026, 3rd March, 2026, Jan 15, 2026, January 2026. Kept as-is (month names
    // such as "May" or "Jan" are names on their own and are [REDACTED] outside a date).
    date: DATE,
    // Upper-case country code, then groups of 4 separated by nothing, a space, "." or "-".
    iban: START + R`[A-Z]{2}\d{2}(?:[ .-]?[A-Z0-9]{4}){2,7}(?:[ .-]?[A-Z0-9]{1,4})?` + END,
    // 13-19 digits, plain or in groups separated by a space or "-". Dates (2026-08-02) never match.
    card:
      R`(?<!\d)(?<!\d[.,])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){3}(?:[ -]?\d{1,3})?|\d{4}(?:[ -]\d{4}){2}[ -]\d{1,3}|\d{4}[ -]\d{6}[ -]\d{4,5})(?![\d]|[.,]\d)`,
    // Amounts kept as-is: with a decimal part ("45.20", "4,500.00", "1 234,56"), or one thousands group
    // without decimals ("4 500", "4,500"). Longer digit groups without decimals are not amounts here,
    // so "861 234 567" is treated as a phone number or one long number.
    amount:
      R`(?<![\p{L}\p{N}.,])(?:` +
      // With a decimal part: a list such as "45.20, 30.10" stays readable.
      R`(?<!\d${SEP})(?:\d{1,3}(?:[ \u00a0]\d{3})+[.,]\d{1,2}|\d{1,3}(?:,\d{3})+\.\d{1,2}|\d{1,3}(?:\.\d{3})+,\d{1,2}|\d+[.,]\d{1,2})` +
      R`(?![\p{L}\p{N}]|${SEP}\d)` +
      // One thousands group without decimals: not next to more digits, even across ", ".
      R`|\d{1,3}[ \u00a0.,]\d{3}(?![\p{L}\p{N}]|${SEP}{1,3}\d))`,
    // Phones: "+370 612 34567", "+44 (20) 7946 0958", or local "8 612 34567", "(0) 612-34567", "0612-34567".
    // 8-15 digits in groups separated by spaces, dashes, dots or parentheses. A local number starts with
    // 0 or 8 and has at least one separator; a plain digit run is handled word by word.
    phone:
      R`(?<![${WORD_CHAR}+])(?:\+\d(?:[\s().-]{0,2}\d){7,14}|(?<!\d[\s.,-])(?=\(|\d+[\s().-]\d)\(?[08]\)?(?:[\s().-]{0,2}\d){7,14})(?!\d)(?![.,]\d)(?!:\d)`,
    // Any other group of digit blocks split by separators ("390 010 100 01", "61,234,567",
    // "612 345-67"): one number, [REDACTED] when long enough. After a separator with a space it stops
    // before a date or a decimal amount ("80 000, 45.20"); punctuation alone always joins ("389,010,112,34").
    digitRun:
      START +
      R`\d+(?:(?:${SEP_TIGHT}{1,3}|${SEP}{0,2}\s${SEP}{0,2}(?!${DATE}|${DECIMAL_AMOUNT}))\d+)+` +
      END,
  },
};

export type MaskConfig = typeof maskConfig;
