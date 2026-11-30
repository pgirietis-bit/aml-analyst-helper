import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, "..", "..");
const DATA_ACCESS = "lib/supabase/require-user.ts";
const PROXY_CLIENT = "lib/supabase/proxy.ts";
const SERVER_CLIENT = "lib/supabase/server.ts";

/** All app source files ("/" separators), without tests, dependencies or build output. */
function sourceFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".git", "__tests__"].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(?:ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(relative(ROOT, path).split(sep).join("/"));
  }
  return out;
}
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const isClientComponent = (source: string) => /^\s*["']use client["']/.test(source);

describe("server-side Supabase access goes through one data-access module", () => {
  const files = sourceFiles();

  it("finds the source files", () => {
    expect(files).toContain(DATA_ACCESS);
    expect(files.length).toBeGreaterThan(20);
  });

  it("only the data-access module imports the server client", () => {
    const importers = files.filter((f) => /from\s+["'](?:@\/lib\/supabase|\.)\/server["']/.test(read(f)));
    expect(importers).toEqual([DATA_ACCESS]);
  });

  it("only the server client and the proxy create a server Supabase client", () => {
    const creators = files.filter((f) => /\bcreateServerClient\b/.test(read(f)));
    expect(creators.sort()).toEqual([PROXY_CLIENT, SERVER_CLIENT].sort());
  });

  it("getClaims() (no Auth server check) is used only by the proxy", () => {
    const users = files.filter((f) => /\.getClaims\(/.test(read(f)));
    expect(users).toEqual([PROXY_CLIENT]);
  });

  it("no server file outside lib/supabase/ calls the Supabase client directly", () => {
    const offenders = files.filter((f) => {
      if (f.startsWith("lib/supabase/")) return false;
      const source = read(f);
      return !isClientComponent(source) && /\bsupabase\s*\.\s*(?:auth|from|rpc|storage)\b/.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("every API route handler checks the user through the data-access module", () => {
    const routes = files.filter((f) => /^app\/api\/.+\/route\.ts$/.test(f));
    expect(routes.length).toBeGreaterThan(0);
    for (const f of routes) {
      expect(read(f), f).toMatch(/from\s+["']@\/lib\/supabase\/require-user["']/);
      expect(read(f), f).toMatch(/\b(?:getUser|requireUser)\(/);
    }
  });
});

describe("verifyEmailLink", () => {
  it("returns fixed codes and never throws", async () => {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    const verifyOtp = vi
      .fn()
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { code: "otp_expired" } })
      .mockResolvedValueOnce({ error: { code: "something_else", message: "<script>" } })
      .mockRejectedValueOnce(new Error("network"));
    vi.doMock("../supabase/server", () => ({ createClient: async () => ({ auth: { verifyOtp } }) }));
    const { verifyEmailLink } = await import("../supabase/require-user");
    expect(await verifyEmailLink("signup", "hash")).toBe("ok");
    expect(await verifyEmailLink("signup", "hash")).toBe("otp_expired");
    expect(await verifyEmailLink("recovery", "hash")).toBe("unknown");
    expect(await verifyEmailLink("recovery", "hash")).toBe("unknown");
    expect(verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "hash" });
    vi.doUnmock("../supabase/server");
    vi.doUnmock("server-only");
  });
});
