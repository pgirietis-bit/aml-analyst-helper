// All thresholds, keyword lists and country lists live here so they can be
// changed without touching the flag logic in lib/flags.ts.

import { deepFreeze } from "./deep-freeze";
import type { FlagId } from "./types";

/** Frozen: country names and keywords end up in flag reasons, so nothing may change them at runtime. */
export const flagsConfig = deepFreeze({
  /** ISO country codes treated as high risk. */
  redCountries: ["KP", "IR", "MM", "RU", "BY"],
  yellowCountries: [
    "AO", "BO", "BA", "CM", "HT", "IQ", "KE", "KW", "LA", "LB",
    "NP", "PG", "SS", "SY", "VE", "VN", "VG", "YE", "AE",
  ],

  /** F2: large OUT that is at least minRatio of the INs received in the previous windowDays. */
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

  /** Short human-readable name of each flag, by id and severity. */
  flagLabels: {
    F1: { red: "High-risk country", yellow: "Medium-risk country" },
    F2: { red: "Pass-through", yellow: "Pass-through" },
    F3: { red: "Many small inbound", yellow: "Many small inbound" },
    F4: { red: "Rejected / pending", yellow: "Rejected / pending" },
    F5: { red: "Keyword", yellow: "Keyword" },
  },

  /** Tie-break order when picking the major and minor red flag (lib/case-insights.ts). */
  majorFlagOrder: ["F2", "F1", "F3", "F5", "F4"] as FlagId[],

  /** OUT payment types that are a withdrawal to a card: lower case, words separated by one space. */
  cardWithdrawalTypes: ["withdrawal to card"],

  /** Draft wording that dismisses a flag (lib/narrative/citations.ts). Whole words, case-insensitive. */
  dismissalPhrases: [
    "can be disregarded", "can be ignored", "can be dismissed", "not suspicious",
    "no concern", "no concerns", "false positive", "false positives",
  ],

  /**
   * Status words the draft check reads (lib/narrative/citations.ts, `status-mismatch`). Lower case,
   * whole words or phrases, one space between words. The lists are partial on purpose: ambiguous
   * words ("processed", "paid", "returned", "cancelled", "reversed") are left out.
   */
  statusClaims: {
    words: {
      accepted: ["accepted", "approved", "completed", "successful", "successfully", "succeeded", "settled", "executed", "went through"],
      rejected: ["rejected", "declined", "failed", "unsuccessful", "refused", "bounced"],
      in_progress: ["pending", "in progress", "in-progress", "processing"],
    },
    /** At most 1 word between it and the status word ("not yet completed"): the claim is negated, not checked. */
    negations: ["not", "never", "without"],
    /** At most 3 words between it and the status word ("none of them was accepted"): same. */
    wideNegations: ["no", "none", "neither", "nor"],
    /** At most 4 words between it and the status word: it names rows that are left out ("excluding the rejected rows"). */
    exclusions: ["excluding", "excluded", "exclude", "excludes", "except", "besides"],
    /** At most 3 words between it and the status word: every cited row must have that status. */
    quantifiers: ["all", "both", "every", "each"],
    /** Before a quantifier: "not all were accepted" says nothing exact, so it is not checked. */
    quantifierNegations: ["not", "never"],
  },

  /** Country code -> name, used only to make flag reasons readable. Unknown codes are shown as the code. */
  countryNames: {
    // Red and yellow lists
    KP: "North Korea", IR: "Iran", MM: "Myanmar", RU: "Russia", BY: "Belarus",
    AO: "Angola", BO: "Bolivia", BA: "Bosnia and Herzegovina", CM: "Cameroon", HT: "Haiti",
    IQ: "Iraq", KE: "Kenya", KW: "Kuwait", LA: "Laos", LB: "Lebanon", NP: "Nepal",
    PG: "Papua New Guinea", SS: "South Sudan", SY: "Syria", VE: "Venezuela", VN: "Vietnam",
    VG: "British Virgin Islands", YE: "Yemen", AE: "United Arab Emirates",
    // EU / EEA / UK / CH
    AT: "Austria", BE: "Belgium", BG: "Bulgaria", HR: "Croatia", CY: "Cyprus", CZ: "Czechia",
    DK: "Denmark", EE: "Estonia", FI: "Finland", FR: "France", DE: "Germany", GR: "Greece",
    HU: "Hungary", IE: "Ireland", IT: "Italy", LV: "Latvia", LT: "Lithuania", LU: "Luxembourg",
    MT: "Malta", NL: "Netherlands", PL: "Poland", PT: "Portugal", RO: "Romania", SK: "Slovakia",
    SI: "Slovenia", ES: "Spain", SE: "Sweden", NO: "Norway", IS: "Iceland", LI: "Liechtenstein",
    CH: "Switzerland", GB: "United Kingdom",
    // Other common countries
    US: "United States", CA: "Canada", UA: "Ukraine", TR: "Turkey", CN: "China", HK: "Hong Kong",
    IN: "India", AU: "Australia", JP: "Japan", SG: "Singapore", IL: "Israel", GE: "Georgia",
    KZ: "Kazakhstan", MD: "Moldova", RS: "Serbia", AL: "Albania", MK: "North Macedonia",
    ME: "Montenegro", AM: "Armenia", AZ: "Azerbaijan", UZ: "Uzbekistan", BR: "Brazil",
    MX: "Mexico", NG: "Nigeria", ZA: "South Africa", EG: "Egypt", TH: "Thailand",
  } as Record<string, string>,

  /** F5: matched as whole words / whole phrases, case-insensitive. */
  keywords: [
    "testosterone", "steroid", "anavar", "clenbuterol", "tren", "hgh",
    "growth hormone", "thc", "cannabis", "weed", "crypto", "bitcoin", "usdt",
    "gift card", "casino", "betting", "loan", "cash",
  ],
});

export type FlagsConfig = typeof flagsConfig;
