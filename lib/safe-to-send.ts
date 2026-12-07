// Browser only: importing this module from server code fails the build.
import "client-only";

import { deepFreeze } from "./deep-freeze";
import { checkIssuedPayload, type AiPayload, type LeakKind, type PayloadPath } from "./mask";

// The only way to get a SafeToSend value is createSafeToSend, which runs the leak check on the
// exact payload. Any function that sends data to an API (e.g. /api/narrative) must accept only
// SafeToSend, never a plain AiPayload.

declare const safeToSendBrand: unique symbol;

/**
 * A masked payload that passed the plain-data check and the leak check, deep-frozen, with the
 * JSON text built from it.
 *
 * The future send call must send `body` exactly as it is and never re-stringify `payload`: `body`
 * is the text that was built right after the checks, and sending it is what keeps "checked" and
 * "sent" the same bytes.
 */
export type SafeToSend<T> = Readonly<{
  payload: T;
  body: string;
  readonly [safeToSendBrand]: true;
}>;

/** Where a leak was found, with only array indexes and fixed field names (see sanitizePath). */
export type SafeLocation = { path: PayloadPath; kinds: LeakKind[] };

export type SafeToSendResult<T = AiPayload> =
  | { ok: true; value: SafeToSend<T> }
  /** The leak check or the plain-data check failed. `locations` hold paths and types, never values. */
  | { ok: false; reason: "leaks"; leakCount: number; locations: SafeLocation[] }
  /** Something threw: only the error type (e.g. "TypeError"), never its message. */
  | { ok: false; reason: "error"; errorType: string }
  /** The payload was not created by maskCase (hand-built, copied or cloned): it cannot be checked, so it is refused. */
  | { ok: false; reason: "not-issued" };

/** Values created by createSafeToSend; a forged object with the same shape is not in this set. */
const created = new WeakSet<object>();

export function isSafeToSend(value: unknown): value is SafeToSend<unknown> {
  return typeof value === "object" && value !== null && created.has(value);
}

/** Throws a fixed message (no data) unless the value came from createSafeToSend. */
export function assertSafeToSend(value: unknown): asserts value is SafeToSend<unknown> {
  if (!isSafeToSend(value)) throw new Error("Payload did not pass the leak check");
}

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

/** Names of the fields of the masked payload. Any other object key in a path could be a leaked value. */
const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  "profile", "riskLevel", "businessActivity",
  "transactions", "summary", "flags", "counterparties", "totals", "excluded", "accountFlags",
  "rowNumber", "date", "direction", "amount", "currency", "counterpartyName", "counterpartyIban",
  "counterpartyCountry", "paymentType", "paymentDesc", "paymentStatus", "isAtm",
  "id", "severity", "reason", "reasonTemplate", "reasonParams", "rowNumbers", "counterpartyKey", "keywords",
  "key", "name", "country", "paymentTypes", "inCount", "inTotals", "outCount", "outTotals", "firstDate", "lastDate",
  "insights", "countries", "in", "out", "countryCount", "byCurrency", "total", "rowCount", "moreCountries",
  "unknownCount", "invalidCount", "frequency", "shortestDays", "medianDays", "longestDays", "topCounterparties",
  "redFlags", "major", "minor", "label", "cardWithdrawalRows",
]);

/**
 * Keeps only array indexes, the fixed "(key)" marker and known field names. Any other step (an
 * object key built from data, e.g. a currency or a name in a totals object) becomes "(data key)".
 */
function sanitizePath(path: PayloadPath): PayloadPath {
  return path.map((step) =>
    typeof step === "number" || step === "(key)" || KNOWN_FIELDS.has(step) ? step : "(data key)",
  );
}

/**
 * True only for data that JSON.stringify writes exactly as the leak check reads it, so that
 * JSON.parse(body) equals the payload: plain objects and arrays, strings, finite numbers, booleans
 * and null. No Dates (dates are strings, see PayloadDate), undefined, toJSON, accessors, wrapper
 * objects (new String), Maps, Sets, class instances, functions or cycles.
 */
function isPlainData(value: unknown, seen: Set<object> = new Set()): boolean {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || "toJSON" in value) return false;
      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
        if (!("value" in descriptor) || !isPlainData(descriptor.value, seen)) return false;
      }
      return true;
    }
    const proto = Object.getPrototypeOf(value);
    if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) return false;
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if (!("value" in descriptor) || !isPlainData(descriptor.value, seen)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}

/**
 * Runs the plain-data check and the leak check on the payload, with the token map of the maskCase
 * run that created it (the caller cannot pass a map). A payload maskCase did not create is
 * refused. On success the payload is deep-frozen and returned as SafeToSend with its JSON text.
 * Never throws: a failure returns only counts, types and sanitised paths, never a value.
 */
export function createSafeToSend(payload: AiPayload): SafeToSendResult<AiPayload> {
  try {
    if (!isPlainData(payload)) return { ok: false, reason: "error", errorType: "TypeError" };
    const report = checkIssuedPayload(payload);
    if (report === null) return { ok: false, reason: "not-issued" };
    if (report.values.length > 0 || report.kinds.length > 0) {
      return {
        ok: false,
        reason: "leaks",
        leakCount: Math.max(report.values.length, 1),
        locations: report.locations.map((l) => ({ path: sanitizePath(l.path), kinds: l.kinds })),
      };
    }
    deepFreeze(payload);
    const value = Object.freeze({ payload, body: JSON.stringify(payload) }) as SafeToSend<AiPayload>;
    created.add(value);
    return { ok: true, value };
  } catch (error) {
    logMaskingError(error);
    return { ok: false, reason: "error", errorType: errorTypeOf(error) };
  }
}
