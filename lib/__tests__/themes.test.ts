import { describe, expect, it } from "vitest";
import { pairOf, resolveColourway, themeForMatchSystem, themeForPick } from "../themes";

describe("themes", () => {
  it("resolves Match system to the light or dark half of the chosen pair", () => {
    expect(resolveColourway("system-signature", false)).toBe("daylight");
    expect(resolveColourway("system-signature", true)).toBe("night-mint");
    expect(resolveColourway("system-neutral", false)).toBe("neutral-light");
    expect(resolveColourway("system-neutral", true)).toBe("neutral-dark");
  });

  it("falls back to Daylight for a missing or unknown stored theme", () => {
    expect(resolveColourway(undefined, true)).toBe("daylight");
    expect(resolveColourway("dark", false)).toBe("daylight");
  });

  it("keeps Match system on when a colourway is picked, following the picked pair", () => {
    expect(themeForPick("neutral-dark", true)).toBe("system-neutral");
    expect(themeForPick("night-mint", true)).toBe("system-signature");
    expect(themeForPick("neutral-light", false)).toBe("neutral-light");
  });

  it("switches Match system on for the current pair, and off to what is on screen", () => {
    expect(themeForMatchSystem(true, "neutral-light", false)).toBe("system-neutral");
    expect(themeForMatchSystem(false, "system-neutral", true)).toBe("neutral-dark");
    expect(pairOf("night-mint")).toBe("signature");
  });
});
