"use client";

// "Send to AI": the analyst confirms they reviewed What AI sees, the masked case (safe.body only) goes
// to /api/narrative, and the draft comes back with citation warnings. The draft is unmasked here,
// in the browser, and shown with numbered sources; a clicked number opens the rows behind it.
// The analyst's edits stay in this component: they are never sent, stored or logged.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { AiView } from "@/lib/ai-view";
import { describeWarning, type CitationWarning } from "@/lib/narrative/citations";
import { finishSend, freshState, isResending, startSend, toOutcome, type Done, type PanelState } from "@/lib/narrative/panel-state";
import {
  citeCounts,
  copyWithSources,
  counterpartySource,
  describeSource,
  MAX_SHOWN_WARNINGS,
  parseMarked,
  plainCopy,
  sourceRows,
  STRAY_NUMBERS_WARNING,
  toBlocks,
  writeToClipboard,
  type Block,
  type CounterpartyTotals,
  type Source,
} from "@/lib/narrative/sources";
import { sendNarrativeRequest } from "@/lib/send-narrative";
import type { CurrencyTotals, Transaction } from "@/lib/types";

import { ConfirmBar } from "./confirm-bar";

export const AI_LABEL = "AI-generated draft – review required. The analyst makes the final decision.";

type CleanView = Extract<AiView, { status: "clean" }>;

const formatAmount = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatDate = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ").replace(/ 00:00$/, "");
const formatTotals = (totals: CurrencyTotals) =>
  Object.entries(totals)
    .map(([currency, total]) => `${formatAmount(total)} ${currency}`)
    .join(", ");

export function NarrativePanel({
  view,
  transactions,
  onEditedChange,
  onSend,
  onResendingChange,
}: {
  view: CleanView;
  transactions: Transaction[];
  /** Tells the page whether a draft with edits is on screen, so it can ask before clearing it. */
  onEditedChange: (edited: boolean) => void;
  /** A draft was requested: a question the page still has open no longer applies. */
  onSend: () => void;
  /** Tells the page when to lock its inputs: a change then would be lost or would drop the new draft. */
  onResendingChange: (resending: boolean) => void;
}) {
  const [state, setState] = useState<PanelState<CleanView>>(() => freshState(view));
  // A new masked view (new file or a changed profile) clears the confirmation and any draft:
  // they belong to the data the analyst reviewed before.
  if (state.view !== view) setState(freshState(view));
  const { reviewed, done, sending, error, confirming } = state;

  const edited = done?.edited ?? false;
  useEffect(() => {
    onEditedChange(edited);
    return () => onEditedChange(false);
  }, [edited, onEditedChange]);

  const resending = isResending(state);
  useEffect(() => {
    onResendingChange(resending);
    return () => onResendingChange(false);
  }, [resending, onResendingChange]);

  const updateDone = useCallback((change: (done: Done) => Partial<Done>) => {
    setState((s) => (s.done ? { ...s, done: { ...s.done, ...change(s.done) } } : s));
  }, []);

  async function send() {
    const sentView = view;
    onSend();
    setState(startSend);
    const outcome = toOutcome(await sendNarrativeRequest(sentView.safe), sentView.unmask);
    setState((s) => finishSend(s, sentView, outcome));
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
            disabled={sending}
            onCheckedChange={(v) => setState((s) => ({ ...s, reviewed: v === true }))}
          />
          <Label htmlFor="reviewed" className="text-sm font-normal leading-snug">
            I have reviewed what AI sees and it contains no names, account numbers or other identifiers.
          </Label>
        </div>

        <div>
          <Button
            id="send-to-ai"
            // While sending it only looks disabled, so it can still hold the focus.
            aria-disabled={sending}
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            // A draft on screen is only replaced after the analyst confirms.
            onClick={() => {
              if (sending) return;
              if (done) setState((s) => ({ ...s, confirming: true }));
              else send();
            }}
            disabled={!reviewed || confirming}
          >
            {sending ? "Drafting…" : done ? "Send to AI again" : "Send to AI"}
          </Button>
        </div>

        {confirming && done && (
          <ConfirmBar
            id="send-again-question"
            question={`Send to AI again? ${done.edited ? "This replaces the draft, including your edits." : "This replaces the current draft."}`}
            confirmLabel="Send again"
            confirmDisabled={!reviewed}
            openerId="send-to-ai"
            onCancel={() => setState((s) => ({ ...s, confirming: false }))}
            onConfirm={send}
          />
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {done && <DraftView done={done} sending={sending} view={view} transactions={transactions} update={updateDone} />}
      </CardContent>
    </Card>
  );
}

function DraftView({
  done,
  sending,
  view,
  transactions,
  update,
}: {
  done: Done;
  /** A new draft is being written: editing pauses, so nothing typed now is lost when it arrives. */
  sending: boolean;
  view: CleanView;
  transactions: Transaction[];
  update: (change: (done: Done) => Partial<Done>) => void;
}) {
  const { sources, strayNumbers } = done.draft;
  const { text, editing, edited } = done;
  const byRow = useMemo(() => new Map(transactions.map((t) => [t.rowNumber, t])), [transactions]);
  const blocks = useMemo(() => (editing ? [] : toBlocks(text, sources.length)), [editing, text, sources.length]);
  const counts = useMemo(() => citeCounts(text, sources.length), [text, sources.length]);
  const unknown = useMemo(() => parseMarked(text, sources.length).unknown, [text, sources.length]);
  const open = done.openSource === null ? undefined : sources[done.openSource - 1];
  const close = useCallback(() => update(() => ({ openSource: null })), [update]);

  // The browser's "Leave site?" warning. It does not fire on navigation inside the app.
  useEffect(() => {
    if (!edited) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited]);

  async function copy(value: string) {
    const ok = await writeToClipboard(value, navigator.clipboard);
    update(() => ({ copy: ok ? "copied" : "failed" }));
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="note" className="rounded-md border-l-4 border-l-amber-500 bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        {AI_LABEL}
        <span className="block text-xs font-normal">Model: {done.model}</span>
      </div>

      <CitationBox warnings={done.warnings} strayNumbers={strayNumbers} edited={edited} />

      <div className="grid gap-2">
        {editing ? (
          <>
            <Label htmlFor="draft">Draft text</Label>
            <Textarea
              id="draft"
              rows={18}
              className="font-mono text-xs"
              value={text}
              readOnly={sending}
              onChange={(e) => update(() => ({ text: e.target.value, edited: true, copy: "idle" }))}
            />
            <p className="text-xs text-muted-foreground">
              {sending ? "Editing is paused while a new draft is written. " : ""}Edits are lost on reload or when you leave the
              page.
            </p>
          </>
        ) : (
          <ReadView
            blocks={blocks}
            openSource={done.openSource}
            onSource={(number) => update((d) => ({ openSource: d.openSource === number ? null : number }))}
          />
        )}
        {unknown.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Not a source, kept as plain text: {unknown.slice(0, 10).join(" ")}
            {unknown.length > 10 && ` and ${unknown.length - 10} more`}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => update((d) => ({ editing: !d.editing }))}>
            {editing ? "Done" : "Edit text"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => copy(plainCopy(text, sources.length))}>
            Copy
          </Button>
          <Button variant="outline" size="sm" onClick={() => copy(copyWithSources(text, sources, view.unmask))}>
            Copy with sources
          </Button>
          {done.copy === "copied" && <span className="text-xs text-muted-foreground">Copied</span>}
          {done.copy === "failed" && (
            <span role="alert" className="text-xs text-destructive">
              Copy failed – select the text and copy manually.
            </span>
          )}
        </div>
      </div>

      {open && (
        <SourcePanel
          source={open}
          citedTimes={counts.get(open.number) ?? 0}
          byRow={byRow}
          counterparties={view.masked.summary.counterparties}
          unmask={view.unmask}
          onClose={close}
        />
      )}
    </div>
  );
}

const CitationBox = memo(function CitationBox({
  warnings,
  strayNumbers,
  edited,
}: {
  warnings: CitationWarning[];
  strayNumbers: boolean;
  edited: boolean;
}) {
  if (edited) {
    return (
      <div role="status" className="rounded-md border-l-4 border-l-amber-500 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        Edited by you – citations not re-checked
        {strayNumbers && <span className="block">{STRAY_NUMBERS_WARNING}</span>}
      </div>
    );
  }
  if (warnings.length === 0 && !strayNumbers) {
    return (
      <div role="status" className="rounded-md border-l-4 border-l-green-500 bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950/30 dark:text-green-200">
        Citation check passed: every paragraph cites rows or counterparties that exist in the data.
      </div>
    );
  }
  const count = warnings.length + (strayNumbers ? 1 : 0);
  const more = warnings.length - MAX_SHOWN_WARNINGS;
  return (
    <div role="status" className="rounded-md border-l-4 border-l-red-500 bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950/30 dark:text-red-200">
      <p className="font-medium">Citation check: {count} {count === 1 ? "issue" : "issues"}</p>
      <ul className="mt-1 list-disc pl-5">
        {strayNumbers && <li>{STRAY_NUMBERS_WARNING}</li>}
        {warnings.slice(0, MAX_SHOWN_WARNINGS).map((w, i) => (
          <li key={i}>{describeWarning(w)}</li>
        ))}
        {more > 0 && <li>and {more} more</li>}
      </ul>
    </div>
  );
});

function ReadView({ blocks, openSource, onSource }: { blocks: Block[]; openSource: number | null; onSource: (number: number) => void }) {
  return (
    <div className="rounded-md border p-4 text-sm leading-relaxed">
      {blocks.map((block, i) => {
        const content = block.inline.map((part, j) =>
          part.type === "source" ? (
            <sup key={j}>
              <button
                type="button"
                aria-label={`Source ${part.number}`}
                aria-expanded={openSource === part.number}
                // <sup> has line-height 0: without its own, the button and its focus ring are flat.
                className="inline-block rounded px-0.5 font-medium leading-normal text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => onSource(part.number)}
              >
                [{part.number}]
              </button>
            </sup>
          ) : part.bold ? (
            <strong key={j}>{part.text}</strong>
          ) : (
            <span key={j}>{part.text}</span>
          ),
        );
        const highlight = openSource !== null && block.sources.includes(openSource) ? " rounded bg-muted" : "";
        if (block.kind === "heading") {
          return (
            <h3 key={i} className="mt-4 text-sm font-semibold first:mt-0">
              {content}
            </h3>
          );
        }
        if (block.kind === "bullet") {
          return (
            <div key={i} className={`mt-1 flex gap-2 pl-2${highlight}`}>
              <span aria-hidden>•</span>
              <p className="min-w-0">{content}</p>
            </div>
          );
        }
        return (
          <p key={i} className={`mt-2 ${block.kind === "label" ? "font-medium" : ""}${highlight}`}>
            {content}
          </p>
        );
      })}
    </div>
  );
}

/** The rows, counterparties or profile behind one source, unmasked. Closes with "Close" or Esc. */
const SourcePanel = memo(function SourcePanel({
  source,
  citedTimes,
  byRow,
  counterparties,
  unmask,
  onClose,
}: {
  source: Source;
  citedTimes: number;
  byRow: ReadonlyMap<number, Transaction>;
  counterparties: readonly CounterpartyTotals[];
  unmask: (text: string) => string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [source]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const { rows, more } = sourceRows(source, byRow);
  return (
    <section ref={ref} aria-label={`Source ${source.number}`} className="grid gap-3 rounded-md border p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Source {source.number}</h3>
          <p className="text-sm">{describeSource(source, unmask)}</p>
          <p className="text-xs text-muted-foreground">
            Cited {citedTimes} {citedTimes === 1 ? "time" : "times"}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Row</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Direction</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Counterparty</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ rowNumber, row }) =>
                row ? (
                  <TableRow key={rowNumber}>
                    <TableCell>{rowNumber}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatDate(row.date)}</TableCell>
                    <TableCell>{row.direction}</TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {formatAmount(row.amount)} {row.currency}
                    </TableCell>
                    <TableCell>{row.counterpartyName || "-"}</TableCell>
                    {/* A payment that did not go through must not read like a completed one. */}
                    <TableCell className={`whitespace-nowrap${row.paymentStatus === "accepted" ? "" : " font-semibold text-destructive"}`}>
                      {row.paymentStatus.replace("_", " ")}
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow key={rowNumber}>
                    <TableCell>{rowNumber}</TableCell>
                    <TableCell colSpan={5} className="text-destructive">
                      Not in the data – the draft cites a row that does not exist.
                    </TableCell>
                  </TableRow>
                ),
              )}
            </TableBody>
          </Table>
          {more > 0 && <p className="mt-1 text-xs text-muted-foreground">and {more} more rows</p>}
        </div>
      )}

      {source.tokens.map((token) => {
        const { value, known, matches } = counterpartySource(token, counterparties, unmask);
        if (!known) {
          return (
            <p key={token} className="text-sm text-destructive">
              {token}: not in the data.
            </p>
          );
        }
        return (
          <div key={token} className="text-sm">
            <p className="font-medium">{value}</p>
            {matches.map((c) => (
              <p key={c.key} className="text-muted-foreground">
                {unmask(c.name)} – in: {c.inCount} {formatTotals(c.inTotals) && `(${formatTotals(c.inTotals)})`}; out: {c.outCount}{" "}
                {formatTotals(c.outTotals) && `(${formatTotals(c.outTotals)})`}
              </p>
            ))}
          </div>
        );
      })}
    </section>
  );
});
