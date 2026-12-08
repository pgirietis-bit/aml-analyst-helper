import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildAiView } from "../ai-view";
import { computeFlags } from "../flags";
import { maskCase } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { createSafeToSend } from "../safe-to-send";
import { buildCounterpartySummary } from "../summary";
import { ANALYST_DECISION_LINE, NO_FLAGS_LINE } from "../narrative/prompt";
import { RateLimiter } from "../narrative/rate-limit";
import { NARRATIVE_LIMITS } from "../narrative/validate-payload";

vi.mock("server-only", () => ({}));
const { handleNarrativeRequest } = await import("../narrative/handler");
const { sendNarrativeRequest } = await import("../send-narrative");
const { requestNarrativeDraft } = await import("../narrative/openrouter");
type Deps = Parameters<typeof handleNarrativeRequest>[1];

const URL_ = "https://app.example/api/narrative";

/** The exact body the browser sends: safe.body of a real masked demo case. */
function safeBody(): string {
  const csv = readFileSync(join(__dirname, "..", "..", "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
  const transactions = parseTransactionsCsv(csv).transactions;
  const { masked } = maskCase(transactions, buildCounterpartySummary(transactions), computeFlags(transactions), {
    businessActivity: "Online shop",
    riskLevel: "medium",
    country: "LT",
  });
  const safe = createSafeToSend(masked);
  if (!safe.ok) throw new Error("demo payload did not pass");
  return safe.value.body;
}

const GOOD_DRAFT = `## Client profile\nMedium risk client [row 2].\n\n## Draft conclusion\nIndicators suggest further review [rows 2, 3].\n${ANALYST_DECISION_LINE}`;

function deps(over: Partial<Deps> = {}): Deps & { requestDraft: ReturnType<typeof vi.fn> } {
  return {
    getUserId: async () => "user-1",
    requestDraft: vi.fn(async () => ({ ok: true as const, text: GOOD_DRAFT, model: "vendor/model" })),
    limiter: new RateLimiter(10, 60_000),
    ...over,
  } as Deps & { requestDraft: ReturnType<typeof vi.fn> };
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request(URL_, { method: "POST", body, headers: { "content-type": "application/json", origin: "https://app.example", ...headers } });

async function call(req: Request, d = deps()) {
  const res = await handleNarrativeRequest(req, d);
  return { status: res.status, body: await res.json(), d };
}

describe("/api/narrative handler", () => {
  it("returns the draft and citation warnings for a valid masked case", async () => {
    const body = safeBody();
    const { status, body: out, d } = await call(post(body));
    expect(status).toBe(200);
    expect(out.ok).toBe(true);
    expect(out.draft).toBe(GOOD_DRAFT);
    expect(Array.isArray(out.warnings)).toBe(true);
    // The model gets the exact text the browser sent, not a re-serialised copy.
    expect(d.requestDraft).toHaveBeenCalledWith(body);
  });

  it.each(["demo-case-1-pass-through-uae.csv", "demo-case-2-online-pharma-funnel.csv"])(
    "accepts the body the real client sends for %s",
    async (file) => {
      const csv = readFileSync(join(__dirname, "..", "..", "sample-data", file), "utf8");
      const parsed = parseTransactionsCsv(csv);
      const view = buildAiView(
        parsed.transactions,
        buildCounterpartySummary(parsed.transactions),
        { businessActivity: "Online shop", riskLevel: "medium", country: "LT" },
        parsed.aiBlockedReasons,
      );
      if (view.status !== "clean") throw new Error(`demo case is not clean: ${view.status}`);

      const d = deps();
      const sent: string[] = [];
      let status = 0;
      // sendNarrativeRequest chooses the body and headers; only the browser's Origin header is added.
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        sent.push(init.body as string);
        const headers = { ...(init.headers as Record<string, string>), origin: "https://app.example" };
        const response = await handleNarrativeRequest(new Request(URL_, { method: "POST", body: init.body, headers }), d);
        status = response.status;
        return response;
      }) as unknown as typeof fetch;
      const result = await sendNarrativeRequest(view.safe, fetchImpl);

      expect(sent).toEqual([view.safe.body]);
      expect(view.safe.body).toBe(JSON.stringify(JSON.parse(view.safe.body)));
      expect(status).toBe(200);
      expect(result.ok).toBe(true);
      expect(d.requestDraft).toHaveBeenCalledWith(view.safe.body);
    },
  );

  it("writes the no-flags line itself, once, even when the model wrote it too", async () => {
    const csv = readFileSync(join(__dirname, "fixtures", "no-flags-case.csv"), "utf8");
    const parsed = parseTransactionsCsv(csv);
    const view = buildAiView(
      parsed.transactions,
      buildCounterpartySummary(parsed.transactions),
      { businessActivity: "", riskLevel: "low", country: "LT" },
      parsed.aiBlockedReasons,
    );
    if (view.status !== "clean") throw new Error(`no-flags case is not clean: ${view.status}`);
    expect(JSON.parse(view.safe.body).flags).toEqual([]);

    const text = `## Summary\nRegular payments [row 2]. ${NO_FLAGS_LINE}\n\n## Trigger\n${NO_FLAGS_LINE}\n\n## Draft conclusion\n- To check: whether the card withdrawal goes to the customer's own card [row 5].\n${ANALYST_DECISION_LINE}`;
    const requestDraft = vi.fn(async () => ({ ok: true as const, text, model: "vendor/model" }));
    const { body: out } = await call(post(view.safe.body), deps({ requestDraft }));

    expect(out.draft.split(NO_FLAGS_LINE)).toHaveLength(2);
    expect(out.draft).toContain(`## Trigger\n${NO_FLAGS_LINE}\n`);
    expect(out.warnings).toEqual([]);
  });

  it("rejects an unauthenticated request without calling the model", async () => {
    const { status, body, d } = await call(post(safeBody()), deps({ getUserId: async () => null }));
    expect(status).toBe(401);
    expect(body).toEqual({ ok: false, error: "unauthenticated" });
    expect(d.requestDraft).not.toHaveBeenCalled();
  });

  it("fails closed when auth cannot be checked", async () => {
    const { status } = await call(post(safeBody()), deps({ getUserId: async () => { throw new Error("no env"); } }));
    expect(status).toBe(503);
  });

  it("rejects an unmasked payload without calling the model", async () => {
    const raw = JSON.parse(safeBody());
    raw.transactions[0].counterpartyName = "Jonas Petraitis";
    const { status, body, d } = await call(post(JSON.stringify(raw)));
    expect(status).toBe(422);
    expect(body).toEqual({ ok: false, error: "invalid-payload" });
    expect(JSON.stringify(body)).not.toContain("Jonas");
    expect(d.requestDraft).not.toHaveBeenCalled();
  });

  it("rejects a body with a duplicate key without calling the model", async () => {
    const valid = safeBody();
    const [head, tail] = valid.split('"transactions":[');
    // The validator would see only the last (masked) value; the raw text also holds the first one.
    const body = `${head}"transactions":[${tail.replace('"counterpartyName":', '"counterpartyName":"Ivan Petrov","counterpartyName":')}`;
    expect(body).toContain("Ivan Petrov");
    expect(JSON.parse(body)).toEqual(JSON.parse(valid));
    const { status, body: out, d } = await call(post(body));
    expect(status).toBe(422);
    expect(out).toEqual({ ok: false, error: "invalid-payload" });
    expect(d.requestDraft).not.toHaveBeenCalled();
  });

  it("rejects a valid payload with extra whitespace without calling the model", async () => {
    const valid = safeBody();
    for (const body of [JSON.stringify(JSON.parse(valid), null, 2), ` ${valid}`, `${valid}
`]) {
      const { status, body: out, d } = await call(post(body));
      expect(status).toBe(422);
      expect(out).toEqual({ ok: false, error: "invalid-payload" });
      expect(d.requestDraft).not.toHaveBeenCalled();
    }
  });

  it("rejects a cross-site origin, a wrong content type, bad JSON and a too-large body", async () => {
    expect((await call(post(safeBody(), { origin: "https://evil.example" }))).status).toBe(403);
    expect((await call(post(safeBody(), { "content-type": "text/plain" }))).status).toBe(415);
    expect((await call(post("{not json"))).status).toBe(400);
    expect((await call(post("x".repeat(NARRATIVE_LIMITS.maxBodyBytes + 1)))).status).toBe(413);
  });

  it("rejects a cross-site call by Fetch Metadata even without an Origin header", async () => {
    const req = new Request(URL_, { method: "POST", body: safeBody(), headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" } });
    expect((await call(req)).status).toBe(403);
    const same = new Request(URL_, { method: "POST", body: safeBody(), headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" } });
    expect((await call(same)).status).toBe(200);
  });

  it("stops reading a body larger than the limit even when Content-Length is missing", async () => {
    const big = "x".repeat(NARRATIVE_LIMITS.maxBodyBytes + 1);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big));
        controller.close();
      },
    });
    const req = new Request(URL_, {
      method: "POST",
      body: stream,
      headers: { "content-type": "application/json", origin: "https://app.example" },
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(req.headers.get("content-length")).toBeNull();
    expect((await call(req)).status).toBe(413);
  });

  it("rate-limits a user", async () => {
    const d = deps({ limiter: new RateLimiter(1, 60_000) });
    expect((await call(post(safeBody()), d)).status).toBe(200);
    expect((await call(post(safeBody()), d)).status).toBe(429);
  });

  it("does not count refused payloads against the rate limit", async () => {
    const d = deps({ limiter: new RateLimiter(1, 60_000) });
    expect((await call(post("{not json"), d)).status).toBe(400);
    const raw = JSON.parse(safeBody());
    raw.transactions[0].counterpartyName = "Jonas Petraitis";
    expect((await call(post(JSON.stringify(raw)), d)).status).toBe(422);
    expect((await call(post(safeBody()), d)).status).toBe(200);
  });

  it("passes on fixed model error codes", async () => {
    const d = deps({ requestDraft: vi.fn(async () => ({ ok: false as const, error: "timeout" as const })) });
    const { status, body } = await call(post(safeBody()), d);
    expect(status).toBe(504);
    expect(body).toEqual({ ok: false, error: "timeout" });
  });

  it("answers a cut-off model reply with an error and none of the partial text", async () => {
    const modelReply = { choices: [{ finish_reason: "length", message: { content: "## Summary\nPayments each within" } }] };
    const fetchImpl = (async () => new Response(JSON.stringify(modelReply))) as unknown as typeof fetch;
    const d = deps({ requestDraft: (body) => requestNarrativeDraft(body, { apiKey: "test-key", model: "vendor/model" }, fetchImpl) });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const { status, body } = await call(post(safeBody()), d);
      expect(status).toBe(502);
      expect(body).toEqual({ ok: false, error: "cut-off" });
    } finally {
      info.mockRestore();
    }
  });

  it("returns warnings for a draft with a made-up row", async () => {
    const d = deps({ requestDraft: vi.fn(async () => ({ ok: true as const, text: GOOD_DRAFT.replace("[row 2]", "[row 999]"), model: "m/m" })) });
    const { body } = await call(post(safeBody()), d);
    expect(body.warnings).toContainEqual({ kind: "unknown-row", row: 999 });
  });
});

describe("RateLimiter", () => {
  it("allows again after the window", () => {
    const l = new RateLimiter(1, 1_000);
    expect(l.allow("u", 0)).toBe(true);
    expect(l.allow("u", 500)).toBe(false);
    expect(l.allow("u", 1_500)).toBe(true);
    expect(l.allow("other", 500)).toBe(true);
  });
});

/** Parsed JSON that a test changes freely. */
type Json = ReturnType<typeof JSON.parse>;

describe("/api/narrative handler: tampered insights", () => {
  const tamper = (change: (insights: Json) => void) => {
    const payload = JSON.parse(safeBody());
    change(payload.insights);
    return JSON.stringify(payload);
  };

  it.each<[string, (i: Json) => void, string]>([
    ["a changed total", (i) => (i.countries.in.byCurrency[0].countries[0].total = 987654), "countries.in.byCurrency[0].countries[0].total"],
    ["a value used as a field name", (i) => (i["Ivan Petrov"] = "LT121000011101001000"), "(unknown field)"],
  ])("refuses %s and logs only the field path", async (_name, change, path) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { status, body, d } = await call(post(tamper(change)));
      expect(status).toBe(422);
      expect(body).toEqual({ ok: false, error: "invalid-payload" });
      expect(d.requestDraft).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([[`insights mismatch ${path}`]]);
    } finally {
      warn.mockRestore();
    }
  });

  it("logs nothing for a valid case", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await call(post(safeBody()))).status).toBe(200);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
