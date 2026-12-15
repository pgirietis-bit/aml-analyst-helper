import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import { ThemeProvider } from "next-themes";
import { SessionGuard } from "@/components/session-guard";
import { APP_NAME } from "@/lib/app-config";
import { DEFAULT_THEME, THEME_IDS } from "@/lib/themes";
import "./globals.css";

const defaultUrl = process.env.VERCEL_URL
  ? `https://${process.env.VERCEL_URL}`
  : "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(defaultUrl),
  title: APP_NAME,
  description: "Case workspace for AML analysts: flags, counterparties and a cited narrative draft",
};

// Self-hosted by next/font at build time, so the CSP (font-src 'self') is satisfied.
const geistSans = Geist({
  variable: "--font-geist-sans",
  display: "swap",
  subsets: ["latin"],
});

// Mono is for data only: amounts, dates, IBANs, row numbers, tokens, file names.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  display: "swap",
  subsets: ["latin"],
});

// Nonce-based CSP needs every page rendered per request.
export const instant = false;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body className="font-sans text-sm antialiased">
        <ThemeProvider
          attribute="data-theme"
          themes={THEME_IDS}
          defaultTheme={DEFAULT_THEME}
          enableSystem={false}
          enableColorScheme={false}
          storageKey="app-theme"
          disableTransitionOnChange
          nonce={nonce}
        >
          <SessionGuard>{children}</SessionGuard>
        </ThemeProvider>
      </body>
    </html>
  );
}
