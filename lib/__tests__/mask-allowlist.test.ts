import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAllowedWord } from "../mask";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES, KEEP_DESPITE_NAME } from "../mask-allowlist";
import { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } from "../mask-allowlist-lt";

/**
 * Top 1,000 US first names and surnames (public-domain US government data; the source of
 * each list is noted at the top of its file in lib/__tests__/fixtures).
 */
function nameFixture(file: string): string[] {
  return readFileSync(join(__dirname, "fixtures", file), "utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "" && !line.startsWith("#"));
}

const US_FIRST_NAMES = nameFixture("us-ssa-first-names-top1000.txt");
const US_SURNAMES = nameFixture("us-census-2010-surnames-top1000.txt");

describe("allow-lists against the top 1,000 US first names and surnames", () => {
  it("loads both name lists", () => {
    expect(US_FIRST_NAMES).toHaveLength(1000);
    expect(US_SURNAMES).toHaveLength(1000);
  });

  // isAllowedWord covers both lists, the words added from config, and every plural the -s / -es /
  // -ies rule can produce.
  it.each([
    ["first names", US_FIRST_NAMES],
    ["surnames", US_SURNAMES],
  ])("no %s are allowed words, except KEEP_DESPITE_NAME", (_, names) => {
    const keep = new Set(KEEP_DESPITE_NAME);
    expect(names.filter((n) => isAllowedWord(n) && !keep.has(n))).toEqual([]);
  });

  it("KEEP_DESPITE_NAME words are allowed (as a list word or a plural) and not excluded", () => {
    for (const w of KEEP_DESPITE_NAME) {
      expect(isAllowedWord(w), w).toBe(true);
      expect(EXCLUDED_AS_NAMES).not.toContain(w);
    }
  });

  it("the plural rule never produces a name, but still works for ordinary words", () => {
    expect(isAllowedWord("jam")).toBe(true);
    expect(isAllowedWord("james")).toBe(false);
    expect(isAllowedWord("wells")).toBe(false);
    expect(isAllowedWord("parks")).toBe(false);
    expect(isAllowedWord("park")).toBe(true);
    expect(isAllowedWord("vitamins")).toBe(true);
    expect(isAllowedWord("supplies")).toBe(true);
  });
});

/** Common Lithuanian first names that are not ordinary words; none may be on any allow-list either. */
const LT_FIRST_NAMES = [
  "jonas", "petras", "tomas", "lukas", "mantas", "darius", "paulius", "rokas", "marius", "karolis",
  "ona", "asta", "lina", "laura", "greta", "agnė", "ieva", "simas", "žydrūnas",
];

/** Lower case without diacritics, so "rūta" and "ruta" compare equal. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const LISTS: [string, readonly string[]][] = [
  ["English", ALLOWLIST_EN],
  ["Lithuanian", ALLOWLIST_LT],
];

describe.each(LISTS)("%s allow-list", (_, list) => {
  it("contains only lowercase letters", () => {
    expect(list.filter((w) => !/^\p{Ll}+$/u.test(w))).toEqual([]);
  });

  it("contains no words that are also names (English or Lithuanian)", () => {
    const names = new Set([...EXCLUDED_AS_NAMES, ...EXCLUDED_AS_NAMES_LT, ...LT_FIRST_NAMES].map(fold));
    expect(list.filter((w) => names.has(fold(w)))).toEqual([]);
  });

  it("has no duplicates", () => {
    expect(new Set(list).size).toBe(list.length);
  });
});

describe("Lithuanian names that are also words", () => {
  it("are lowercase letters only and include the agreed examples", () => {
    expect(EXCLUDED_AS_NAMES_LT.filter((w) => !/^\p{Ll}+$/u.test(w))).toEqual([]);
    for (const w of ["rasa", "aušra", "viltis", "laima", "saulė", "gintaras", "vilkas", "ąžuolas", "giedrė", "rūta"]) {
      expect(EXCLUDED_AS_NAMES_LT).toContain(w);
    }
  });

  it("are not on the Lithuanian allow-list, also when diacritics are ignored", () => {
    const allowed = new Set(ALLOWLIST_LT.map(fold));
    expect(EXCLUDED_AS_NAMES_LT.filter((w) => allowed.has(fold(w)))).toEqual([]);
  });
});

describe("allow-list sizes", () => {
  it("English has a few thousand words and Lithuanian has the starter set", () => {
    expect(ALLOWLIST_EN.length).toBeGreaterThan(2000);
    expect(ALLOWLIST_LT.length).toBeGreaterThan(30);
  });

  it("Lithuanian starter list has the agreed base words", () => {
    for (const w of ["mokėjimas", "sąskaita", "faktūra", "paskola", "grąžinimas", "nuoma", "atlyginimas", "pervedimas", "už", "prekės", "paslaugos"]) {
      expect(ALLOWLIST_LT).toContain(w);
    }
  });
});

describe("short words kept on purpose", () => {
  it("keeps song, sun, he and an although they can be surnames", () => {
    for (const w of ["song", "sun", "he", "an"]) expect(isAllowedWord(w), w).toBe(true);
  });
});
