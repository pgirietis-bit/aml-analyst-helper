// Server only: the OpenRouter key must never reach the browser.
import "server-only";

import { NARRATIVE_SYSTEM_PROMPT, narrativeUserMessage } from "./prompt";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const TIMEOUT_MS = 90_000;
/** Reasoning tokens count against this too, so it is far above what the draft itself needs. */
const MAX_OUTPUT_TOKENS = 8_000;
/** Longest draft passed on to the browser, in characters. A longer reply is refused, never shortened. */
export const MAX_DRAFT_LENGTH = 20_000;
/** An OpenRouter model id: "vendor/model" with letters, digits and . _ - : only. */
const MODEL_ID = /^[a-z0-9-]+\/[a-z0-9._:-]+$/i;

/** Fixed error codes; never a message from the provider (it could echo the request). */
export type NarrativeError = "not-configured" | "timeout" | "upstream" | "empty" | "cut-off";

export type DraftResult = { ok: true; text: string; model: string } | { ok: false; error: NarrativeError };

export type OpenRouterEnv = { apiKey: string | undefined; model: string | undefined };

export const readOpenRouterEnv = (): OpenRouterEnv => ({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: process.env.OPENROUTER_MODEL,
});

type ProviderError = { message?: unknown };

type Reply = {
  error?: ProviderError;
  choices?: { finish_reason?: unknown; message?: { content?: unknown }; error?: ProviderError }[];
  usage?: { completion_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } };
};

/** OpenRouter's normalised values. Anything else is logged as "other", never as received. */
const FINISH_REASONS: readonly unknown[] = ["stop", "length", "content_filter", "tool_calls", "error"];

/** One line per model call: why it ended and the token counts. Fixed words and numbers only, no content. */
function logCall(reply: Reply | undefined): void {
  const reason = reply?.choices?.[0]?.finish_reason;
  const finish = reason == null ? "none" : FINISH_REASONS.includes(reason) ? reason : "other";
  const count = (value: unknown) => (typeof value === "number" ? value : "unknown");
  console.info(
    `narrative call finish_reason=${finish}` +
      ` reasoning_tokens=${count(reply?.usage?.completion_tokens_details?.reasoning_tokens)}` +
      ` completion_tokens=${count(reply?.usage?.completion_tokens)}`,
  );
}

/** Longest provider message written to the log, in characters. */
const MAX_LOGGED_MESSAGE = 200;
/** A run this long shared with the request counts as an echo of it. */
const ECHO_RUN = 16;
/** Shorter case values are too common in ordinary error messages to count as an echo. */
const ECHO_VALUE = 6;

type ModelRequest = ReturnType<typeof buildOpenRouterRequest>;

const flatten = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").toLowerCase();

/** Every text and number in the case data. */
function caseValues(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(caseValues) : [];
}

/** True if the message repeats part of what was sent, plain or JSON-escaped. */
function echoesRequest(message: string, request: ModelRequest, checkedBody: string): boolean {
  const text = flatten(message);
  const sent = flatten([...request.messages.map((m) => m.content), JSON.stringify(request.messages)].join(" "));
  for (let i = 0; i + ECHO_RUN <= text.length; i++) {
    if (sent.includes(text.slice(i, i + ECHO_RUN))) return true;
  }
  return caseValues(JSON.parse(checkedBody)).some((v) => v.length >= ECHO_VALUE && text.includes(flatten(v)));
}

/** The provider's error message made safe to log: no key, no echo of the request, one short line. */
function safeMessage(message: string, apiKey: string, request: ModelRequest, checkedBody: string): string {
  if (echoesRequest(message, request, checkedBody)) return "(withheld)";
  return message
    .replaceAll(apiKey, "[key]")
    .replace(/\bsk-[\w*.-]+/g, "[key]")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .slice(0, MAX_LOGGED_MESSAGE);
}

/** A network error's code or name. Its message is never used: it can hold request headers. */
function errorLabel(error: unknown): string {
  if (!(error instanceof Error || error instanceof DOMException)) return "unknown";
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  const label = typeof code === "string" ? code : error.name;
  return /^\w{1,40}$/.test(label) ? label : "unknown";
}

/** One extra line for a failed call. Only error.message is read from a reply, never its body or metadata. */
function logFailure(status: number | "none", message: string): void {
  console.warn(`narrative call failed status=${status} message=${JSON.stringify(message)}`);
}

/** Finish reasons where sending again is not the answer to a cut-off: reported as a service error. */
const FAILED_REASONS: readonly unknown[] = ["content_filter", "error", "tool_calls"];

/** Only a reply the model finished by itself ("stop") is a draft; partial text is never passed on. */
function toDraft(data: Reply, model: string): DraftResult {
  const choice = data.choices?.[0];
  if (!choice) return { ok: false, error: "empty" };
  if (FAILED_REASONS.includes(choice.finish_reason)) return { ok: false, error: "upstream" };
  if (choice.finish_reason !== "stop") return { ok: false, error: "cut-off" };
  const text = choice.message?.content;
  if (typeof text !== "string" || text.trim() === "") return { ok: false, error: "empty" };
  if (text.length > MAX_DRAFT_LENGTH) return { ok: false, error: "cut-off" };
  return { ok: true, text, model };
}

/** The request body sent to OpenRouter. Zero data retention and no data collection on every request. */
export function buildOpenRouterRequest(model: string, checkedBody: string) {
  return {
    model,
    messages: [
      { role: "system", content: NARRATIVE_SYSTEM_PROMPT },
      { role: "user", content: narrativeUserMessage(checkedBody) },
    ],
    temperature: 0.1,
    max_tokens: MAX_OUTPUT_TOKENS,
    // A model without reasoning support ignores this, as long as provider.require_parameters is unset.
    reasoning: { effort: "low" },
    provider: { zdr: true, data_collection: "deny" },
  };
}

/**
 * Asks the configured model for a narrative draft. `checkedBody` must be the request body text that
 * validateNarrativePayload accepted, unchanged. Never throws and never logs the payload, the key or the
 * reply's text.
 */
export async function requestNarrativeDraft(
  checkedBody: string,
  env: OpenRouterEnv = readOpenRouterEnv(),
  fetchImpl: typeof fetch = fetch,
): Promise<DraftResult> {
  const { apiKey, model } = env;
  if (!apiKey || !model || !MODEL_ID.test(model)) return { ok: false, error: "not-configured" };
  const request = buildOpenRouterRequest(model, checkedBody);
  let status: number | "none" = "none";
  let reply: Reply | undefined;
  const providerMessage = (data: Reply | undefined, fallback: NarrativeError) => {
    const message = data?.error?.message ?? data?.choices?.[0]?.error?.message;
    return typeof message === "string" ? safeMessage(message, apiKey, request, checkedBody) : fallback;
  };
  try {
    const response = await fetchImpl(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    status = response.status;
    if (!response.ok) {
      const failure = (await response.json().catch(() => undefined)) as Reply | undefined;
      logFailure(status, providerMessage(failure, "upstream"));
      return { ok: false, error: "upstream" };
    }
    reply = (await response.json()) as Reply;
    const result = toDraft(reply, model);
    if (!result.ok) logFailure(status, providerMessage(reply, result.error));
    return result;
  } catch (error) {
    logFailure(status, errorLabel(error));
    // The timeout can also fire while the reply is being read.
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "upstream" };
  } finally {
    logCall(reply);
  }
}
