import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// hasEnvVars is evaluated at import time, so env is set before importing the proxy.
async function call(path: string, nodeEnv = "production", supabase = true) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabase ? "https://abcdefgh.supabase.co" : "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", supabase ? "sb_publishable_test" : "");
  const { proxy } = await import("../../proxy");
  return proxy(new NextRequest(`http://localhost${path}`));
}

describe("proxy Cache-Control", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/", "/auth/login", "/auth/error", "/api/narrative"])("is private, no-store on the public path %s", async (path) => {
    expect((await call(path)).headers.get("cache-control")).toBe("private, no-store");
  });

  it("is private, no-store on the redirect that sends a signed-out visitor away from a protected page", async () => {
    // No session cookie: getClaims() finds no user, so the proxy redirects to the login page.
    const res = await call("/protected/new-case");
    expect(res.status).toBe(307);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is private, no-store on the fail-closed 503 when Supabase is not configured", async () => {
    const res = await call("/protected/new-case", "production", false);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
