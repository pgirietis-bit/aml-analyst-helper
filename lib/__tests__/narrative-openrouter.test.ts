import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

vi.mock("server-only", () => ({}));

const { buildOpenRouterRequest, requestNarrativeDraft, MAX_DRAFT_LENGTH } = await import("../narrative/openrouter");

const ENV = { apiKey: "test-key", model: "vendor/model-1.0" };
const BODY = '{"profile":{}}';

const reply = (content: unknown, finish_reason: unknown = "stop") =>
  vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content } }] })));

let info: MockInstance<typeof console.info>;
beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  info.mockRestore();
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
