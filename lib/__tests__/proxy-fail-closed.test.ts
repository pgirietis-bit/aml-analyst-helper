import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// hasEnvVars is evaluated when lib/utils is imported, so each test sets the
// environment first and imports the proxy afterwards.
async function run(nodeEnv: string, path = "/protected/new-case") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  const { updateSession } = await import("../supabase/proxy");
  return updateSession(new NextRequest(`http://localhost${path}`));
}

describe("proxy without Supabase env vars", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it.each(["production", "test"])("fails closed with 503 when NODE_ENV is %s", async (env) => {
    const res = await run(env);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Authentication is not configured.");
  });

  it("fails closed on public paths too, since the session cannot be checked", async () => {
    expect((await run("production", "/auth/login")).status).toBe(503);
  });

  it("skips the check only in development", async () => {
    const res = await run("development");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});
