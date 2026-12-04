"use client";

import { useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openShortcuts } from "@/components/shortcuts-dialog";
import { createClient } from "@/lib/supabase/client";
import {
  COLOURWAYS,
  isSystemTheme,
  resolveColourway,
  themeForMatchSystem,
  themeForPick,
  type Colourway,
} from "@/lib/themes";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribeToSystemDark(onChange: () => void) {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True when the operating system asks for dark. Server render assumes light. */
function useSystemDark(): boolean {
  return useSyncExternalStore(
    subscribeToSystemDark,
    () => window.matchMedia(DARK_QUERY).matches,
    () => false,
  );
}

/** Two-tone square: the colourway's page colour with its primary colour in the corner. SVG, so no inline styles (CSP). */
function Swatch({ page, mark }: { page: string; mark: string }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="shrink-0">
      <rect x="0.5" y="0.5" width="15" height="15" fill={page} className="stroke-input" />
      <rect x="8" y="8" width="6" height="6" fill={mark} />
    </svg>
  );
}

/**
 * The user menu in the app header: theme (four colourways and Match system), keyboard shortcuts, log out.
 * Replaces the old footer ThemeSwitcher.
 */
export function UserMenu({ email }: { email: string }) {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const systemDark = useSystemDark();
  const matchSystem = isSystemTheme(theme);
  const current = resolveColourway(theme, systemDark);

  const logout = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/auth/login");
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-w-0 items-center gap-2 py-1.5 text-[13px] text-foreground">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 shrink-0 items-center justify-center border bg-muted text-[11px] font-semibold uppercase"
        >
          {email.slice(0, 1)}
        </span>
        <span className="truncate">{email}</span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value: string) => setTheme(themeForPick(value as Colourway, matchSystem))}
        >
          {COLOURWAYS.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id} className="gap-2.5">
              <Swatch page={c.swatch.page} mark={c.swatch.mark} />
              {c.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuCheckboxItem
          checked={matchSystem}
          onCheckedChange={(on: boolean) => setTheme(themeForMatchSystem(on, theme, systemDark))}
        >
          Match system
          <span className="ml-1.5 text-xs text-muted-foreground">follows your pair</span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openShortcuts()}>
          Keyboard shortcuts
          <DropdownMenuShortcut className="font-mono">?</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={logout}>Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
