import type { CaseInsights, RedFlag } from "../case-insights";
import type { KnownData } from "../narrative/citations";

type Options = {
  rows?: number[];
  tokens?: string[];
  flags?: { label: string; rowNumbers: number[] }[];
  major?: RedFlag | null;
  minor?: RedFlag | null;
  cardRows?: number[];
  /** Rows that are not accepted. */
  rejected?: number[];
  /** ATM rows (`isAtm`). */
  atmRows?: number[];
  /** Incoming rows; all others are OUT. */
  incoming?: number[];
  /** Counterparty tokens by row number. */
  rowTokens?: Record<number, string[]>;
  insights?: Partial<CaseInsights>;
};

const NO_COUNTRIES = { countryCount: 0, byCurrency: [], unknownCount: 0, invalidCount: 0 };

/** The data a draft is checked against, for tests. Without options: no flags, no card rows and no ATM rows. */
export function knownData(o: Options = {}): KnownData {
  const rows = o.rows ?? [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  return {
    rowNumbers: new Set(rows),
    tokens: new Set(o.tokens ?? ["COMPANY_1", "PERSON_2", "IBAN_3"]),
    firedFlags: o.flags ?? [],
    rows: new Map(
      rows.map((r) => [
        r,
        {
          status: o.rejected?.includes(r) ? "rejected" : "accepted",
          direction: o.incoming?.includes(r) ? "IN" : "OUT",
          isAtm: o.atmRows?.includes(r) ?? false,
          tokens: o.rowTokens?.[r] ?? [],
        },
      ]),
    ),
    insights: {
      countries: { in: NO_COUNTRIES, out: NO_COUNTRIES },
      frequency: [],
      topCounterparties: { in: [], out: [] },
      redFlags: { major: o.major ?? null, minor: o.minor ?? null },
      cardWithdrawalRows: o.cardRows ?? [],
      ...o.insights,
    },
  };
}
