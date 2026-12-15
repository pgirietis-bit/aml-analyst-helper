import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, "..", "..", file), "utf8");
const menu = read("components/user-menu.tsx");

// The user menu must reuse the session logout (clears the page, other tabs, full reload), never its own.
describe("user menu logout", () => {
  it("uses the session-guard logout", () => {
    expect(menu).toContain('import { useLogout } from "@/components/session-guard";');
    expect(menu).toMatch(/const logout = useLogout\(\)/);
    expect(menu).toMatch(/onSelect=\{\(\) => void logout\(\)\}>Logout</);
  });

  it("has no sign-out or navigation code of its own", () => {
    for (const forbidden of ["signOut", "router.push", "useRouter", "createClient", "supabase"]) {
      expect(menu, forbidden).not.toContain(forbidden);
    }
  });

  it("is what the header renders for a signed-in user", () => {
    expect(read("components/auth-button.tsx")).toContain("<UserMenu");
  });
});
