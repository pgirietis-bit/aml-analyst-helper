import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAiView } from "../ai-view";
import { genericCounterpartyNames } from "../mask";
import { parseTransactionsCsv } from "../parse-csv";
import { buildCounterpartySummary } from "../summary";

const ROOT = join(__dirname, "..", "..");

/** All app source files (not tests, not node_modules, not build output). */
function sourceFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".git", "__tests__"].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    // Always "/" separators, so the path checks below also work on Windows.
    else if (/\.(?:ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(relative(ROOT, path).split(sep).join("/"));
  }
  return out;
}

/** The body of a top-level function in a source file, from its declaration to the next top-level declaration. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found`);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n(?:export )?(?:function|const|class|type|let) /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe("token map access", () => {
  it("only lib/mask.ts and lib/ai-view.ts touch a TokenMap", () => {
    const users = sourceFiles().filter((f) => /\bTokenMap\b|\btokenMap\b/.test(readFileSync(join(ROOT, f), "utf8")));
    expect(users.sort()).toEqual(["lib/ai-view.ts", "lib/mask.ts"]);
  });

  it("in lib/mask.ts, only unmask and the leak check read values from the map", () => {
    const source = readFileSync(join(ROOT, "lib", "mask.ts"), "utf8");
    const reads = [...source.matchAll(/\btokenMap\.(?:get|entries)\(/g)].length;
    const inUnmask = [...functionBody(source, "unmask").matchAll(/\btokenMap\.(?:get|entries)\(/g)].length;
    const inLeakCheck = [...functionBody(source, "checkLeaks").matchAll(/\btokenMap\.(?:get|entries)\(/g)].length;
    expect(reads).toBe(inUnmask + inLeakCheck);
    expect(inUnmask).toBeGreaterThan(0);
  });

  it("in lib/ai-view.ts, the map is only passed to unmask, never returned or stored", () => {
    const source = readFileSync(join(ROOT, "lib", "ai-view.ts"), "utf8");
    const uses = [...source.matchAll(/\btokenMap\b/g)].length;
    // One destructuring from maskCase, one argument to unmask inside the closure.
    expect(uses).toBe(2);
    expect(source).toMatch(/unmask: \(text: string\) => unmask\(text, tokenMap\)/);
  });

  it("no server code imports the browser-only masking modules", () => {
    const server = sourceFiles().filter((f) => f.startsWith("app/api/") || f.startsWith("lib/narrative/"));
    expect(server.length).toBeGreaterThan(0);
    for (const f of server) {
      const source = readFileSync(join(ROOT, f), "utf8");
      expect(source, f).not.toMatch(/from ["'](?:@\/lib|\.\.?)\/(?:mask|mask-config|ai-view|safe-to-send)["']/);
    }
  });
});

describe("generic counterparty names (the 'Not sent to AI' note)", () => {
  const CSV = [
    "date,direction,amount,currency,counterparty_name,counterparty_iban,counterparty_country,payment_type,payment_desc,payment_status",
    "2026-03-01,IN,500,EUR,Cash deposit,-,LT,deposit,Cash deposit at branch,accepted",
    "2026-03-02,OUT,200,EUR,ATM withdrawal,-,LT,ATM,ATM withdrawal,accepted",
    "2026-03-03,OUT,50,EUR,Card,-,LT,card,Card payment,accepted",
    "2026-03-04,IN,900,EUR,Jonas Petraitis,LT601010012345678901,LT,transfer,Loan return,accepted",
  ].join("\n");

  it("never appear as a counterparty name or key in the payload", () => {
    const transactions = parseTransactionsCsv(CSV).transactions;
    const generic = genericCounterpartyNames(transactions);
    expect(generic.length).toBe(3);
    const view = buildAiView(transactions, buildCounterpartySummary(transactions), { businessActivity: "", riskLevel: "", country: "" });
    if (view.status !== "clean") throw new Error("expected clean");
    const p = view.masked;
    const identifierValues = [
      ...p.transactions.flatMap((t) => [t.counterpartyName, t.counterpartyIban ?? ""]),
      ...p.summary.excluded.flatMap((t) => [t.counterpartyName, t.counterpartyIban ?? ""]),
      ...p.summary.counterparties.flatMap((c) => [c.name, c.key]),
      ...[...p.flags, ...p.summary.accountFlags].map((f) => f.counterpartyKey ?? ""),
    ].map((v) => v.toLowerCase());
    for (const name of generic) {
      expect(identifierValues.some((v) => v.includes(name.toLowerCase())), name).toBe(false);
    }
    // The note's list is computed apart from the payload and is not part of the view.
    expect(JSON.stringify(view)).not.toContain("genericNames");
  });
});
