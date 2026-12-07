import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildAiView } from "../ai-view";
import { parseTransactionsCsv } from "../parse-csv";
import { sendNarrativeRequest } from "../send-narrative";
import { buildCounterpartySummary } from "../summary";
import type { SafeToSend } from "../safe-to-send";
import type { AiPayload } from "../mask";

const ROOT = join(__dirname, "..", "..");

function cleanView() {
  const csv = readFileSync(join(ROOT, "sample-data", "demo-case-1-pass-through-uae.csv"), "utf8");
  const transactions = parseTransactionsCsv(csv).transactions;
  const view = buildAiView(transactions, buildCounterpartySummary(transactions), { businessActivity: "", riskLevel: "", country: "" });
  if (view.status !== "clean") throw new Error("expected clean");
  return view;
}

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("sendNarrativeRequest", () => {
  it("sends safe.body exactly as it is, as JSON, to /api/narrative", async () => {
    const view = cleanView();
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, draft: "text", warnings: [], model: "m/m" }));
    const r = await sendNarrativeRequest(view.safe, fetchImpl as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, draft: "text", warnings: [], model: "m/m" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/narrative");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(view.safe.body);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("refuses anything that is not a SafeToSend, before any network call", async () => {
    const view = cleanView();
    const fetchImpl = vi.fn();
    const forged = { payload: view.masked, body: view.safe.body } as unknown as SafeToSend<AiPayload>;
    await expect(sendNarrativeRequest(forged, fetchImpl as unknown as typeof fetch)).rejects.toThrow("Payload did not pass the leak check");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps error codes to fixed messages, and unknown codes to a generic one", async () => {
    const view = cleanView();
    const call = (res: Response) => sendNarrativeRequest(view.safe, vi.fn(async () => res) as unknown as typeof fetch);
    expect(await call(jsonResponse({ ok: false, error: "rate-limited" }, 429))).toEqual({
      ok: false,
      message: "Too many requests. Wait a few minutes and try again.",
    });
    expect(await call(jsonResponse({ ok: false, error: "cut-off" }, 502))).toEqual({ ok: false, message: "Draft was cut off – send again" });
    expect(await call(jsonResponse({ ok: false, error: "constructor" }, 400))).toEqual({
      ok: false,
      message: "The draft could not be created. Try again.",
    });
    expect(await call(new Response("<html>", { status: 200 }))).toEqual({ ok: false, message: "The draft could not be created. Try again." });
    expect(await call(new Response(null, { status: 307, headers: { location: "/auth/login" } }))).toEqual({
      ok: false,
      message: "Your session has expired. Sign in again and retry.",
    });
  });

  it("returns a fixed message when the network fails", async () => {
    const view = cleanView();
    const r = await sendNarrativeRequest(view.safe, vi.fn(async () => { throw new TypeError("offline"); }) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: "The server could not be reached. Check the connection and try again." });
  });
});

describe("public sample cases", () => {
  it("are exact copies of sample-data/", () => {
    const files = readdirSync(join(ROOT, "public", "samples")).sort();
    expect(files).toEqual(readdirSync(join(ROOT, "sample-data")).filter((f) => f.endsWith(".csv")).sort());
    for (const f of files) {
      expect(readFileSync(join(ROOT, "public", "samples", f), "utf8")).toBe(readFileSync(join(ROOT, "sample-data", f), "utf8"));
    }
  });
});
