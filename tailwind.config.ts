import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

// Dark variants (`dark:`) follow the two dark colourways and, under "Match system",
// the dark half of the chosen pair. See the theme blocks in app/globals.css.
const darkThemes = '&:where([data-theme="night-mint"] *, [data-theme="neutral-dark"] *)';
const darkWhenSystem = '@media (prefers-color-scheme: dark) { &:where([data-theme^="system-"] *) }';

export default {
  darkMode: ["variant", [darkThemes, darkWhenSystem]],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./hooks/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Below 1100 px the app is in "half screen" mode (beside another window):
      // section labels stack, the money-flow chart redraws narrower, Transactions drops two columns.
      screens: {
        wide: "1100px",
      },
      fontFamily: {
        sans: ["var(--font-geist-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-geist-mono)", "ui-monospace", "Menlo", "monospace"],
      },
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
          border: "hsl(var(--primary-border))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        link: "hsl(var(--link))",
        risk: {
          high: "hsl(var(--risk-high))",
          "high-soft": "hsl(var(--risk-high-soft))",
          medium: "hsl(var(--risk-medium))",
          "medium-soft": "hsl(var(--risk-medium-soft))",
        },
        masked: "hsl(var(--masked))",
        ai: {
          DEFAULT: "hsl(var(--ai-soft))",
          foreground: "hsl(var(--ai-foreground))",
        },
        chart: {
          "1": "hsl(var(--chart-1))",
          "2": "hsl(var(--chart-2))",
          "3": "hsl(var(--chart-3))",
          "4": "hsl(var(--chart-4))",
          "5": "hsl(var(--chart-5))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "var(--radius)",
        sm: "var(--radius)",
        // Menus, popovers and dialogs float above the page and get a small radius; controls stay square.
        menu: "4px",
      },
      keyframes: {
        // Pass-through arcs on the money-flow chart draw in once after Analyze.
        // The path needs pathLength="1" and the class [stroke-dasharray:1].
        "arc-draw": {
          from: { strokeDashoffset: "1" },
          to: { strokeDashoffset: "0" },
        },
        // Masked tokens on What AI sees are covered left to right on the first visit.
        "tile-wipe": {
          from: { clipPath: "inset(0 100% 0 0)" },
          to: { clipPath: "inset(0 0 0 0)" },
        },
        "fresh-row": {
          from: { backgroundColor: "hsl(var(--accent))" },
        },
      },
      animation: {
        "arc-draw": "arc-draw 800ms ease-out 150ms both",
        "tile-wipe": "tile-wipe 320ms ease-out both",
        "fresh-row": "fresh-row 1600ms ease-out",
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
