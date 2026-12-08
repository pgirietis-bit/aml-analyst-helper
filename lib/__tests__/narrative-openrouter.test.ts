import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

vi.mock("server-only", () => ({}));

const { buildOpenRouterRequest, requestNarrativeDraft, MAX_DRAFT_LENGTH } = await import("../narrative/openrouter");
const { NARRATIVE_SYSTEM_PROMPT } = await import("../narrative/prompt");

const ENV = { apiKey: "test-key", model: "vendor/model-1.0" };
const BODY = '{"profile":{}}';

const reply = (content: unknown, finish_reason: unknown = "stop") =>
  vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content } }] })));

let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe("buildOpenRouterRequest", () => {
  it("always asks for zero data retention and no data collection", () => {
    const req = buildOpenRouterRequest("vendor/model", BODY);
    expect(req.provider).toEqual({ zdr: true, data_collection: "deny" });
  });

  it("limits reasoning and leaves room for the draft", () => {
    const req = buildOpenRouterRequest("vendor/model", BODY);
    expect(req.reasoning).toEqual({ effort: "low" });
    expect(req.max_tokens).toBe(8_000);
  });

  // With require_parameters, OpenRouter would refuse to route to a model without reasoning support.
  it("does not require providers to support every parameter", () => {
    for (const model of ["anthropic/claude-sonnet-5.5", "mistralai/mistral-medium-3-5", "vendor/no-reasoning"]) {
      expect(buildOpenRouterRequest(model, BODY).provider).not.toHaveProperty("require_parameters");
    }
  });

  it("sends the checked body text unchanged in the user message", () => {
    const req = buildOpenRouterRequest("vendor/model", BODY);
    expect(req.messages[1].content.endsWith(BODY)).toBe(true);
  });
});

describe("requestNarrativeDraft", () => {
  it("returns the draft text", async () => {
    const fetchImpl = reply("## Client profile\nText [row 2].");
    const r = await requestNarrativeDraft(BODY, ENV, fetchImpl as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, text: "## Client profile\nText [row 2].", model: ENV.model });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(JSON.parse(String(init.body)).provider).toEqual({ zdr: true, data_collection: "deny" });
  });

  it("refuses to call without a key or a valid model id", async () => {
    const fetchImpl = reply("x");
    for (const env of [{ ...ENV, apiKey: undefined }, { ...ENV, model: undefined }, { ...ENV, model: "bad model" }]) {
      expect(await requestNarrativeDraft(BODY, env, fetchImpl as unknown as typeof fetch)).toEqual({ ok: false, error: "not-configured" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns fixed error codes, never the provider's message", async () => {
    const failing = vi.fn(async () => new Response("provider says: secret details", { status: 500 }));
    expect(await requestNarrativeDraft(BODY, ENV, failing as unknown as typeof fetch)).toEqual({ ok: false, error: "upstream" });
    expect(await requestNarrativeDraft(BODY, ENV, reply("") as unknown as typeof fetch)).toEqual({ ok: false, error: "empty" });
    const throwing = vi.fn(async () => {
      throw new TypeError("network down");
    });
    expect(await requestNarrativeDraft(BODY, ENV, throwing as unknown as typeof fetch)).toEqual({ ok: false, error: "upstream" });
  });

  it.each<[string, unknown]>([
    ["length", "## Summary\nPayments each within"],
    ["length", ""],
    ["length", null],
    ["something_new", "## Summary\nPayments each within"],
  ])("returns cut-off and no text for finish_reason %s with content %j", async (finishReason, content) => {
    const r = await requestNarrativeDraft(BODY, ENV, reply(content, finishReason) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, error: "cut-off" });
  });

  it.each<[string, unknown]>([
    ["content_filter", "## Summary\nPayments each within"],
    ["error", "## Summary\nPayments each within"],
    ["tool_calls", "## Summary\nPayments each within"],
  ])("returns upstream and no text for finish_reason %s with content %j", async (finishReason, content) => {
    const r = await requestNarrativeDraft(BODY, ENV, reply(content, finishReason) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, error: "upstream" });
  });

  it("returns cut-off when finish_reason is missing", async () => {
    const noReason = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "Text" } }] })));
    expect(await requestNarrativeDraft(BODY, ENV, noReason as unknown as typeof fetch)).toEqual({ ok: false, error: "cut-off" });
  });

  it("returns empty for a reply without choices", async () => {
    const none = vi.fn(async () => new Response(JSON.stringify({ error: { code: 502 } })));
    expect(await requestNarrativeDraft(BODY, ENV, none as unknown as typeof fetch)).toEqual({ ok: false, error: "empty" });
  });

  it("accepts a reply of the maximum length and refuses a longer one", async () => {
    const call = (length: number) => requestNarrativeDraft(BODY, ENV, reply("a".repeat(length)) as unknown as typeof fetch);
    expect((await call(MAX_DRAFT_LENGTH)).ok).toBe(true);
    expect(await call(MAX_DRAFT_LENGTH + 1)).toEqual({ ok: false, error: "cut-off" });
  });

  it("reports a timeout that happens while the reply is read", async () => {
    const slow = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    }));
    expect(await requestNarrativeDraft(BODY, ENV, slow as unknown as typeof fetch)).toEqual({ ok: false, error: "timeout" });
  });
});

describe("requestNarrativeDraft logging", () => {
  const respond = (data: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(data), { status })) as unknown as typeof fetch;
  const lines = () => info.mock.calls.map((args) => args.join(" "));

  it.each(["stop", "length"])("logs finish_reason %s and the token counts, never content", async (finishReason) => {
    const data = {
      choices: [{ finish_reason: finishReason, message: { content: "Draft SECRET_TEXT", reasoning: "SECRET_REASONING" } }],
      usage: { prompt_tokens: 900, completion_tokens: 3000, completion_tokens_details: { reasoning_tokens: 2708 } },
    };
    await requestNarrativeDraft('{"profile":"SECRET_BODY"}', ENV, respond(data));
    expect(lines()).toEqual([`narrative call finish_reason=${finishReason} reasoning_tokens=2708 completion_tokens=3000`]);
  });

  // A model without reasoning support sends no reasoning count.
  it("accepts a reply without reasoning token details", async () => {
    const data = { choices: [{ finish_reason: "stop", message: { content: "Text" } }], usage: { completion_tokens: 600 } };
    expect((await requestNarrativeDraft(BODY, ENV, respond(data))).ok).toBe(true);
    expect(lines()).toEqual(["narrative call finish_reason=stop reasoning_tokens=unknown completion_tokens=600"]);
  });

  it("never logs unexpected values as received", async () => {
    const data = {
      choices: [{ finish_reason: "SECRET_REASON", message: { content: "Text" } }],
      usage: { completion_tokens: "SECRET_COUNT", completion_tokens_details: { reasoning_tokens: { SECRET: 1 } } },
    };
    await requestNarrativeDraft(BODY, ENV, respond(data));
    expect(lines()).toEqual(["narrative call finish_reason=other reasoning_tokens=unknown completion_tokens=unknown"]);
  });

  it("logs one line for a failed call too", async () => {
    const throwing = vi.fn(async () => {
      throw new TypeError("SECRET network detail");
    }) as unknown as typeof fetch;
    await requestNarrativeDraft(BODY, ENV, throwing);
    await requestNarrativeDraft(BODY, ENV, respond({ error: { message: "SECRET" } }, 500));
    const failed = "narrative call finish_reason=none reasoning_tokens=unknown completion_tokens=unknown";
    expect(lines()).toEqual([failed, failed]);
  });

  it("logs nothing when no call is made", async () => {
    await requestNarrativeDraft(BODY, { ...ENV, apiKey: undefined }, respond({}));
    expect(info).not.toHaveBeenCalled();
  });
});

describe("requestNarrativeDraft failure logging", () => {
  const KEY = "sk-or-v1-0123456789abcdef";
  const CASE = JSON.stringify({ rows: [{ description: "Loan return for garden shed", counterparty: "CP_001" }] });
  const respond = (data: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(data), { status })) as unknown as typeof fetch;
  const call = (fetchImpl: typeof fetch) => requestNarrativeDraft(CASE, { ...ENV, apiKey: KEY }, fetchImpl);
  const failures = () => warn.mock.calls.map((args) => args.join(" "));
  const line = (status: number | "none", message: string) => `narrative call failed status=${status} message="${message}"`;

  it("logs the status and the error message, never the metadata", async () => {
    await call(respond({ error: { message: "User not found.", metadata: { raw: "SECRET_RAW" } } }, 401));
    expect(failures()).toEqual([line(401, "User not found.")]);
  });

  it.each<[string, string]>([
    ["the whole case data", `Bad input: ${CASE}`],
    ["the case data JSON-escaped", `Bad input: ${JSON.stringify(CASE)}`],
    ["part of a description", "Flagged text: Loan return for gar"],
    ["a single case value", "Unknown id CP_001"],
    ["part of the instructions", NARRATIVE_SYSTEM_PROMPT.slice(0, 40)],
  ])("withholds a message that echoes %s", async (_name, message) => {
    await call(respond({ error: { message } }, 400));
    expect(failures()).toEqual([line(400, "(withheld)")]);
  });

  it.each([KEY, "sk-or-v1-0123...cdef"])("removes the key %s from the message", async (shown) => {
    await call(respond({ error: { message: `Invalid key ${shown} given` } }, 401));
    expect(failures()).toEqual([line(401, "Invalid key [key] given")]);
  });

  it("keeps the message on one line of at most 200 characters", async () => {
    await call(respond({ error: { message: `Down\r\nfor\tnow ${"z".repeat(500)}` } }, 503));
    expect(failures()).toEqual([line(503, `Down for now ${"z".repeat(187)}`)]);
  });

  it("never logs an error body that is not JSON", async () => {
    const html = vi.fn(async () => new Response("<html>SECRET page</html>", { status: 502 }));
    await call(html as unknown as typeof fetch);
    expect(failures()).toEqual([line(502, "upstream")]);
  });

  it.each<[string, unknown]>([
    ["at the top level", { error: { message: "Provider overloaded" } }],
    ["in the choice", { choices: [{ finish_reason: "error", error: { message: "Provider overloaded" } }] }],
  ])("logs an error inside a 200 reply %s", async (_name, data) => {
    await call(respond(data));
    expect(failures()).toEqual([line(200, "Provider overloaded")]);
  });

  it.each<[string, string]>([
    ["length", "cut-off"],
    ["stop", "empty"],
  ])("logs a reply with finish_reason %s and no usable text as %s", async (finishReason, code) => {
    await call(respond({ choices: [{ finish_reason: finishReason, message: { content: "" } }] }));
    expect(failures()).toEqual([line(200, code)]);
  });

  it.each<[string, Error, string]>([
    ["an error code", new TypeError("SECRET detail", { cause: { code: "ECONNREFUSED" } }), "ECONNREFUSED"],
    ["an error name", new TypeError(`SECRET header Bearer ${KEY}`), "TypeError"],
    ["a timeout", new DOMException("SECRET", "TimeoutError"), "TimeoutError"],
  ])("logs a network failure by %s, never its message", async (_name, error, label) => {
    const throwing = vi.fn(async () => {
      throw error;
    }) as unknown as typeof fetch;
    await call(throwing);
    expect(failures()).toEqual([line("none", label)]);
  });

  it("logs no failure for a good draft", async () => {
    await call(reply("Text") as unknown as typeof fetch);
    expect(failures()).toEqual([]);
  });
});
