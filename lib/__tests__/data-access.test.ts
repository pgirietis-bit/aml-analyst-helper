import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, "..", "..");
const DATA_ACCESS = "lib/supabase/require-user.ts";
const PROXY_CLIENT = "lib/supabase/proxy.ts";
const SERVER_CLIENT = "lib/supabase/server.ts";

// ---------- helpers (tested below on small examples) ----------

/** All app source files ("/" separators), without tests, dependencies or build output. */
function sourceFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".git", "__tests__"].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(relative(ROOT, path).split(sep).join("/"));
  }
  return out;
}
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

/** Removes block and line comments, so a function name in a comment does not count as a call. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const isDirective = (source: string, directive: string) =>
  new RegExp(`^\\s*(?:\\/\\/[^\\n]*\\n\\s*|\\/\\*[\\s\\S]*?\\*\\/\\s*)*["']${directive}["']`).test(source);

/**
 * Every module a file loads (static import, side-effect import, export-from, dynamic import(),
 * require()), resolved to a repo path without extension ("@/x" -> "x", "./x" relative to the file).
 */
export function importedModules(file: string, source: string): string[] {
  const specs = [
    ...source.matchAll(/\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...source.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((m) => m[1]);
  return specs.map((spec) => {
    let path = spec;
    if (spec.startsWith("@/")) path = spec.slice(2);
    else if (spec.startsWith(".")) path = posix.normalize(posix.join(posix.dirname(file), spec));
    return path.replace(/\.(?:ts|tsx|js|mjs|cjs)$/, "").replace(/\/index$/, "");
  });
}

/** Direct Supabase calls: auth methods, table / rpc / storage access, on any variable name. */
export function directSupabaseCalls(source: string): boolean {
  const code = stripComments(source);
  return (
    /\.auth\s*\.\s*(?:getUser|getSession|getClaims|verifyOtp|exchangeCodeForSession|signIn\w*|signUp|signOut|updateUser|admin)\b/.test(code) ||
    /\.from\s*\(\s*["'`]/.test(code) ||
    /\.rpc\s*\(/.test(code) ||
    /\.storage\s*\./.test(code)
  );
}

/** A call to getUser() or requireUser() outside comments. */
export const checksUser = (source: string) => /\b(?:getUser|requireUser)\s*\(/.test(stripComments(source));

// ---------- the rules ----------

describe("server-side Supabase access goes through one data-access module", () => {
  const files = sourceFiles();
  const serverFiles = files.filter((f) => !isDirective(read(f), "use client"));

  it("finds the source files", () => {
    expect(files).toContain(DATA_ACCESS);
    expect(files.length).toBeGreaterThan(20);
  });

  it("only the data-access module loads the server client, in any import form", () => {
    const importers = files.filter((f) => importedModules(f, read(f)).includes("lib/supabase/server"));
    expect(importers).toEqual([DATA_ACCESS]);
  });

  it("only the server client and the proxy create a server Supabase client", () => {
    const creators = files.filter((f) => /\bcreateServerClient\b/.test(stripComments(read(f))));
    expect(creators.sort()).toEqual([PROXY_CLIENT, SERVER_CLIENT].sort());
  });

  it("getClaims (no Auth server check) is used only by the proxy, in any form", () => {
    const users = files.filter((f) => /\bgetClaims\b/.test(stripComments(read(f))));
    expect(users).toEqual([PROXY_CLIENT]);
  });

  it("no server file outside lib/supabase/ calls Supabase directly, whatever the variable is called", () => {
    const offenders = serverFiles.filter((f) => !f.startsWith("lib/supabase/") && directSupabaseCalls(read(f)));
    expect(offenders).toEqual([]);
  });

  it("every route handler (including app/auth/**) loads Supabase only through the data-access module", () => {
    const routes = files.filter((f) => /^app\/.+\/route\.ts$/.test(f));
    expect(routes.length).toBeGreaterThan(1);
    for (const f of routes) {
      const mods = importedModules(f, read(f));
      if (mods.some((m) => m.startsWith("@supabase/") || m.startsWith("lib/supabase/"))) {
        expect(mods.filter((m) => m.startsWith("@supabase/") || m.startsWith("lib/supabase/")), f).toEqual(["lib/supabase/require-user"]);
      }
    }
  });

  it("every API route handler and server action checks the user through the data-access module", () => {
    const entryPoints = files.filter((f) => /^app\/api\/.+\/route\.ts$/.test(f) || isDirective(read(f), "use server"));
    expect(entryPoints.length).toBeGreaterThan(0);
    for (const f of entryPoints) {
      const source = read(f);
      expect(importedModules(f, source), f).toContain("lib/supabase/require-user");
      expect(checksUser(source), f).toBe(true);
    }
  });
});

// ---------- the helpers catch what they must ----------

describe("detection helpers", () => {
  const F = "app/api/x/route.ts";

  it("importedModules resolves every import form and ignores unrelated ./server files", () => {
    const forms = [
      'import { createClient } from "@/lib/supabase/server";',
      'import { createClient } from "../../../lib/supabase/server.ts";',
      'import "@/lib/supabase/server";',
      'export { createClient } from "@/lib/supabase/server";',
      'const m = await import("@/lib/supabase/server");',
      'const m = require("../../../lib/supabase/server");',
    ];
    for (const src of forms) expect(importedModules(F, src), src).toContain("lib/supabase/server");
    expect(importedModules("app/other/page.tsx", 'import x from "./server";')).toEqual(["app/other/server"]);
    expect(importedModules("lib/supabase/require-user.ts", 'import { createClient } from "./server";')).toEqual(["lib/supabase/server"]);
  });

  it("directSupabaseCalls catches any variable name and ignores comments and Array.from", () => {
    expect(directSupabaseCalls("const db = await createClient(); await db.from('cases').select();")).toBe(true);
    expect(directSupabaseCalls("await client.auth.getSession();")).toBe(true);
    expect(directSupabaseCalls("await c.rpc('fn');")).toBe(true);
    expect(directSupabaseCalls("await c.storage.from('b');")).toBe(true);
    expect(directSupabaseCalls("// db.from('cases')\nconst a = Array.from(rows);")).toBe(false);
  });

  it("checksUser ignores calls that only appear in comments", () => {
    expect(checksUser("// await getUser()\nexport async function POST() {}")).toBe(false);
    expect(checksUser("/* requireUser() */ export async function POST() { await requireUser(); }")).toBe(true);
  });

  it("stripComments keeps URLs inside strings", () => {
    expect(stripComments('const u = "https://example.com"; // note')).toBe('const u = "https://example.com"; ');
  });
});

describe("getUser", () => {
  async function load(createClient: () => Promise<unknown>) {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    vi.doMock("../supabase/server", () => ({ createClient }));
    const mod = await import("../supabase/require-user");
    vi.doUnmock("../supabase/server");
    vi.doUnmock("server-only");
    return mod.getUser;
  }

  it("returns the user verified by the Auth server", async () => {
    const getUser = await load(async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) } }));
    expect(await getUser()).toEqual({ id: "u1" });
  });

  it("returns null (signed out) on an Auth error, a thrown error or missing configuration, with a fixed log line", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const withError = await load(async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: { message: "bad jwt" } }) } }));
    expect(await withError()).toBeNull();
    const throwing = await load(async () => {
      throw new Error("supabaseUrl is required. secret-ish detail");
    });
    expect(await throwing()).toBeNull();
    expect(log).toHaveBeenCalledWith("[auth] Could not check the user with Supabase (configuration or network).");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-ish");
    log.mockRestore();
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
