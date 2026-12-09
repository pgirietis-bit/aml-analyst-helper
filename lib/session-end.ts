// Ending a session in the browser. Case data lives only in React state, so ending a session must
// (1) drop that state, (2) clear the Supabase session, and (3) do a FULL page load, because a soft
// navigation keeps the JS heap alive and the browser's back-forward cache can restore the old page.
// Pure logic with injected dependencies, so it is tested without a browser.

export const LOGIN_PATH = "/auth/login";
export const SIGNOUT_FAILED_PATH = `${LOGIN_PATH}?notice=signout-failed`;
export const SIGNOUT_FAILED_MESSAGE =
  "Sign-out failed – you may still be signed in. Close the browser to be safe.";

/** The login page shows only this fixed text; any other value in the URL shows nothing. */
export function loginNotice(code: unknown): string | null {
  return code === "signout-failed" ? SIGNOUT_FAILED_MESSAGE : null;
}

type SignOutResult = { error: unknown } | void;

export type SessionEndDeps = {
  /** Replace all app content with an empty placeholder, synchronously (drops the case state). */
  blank: () => void;
  /** Full page load (not a client-side navigation). */
  navigate: (path: string) => void;
};

export type LogoutAuth = {
  signOut: (scope: "global" | "local") => Promise<SignOutResult>;
  /** True when no local session is left (cookies/storage cleared). */
  isSignedOut: () => Promise<boolean>;
};

export type SessionController = {
  /** The Logout button. Always ends on a full load; the path says whether sign-out is confirmed. */
  logout: (auth: LogoutAuth) => Promise<void>;
  /** Supabase auth events. SIGNED_OUT (another tab, or an expired session) blanks and reloads. */
  onAuthEvent: (event: string) => void;
  /** Browser pageshow. A page restored from the back-forward cache is reloaded. */
  onPageShow: (event: { persisted: boolean }, reload: () => void) => void;
};

const failed = (result: SignOutResult) =>
  typeof result === "object" && result !== null && Boolean(result.error);

async function attempt(run: () => Promise<SignOutResult>): Promise<boolean> {
  try {
    return !failed(await run());
  } catch {
    return false;
  }
}

export function createSessionController({ blank, navigate }: SessionEndDeps): SessionController {
  // Once a session end has started, later SIGNED_OUT events (the one our own signOut fires) are ignored.
  let ending = false;

  return {
    async logout({ signOut, isSignedOut }) {
      if (ending) return;
      ending = true;
      blank();

      // The default (global) sign-out keeps the local session when the server call fails, so on
      // failure fall back to scope "local", which removes the local session before any network call.
      let confirmed = await attempt(() => signOut("global"));
      if (!confirmed) {
        await attempt(() => signOut("local"));
        try {
          confirmed = await isSignedOut();
        } catch {
          confirmed = false;
        }
      }
      navigate(confirmed ? LOGIN_PATH : SIGNOUT_FAILED_PATH);
    },

    onAuthEvent(event) {
      if (event !== "SIGNED_OUT" || ending) return;
      ending = true;
      blank();
      navigate(LOGIN_PATH);
    },

    onPageShow(event, reload) {
      if (event.persisted) reload();
    },
  };
}
