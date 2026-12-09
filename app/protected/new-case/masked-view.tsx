"use client";

// Shows exactly what is sent to AI: the masked case. Masking and the leak check run in
// lib/ai-view.ts; the token map (token -> real value) never leaves it. Only the clean state shows the
// "Send to AI" panel (narrative-panel.tsx), which sends safe.body and nothing else. Nothing is stored.

import { Component, useMemo, useState, type ReactNode } from "react";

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
import { buildAiView, errorTypeOf, logMaskingError, type LeakPlace } from "@/lib/ai-view";
import { flagLabel } from "@/lib/flags";
import { NarrativePanel } from "./narrative-panel";
import { genericCounterpartyNames, REDACTED, type AiPayload, type MaskedFlag, type TokenKind } from "@/lib/mask";
import type { ClientProfile, CurrencyTotals, Severity, Summary, Transaction } from "@/lib/types";

/** One line per token type; a Record, so a token type added to lib/mask.ts must be described here. */
const LEGEND: Record<TokenKind, string> = {
  PERSON: "Person name",
  COMPANY: "Company name (with a company form)",
  PARTY: "Other name, e.g. a shop",
  IBAN: "IBAN",
  ACCOUNT: "Account number that is not an IBAN",
  ATM: "ATM ID",
  CARD: "Card number",
  EMAIL: "Email address",
  PHONE: "Phone number",
  REF: "Invoice, order or contract number",
};

const SEVERITY_BADGE: Record<Severity, string> = {
  red: "border-red-300 bg-red-100 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
  yellow:
    "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
};

const TRANSACTION_LIMIT = 200;
const COUNTERPARTY_LIMIT = 50;
const LEAK_PLACE_LIMIT = 50;

const formatAmount = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const formatTotals = (totals: CurrencyTotals) =>
  Object.entries(totals)
    .map(([currency, amount]) => `${currency} ${formatAmount(amount)}`)
    .join(", ") || "-";

/** Dates are shown exactly as they are in the payload (YYYY-MM-DD or YYYY-MM-DDTHH:mm). */
const formatDate = (d: string | null) => d ?? "-";

const mono = "font-mono text-xs";

const BANNER = {
  ok: "border-l-green-500 bg-green-50 text-green-900 dark:bg-green-950/30 dark:text-green-200",
  failed: "border-l-red-500 bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200",
};

function MaskingFailed({ errorType }: { errorType: string }) {
  return (
    <div role="status" className={`rounded-md border-l-4 p-3 text-sm font-medium ${BANNER.failed}`}>
      Masking failed ({errorType}) – nothing can be sent to AI
    </div>
  );
}

/**
 * Catches errors while this tab renders, so a failure here never removes the Original tab or the
 * loaded analysis. Only the error type is kept, never its message (it could contain data). A new
 * upload (a different `resetKey`) clears the error.
 */
class MaskedViewBoundary extends Component<{ children: ReactNode; resetKey: unknown }, { errorType: string | null }> {
  state = { errorType: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { errorType: errorTypeOf(error) };
  }

  componentDidCatch(error: unknown) {
    logMaskingError(error);
  }

  componentDidUpdate(prev: { resetKey: unknown }) {
    if (prev.resetKey !== this.props.resetKey && this.state.errorType !== null) this.setState({ errorType: null });
  }

  render() {
    return this.state.errorType ? <MaskingFailed errorType={this.state.errorType} /> : this.props.children;
  }
}

type MaskedViewProps = {
  transactions: Transaction[];
  summary: Summary;
  /** The client profile as typed; only its masked form is shown. */
  profile: ClientProfile;
  /** Fixed messages from the parser (ParseResult.aiBlockedReasons): when any, nothing is masked or shown. */
  blockedReasons: string[];
  /** Passed to NarrativePanel: whether a draft with edits is on screen. */
  onDraftEdited: (edited: boolean) => void;
  /** Passed to NarrativePanel: a draft was requested. */
  onDraftSend: () => void;
  /** Passed to NarrativePanel: a new draft is being written over an old one. */
  onResendingChange: (resending: boolean) => void;
};

export function MaskedView(props: MaskedViewProps) {
  return (
    <MaskedViewBoundary resetKey={props.transactions}>
      <MaskedViewContent {...props} />
    </MaskedViewBoundary>
  );
}

function MaskedViewContent({ transactions, summary, profile, blockedReasons, onDraftEdited, onDraftSend, onResendingChange }: MaskedViewProps) {
  const [showJson, setShowJson] = useState(false);
  // Fail closed: only the "clean" state carries a payload (see lib/ai-view.ts).
  const view = useMemo(
    () => buildAiView(transactions, summary, profile, blockedReasons),
    [transactions, summary, profile, blockedReasons],
  );
  // Raw names for the note below; computed separately so they are never next to the payload.
  const genericNames = useMemo(() => genericCounterpartyNames(transactions), [transactions]);

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        This is the masked data that is sent to AI when you click Send to AI below. Names, account numbers and other
        identifiers are replaced with tokens in this browser; the real values never leave it.
      </p>

      {view.status === "blocked" ? (
        <div role="status" className={`rounded-md border-l-4 p-3 text-sm ${BANNER.failed}`}>
          <p className="font-medium">What AI sees is blocked – nothing can be sent to AI</p>
          <ul className="mt-1 list-disc pl-5">
            {view.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <p className="mt-1">Fix the column header in the file and load it again.</p>
        </div>
      ) : view.status === "error" ? (
        <MaskingFailed errorType={view.errorType} />
      ) : view.status === "leaks" ? (
        <LeakReport leakCount={view.leakCount} places={view.places} />
      ) : (
        <div role="status" className={`rounded-md border-l-4 p-3 text-sm font-medium ${BANNER.ok}`}>
          No known identifiers found in the AI payload
          <span className="block font-normal">
            Descriptions are reduced to allowed words; everything else is {REDACTED}.
          </span>
        </div>
      )}

      {(view.status === "clean" || view.status === "leaks") && genericNames.length > 0 && (
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Not sent to AI:</span> these counterparty names are generic payment terms: they are masked in the counterparty fields but kept
          where the same words appear in descriptions: {genericNames.join(", ")}.
        </p>
      )}

      <Legend />

      {view.status === "clean" && (
        <>
          <div>
            <Button variant="outline" size="sm" onClick={() => setShowJson((v) => !v)}>
              {showJson ? "Show table" : "Show raw JSON"}
            </Button>
          </div>
          {showJson ? (
            <pre className="max-h-[32rem] overflow-auto rounded-md border bg-muted/40 p-3 text-xs">
              {JSON.stringify(view.masked, null, 2)}
            </pre>
          ) : (
            <MaskedTables masked={view.masked} />
          )}
          <NarrativePanel
            view={view}
            transactions={transactions}
            onEditedChange={onDraftEdited}
            onSend={onDraftSend}
            onResendingChange={onResendingChange}
          />
        </>
      )}
    </div>
  );
}

/** Where the leak check found original values: rows, fields and types, never the values. */
function LeakReport({ leakCount, places }: { leakCount: number; places: LeakPlace[] }) {
  return (
    <div role="status" className={`rounded-md border-l-4 p-3 text-sm ${BANNER.failed}`}>
      <p className="font-medium">
        Leak check failed: {leakCount} {leakCount === 1 ? "value" : "values"}
      </p>
      <p>The payload is hidden and must not be sent. Found in:</p>
      <ul className="mt-1 list-disc pl-5">
        {places.slice(0, LEAK_PLACE_LIMIT).map((p, i) => (
          <li key={i}>
            {p.rows.length > 0 ? `${p.rows.length === 1 ? "Row" : "Rows"} ${p.rows.join(", ")}` : "Summary"} · {p.field} ·{" "}
            <span className={mono}>{p.kinds.join(", ")}</span>
          </li>
        ))}
      </ul>
      {places.length > LEAK_PLACE_LIMIT && <p className="mt-1">+{places.length - LEAK_PLACE_LIMIT} more</p>}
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
          {(Object.entries(LEGEND) as [TokenKind, string][]).map(([kind, meaning]) => (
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

function MaskedTables({ masked }: { masked: AiPayload }) {
  const { profile, transactions, summary, flags } = masked;
  const counterparties = summary.counterparties.slice(0, COUNTERPARTY_LIMIT);

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Client profile</h3>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">Risk level</dt>
          <dd className={mono}>{profile.riskLevel || "-"}</dd>
          <dt className="text-muted-foreground">Country</dt>
          <dd className={mono}>{profile.country || "-"}</dd>
          <dt className="text-muted-foreground">Business activity</dt>
          <dd className={`${mono} whitespace-pre-wrap`}>{profile.businessActivity || "-"}</dd>
        </dl>
      </section>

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
