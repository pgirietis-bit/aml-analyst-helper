// Browser only: the one function that sends a masked case to /api/narrative.
import "client-only";

import type { CitationWarning } from "./narrative/citations";
import type { AiPayload } from "./mask";
import { assertSafeToSend, type SafeToSend } from "./safe-to-send";

export type NarrativeResult =
  | { ok: true; draft: string; warnings: CitationWarning[]; model: string }
  | { ok: false; message: string };

/** Fixed messages for the route's error codes. Anything else gets the generic one. */
const MESSAGES: Record<string, string> = {
  unauthenticated: "Your session has expired. Sign in again and retry.",
  "forbidden-origin": "The request was refused. Reload the page and try again.",
  "unsupported-media-type": "The request was refused. Reload the page and try again.",
  "too-large": "This case is too large to send to AI. The summary and flags still work.",
  "invalid-json": "The request was refused. Reload the page and try again.",
  "invalid-payload": "The server refused the masked data, so nothing was sent to AI. Check What AI sees and try again.",
  "rate-limited": "Too many requests. Wait a few minutes and try again.",
  "not-configured": "AI drafting is not configured on this server.",
  timeout: "The AI model did not answer in time. Try again.",
  upstream: "The AI service returned an error. Try again later.",
  empty: "The AI model returned an empty draft. Try again.",
  "cut-off": "Draft was cut off – send again",
};
const GENERIC = "The draft could not be created. Try again.";

/**
 * Sends `safe.body` exactly as it is (never re-serialised). Accepts only a SafeToSend made by
 * createSafeToSend; anything else throws before any network call. Never throws for network or
 * server errors: returns a fixed message instead.
 */
export async function sendNarrativeRequest(safe: SafeToSend<AiPayload>, fetchImpl: typeof fetch = fetch): Promise<NarrativeResult> {
  assertSafeToSend(safe);
  let response: Response;
  try {
    response = await fetchImpl("/api/narrative", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: safe.body,
      credentials: "same-origin",
      cache: "no-store",
      // A signed-out request is redirected to the login page by the proxy: treat it as expired.
      redirect: "manual",
    });
  } catch {
    return { ok: false, message: "The server could not be reached. Check the connection and try again." };
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return { ok: false, message: MESSAGES.unauthenticated };
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { ok: false, message: GENERIC };
  }
  const d = data as { ok?: unknown; draft?: unknown; warnings?: unknown; model?: unknown; error?: unknown };
  if (d.ok === true && typeof d.draft === "string" && Array.isArray(d.warnings) && typeof d.model === "string") {
    return { ok: true, draft: d.draft, warnings: d.warnings as CitationWarning[], model: d.model };
  }
  const known = typeof d.error === "string" && Object.prototype.hasOwnProperty.call(MESSAGES, d.error);
  return { ok: false, message: known ? MESSAGES[d.error as string] : GENERIC };
}
