"use client";

// "Send to AI": the analyst confirms they reviewed What AI sees, the masked case (safe.body only) goes
// to /api/narrative, and the draft comes back with citation warnings. The draft is unmasked here,
// in the browser, and shown in an editable text box with the cited rows below it.

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { AiView } from "@/lib/ai-view";
import { citedRows, describeWarning, type CitationWarning } from "@/lib/narrative/citations";
import { sendNarrativeRequest } from "@/lib/send-narrative";
import type { Transaction } from "@/lib/types";

export const AI_LABEL = "AI-generated draft – review required. The analyst makes the final decision.";

type CleanView = Extract<AiView, { status: "clean" }>;

type Phase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "error"; message: string }
  | { kind: "done"; maskedDraft: string; text: string; warnings: CitationWarning[]; model: string };

type State = { view: CleanView; reviewed: boolean; phase: Phase; copied: boolean };

const fresh = (view: CleanView): State => ({ view, reviewed: false, phase: { kind: "idle" }, copied: false });

const formatAmount = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatDate = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ").replace(/ 00:00$/, "");

export function NarrativePanel({ view, transactions }: { view: CleanView; transactions: Transaction[] }) {
  const [state, setState] = useState<State>(() => fresh(view));
  // A new masked view (new file or a changed profile) clears the confirmation and any draft:
  // they belong to the data the analyst reviewed before.
  if (state.view !== view) setState(fresh(view));
  const { reviewed, phase, copied } = state;

  async function send() {
    const sentView = view;
    setState((s) => ({ ...s, phase: { kind: "sending" }, copied: false }));
    const result = await sendNarrativeRequest(sentView.safe);
    setState((s) => {
      // The data changed while the request was running: drop the answer.
      if (s.view !== sentView) return s;
      if (!result.ok) return { ...s, phase: { kind: "error", message: result.message } };
      return {
        ...s,
        phase: { kind: "done", maskedDraft: result.draft, text: sentView.unmask(result.draft), warnings: result.warnings, model: result.model },
      };
    });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setState((s) => ({ ...s, copied: true }));
    } catch {
      setState((s) => ({ ...s, copied: false }));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI narrative draft</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Only the masked data shown above is sent. The model is asked to cite row numbers for every statement; the
          server checks every citation.
        </p>

        <div className="flex items-start gap-2">
          <Checkbox
            id="reviewed"
            checked={reviewed}
            disabled={phase.kind === "sending"}
            onCheckedChange={(v) => setState((s) => ({ ...s, reviewed: v === true }))}
          />
          <Label htmlFor="reviewed" className="text-sm font-normal leading-snug">
            I have reviewed what AI sees and it contains no names, account numbers or other identifiers.
          </Label>
        </div>

        <div>
          <Button onClick={send} disabled={!reviewed || phase.kind === "sending"}>
            {phase.kind === "sending" ? "Drafting…" : phase.kind === "done" ? "Send to AI again" : "Send to AI"}
          </Button>
        </div>

        {phase.kind === "error" && (
          <p role="alert" className="text-sm text-destructive">
            {phase.message}
          </p>
        )}

        {phase.kind === "done" && (
          <DraftView
            phase={phase}
            copied={copied}
            transactions={transactions}
            onEdit={(text) => setState((s) => (s.phase.kind === "done" ? { ...s, phase: { ...s.phase, text }, copied: false } : s))}
            onCopy={copy}
          />
        )}
      </CardContent>
    </Card>
  );
}

function DraftView({
  phase,
  copied,
  transactions,
  onEdit,
  onCopy,
}: {
  phase: Extract<Phase, { kind: "done" }>;
  copied: boolean;
  transactions: Transaction[];
  onEdit: (text: string) => void;
  onCopy: (text: string) => void;
}) {
  const rows = citedRows(phase.maskedDraft);
  const byRow = new Map(transactions.map((t) => [t.rowNumber, t]));
  return (
    <div className="flex flex-col gap-4">
      <div role="note" className="rounded-md border-l-4 border-l-amber-500 bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        {AI_LABEL}
        <span className="block text-xs font-normal">Model: {phase.model}</span>
      </div>

      {phase.warnings.length > 0 ? (
        <div role="status" className="rounded-md border-l-4 border-l-red-500 bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950/30 dark:text-red-200">
          <p className="font-medium">Citation check: {phase.warnings.length} {phase.warnings.length === 1 ? "issue" : "issues"}</p>
          <ul className="mt-1 list-disc pl-5">
            {phase.warnings.map((w, i) => (
              <li key={i}>{describeWarning(w)}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div role="status" className="rounded-md border-l-4 border-l-green-500 bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950/30 dark:text-green-200">
          Citation check passed: every paragraph cites rows or counterparties that exist in the data.
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="draft">Draft (editable)</Label>
        <Textarea id="draft" rows={18} className="font-mono text-xs" value={phase.text} onChange={(e) => onEdit(e.target.value)} />
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => onCopy(phase.text)}>
            Copy
          </Button>
          {copied && <span className="text-xs text-muted-foreground">Copied</span>}
        </div>
      </div>

      <div className="grid gap-2">
        <h3 className="text-sm font-semibold">Rows cited in the AI draft ({rows.length})</h3>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">The draft cites no rows.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Row</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Direction</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Counterparty</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const t = byRow.get(row);
                  return t ? (
                    <TableRow key={row}>
                      <TableCell>{row}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(t.date)}</TableCell>
                      <TableCell>{t.direction}</TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatAmount(t.amount)} {t.currency}
                      </TableCell>
                      <TableCell>{t.counterpartyName || "-"}</TableCell>
                      <TableCell>{t.counterpartyCountry || "-"}</TableCell>
                      <TableCell>{t.paymentDesc || "-"}</TableCell>
                      <TableCell>{t.paymentStatus.replace("_", " ")}</TableCell>
                    </TableRow>
                  ) : (
                    <TableRow key={row}>
                      <TableCell>{row}</TableCell>
                      <TableCell colSpan={7} className="text-destructive">
                        Not in the data – the draft cites a row that does not exist.
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
