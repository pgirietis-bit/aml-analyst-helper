// Server only: the OpenRouter key must never reach the browser.
import "server-only";

import { NARRATIVE_SYSTEM_PROMPT, narrativeUserMessage } from "./prompt";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const TIMEOUT_MS = 90_000;
/** Reasoning tokens count against this too, so it is far above what the draft itself needs. */
const MAX_OUTPUT_TOKENS = 8_000;
/** Longest draft passed on to the browser, in characters. */
export const MAX_DRAFT_LENGTH = 20_000;
/** An OpenRouter model id: "vendor/model" with letters, digits and . _ - : only. */
const MODEL_ID = /^[a-z0-9-]+\/[a-z0-9._:-]+$/i;

/** Fixed error codes; never a message from the provider (it could echo the request). */
export type NarrativeError = "not-configured" | "timeout" | "upstream" | "empty";

export type DraftResult = { ok: true; text: string; model: string } | { ok: false; error: NarrativeError };

export type OpenRouterEnv = { apiKey: string | undefined; model: string | undefined };

export const readOpenRouterEnv = (): OpenRouterEnv => ({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: process.env.OPENROUTER_MODEL,
});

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
 * validateNarrativePayload accepted, unchanged. Never throws and never logs the payload or the reply.
 */
export async function requestNarrativeDraft(
  checkedBody: string,
  env: OpenRouterEnv = readOpenRouterEnv(),
  fetchImpl: typeof fetch = fetch,
): Promise<DraftResult> {
  if (!env.apiKey || !env.model || !MODEL_ID.test(env.model)) return { ok: false, error: "not-configured" };
  let response: Response;
  try {
    response = await fetchImpl(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildOpenRouterRequest(env.model, checkedBody)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "upstream" };
  }
  if (!response.ok) return { ok: false, error: "upstream" };
  try {
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim() === "") return { ok: false, error: "empty" };
    return { ok: true, text: text.slice(0, MAX_DRAFT_LENGTH), model: env.model };
  } catch {
    return { ok: false, error: "upstream" };
  }
}
