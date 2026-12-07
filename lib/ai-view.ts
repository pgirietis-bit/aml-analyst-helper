// Browser only: importing this module from server code fails the build.
import "client-only";

import { computeFlags } from "./flags";
import { maskCase, unmask, type LeakKind, type AiPayload, type PayloadPath } from "./mask";
import { createSafeToSend, errorTypeOf, logMaskingError, type SafeToSend } from "./safe-to-send";
import type { ClientProfile, Summary, Transaction } from "./types";

export { errorTypeOf, logMaskingError };

// What the "What AI sees" tab shows. Browser-only and pure: the token map and the raw values
// never leave buildAiView, and a payload is only returned when the leak check is clean.

/** Where a leak was found: the rows it belongs to (empty for the summary), the field and the types. */
export type LeakPlace = { rows: number[]; field: string; kinds: LeakKind[] };

export type AiView =
  /**
   * Masked and checked: the only state with a payload. The payload is deep-frozen; `masked` is
   * `safe.payload`. `unmask` puts the original values back into a text (e.g. the AI draft); it holds
   * the token map in a closure and never exposes it.
   */
  | { status: "clean"; masked: AiPayload; safe: SafeToSend<AiPayload>; unmask: (text: string) => string }
  /** The leak check found original values: no payload, only where and of what type. */
  | { status: "leaks"; leakCount: number; places: LeakPlace[] }
  /** Masking or the check threw: only the error type (e.g. "TypeError"), never its message. */
  | { status: "error"; errorType: string }
  /** The file cannot be masked reliably (see ParseResult.aiBlockedReasons): no masking, no payload. */
  | { status: "blocked"; reasons: string[] };

/**
 * The steps buildAiView uses; tests replace them to reach the leak and error states. The leak
 * check is not a step: it always runs inside createSafeToSend, with the token map of the maskCase
 * run that created the payload, so a replaced maskCase cannot get a payload past it.
 */
export type AiViewSteps = {
  maskCase: typeof maskCase;
  computeFlags: typeof computeFlags;
};

const STEPS: AiViewSteps = { maskCase, computeFlags };

/**
 * Readable names of payload fields. The leak report only ever shows these (or "unknown field"),
 * never a step of the path itself: an object key could be a leaked value.
 */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  businessActivity: "business activity",
  riskLevel: "risk level",
  date: "date",
  firstDate: "first date",
  lastDate: "last date",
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
  insights: "statistics",
  countries: "country statistics",
  byCurrency: "country totals by currency",
  total: "total",
  rowCount: "payment count",
  frequency: "payment frequency",
  topCounterparties: "top counterparties",
  redFlags: "red flags",
  label: "flag label",
  cardWithdrawalRows: "card withdrawal rows",
};

/** Row numbers and a readable field name for a payload path, e.g. ["transactions", 3, "paymentDesc"]. */
export function describePath(path: PayloadPath, masked: AiPayload): { rows: number[]; field: string } {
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
  profile: ClientProfile,
  blockedReasons: readonly string[] = [],
  /** Tests only: the page never passes it. Replacing a step cannot bypass the leak check (see AiViewSteps). */
  testSteps: AiViewSteps = STEPS,
): AiView {
  if (blockedReasons.length > 0) return { status: "blocked", reasons: [...blockedReasons] };
  try {
    const { masked, tokenMap } = testSteps.maskCase(transactions, summary, testSteps.computeFlags(transactions), profile);
    const result = createSafeToSend(masked);
    if (!result.ok) {
      if (result.reason === "error") return { status: "error", errorType: result.errorType };
      if (result.reason === "not-issued") return { status: "error", errorType: "Error" };
      const places = new Map<string, LeakPlace>();
      for (const { path, kinds } of result.locations) {
        const { rows, field } = describePath(path, masked);
        const key = `${rows.join(",")}|${field}`;
        const place = places.get(key) ?? { rows, field, kinds: [] };
        place.kinds = [...new Set([...place.kinds, ...kinds])];
        places.set(key, place);
      }
      return { status: "leaks", leakCount: result.leakCount, places: [...places.values()] };
    }
    return { status: "clean", masked: result.value.payload, safe: result.value, unmask: (text: string) => unmask(text, tokenMap) };
  } catch (error) {
    logMaskingError(error);
    return { status: "error", errorType: errorTypeOf(error) };
  }
}
