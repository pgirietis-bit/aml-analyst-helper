/**
 * The four colourways and "Match system". The CSS for each lives in app/globals.css,
 * keyed by the data-theme attribute that next-themes sets on <html>.
 */

export type Colourway = "daylight" | "night-mint" | "neutral-light" | "neutral-dark";
export type Pair = "signature" | "neutral";
/** "Match system" follows the light or dark half of the pair the analyst last chose. */
export type SystemTheme = `system-${Pair}`;
export type ThemeId = Colourway | SystemTheme;

export const DEFAULT_THEME: ThemeId = "daylight";

export const COLOURWAYS: { id: Colourway; label: string; pair: Pair; dark: boolean; swatch: { page: string; mark: string } }[] = [
  { id: "daylight", label: "Daylight", pair: "signature", dark: false, swatch: { page: "#EEF1E8", mark: "#C6F03A" } },
  { id: "night-mint", label: "Night mint", pair: "signature", dark: true, swatch: { page: "#101511", mark: "#B6F29B" } },
  { id: "neutral-light", label: "Neutral light", pair: "neutral", dark: false, swatch: { page: "#E9EDF0", mark: "#14181D" } },
  { id: "neutral-dark", label: "Neutral dark", pair: "neutral", dark: true, swatch: { page: "#0F1216", mark: "#E6E9EC" } },
];

export const THEME_IDS: ThemeId[] = [...COLOURWAYS.map((c) => c.id), "system-signature", "system-neutral"];

export function isSystemTheme(theme: string | undefined): theme is SystemTheme {
  return theme === "system-signature" || theme === "system-neutral";
}

/** The pair a stored theme belongs to. Unknown values fall back to the default pair. */
export function pairOf(theme: string | undefined): Pair {
  if (theme === "system-neutral" || theme === "neutral-light" || theme === "neutral-dark") return "neutral";
  return "signature";
}

/** The colourway actually on screen: for "Match system", the half of the pair that matches the OS setting. */
export function resolveColourway(theme: string | undefined, systemDark: boolean): Colourway {
  if (isSystemTheme(theme)) {
    const pair = pairOf(theme);
    if (pair === "neutral") return systemDark ? "neutral-dark" : "neutral-light";
    return systemDark ? "night-mint" : "daylight";
  }
  return COLOURWAYS.some((c) => c.id === theme) ? (theme as Colourway) : "daylight";
}

/**
 * What to store when the analyst picks a colourway.
 * - Match system off: the picked colourway.
 * - Match system on, picked from the other pair: stay on and follow that pair.
 * - Match system on, picked the other half of the current pair: the analyst wants that colourway now,
 *   so Match system turns off. (Re-picking what is on screen changes nothing.)
 */
export function themeForPick(picked: Colourway, current: string | undefined, systemDark: boolean): ThemeId {
  if (!isSystemTheme(current)) return picked;
  const pickedPair = COLOURWAYS.find((c) => c.id === picked)!.pair;
  if (pickedPair !== pairOf(current)) return `system-${pickedPair}`;
  return picked === resolveColourway(current, systemDark) ? current : picked;
}

/** What to store when Match system is switched on or off. */
export function themeForMatchSystem(on: boolean, current: string | undefined, systemDark: boolean): ThemeId {
  if (on) return `system-${pairOf(current)}`;
  return resolveColourway(current, systemDark);
}
