import { describe, expect, it } from "vitest";
import { ALLOWLIST_EN, EXCLUDED_AS_NAMES } from "../mask-allowlist";
import { ALLOWLIST_LT } from "../mask-allowlist-lt";

/** Common Lithuanian first names; none may be on any allow-list. */
const LT_NAMES = [
  "jonas", "petras", "tomas", "lukas", "mantas", "darius", "paulius", "rokas", "marius", "karolis",
  "ona", "rasa", "asta", "lina", "laura", "greta", "agnė", "eglė", "ieva", "rūta", "simas", "žydrūnas",
];

const LISTS: [string, readonly string[]][] = [
  ["English", ALLOWLIST_EN],
  ["Lithuanian", ALLOWLIST_LT],
];

describe.each(LISTS)("%s allow-list", (_, list) => {
  it("contains only lowercase letters", () => {
    const bad = list.filter((w) => !/^\p{Ll}+$/u.test(w));
    expect(bad).toEqual([]);
  });

  it("contains no words that are also names", () => {
    const names = new Set([...EXCLUDED_AS_NAMES, ...LT_NAMES]);
    expect(list.filter((w) => names.has(w))).toEqual([]);
  });

  it("has no duplicates", () => {
    expect(new Set(list).size).toBe(list.length);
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
