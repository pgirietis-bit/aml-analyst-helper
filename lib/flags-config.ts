// All thresholds, keyword lists and country lists live here so they can be
// changed without touching the flag logic in lib/flags.ts.

export const flagsConfig = {
  /** ISO country codes treated as high risk. */
  redCountries: ["KP", "IR", "MM", "RU", "BY"],
  yellowCountries: [
    "AO", "BO", "BA", "CM", "HT", "IQ", "KE", "KW", "LA", "LB",
    "NP", "PG", "SS", "SY", "VE", "VN", "VG", "YE", "AE",
  ],

  /** F2: large OUT shortly after IN of a similar amount. */
  passThrough: {
    windowDays: 3,
    minOutAmount: 500,
    minRatio: 0.9,
  },

  /** F3: many different payers sending small amounts. */
  manySmallInbound: {
    windowDays: 30,
    maxAmount: 500,
    yellowPayers: 10,
    redPayers: 20,
  },

  /** F5: matched as whole words / whole phrases, case-insensitive. */
  keywords: [
    "testosterone", "steroid", "anavar", "clenbuterol", "tren", "hgh",
    "growth hormone", "thc", "cannabis", "weed", "crypto", "bitcoin", "usdt",
    "gift card", "casino", "betting", "loan", "cash",
  ],
};

export type FlagsConfig = typeof flagsConfig;
