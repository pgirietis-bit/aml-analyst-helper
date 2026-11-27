import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { buildOpenRouterRequest, requestNarrativeDraft, MAX_DRAFT_LENGTH } = await import("../narrative/openrouter");

const ENV = { apiKey: "test-key", model: "vendor/model-1.0" };
const BODY = '{"profile":{}}';

const reply = (content: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status }));

describe("buildOpenRouterRequest", () => {
  it("always asks for zero data retention and no data collection", () => {
    const req = buildOpenRouterRequest("vendor/model", BODY);
    expect(req.provider).toEqual({ zdr: true, data_collection: "deny" });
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

  it("cuts a very long reply", async () => {
    const r = await requestNarrativeDraft(BODY, ENV, reply("a".repeat(MAX_DRAFT_LENGTH + 50)) as unknown as typeof fetch);
    expect(r.ok && r.text.length).toBe(MAX_DRAFT_LENGTH);
  });
});
