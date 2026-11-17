import { describe, expect, it } from "vitest";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES } from "../mask-allowlist";
import { ALLOWLIST_LT, EXCLUDED_AS_NAMES_LT } from "../mask-allowlist-lt";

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
