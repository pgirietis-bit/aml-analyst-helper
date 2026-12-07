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

type Reply = {
  choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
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
 * validateNarrativePayload accepted, unchanged. Never throws and never logs the payload or the reply's text.
 */
export async function requestNarrativeDraft(
  checkedBody: string,
  env: OpenRouterEnv = readOpenRouterEnv(),
  fetchImpl: typeof fetch = fetch,
): Promise<DraftResult> {
  if (!env.apiKey || !env.model || !MODEL_ID.test(env.model)) return { ok: false, error: "not-configured" };
  let reply: Reply | undefined;
  try {
    const response = await fetchImpl(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildOpenRouterRequest(env.model, checkedBody)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) return { ok: false, error: "upstream" };
    reply = (await response.json()) as Reply;
    return toDraft(reply, env.model);
  } catch (error) {
    // The timeout can also fire while the reply is being read.
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "upstream" };
  } finally {
    logCall(reply);
  }
}
