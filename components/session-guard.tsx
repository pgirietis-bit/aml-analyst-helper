"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";

import { createSessionController } from "@/lib/session-end";
import { createClient } from "@/lib/supabase/client";
import { hasEnvVars } from "@/lib/utils";

// Case data lives only in this tab's React state. When the session ends (Logout here, or SIGNED_OUT
// from another tab or an expired session) all app content is dropped at once and the page is reloaded
// fully, so nothing can be reached with Back/Forward, from the router cache or from the back-forward cache.

const LogoutContext = createContext<(() => Promise<void>) | null>(null);

export function useLogout(): () => Promise<void> {
  const logout = useContext(LogoutContext);
  if (!logout) throw new Error("useLogout must be used inside SessionGuard");
  return logout;
}

export function SessionGuard({ children }: { children: React.ReactNode }) {
  const [ended, setEnded] = useState(false);

  const controller = useMemo(
    () =>
      createSessionController({
        blank: () => flushSync(() => setEnded(true)),
        navigate: (path) => window.location.replace(path),
      }),
    [],
  );

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) =>
      controller.onPageShow(event, () => window.location.reload());
    window.addEventListener("pageshow", onPageShow);

    // Without Supabase env vars there is no auth client (local development only).
    const subscription = hasEnvVars
      ? createClient().auth.onAuthStateChange((event) => controller.onAuthEvent(event)).data.subscription
      : null;

    return () => {
      window.removeEventListener("pageshow", onPageShow);
      subscription?.unsubscribe();
    };
  }, [controller]);

  const logout = useCallback(() => {
    const supabase = createClient();
    return controller.logout({
      signOut: (scope) => supabase.auth.signOut({ scope }),
      isSignedOut: async () => {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        return !data.session;
      },
    });
  }, [controller]);

  return (
    <LogoutContext.Provider value={logout}>
      {ended ? <p role="status" className="p-5 text-sm text-muted-foreground">Signing out…</p> : children}
    </LogoutContext.Provider>
  );
}
