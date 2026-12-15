"use client";

// Raw data stays in this component's memory: no API calls, no Supabase, no
// localStorage. The file is read in the browser and analyzed locally.

import { useCallback, useMemo, useRef, useState } from "react";
import { CircleAlert, Download, FileText, Minus, Plus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Section } from "@/components/case-ui/section";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { isCountryCode } from "@/lib/country-codes";
import { csvCell } from "@/lib/csv-export";
import { counterpartyKey, flagLabel } from "@/lib/flags";
import { draftEditedChanged, dropChange, holdChange, noGuard, type DraftGuard } from "@/lib/narrative/panel-state";
import { checkInputLimits, MAX_INPUT_BYTES, parseTransactionsCsv } from "@/lib/parse-csv";
import {
  buildCounterpartySummary,
  buildFlagRows,
  buildFlagSections,
  highestSeverity,
  overallRisk,
  severityRank,
  topCounterparties,
} from "@/lib/summary";
import type {
  ClientProfile,
  CounterpartySummary,
  CurrencyTotals,
  Flag,
  FlagRow,
  FlagSection,
  OverallRisk,
  Severity,
  Summary,
  Transaction,
} from "@/lib/types";

import { ConfirmBar } from "./confirm-bar";
import { MaskedView } from "./masked-view";
import { OutOfScopeNote } from "./out-of-scope-note";

// Radix Select items cannot have an empty value, so "not set" uses a sentinel.
const NOT_SET = "not-set";

/** A change that would clear the AI draft. `card` is where its question is shown. */
type DraftChange = { card: "profile" | "input"; openerId: string; apply: () => void };

type AnalysisResult = {
  transactions: Transaction[];
  warnings: string[];
  rowsTotal: number;
  rowsSkipped: number;
  /** Why the analysis may be incomplete; empty when nothing is missing. */
  incompleteReasons: string[];
  /** Why "What AI sees" is blocked for this file; empty when it is not. */
  aiBlockedReasons: string[];
  summary: Summary;
};

/** What the risk banner shows: the computed risk, or "Incomplete" instead of "Low" when data is missing. */
type DisplayRisk = OverallRisk | "Incomplete";

const WARNING_LIMIT = 20;
const DOWNLOAD_REVOKE_DELAY_MS = 10_000;

// ---------- formatting helpers ----------

const SEVERITY_BADGE: Record<Severity, string> = {
  red: "border-red-300 bg-red-100 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
  yellow:
    "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
};

const SEVERITY_ROW: Record<Severity, string> = {
  red: "border-l-4 border-l-red-500 bg-red-50 dark:bg-red-950/30",
  yellow: "border-l-4 border-l-amber-500 bg-amber-50 dark:bg-amber-950/30",
};

const RISK_STYLE: Record<DisplayRisk, string> = {
  High: "border-l-red-500 bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200",
  Medium: "border-l-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200",
  Low: "border-l-green-500 bg-green-50 text-green-900 dark:bg-green-950/30 dark:text-green-200",
  Incomplete: "border-l-slate-500 bg-slate-100 text-slate-900 dark:bg-slate-900/40 dark:text-slate-200",
};

const RISK_NOTE: Record<DisplayRisk, string> = {
  High: "At least one red flag (transaction or account-level).",
  Medium: "Only yellow flags.",
  Low: "No flags were raised.",
  Incomplete: "No flags were raised, but some data could not be checked.",
};

const TOP_COUNTERPARTIES = 3;
const SECTION_LIMIT = 5;
const BREAKDOWN_LIMIT = 8;

function formatAmount(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatTotals(totals: CurrencyTotals): string[] {
  return Object.entries(totals).map(([currency, amount]) => `${currency} ${formatAmount(amount)}`);
}

function formatDate(d: Date | null): string {
  if (!d) return "-";
  return d.toISOString().slice(0, 16).replace("T", " ").replace(" 00:00", "");
}

function sumTotals(...all: CurrencyTotals[]): number {
  return all.reduce((acc, t) => acc + Object.values(t).reduce((a, b) => a + b, 0), 0);
}

function SeverityBadge({ severity, children, title }: { severity: Severity; children: React.ReactNode; title?: string }) {
  return (
    <Badge variant="outline" className={SEVERITY_BADGE[severity]} title={title}>
      {children}
    </Badge>
  );
}

// ---------- CSV export of the counterparty table ----------

function buildCounterpartyCsv(counterparties: CounterpartySummary[]): string {
  const header = [
    "name", "key", "country", "payment_types", "in_count", "in_total",
    "out_count", "out_total", "first_date", "last_date", "flags",
  ];
  const rows = counterparties.map((cp) => [
    cp.name,
    cp.key,
    cp.country,
    cp.paymentTypes.join("; "),
    cp.inCount,
    formatTotalsPlain(cp.inTotals),
    cp.outCount,
    formatTotalsPlain(cp.outTotals),
    formatDate(cp.firstDate),
    formatDate(cp.lastDate),
    cp.flags.map((f) => `${flagLabel(f)} (${f.severity}): ${f.reason}`).join(" | "),
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

function formatTotalsPlain(totals: CurrencyTotals): string {
  return Object.entries(totals)
    .map(([currency, amount]) => `${currency} ${amount.toFixed(2)}`)
    .join("; ");
}

function downloadCsv(filename: string, content: string) {
  // UTF-8 BOM so Excel shows non-ASCII names correctly.
  const blob = new Blob(["﻿", content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking right away can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_REVOKE_DELAY_MS);
}

// ---------- page ----------

/** Fictional demo files, served from public/samples/ (copies of sample-data/, kept equal by a test). */
const SAMPLE_CASES = [
  { file: "demo-case-1-pass-through-uae.csv", label: "Pass-through (10 rows)" },
  { file: "demo-case-2-online-pharma-funnel.csv", label: "Online pharma funnel (53 rows)" },
] as const;

const NOT_CSV_ERROR = "Only .csv files can be analyzed.";
const CSV_HEADER_PLACEHOLDER =
  "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status";

/** An error is ink with an icon, never red: red only means high risk. */
function InlineError({ message }: { message: string }) {
  return (
    <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-foreground">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {message}
    </p>
  );
}

function profileSummary(profile: ClientProfile): string {
  const parts = [
    profile.riskLevel && `Risk level: ${profile.riskLevel[0].toUpperCase()}${profile.riskLevel.slice(1)}`,
    profile.country.trim() && `Country: ${profile.country.trim()}`,
    profile.businessActivity.trim() && `Business activity: ${profile.businessActivity.trim()}`,
  ].filter(Boolean);
  return parts.join(", ");
}

export default function NewCasePage() {
  const [csvText, setCsvText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [profile, setProfile] = useState<ClientProfile>({
    businessActivity: "",
    riskLevel: "",
    country: "",
  });
  const [profileOpen, setProfileOpen] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  // Changing the key resets the (uncontrolled) file input, so the same file can be chosen again.
  const [fileInputKey, setFileInputKey] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // A new profile or new input clears the AI draft: with edits in it, the change waits for the analyst's OK.
  const [guard, setGuard] = useState<DraftGuard<DraftChange>>(noGuard);
  const confirming = guard.pending !== null;
  const [resending, setResending] = useState(false);
  // No new input or profile while a question is open or a new draft is being written.
  const locked = confirming || resending;
  const onDraftEdited = useCallback((edited: boolean) => setGuard((g) => draftEditedChanged(g, edited)), []);
  const onDraftSend = useCallback(() => setGuard(dropChange), []);

  /** Applies a change now, or asks first when the draft has edits. */
  function guarded(change: DraftChange) {
    if (guard.edited) setGuard((g) => holdChange(g, change));
    else change.apply();
  }

  const changeProfile = (openerId: string, next: ClientProfile) =>
    guarded({ card: "profile", openerId, apply: () => setProfile(next) });

  const changeInput = (openerId: string, apply: () => void) => guarded({ card: "input", openerId, apply });

  function draftQuestion(card: DraftChange["card"], question: string, className?: string) {
    const change = guard.pending;
    if (change?.card !== card) return null;
    return (
      <ConfirmBar
        id={`${card}-question`}
        className={className}
        question={question}
        confirmLabel="Continue"
        openerId={change.openerId}
        onCancel={() => setGuard(dropChange)}
        onConfirm={() => {
          setGuard(dropChange);
          change.apply();
        }}
      />
    );
  }

  /** New input: the results on screen belong to the old one, so clear them until Analyze is clicked. */
  function clearResults() {
    setResult(null);
    setAnalyzeError(null);
    setGuard(dropChange);
  }

  /** The same checks for the file picker and for a dropped file. */
  function handleFile(file: File) {
    // The picker's "All files" option and a drop both bypass accept=".csv", so the name is checked here.
    if (!/\.csv$/i.test(file.name)) {
      setFileError(NOT_CSV_ERROR);
      setFileInputKey((k) => k + 1);
      return;
    }
    // While the question is open, the input must not show a file that is not loaded.
    if (guard.edited) setFileInputKey((k) => k + 1);
    changeInput(fileName === null && csvText === "" ? "choose-file" : "replace-file", () => readFile(file));
  }

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  }

  async function readFile(file: File) {
    clearResults();
    if (file.size > MAX_INPUT_BYTES) {
      setCsvText("");
      setFileName(null);
      setFileError(`The file is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB. Split it and analyze it in parts.`);
      setFileInputKey((k) => k + 1);
      return;
    }
    try {
      setCsvText(await file.text());
      setFileName(file.name);
      setFileError(null);
      setPasteMode(false);
    } catch {
      setFileError("The file could not be read.");
    }
  }

  async function loadSample(sample: (typeof SAMPLE_CASES)[number]) {
    clearResults();
    try {
      const response = await fetch(`/samples/${sample.file}`, { cache: "no-store" });
      if (!response.ok) throw new Error("not found");
      setCsvText(await response.text());
      setFileName(sample.file);
      setFileError(null);
      setFileInputKey((k) => k + 1);
      setPasteMode(false);
    } catch {
      setFileError("The sample case could not be loaded.");
    }
  }

  function onTextChange(value: string) {
    setCsvText(value);
    setFileName(null);
    setFileError(null);
    setFileInputKey((k) => k + 1);
    clearResults();
  }

  function removeFile() {
    clearResults();
    setCsvText("");
    setFileName(null);
    setFileError(null);
    setFileInputKey((k) => k + 1);
    setTimeout(() => document.getElementById("choose-file")?.focus());
  }

  function analyze() {
    clearResults();
    setFileError(null);
    const tooLarge = checkInputLimits(csvText);
    if (tooLarge) {
      setAnalyzeError(tooLarge);
      return;
    }
    try {
      const parsed = parseTransactionsCsv(csvText);
      setResult({ ...parsed, summary: buildCounterpartySummary(parsed.transactions) });
    } catch {
      setAnalyzeError("The data could not be analyzed. Check that it is a CSV file with the expected columns.");
    }
  }

  const error = fileError ?? analyzeError;
  const hasInput = csvText !== "" || fileName !== null;
  const canAnalyze = csvText.trim() !== "";
  const sampleValue = SAMPLE_CASES.find((s) => s.file === fileName)?.file ?? "";
  const summary = profileSummary(profile);

  // Both the drop area and the file row take a dropped file: a drop the page ignores would make the browser open the file.
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      if (!locked) setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const file = e.dataTransfer.files[0];
      if (file && !locked) handleFile(file);
    },
  };

  const chooseFileButton = (id: string, label: string) => (
    <Button id={id} variant="outline" disabled={locked} onClick={() => fileInputRef.current?.click()}>
      {label}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="mx-auto flex w-full min-w-0 max-w-[1120px] flex-1 flex-col gap-4 px-5 pt-8 wide:px-8">
        <div>
          <h1 className="text-2xl font-normal tracking-[-0.02em]">New case</h1>
          <p className="mt-1 max-w-[680px] text-sm text-muted-foreground">
            The file is analysed in this browser. Only masked data is sent to AI, and only when you click Send to AI.
            Nothing is stored.
          </p>
        </div>

        <div>
          <Section id="transactions-section" label="Transactions" sub="CSV">
            {draftQuestion("input", "This clears the draft, including your edits.", "mb-3")}
            <input
              key={fileInputKey}
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              disabled={locked}
              onChange={onFileChange}
            />
            {pasteMode ? (
              <div className="grid gap-2">
                <Label htmlFor="paste" className="sr-only">
                  CSV text
                </Label>
                <Textarea
                  id="paste"
                  rows={8}
                  className="font-mono text-xs"
                  value={csvText}
                  disabled={locked}
                  onChange={(e) => {
                    const value = e.target.value;
                    changeInput("paste", () => onTextChange(value));
                  }}
                  placeholder={CSV_HEADER_PLACEHOLDER}
                />
              </div>
            ) : hasInput ? (
              <div className="flex flex-wrap items-center gap-3 border border-input bg-card px-4 py-3" {...dropProps}>
                <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="data min-w-0 flex-1 truncate font-medium">{fileName ?? "Pasted CSV"}</span>
                {chooseFileButton("replace-file", "Replace")}
                <Button
                  id="remove-file"
                  variant="outline"
                  disabled={locked}
                  onClick={() => changeInput("remove-file", removeFile)}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <div
                id="dropzone"
                className={`flex flex-col items-center gap-3 border-[1.5px] border-dashed p-12 text-center ${
                  dragging ? "border-foreground bg-accent" : "border-input bg-card"
                }`}
                {...dropProps}
              >
                <FileText className="size-8 text-muted-foreground" aria-hidden="true" />
                <p className="text-base">Drop a CSV file here</p>
                {chooseFileButton("choose-file", "Choose file")}
                <p className="text-xs text-muted-foreground">One account per file, up to 10 MB</p>
              </div>
            )}
            {error && <InlineError message={error} />}
            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 text-[13px]">
              <Button
                id="paste-toggle"
                variant="link"
                className="h-auto p-0 text-[13px]"
                disabled={locked}
                onClick={() => setPasteMode((p) => !p)}
              >
                {pasteMode ? "Choose a file instead" : "Paste CSV text instead"}
              </Button>
              <div className="flex items-center gap-2">
                <Label htmlFor="sample" className="text-[13px] font-normal">
                  Fictional sample
                </Label>
                <Select
                  value={sampleValue}
                  disabled={locked}
                  onValueChange={(v) => {
                    const sample = SAMPLE_CASES.find((s) => s.file === v);
                    if (sample) changeInput("sample", () => loadSample(sample));
                  }}
                >
                  <SelectTrigger id="sample" className="min-w-52">
                    <SelectValue placeholder="Choose a sample" />
                  </SelectTrigger>
                  <SelectContent>
                    {SAMPLE_CASES.map((s) => (
                      <SelectItem key={s.file} value={s.file}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </Section>

          <Section id="profile-section" label="Client profile">
            <button
              id="profile-toggle"
              type="button"
              aria-expanded={profileOpen}
              aria-controls="profile-fields"
              disabled={locked}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-left"
              onClick={() => setProfileOpen((o) => !o)}
            >
              {profileOpen ? <Minus className="size-4 self-center" aria-hidden="true" /> : <Plus className="size-4 self-center" aria-hidden="true" />}
              <span className="text-sm font-semibold">Add client profile</span>
              <span className="text-xs text-muted-foreground">
                {summary || "Optional: risk level, country, business activity"}
              </span>
            </button>
            {draftQuestion("profile", "Changing the client profile clears the draft, including your edits.", "mt-3")}
            {profileOpen && (
              <div id="profile-fields" className="mt-4 grid gap-4 sm:grid-cols-3">
                <div className="grid gap-2">
                  <Label htmlFor="risk">Risk level</Label>
                  <Select
                    value={profile.riskLevel || NOT_SET}
                    disabled={locked}
                    onValueChange={(v) =>
                      changeProfile("risk", { ...profile, riskLevel: v === NOT_SET ? "" : (v as ClientProfile["riskLevel"]) })
                    }
                  >
                    <SelectTrigger id="risk" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NOT_SET}>Not set</SelectItem>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="country">Country</Label>
                  <Input
                    id="country"
                    placeholder="e.g. LT"
                    value={profile.country}
                    disabled={locked}
                    onChange={(e) => changeProfile("country", { ...profile, country: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="activity">Business activity</Label>
                  <Input
                    id="activity"
                    placeholder="e.g. online retail"
                    value={profile.businessActivity}
                    disabled={locked}
                    onChange={(e) => changeProfile("activity", { ...profile, businessActivity: e.target.value })}
                  />
                </div>
              </div>
            )}
          </Section>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 mt-4 border-t border-input bg-background">
        <div className="mx-auto flex w-full max-w-[1120px] flex-wrap items-center gap-x-4 gap-y-2 px-5 py-[14px] wide:px-8">
          <Button id="analyze" onClick={() => changeInput("analyze", analyze)} disabled={!canAnalyze || locked}>
            Analyze
          </Button>
          {!canAnalyze && <span className="text-xs text-muted-foreground">Add a file, CSV text or a sample first</span>}
        </div>
      </div>

      {result && (
        <div className="mx-auto w-full min-w-0 max-w-[1120px] px-5 py-8 wide:px-8">
          <Results
            result={result}
            profile={profile}
            onDraftEdited={onDraftEdited}
            onDraftSend={onDraftSend}
            onResendingChange={setResending}
          />
        </div>
      )}
    </div>
  );
}

// ---------- results ----------

function Results({
  result,
  profile,
  onDraftEdited,
  onDraftSend,
  onResendingChange,
}: {
  result: AnalysisResult;
  profile: ClientProfile;
  onDraftEdited: (edited: boolean) => void;
  onDraftSend: () => void;
  onResendingChange: (resending: boolean) => void;
}) {
  const { transactions, warnings, summary, rowsTotal, rowsSkipped, incompleteReasons } = result;
  const [maskedOpened, setMaskedOpened] = useState(false);

  const counterparties = useMemo(
    () =>
      [...summary.counterparties].sort(
        (a, b) =>
          sumTotals(b.inTotals, b.outTotals) - sumTotals(a.inTotals, a.outTotals),
      ),
    [summary],
  );

  const flagRows = useMemo(() => buildFlagRows(transactions, summary), [transactions, summary]);
  const sections = useMemo(() => buildFlagSections(flagRows), [flagRows]);
  const incomplete = incompleteReasons.length > 0;
  const computedRisk = overallRisk(summary);
  const risk: DisplayRisk = computedRisk === "Low" && incomplete ? "Incomplete" : computedRisk;
  // A transaction counts once, under its highest severity.
  const redCount = flagRows.filter((r) => highestSeverity(r.flags) === "red").length;
  const yellowCount = flagRows.length - redCount;
  const accountRed = summary.accountFlags.filter((f) => f.severity === "red").length;
  const accountYellow = summary.accountFlags.length - accountRed;

  return (
    <div className="flex flex-col gap-8">
      <p className={`text-sm ${incomplete ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>
        {rowsTotal - rowsSkipped} of {rowsTotal} rows analysed
      </p>

      {warnings.length > 0 && (
        <Card className="border-amber-300">
          <CardHeader>
            <CardTitle>Parsing warnings ({warnings.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {warnings.slice(0, WARNING_LIMIT).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            {warnings.length > WARNING_LIMIT && (
              <p className="mt-2 text-sm text-muted-foreground">+{warnings.length - WARNING_LIMIT} more</p>
            )}
          </CardContent>
        </Card>
      )}

      {transactions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No valid transactions were found.</p>
      ) : (
        <Tabs defaultValue="original" onValueChange={(v) => v === "masked" && setMaskedOpened(true)}>
          <TabsList>
            <TabsTrigger value="original">Original</TabsTrigger>
            <TabsTrigger value="masked">What AI sees</TabsTrigger>
          </TabsList>
          <TabsContent value="original" className="flex flex-col gap-8">
            <TopSummary
              summary={summary}
              risk={risk}
              incompleteReasons={incompleteReasons}
              redCount={redCount}
              yellowCount={yellowCount}
              accountRed={accountRed}
              accountYellow={accountYellow}
            />
            <FlagsList sections={sections} accountFlags={summary.accountFlags} />
            <CounterpartyTable counterparties={counterparties} excluded={summary.excluded} />
            <ExcludedTable transactions={summary.excluded} />
          </TabsContent>
          {/* Kept mounted once opened, so switching tabs does not lose the AI draft. */}
          <TabsContent value="masked" forceMount={maskedOpened || undefined} className="data-[state=inactive]:hidden">
            <MaskedView
              transactions={transactions}
              summary={summary}
              profile={profile}
              blockedReasons={result.aiBlockedReasons}
              onDraftEdited={onDraftEdited}
              onDraftSend={onDraftSend}
              onResendingChange={onResendingChange}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function TopSummary({
  summary,
  risk,
  incompleteReasons,
  redCount,
  yellowCount,
  accountRed,
  accountYellow,
}: {
  summary: Summary;
  risk: DisplayRisk;
  incompleteReasons: string[];
  redCount: number;
  yellowCount: number;
  accountRed: number;
  accountYellow: number;
}) {
  const tiles: { label: string; lines: string[] }[] = [
    { label: "Total in (accepted)", lines: formatTotals(summary.totals.inTotals) },
    { label: "Total out (accepted)", lines: formatTotals(summary.totals.outTotals) },
  ];
  return (
    <div className="flex flex-col gap-3">
    <div className={`rounded-md border-l-4 p-3 ${RISK_STYLE[risk]}`}>
      <span className="font-semibold">
        {risk === "Incomplete" ? "Incomplete data – check warnings" : `Overall risk: ${risk}`}
      </span>
      <span className="ml-2 text-sm">{RISK_NOTE[risk]}</span>
      {incompleteReasons.length > 0 && (
        <div className="mt-1 text-sm">Data incomplete: {incompleteReasons.join("; ")}. Check the warnings below.</div>
      )}
    </div>
    <OutOfScopeNote />
    <div className="grid gap-4 sm:grid-cols-4">
      {tiles.map((t) => (
        <Card key={t.label}>
          <CardHeader>
            <CardTitle className="text-sm font-medium text-muted-foreground">{t.label}</CardTitle>
          </CardHeader>
          <CardContent className="text-lg font-semibold">
            {t.lines.length === 0 ? "-" : t.lines.map((l) => <div key={l}>{l}</div>)}
          </CardContent>
        </Card>
      ))}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium text-muted-foreground">Transactions with red flags</CardTitle>
        </CardHeader>
        <CardContent className="text-lg font-semibold text-red-700 dark:text-red-300">{redCount}</CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium text-muted-foreground">Transactions with yellow flags</CardTitle>
        </CardHeader>
        <CardContent className="text-lg font-semibold text-amber-700 dark:text-amber-300">
          {yellowCount}
        </CardContent>
      </Card>
    </div>
    {accountRed + accountYellow > 0 && (
      <p className="text-sm text-muted-foreground">
        Account-level flags: {accountRed} red, {accountYellow} yellow
      </p>
    )}
    </div>
  );
}

function FlagsList({ sections, accountFlags }: { sections: FlagSection[]; accountFlags: Flag[] }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">Flags</h2>

      {accountFlags.length > 0 && (
        <div className="flex flex-col gap-3">
          {accountFlags.map((f, i) => (
            <div key={i} className={`rounded-md p-3 text-sm ${SEVERITY_ROW[f.severity]}`}>
              <div className="mb-1 flex items-center gap-2 font-medium">
                <SeverityBadge severity={f.severity} title={f.id}>
                  {flagLabel(f)}
                </SeverityBadge>
                Account-level flag
              </div>
              <div>{f.reason}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {f.rowNumbers.length} transactions involved
              </div>
            </div>
          ))}
        </div>
      )}

      {sections.length === 0 && accountFlags.length === 0 && (
        <p className="text-sm text-muted-foreground">No flags were raised.</p>
      )}

      {sections.map((section) => (
        <FlagSectionView key={section.label} section={section} />
      ))}
    </section>
  );
}

function FlagSectionView({ section }: { section: FlagSection }) {
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? section.rows : section.rows.slice(0, SECTION_LIMIT);
  const shownBreakdown = section.breakdown.slice(0, BREAKDOWN_LIMIT);
  const moreBreakdown = section.breakdown.length - shownBreakdown.length;
  const count = section.rows.length;

  return (
    <div className="flex flex-col gap-2">
      <div>
        <h3 className="flex items-center gap-2 font-semibold">
          <span
            title={section.id}
            className={`inline-block size-2.5 rounded-full ${section.severity === "red" ? "bg-red-500" : "bg-amber-500"}`}
          />
          {section.label} – {count} {count === 1 ? "transaction" : "transactions"}
        </h3>
        {shownBreakdown.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {shownBreakdown.map((b) => `${b.label} ×${b.count}`).join(", ")}
            {moreBreakdown > 0 ? `, and ${moreBreakdown} more` : ""}
          </p>
        )}
      </div>
      {rows.map((row) => (
        <FlagRowCard key={row.rowNumber} row={row} />
      ))}
      {count > SECTION_LIMIT && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show fewer" : `Show all (${count})`}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * One transaction with its flags, colored by its highest severity. Shows the essentials (row, date,
 * amount, counterparty, flag names); "More info" adds each flag's reason and the transaction details.
 */
function FlagRowCard({ row: { rowNumber, flags, tx } }: { row: FlagRow }) {
  const [open, setOpen] = useState(false);
  const sorted = [...flags].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || a.id.localeCompare(b.id),
  );
  return (
    <div className={`rounded-md p-3 text-sm ${SEVERITY_ROW[highestSeverity(flags)]}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
        <span>Row {rowNumber}</span>
        {tx && (
          <>
            <span>{formatDate(tx.date)}</span>
            <span>
              {tx.direction} {formatAmount(tx.amount)} {tx.currency}
            </span>
            <span className="break-all">{tx.counterpartyName || counterpartyKey(tx)}</span>
          </>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {sorted.map((f, i) => (
          <SeverityBadge key={i} severity={f.severity} title={f.id}>
            {flagLabel(f)}
          </SeverityBadge>
        ))}
        <Button
          variant="link"
          size="sm"
          className="h-auto px-1 py-0"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Less info" : "More info"}
        </Button>
      </div>
      {open && (
        <div className="mt-2 flex flex-col gap-2 border-t pt-2">
          <ul className="space-y-1">
            {sorted.map((f, i) => (
              <li key={i}>
                <span className="font-medium">{flagLabel(f)}:</span> {f.reason}
              </li>
            ))}
          </ul>
          {tx && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <dt>Country</dt>
              <dd>{tx.counterpartyCountry || "-"}</dd>
              <dt>Payment type</dt>
              <dd className="break-words">{tx.paymentType || "-"}</dd>
              <dt>Description</dt>
              <dd className="break-words">{tx.paymentDesc || "-"}</dd>
              <dt>Status</dt>
              <dd>{tx.paymentStatus.replace("_", " ")}</dd>
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

function FlagBadges({ flags }: { flags: Flag[] }) {
  if (flags.length === 0) return <span className="text-muted-foreground">-</span>;
  const groups = new Map<string, Flag[]>();
  for (const f of flags) {
    const key = `${f.id}|${f.severity}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return (
    <div className="flex flex-wrap gap-1">
      {[...groups.values()]
        .sort((a, b) => severityRank(a[0].severity) - severityRank(b[0].severity) || a[0].id.localeCompare(b[0].id))
        .map((g) => (
          <SeverityBadge key={`${g[0].id}${g[0].severity}`} severity={g[0].severity} title={`${g[0].id}\n${g.map((f) => f.reason).join("\n")}`}>
            {flagLabel(g[0])}
            {g.length > 1 ? ` ×${g.length}` : ""}
          </SeverityBadge>
        ))}
    </div>
  );
}

function CounterpartyTable({
  counterparties,
  excluded,
}: {
  counterparties: CounterpartySummary[];
  excluded: Transaction[];
}) {
  const [showAll, setShowAll] = useState(false);
  const topIn = useMemo(() => topCounterparties(counterparties, "IN", TOP_COUNTERPARTIES), [counterparties]);
  const topOut = useMemo(() => topCounterparties(counterparties, "OUT", TOP_COUNTERPARTIES), [counterparties]);
  const excludedCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of excluded) {
      const key = counterpartyKey(t);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [excluded]);
  const hiddenCount = counterparties.length - new Set([...topIn, ...topOut].map((c) => c.key)).size;

  const table = (list: CounterpartySummary[]) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Counterparty</TableHead>
          <TableHead>Country</TableHead>
          <TableHead>In</TableHead>
          <TableHead>Out</TableHead>
          <TableHead>First / last</TableHead>
          <TableHead>Flags</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.map((cp) => (
          <TableRow key={cp.key}>
            <TableCell>
              <div className="font-medium">{cp.name}</div>
              <div className="text-xs text-muted-foreground">{cp.paymentTypes.join(", ")}</div>
            </TableCell>
            <TableCell>{cp.country && !isCountryCode(cp.country) ? `${cp.country} (invalid)` : cp.country || "-"}</TableCell>
            {cp.inCount + cp.outCount === 0 ? (
              <TableCell colSpan={3} className="text-sm text-muted-foreground">
                {excludedCounts.get(cp.key) ?? 0} rejected / in progress
              </TableCell>
            ) : (
              <>
            <TableCell>
              <div>{cp.inCount} ×</div>
              {formatTotals(cp.inTotals).map((l) => (
                <div key={l}>{l}</div>
              ))}
            </TableCell>
            <TableCell>
              <div>{cp.outCount} ×</div>
              {formatTotals(cp.outTotals).map((l) => (
                <div key={l}>{l}</div>
              ))}
            </TableCell>
            <TableCell className="whitespace-nowrap text-xs">
              {formatDate(cp.firstDate)}
              <br />
              {formatDate(cp.lastDate)}
            </TableCell>
              </>
            )}
            <TableCell>
              <FlagBadges flags={cp.flags} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold">Counterparties</h2>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-muted-foreground">
            The export contains unmasked data and stays on this computer.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadCsv("counterparties.csv", buildCounterpartyCsv(counterparties))}
          >
            <Download />
            Download CSV
          </Button>
        </div>
      </div>
      {showAll ? (
        table(counterparties)
      ) : (
        <>
          <h3 className="font-semibold">Top incoming (by amount)</h3>
          {topIn.length > 0 ? table(topIn) : <p className="text-sm text-muted-foreground">No accepted incoming payments.</p>}
          <h3 className="font-semibold">Top outgoing (by amount)</h3>
          {topOut.length > 0 ? table(topOut) : <p className="text-sm text-muted-foreground">No accepted outgoing payments.</p>}
        </>
      )}
      {(showAll || hiddenCount > 0) && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Show top incoming / outgoing" : `Show all (${counterparties.length})`}
          </Button>
        </div>
      )}
    </section>
  );
}

function ExcludedTable({ transactions }: { transactions: Transaction[] }) {
  if (transactions.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xl font-bold">Rejected / in progress</h2>
      <p className="text-sm text-muted-foreground">These transactions are not included in any totals.</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead>
            <TableHead>Date</TableHead>
            <TableHead>Direction</TableHead>
            <TableHead>Amount</TableHead>
            <TableHead>Counterparty</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {transactions.map((t) => (
            <TableRow key={t.rowNumber}>
              <TableCell>{t.rowNumber}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDate(t.date)}</TableCell>
              <TableCell>{t.direction}</TableCell>
              <TableCell className="whitespace-nowrap">
                {formatAmount(t.amount)} {t.currency}
              </TableCell>
              <TableCell>{t.counterpartyName || counterpartyKey(t)}</TableCell>
              <TableCell>{t.paymentStatus === "in_progress" ? "in progress" : "rejected"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
