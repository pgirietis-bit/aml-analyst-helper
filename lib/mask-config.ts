// Lists, limits and patterns used by lib/mask.ts. Change them here without
// touching the masking logic. Patterns are regex sources (compiled with the
// "iu" flags in mask.ts); they are strings so they work with the ES2017 target.

const R = String.raw;

/** Letters, digits and "_" – a match next to one of these is not a whole word. */
export const WORD_CHAR = R`\p{L}\p{N}_`;

export const maskConfig = {
  /** A name containing one of these as a whole word is a COMPANY. Matched case-insensitively. */
  companyForms: [
    "UAB", "MB", "SIA", "OÜ", "OU", "Ltd", "Ltd.", "Limited", "GmbH", "LLC", "LLP", "PLC", "Inc", "Inc.",
    "Corp", "Corp.", "s.r.o.", "sro", "Sp. z o.o.", "Sp. z o. o.", "SARL", "B.V.", "BV", "JSC", "OOO", "AG", "Oy",
  ],
  /** Short forms that are also ordinary words or names, so only the exact (upper-case) spelling counts. */
  companyFormsCaseSensitive: ["AS", "AB", "SA", "OY", "SRL", "SpA", "NV"],

  /** Values shorter than this are matched as whole words only (in text and in findLeaks). */
  minSubstringLength: 4,
  /** A word of a PERSON name is masked on its own in text when it has at least this many letters. */
  minNamePartLength: 3,

  /** A personal code has exactly this many digits. */
  personalCodeDigits: 11,
  /** A standalone digit sequence of at least this length is masked as ACCOUNT. */
  minAccountDigits: 8,

  /** Words that introduce a reference number: "Invoice 2231", "Order #4821", "Contract no. A-12". */
  refKeywords: [
    "invoice", "inv", "order", "contract", "agreement", "reference", "ref", "receipt", "booking",
  ],

  patterns: {
    email: R`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`,
    ibanCompact: R`(?<![${WORD_CHAR}])[a-z]{2}\d{2}[a-z0-9]{10,30}(?![${WORD_CHAR}])`,
    ibanSpaced: R`(?<![${WORD_CHAR}])[a-z]{2}\d{2}(?: ?[a-z0-9]{4}){3,7}(?: ?[a-z0-9]{1,3})?(?![${WORD_CHAR}])`,
    // 13-19 digits, plain or in groups separated by a space or "-". Dates (2026-08-02) never match.
    card:
      R`(?<!\d)(?<!\d[.,])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){3}(?:[ -]?\d{1,3})?|\d{4}(?:[ -]\d{4}){2}[ -]\d{1,3}|\d{4}[ -]\d{6}[ -]\d{4,5})(?![\d]|[.,]\d)`,
    // International numbers: "+370 612 34567", "+44 (20) 7946 0958".
    phone: R`(?<![${WORD_CHAR}+])\+\d{1,3}[\s().-]?\d(?:[\s().-]?\d){6,12}(?!\d)`,
  },
};

export type MaskConfig = typeof maskConfig;
