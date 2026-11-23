import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SUPABASE_URL = "https://abcdefgh.supabase.co";

// hasEnvVars is evaluated at import time, so env is set before importing the proxy.
async function call(nodeEnv: string, path = "/auth/login", supabase = true) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabase ? SUPABASE_URL : "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", supabase ? "sb_publishable_test" : "");
  const { proxy } = await import("../../proxy");
  return proxy(new NextRequest(`http://localhost${path}`));
}

const directive = (csp: string, name: string) =>
  csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

describe("proxy Content-Security-Policy", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it("sets a nonce-based CSP header", async () => {
    const csp = (await call("production")).headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it("uses a different nonce for every request", async () => {
    const nonce = async () =>
      (await call("production")).headers
        .get("content-security-policy")!
        .match(/'nonce-([^']+)'/)![1];
    expect(await nonce()).not.toBe(await nonce());
  });

  it("limits connect-src to self and the Supabase origin, no wildcard", async () => {
    const csp = (await call("production")).headers.get("content-security-policy")!;
    expect(directive(csp, "connect-src")).toBe(`connect-src 'self' ${SUPABASE_URL}`);
    expect(csp).not.toContain("*");
  });

  it.each(["production", "development"])(
    "never allows 'unsafe-inline' in script-src (%s)",
    async (env) => {
      const csp = (await call(env)).headers.get("content-security-policy")!;
      expect(directive(csp, "script-src")).not.toContain("'unsafe-inline'");
    },
  );

  it("allows 'unsafe-eval' and inline styles only in development", async () => {
    const dev = (await call("development")).headers.get("content-security-policy")!;
    expect(directive(dev, "script-src")).toContain("'unsafe-eval'");
    expect(directive(dev, "style-src")).toContain("'unsafe-inline'");
    const prod = (await call("production")).headers.get("content-security-policy")!;
    expect(directive(prod, "style-src")).not.toContain("'unsafe-inline'");
  });

  it("also sets the CSP on the fail-closed 503 response", async () => {
    const res = await call("production", "/auth/login", false);
    expect(res.status).toBe(503);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  });
});
