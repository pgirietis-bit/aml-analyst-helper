import { flagsConfig, type FlagsConfig } from "./flags-config";
import { computeFlags, counterpartyKey } from "./flags";
import type { CounterpartySummary, CurrencyTotals, Summary, Transaction } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

function addTo(totals: CurrencyTotals, currency: string, amount: number) {
  totals[currency] = (totals[currency] ?? 0) + amount;
}

function roundTotals(totals: CurrencyTotals): CurrencyTotals {
  return Object.fromEntries(Object.entries(totals).map(([c, v]) => [c, round2(v)]));
}

export function buildCounterpartySummary(
  transactions: Transaction[],
  config: FlagsConfig = flagsConfig,
): Summary {
  const flags = computeFlags(transactions, config);
  const groups = new Map<string, CounterpartySummary>();
  const totals = { inCount: 0, inTotals: {} as CurrencyTotals, outCount: 0, outTotals: {} as CurrencyTotals };
  const excluded: Transaction[] = [];

  for (const t of transactions) {
    const key = counterpartyKey(t);
    let cp = groups.get(key);
    if (!cp) {
      cp = {
        key,
        name: "",
        country: "",
        paymentTypes: [],
        inCount: 0,
        inTotals: {},
        outCount: 0,
        outTotals: {},
        firstDate: null,
        lastDate: null,
        flags: [],
      };
      groups.set(key, cp);
    }

    if (cp.name === "" && t.counterpartyName !== "") cp.name = t.counterpartyName;
    if (cp.country === "" && t.counterpartyCountry !== "") cp.country = t.counterpartyCountry;
    if (t.paymentType !== "" && !cp.paymentTypes.includes(t.paymentType)) cp.paymentTypes.push(t.paymentType);

    if (t.paymentStatus !== "accepted") {
      excluded.push(t);
      continue;
    }

    if (t.direction === "IN") {
      cp.inCount++;
      addTo(cp.inTotals, t.currency, t.amount);
      totals.inCount++;
      addTo(totals.inTotals, t.currency, t.amount);
    } else {
      cp.outCount++;
      addTo(cp.outTotals, t.currency, t.amount);
      totals.outCount++;
      addTo(totals.outTotals, t.currency, t.amount);
    }
    if (!cp.firstDate || t.date < cp.firstDate) cp.firstDate = t.date;
    if (!cp.lastDate || t.date > cp.lastDate) cp.lastDate = t.date;
  }

  const counterparties = [...groups.values()].map((cp) => ({
    ...cp,
    name: cp.name === "" ? cp.key : cp.name,
    inTotals: roundTotals(cp.inTotals),
    outTotals: roundTotals(cp.outTotals),
    flags: flags.filter((f) => f.counterpartyKey === cp.key),
  }));

  return {
    counterparties,
    totals: {
      ...totals,
      inTotals: roundTotals(totals.inTotals),
      outTotals: roundTotals(totals.outTotals),
    },
    excluded,
    accountFlags: flags.filter((f) => f.counterpartyKey === null),
  };
}
