export type Direction = "IN" | "OUT";

export type PaymentStatus = "accepted" | "rejected" | "in_progress";

export type Transaction = {
  /**
   * Record number in the CSV file (header is 1, first data row is 2). This equals
   * the file line unless a quoted field contains a line break.
   */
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

export type FlagId = "F1" | "F2" | "F3" | "F4" | "F5";

export type Severity = "red" | "yellow";

/** How an F1 transaction is described in its reason. */
export type CountryRiskKind = "ATM withdrawal" | "IN transfer" | "IN payment" | "OUT transfer" | "OUT payment";

/**
 * Parameters of each flag reason template: only numbers, row numbers, validated ISO codes, fixed
 * words and configured keywords. The reason text is rendered from them (lib/flags.ts renderReason).
 */
export type ReasonParamsByTemplate = {
  /** F1 */
  "country-risk": { kind: CountryRiskKind; amount: number; currency: string; country: string; risk: Severity };
  /** F2; `country` and `risk` are null when the OUT country is not a risk country. */
  "pass-through": {
    outAmount: number;
    currency: string;
    outRow: number;
    percent: number;
    inAmount: number;
    windowDays: number;
    inRows: number[];
    country: string | null;
    risk: Severity | null;
  };
  /** F3 */
  "many-small-inbound": { payers: number; maxAmount: number; currency: string; windowDays: number };
  /** F4 */
  "not-accepted": { direction: Direction; amount: number; currency: string; status: "rejected" | "in_progress" };
  /** F5 */
  keyword: { keywords: string[] };
};

export type ReasonTemplate = keyof ReasonParamsByTemplate;

/** A reason template id with its parameters. */
export type FlagReason = {
  [T in ReasonTemplate]: { reasonTemplate: T; reasonParams: ReasonParamsByTemplate[T] };
}[ReasonTemplate];

export type Flag = FlagReason & {
  id: FlagId;
  severity: Severity;
  /** Short human-readable sentence with the numbers behind the flag, rendered from the template. */
  reason: string;
  /** Row numbers (see Transaction.rowNumber) of the transactions that triggered the flag. */
  rowNumbers: number[];
  /** Counterparty the flag belongs to, or null for account-level flags (F3). */
  counterpartyKey: string | null;
  /** F5 only: the keywords that matched in the payment description. */
  keywords?: string[];
};

export type OverallRisk = "High" | "Medium" | "Low";

/** A transaction together with all transaction-level flags raised on it. */
export type FlagRow = {
  rowNumber: number;
  flags: Flag[];
  tx: Transaction | undefined;
};

/** All transactions that have a flag of one type (e.g. "Keyword"). */
export type FlagSection = {
  id: FlagId;
  label: string;
  /** Highest severity among the flags in this section. */
  severity: Severity;
  rows: FlagRow[];
  /** What matched, most frequent first (keywords, countries, counterparties, statuses). */
  breakdown: { label: string; count: number }[];
};

/** Amounts per currency code, e.g. { EUR: 1234.5 }. No currency conversion. */
export type CurrencyTotals = Record<string, number>;

export type CounterpartySummary = {
  /** Normalized IBAN/account number, or the trimmed lowercase name. */
  key: string;
  /** First non-empty name as written in the file. */
  name: string;
  country: string;
  paymentTypes: string[];
  /** Counts and totals use accepted transactions only. */
  inCount: number;
  inTotals: CurrencyTotals;
  outCount: number;
  outTotals: CurrencyTotals;
  firstDate: Date | null;
  lastDate: Date | null;
  flags: Flag[];
};

export type Summary = {
  counterparties: CounterpartySummary[];
  /** Overall totals, accepted transactions only. */
  totals: {
    inCount: number;
    inTotals: CurrencyTotals;
    outCount: number;
    outTotals: CurrencyTotals;
  };
  /** Rejected and in-progress transactions, excluded from all totals. */
  excluded: Transaction[];
  /** Flags that belong to the whole account rather than one counterparty. */
  accountFlags: Flag[];
};

export type RiskLevel = "" | "low" | "medium" | "high";

/** The client profile the analyst types in. `riskLevel` is an empty string when "not set". */
export type ClientProfile = {
  businessActivity: string;
  riskLevel: RiskLevel;
  country: string;
};
