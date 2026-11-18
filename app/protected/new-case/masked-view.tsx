"use client";

// Shows exactly what would be sent to AI later: the masked case. The token map
// (token -> real value) stays inside the useMemo below. It is never rendered,
// stored, or sent anywhere. No network calls are made here.

import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { computeFlags, flagLabel } from "@/lib/flags";
import { checkLeaks, maskCase, REDACTED, type LeakKind, type MaskedCase, type MaskedFlag, type TokenKind } from "@/lib/mask";
import type { CurrencyTotals, Severity, Summary, Transaction } from "@/lib/types";

const LEGEND: { kind: TokenKind; meaning: string }[] = [
  { kind: "PERSON", meaning: "Person name" },
  { kind: "COMPANY", meaning: "Company name (with a company form)" },
  { kind: "PARTY", meaning: "Other name, e.g. a shop" },
  { kind: "IBAN", meaning: "IBAN" },
  { kind: "ACCOUNT", meaning: "Account number that is not an IBAN" },
  { kind: "ATM", meaning: "ATM ID" },
  { kind: "CARD", meaning: "Card number" },
  { kind: "EMAIL", meaning: "Email address" },
  { kind: "PHONE", meaning: "Phone number" },
  { kind: "REF", meaning: "Invoice, order or contract number" },
];

const SEVERITY_BADGE: Record<Severity, string> = {
  red: "border-red-300 bg-red-100 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
  yellow:
    "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
};

const TRANSACTION_LIMIT = 200;
const COUNTERPARTY_LIMIT = 50;

const formatAmount = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const formatTotals = (totals: CurrencyTotals) =>
  Object.entries(totals)
    .map(([currency, amount]) => `${currency} ${formatAmount(amount)}`)
    .join(", ") || "-";

const formatDate = (d: Date | null) =>
  d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16).replace("T", " ").replace(" 00:00", "") : "-";

const mono = "font-mono text-xs";

type Check =
  | { status: "ok"; masked: MaskedCase; leakCount: number; leakTypes: LeakKind[]; ordinaryNames: string[] }
  | { status: "error" };

const BANNER = {
  ok: "border-l-green-500 bg-green-50 text-green-900 dark:bg-green-950/30 dark:text-green-200",
  failed: "border-l-red-500 bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200",
};

export function MaskedView({ transactions, summary }: { transactions: Transaction[]; summary: Summary }) {
  const [showJson, setShowJson] = useState(false);

  const check = useMemo((): Check => {
    // Fail closed: if masking or the leak check throws, nothing is shown and nothing can be sent.
    try {
      const { masked, tokenMap, ordinaryNames } = maskCase(transactions, summary, computeFlags(transactions));
      // Last check, on the exact object that would be sent.
      const { values, kinds } = checkLeaks(masked, tokenMap);
      // The token map is not returned from here, so nothing below can read the real values.
      return { status: "ok", masked, leakCount: values.length, leakTypes: kinds, ordinaryNames };
    } catch {
      return { status: "error" };
    }
  }, [transactions, summary]);

  const failed = check.status === "error" || check.leakCount > 0;

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        This is the masked data that would be sent to AI. Names, account numbers and other identifiers are replaced
        with tokens in this browser; the real values never leave it.
      </p>

      <div role="status" className={`rounded-md border-l-4 p-3 text-sm font-medium ${failed ? BANNER.failed : BANNER.ok}`}>
        {check.status === "error" ? (
          "Masking failed – nothing can be sent to AI"
        ) : check.leakCount > 0 ? (
          <>
            Leak check failed: {check.leakCount} {check.leakCount === 1 ? "value" : "values"}
            <span className="block font-normal">
              Affected token types: {check.leakTypes.join(", ")}. The payload is hidden and must not be sent.
            </span>
          </>
        ) : (
          <>
            No known identifiers found in the AI payload
            <span className="block font-normal">
              Descriptions are reduced to allowed words; everything else is {REDACTED}.
            </span>
          </>
        )}
      </div>

      {check.status === "ok" && check.ordinaryNames.length > 0 && (
        <p className="text-sm text-muted-foreground">
          These counterparty names are ordinary words: they are masked in the counterparty fields but kept where the
          same words appear in descriptions: {check.ordinaryNames.join(", ")}.
        </p>
      )}

      <Legend />

      {check.status === "ok" && !failed && (
        <>
          <div>
            <Button variant="outline" size="sm" onClick={() => setShowJson((v) => !v)}>
              {showJson ? "Show table" : "Show raw JSON"}
            </Button>
          </div>
          {showJson ? (
            <pre className="max-h-[32rem] overflow-auto rounded-md border bg-muted/40 p-3 text-xs">
              {JSON.stringify(check.masked, null, 2)}
            </pre>
          ) : (
            <MaskedTables masked={check.masked} />
          )}
        </>
      )}
    </div>
  );
}

function Legend() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">Token types</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {LEGEND.map(({ kind, meaning }) => (
            <div key={kind} className="flex items-baseline gap-2">
              <dt className={`${mono} font-semibold`}>{kind}_n</dt>
              <dd className="text-muted-foreground">{meaning}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

function MaskedTables({ masked }: { masked: MaskedCase }) {
  const { transactions, summary, flags } = masked;
  const counterparties = summary.counterparties.slice(0, COUNTERPARTY_LIMIT);

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Flags ({flags.length})</h3>
        {flags.length === 0 ? (
          <p className="text-sm text-muted-foreground">No flags were raised.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {flags.map((f, i) => (
              <MaskedFlagItem key={i} flag={f} />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Counterparties ({summary.counterparties.length})</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Counterparty</TableHead>
              <TableHead>Country</TableHead>
              <TableHead>Types</TableHead>
              <TableHead>IN</TableHead>
              <TableHead>OUT</TableHead>
              <TableHead>First</TableHead>
              <TableHead>Last</TableHead>
              <TableHead>Flags</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {counterparties.map((cp, i) => (
              <TableRow key={i}>
                <TableCell className={mono}>{cp.name || cp.key}</TableCell>
                <TableCell>{cp.country || "-"}</TableCell>
                <TableCell>{cp.paymentTypes.join(", ") || "-"}</TableCell>
                <TableCell>
                  {cp.inCount} · {formatTotals(cp.inTotals)}
                </TableCell>
                <TableCell>
                  {cp.outCount} · {formatTotals(cp.outTotals)}
                </TableCell>
                <TableCell>{formatDate(cp.firstDate)}</TableCell>
                <TableCell>{formatDate(cp.lastDate)}</TableCell>
                <TableCell>{cp.flags.length}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {summary.counterparties.length > COUNTERPARTY_LIMIT && (
          <p className="text-sm text-muted-foreground">
            Showing the first {COUNTERPARTY_LIMIT}. Use &quot;Show raw JSON&quot; to see everything.
          </p>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Transactions ({transactions.length})</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Row</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Dir</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Counterparty</TableHead>
              <TableHead>IBAN / account</TableHead>
              <TableHead>Country</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {transactions.slice(0, TRANSACTION_LIMIT).map((t) => (
              <TableRow key={t.rowNumber}>
                <TableCell>{t.rowNumber}</TableCell>
                <TableCell className="whitespace-nowrap">{formatDate(t.date)}</TableCell>
                <TableCell>{t.direction}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatAmount(t.amount)} {t.currency}
                </TableCell>
                <TableCell className={mono}>{t.counterpartyName || "-"}</TableCell>
                <TableCell className={mono}>{t.counterpartyIban ?? "-"}</TableCell>
                <TableCell>{t.counterpartyCountry || "-"}</TableCell>
                <TableCell>{t.paymentType || "-"}</TableCell>
                <TableCell className="whitespace-pre-wrap">{t.paymentDesc || "-"}</TableCell>
                <TableCell>{t.paymentStatus}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {transactions.length > TRANSACTION_LIMIT && (
          <p className="text-sm text-muted-foreground">
            Showing the first {TRANSACTION_LIMIT} of {transactions.length}. Use &quot;Show raw JSON&quot; to see
            everything.
          </p>
        )}
      </section>
    </div>
  );
}

function MaskedFlagItem({ flag }: { flag: MaskedFlag }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-sm">
      <Badge variant="outline" className={SEVERITY_BADGE[flag.severity]}>
        {flagLabel(flag)}
      </Badge>
      <span>{flag.reason}</span>
      <span className="text-muted-foreground">
        (rows {flag.rowNumbers.join(", ")}
        {flag.counterpartyKey ? <>, <span className={mono}>{flag.counterpartyKey}</span></> : null})
      </span>
    </li>
  );
}
