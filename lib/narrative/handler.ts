// Server only: the request handler behind app/api/narrative/route.ts, with its dependencies passed
// in so tests can replace them.
import "server-only";

import { checkCitations, withNoFlagsLine, type CitationWarning } from "./citations";
import { requestNarrativeDraft, type DraftResult } from "./openrouter";
import { RateLimiter } from "./rate-limit";
import { NARRATIVE_LIMITS, validateNarrativePayload } from "./validate-payload";

/** Fixed error codes the browser maps to messages. Never data, never a provider message. */
export type NarrativeErrorCode =
  | "unauthenticated"
  | "forbidden-origin"
  | "unsupported-media-type"
  | "too-large"
  | "invalid-json"
  | "invalid-payload"
  | "rate-limited"
  | "not-configured"
  | "timeout"
  | "upstream"
  | "empty"
  | "cut-off";

export type NarrativeResponse =
  | { ok: true; draft: string; warnings: CitationWarning[]; model: string }
  | { ok: false; error: NarrativeErrorCode };

export type NarrativeDeps = {
  /** The signed-in user's id, verified with the Supabase Auth server, or null. */
  getUserId: () => Promise<string | null>;
  requestDraft: (checkedBody: string) => Promise<DraftResult>;
  limiter: RateLimiter;
};

const STATUS: Record<NarrativeErrorCode, number> = {
  unauthenticated: 401,
  "forbidden-origin": 403,
  "unsupported-media-type": 415,
  "too-large": 413,
  "invalid-json": 400,
  "invalid-payload": 422,
  "rate-limited": 429,
  "not-configured": 503,
  timeout: 504,
  upstream: 502,
  empty: 502,
  "cut-off": 502,
};

const json = (body: NarrativeResponse, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: NarrativeErrorCode) => json({ ok: false, error }, STATUS[error]);

/** A cross-site page may not call this route with the user's cookies. */
function isSameOrigin(request: Request): boolean {
  // Browsers that send Fetch Metadata say directly whether the call is cross-site.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return true; // same-origin fetch from older browsers; cookies are SameSite=Lax
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/**
 * Reads the body as UTF-8, stopping as soon as it passes `maxBytes` (a missing or false
 * Content-Length cannot make the server buffer more). Returns null if the body cannot be read.
 */
async function readBodyCapped(request: Request, maxBytes: number): Promise<string | "too-large" | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return "too-large";
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function handleNarrativeRequest(request: Request, deps: NarrativeDeps): Promise<Response> {
  if (!isSameOrigin(request)) return fail("forbidden-origin");

  let userId: string | null;
  try {
    userId = await deps.getUserId();
  } catch {
    // Auth cannot be checked (e.g. missing env): fail closed.
    return fail("not-configured");
  }
  if (!userId) return fail("unauthenticated");

  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(?:;|$)/i.test(contentType)) return fail("unsupported-media-type");

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > NARRATIVE_LIMITS.maxBodyBytes) return fail("too-large");

  // The exact text the browser sent (safe.body). It is validated, then sent to the model unchanged.
  // It must be canonical JSON (see below), so the text holds nothing the validator did not see.
  const body = await readBodyCapped(request, NARRATIVE_LIMITS.maxBodyBytes);
  if (body === "too-large") return fail("too-large");
  if (body === null) return fail("invalid-json");
  const bodyText = body;

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return fail("invalid-json");
  }
  const validation = validateNarrativePayload(parsed);
  if (!validation.ok) {
    // A field path only, never a value: tells apart a stale or changed client from other refusals.
    if (validation.insightsMismatch) console.warn(`insights mismatch ${validation.insightsMismatch}`);
    return fail("invalid-payload");
  }
  // Rejects duplicate keys (JSON.parse keeps only the last value), extra whitespace and other spellings.
  if (bodyText !== JSON.stringify(parsed)) return fail("invalid-payload");

  // Counted only for requests that would reach the model: refused payloads cost nothing.
  if (!deps.limiter.allow(userId)) return fail("rate-limited");

  const draft = await deps.requestDraft(bodyText);
  if (!draft.ok) return fail(draft.error);

  // When no flag fired, the Trigger section is written by code, before the checks.
  const text = withNoFlagsLine(draft.text, validation.value.insights);
  return json({ ok: true, draft: text, warnings: checkCitations(text, validation.value), model: draft.model });
}

/** The real dependencies; the limiter lives as long as the server instance. */
export function defaultNarrativeDeps(getUserId: NarrativeDeps["getUserId"]): NarrativeDeps {
  return { getUserId, requestDraft: (body) => requestNarrativeDraft(body), limiter: sharedLimiter };
}

const sharedLimiter = new RateLimiter();
