import { describe, expect, it, vi } from "vitest";
import {
  LOGIN_PATH,
  SIGNOUT_FAILED_MESSAGE,
  SIGNOUT_FAILED_PATH,
  createSessionController,
  loginNotice,
} from "../session-end";

function setup(over: { global?: () => Promise<unknown>; local?: () => Promise<unknown>; signedOut?: () => Promise<boolean> } = {}) {
  const calls: string[] = [];
  const controller = createSessionController({
    blank: () => calls.push("blank"),
    navigate: (path) => calls.push(`navigate:${path}`),
  });
  const auth = {
    signOut: vi.fn(async (scope: "global" | "local") => {
      calls.push(`signOut:${scope}`);
      return (scope === "global" ? over.global?.() : over.local?.()) as Promise<{ error: unknown } | void>;
    }),
    isSignedOut: vi.fn(async () => {
      calls.push("isSignedOut");
      return over.signedOut ? over.signedOut() : true;
    }),
  };
  return { calls, controller, auth };
}

describe("logout", () => {
  it("blanks first, signs out, then does a full load to the login page", async () => {
    const { calls, controller, auth } = setup();
    await controller.logout(auth);
    expect(calls).toEqual(["blank", "signOut:global", `navigate:${LOGIN_PATH}`]);
    expect(LOGIN_PATH).toBe("/auth/login");
  });

  it("falls back to a local sign-out when the global one returns an error, and confirms it", async () => {
    const { calls, controller, auth } = setup({ global: async () => ({ error: new Error("network") }) });
    await controller.logout(auth);
    expect(calls).toEqual(["blank", "signOut:global", "signOut:local", "isSignedOut", `navigate:${LOGIN_PATH}`]);
  });

  it("falls back to a local sign-out when the global one throws", async () => {
    const { calls, controller, auth } = setup({
      global: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await controller.logout(auth);
    expect(calls).toEqual(["blank", "signOut:global", "signOut:local", "isSignedOut", `navigate:${LOGIN_PATH}`]);
  });

  it("reports a failure when the local session is still there after both attempts", async () => {
    const { calls, controller, auth } = setup({
      global: async () => ({ error: new Error("x") }),
      local: async () => ({ error: new Error("y") }),
      signedOut: async () => false,
    });
    await controller.logout(auth);
    expect(calls.at(-1)).toBe(`navigate:${SIGNOUT_FAILED_PATH}`);
  });

  it("reports a failure when the session check itself throws", async () => {
    const { calls, controller, auth } = setup({
      global: async () => {
        throw new Error("x");
      },
      local: async () => {
        throw new Error("y");
      },
      signedOut: async () => {
        throw new Error("z");
      },
    });
    await controller.logout(auth);
    expect(calls.at(-1)).toBe(`navigate:${SIGNOUT_FAILED_PATH}`);
  });

  it("is still a success when the local fallback returns a revoke error but the session is gone", async () => {
    // supabase-js removes the local session before the revoke request of scope "local".
    const { calls, controller, auth } = setup({
      global: async () => ({ error: new Error("network") }),
      local: async () => ({ error: new Error("revoke failed") }),
      signedOut: async () => true,
    });
    await controller.logout(auth);
    expect(calls.at(-1)).toBe(`navigate:${LOGIN_PATH}`);
  });

  it("always ends on exactly one full load, and a second click does nothing", async () => {
    const { calls, controller, auth } = setup();
    await Promise.all([controller.logout(auth), controller.logout(auth)]);
    expect(calls.filter((c) => c.startsWith("navigate:"))).toHaveLength(1);
    expect(calls.filter((c) => c === "blank")).toHaveLength(1);
  });

  it("ignores the SIGNED_OUT event that its own sign-out fires", async () => {
    const { calls, controller, auth } = setup();
    auth.signOut.mockImplementationOnce(async () => {
      controller.onAuthEvent("SIGNED_OUT");
      return { error: null };
    });
    await controller.logout(auth);
    expect(calls.filter((c) => c.startsWith("navigate:"))).toEqual([`navigate:${LOGIN_PATH}`]);
    expect(calls.filter((c) => c === "blank")).toHaveLength(1);
  });
});

describe("auth state changes (another tab signed out)", () => {
  it("blanks and does a full load to the login page on SIGNED_OUT", () => {
    const { calls, controller } = setup();
    controller.onAuthEvent("SIGNED_OUT");
    expect(calls).toEqual(["blank", `navigate:${LOGIN_PATH}`]);
  });

  it.each(["SIGNED_IN", "TOKEN_REFRESHED", "INITIAL_SESSION", "USER_UPDATED", "PASSWORD_RECOVERY", "", "signed_out"])(
    "does nothing on %s",
    (event) => {
      const { calls, controller } = setup();
      controller.onAuthEvent(event);
      expect(calls).toEqual([]);
    },
  );

  it("acts only once when SIGNED_OUT repeats", () => {
    const { calls, controller } = setup();
    controller.onAuthEvent("SIGNED_OUT");
    controller.onAuthEvent("SIGNED_OUT");
    expect(calls).toEqual(["blank", `navigate:${LOGIN_PATH}`]);
  });
});

describe("pageshow (back-forward cache)", () => {
  it("reloads a page restored from the back-forward cache", () => {
    const { controller } = setup();
    const reload = vi.fn();
    controller.onPageShow({ persisted: true }, reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload on a normal page show", () => {
    const { controller } = setup();
    const reload = vi.fn();
    controller.onPageShow({ persisted: false }, reload);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("loginNotice", () => {
  it("returns the fixed sign-out message for its one known code", () => {
    expect(loginNotice("signout-failed")).toBe(SIGNOUT_FAILED_MESSAGE);
    expect(SIGNOUT_FAILED_MESSAGE).toBe(
      "Sign-out failed – you may still be signed in. Close the browser to be safe.",
    );
  });

  it.each(["<script>alert(1)</script>", "Call +1 555 0100", "toString", "__proto__", "", undefined, null, 1, ["signout-failed"]])(
    "returns nothing for %s, so URL text is never rendered",
    (value) => {
      expect(loginNotice(value)).toBeNull();
    },
  );
});
