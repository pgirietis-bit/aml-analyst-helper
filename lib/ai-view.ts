// Browser only: importing this module from server code fails the build.
import "client-only";

import { deepFreeze } from "./deep-freeze";
import { computeFlags } from "./flags";
import { checkLeaks, maskCase, type LeakKind, type MaskedCase, type PayloadPath } from "./mask";
import type { Summary, Transaction } from "./types";

// What the "What AI sees" tab shows. Browser-only and pure: the token map and the raw values
// never leave buildAiView, and a payload is only returned when the leak check is clean.

/** Where a leak was found: the rows it belongs to (empty for the summary), the field and the types. */
export type LeakPlace = { rows: number[]; field: string; kinds: LeakKind[] };

export type AiView =
  /** Masked and checked: the only state with a payload. The payload is deep-frozen. */
  | { status: "clean"; masked: MaskedCase }
  /** The leak check found original values: no payload, only where and of what type. */
  | { status: "leaks"; leakCount: number; places: LeakPlace[] }
  /** Masking or the check threw: only the error type (e.g. "TypeError"), never its message. */
  | { status: "error"; errorType: string }
  /** The file cannot be masked reliably (see ParseResult.aiBlockedReasons): no masking, no payload. */
  | { status: "blocked"; reasons: string[] };

/** The steps buildAiView uses; tests replace them to reach the leak and error states. */
export type AiViewSteps = {
  maskCase: typeof maskCase;
  checkLeaks: typeof checkLeaks;
  computeFlags: typeof computeFlags;
};

const STEPS: AiViewSteps = { maskCase, checkLeaks, computeFlags };

/** Error names shown to the user; any other name (it could be set to data) shows as "UnknownError". */
const BUILT_IN_ERRORS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError"]);

/** The error type to show: a built-in error name, never the message. */
export function errorTypeOf(error: unknown): string {
  return error instanceof Error && BUILT_IN_ERRORS.has(error.name) ? error.name : "UnknownError";
}

/**
 * In development only: logs the error type and the stack frames ("at ..." lines) to the browser
 * console. Never the message or the first stack line, which repeats it (it could contain data).
 */
export function logMaskingError(error: unknown): void {
  if (process.env.NODE_ENV !== "development") return;
  const frames = error instanceof Error && error.stack ? error.stack.split("\n").filter((line) => /^\s+at /.test(line)) : [];
  console.error(`Masking failed: ${errorTypeOf(error)}\n${frames.join("\n")}`);
}

/**
 * Readable names of payload fields. The leak report only ever shows these (or "unknown field"),
 * never a step of the path itself: an object key could be a leaked value.
 */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  reasonTemplate: "reason template",
  reasonParams: "reason parameters",
  paymentDesc: "description",
  paymentType: "payment type",
  counterpartyName: "counterparty name",
  counterpartyIban: "IBAN / account",
  counterpartyCountry: "country",
  currency: "currency",
  reason: "reason",
  keywords: "keywords",
  counterpartyKey: "counterparty",
  key: "counterparty key",
  name: "counterparty name",
  country: "country",
  paymentTypes: "payment types",
  inTotals: "IN totals",
  outTotals: "OUT totals",
};

/** Row numbers and a readable field name for a payload path, e.g. ["transactions", 3, "paymentDesc"]. */
export function describePath(path: PayloadPath, masked: MaskedCase): { rows: number[]; field: string } {
  let node: unknown = masked;
  let rows: number[] = [];
  let inFlag = false;
  let inSummary = false;
  let field = "";
  for (const step of path) {
    if (step === "(key)") {
      field = field ? `name of a field in ${field}` : "name of an unknown field";
      break;
    }
    if (typeof step === "string") {
      if (step === "flags" || step === "accountFlags") inFlag = true;
      if (step === "counterparties" || step === "totals") inSummary = true;
      // Only fixed labels are used; any other step (a container or an object key) keeps the last label.
      if (Object.prototype.hasOwnProperty.call(FIELD_LABELS, step)) field = FIELD_LABELS[step];
    }
    node = node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[step] : undefined;
    if (node !== null && typeof node === "object" && !Array.isArray(node)) {
      const o = node as { rowNumber?: unknown; rowNumbers?: unknown };
      if (typeof o.rowNumber === "number") rows = [o.rowNumber];
      else if (Array.isArray(o.rowNumbers)) rows = o.rowNumbers.filter((n): n is number => typeof n === "number");
    }
  }
  const prefix = inFlag ? "flag " : inSummary && rows.length === 0 ? "summary " : "";
  return { rows, field: `${prefix}${field || "unknown field"}` };
}

/**
 * Masks the case, runs the leak check on the exact payload, and returns one of four states.
 * Fails closed: a blocked file, any error or any leak means no payload. `blockedReasons` are the
 * parser's fixed messages (ParseResult.aiBlockedReasons); when there are any, nothing is masked.
 */
export function buildAiView(
  transactions: Transaction[],
  summary: Summary,
  blockedReasons: readonly string[] = [],
  steps: AiViewSteps = STEPS,
): AiView {
  if (blockedReasons.length > 0) return { status: "blocked", reasons: [...blockedReasons] };
  try {
    const { masked, tokenMap } = steps.maskCase(transactions, summary, steps.computeFlags(transactions));
    const report = steps.checkLeaks(masked, tokenMap);
    if (report.values.length > 0 || report.kinds.length > 0) {
      const places = new Map<string, LeakPlace>();
      for (const { path, kinds } of report.locations) {
        const { rows, field } = describePath(path, masked);
        const key = `${rows.join(",")}|${field}`;
        const place = places.get(key) ?? { rows, field, kinds: [] };
        place.kinds = [...new Set([...place.kinds, ...kinds])];
        places.set(key, place);
      }
      return { status: "leaks", leakCount: Math.max(report.values.length, 1), places: [...places.values()] };
    }
    return { status: "clean", masked: deepFreeze(masked) };
  } catch (error) {
    logMaskingError(error);
    return { status: "error", errorType: errorTypeOf(error) };
  }
}
