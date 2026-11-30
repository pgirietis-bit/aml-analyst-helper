import "server-only";

// The one data-access module for server code. Only this file creates the server Supabase client
// (lib/supabase/server.ts); pages, route handlers, server actions and future data functions call
// the functions below. lib/__tests__/data-access.test.ts fails if anything else talks to Supabase
// on the server. The proxy (lib/supabase/proxy.ts) has its own client and only refreshes sessions.

import type { EmailOtpType } from "@supabase/supabase-js";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "./server";

/**
 * The signed-in user, verified with the Supabase Auth server (not just the
 * cookie), or null when nobody is signed in or the check cannot run. Never throws.
 * Cached per request. Server-only: importing this from a client component fails the build.
 */
export const getUser = cache(async () => {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return data.user;
  } catch {
    // Missing env vars or Supabase unreachable: treat as signed out (fails closed) and leave a
    // fixed, non-sensitive line in the server log so a misconfigured deployment is easy to find.
    console.error("[auth] Could not check the user with Supabase (configuration or network).");
    return null;
  }
});

/** Redirects to the login page when nobody is signed in. Call it in every protected page, route and action. */
export async function requireUser() {
  const user = await getUser();
  if (!user) redirect("/auth/login");
  return user;
}

/** Result of checking an email link (sign-up confirmation, password reset). Fixed codes only. */
export type EmailLinkResult = "ok" | "otp_expired" | "unknown";

/** Verifies the token from an email link and starts the session. Never throws. */
export async function verifyEmailLink(type: EmailOtpType, tokenHash: string): Promise<EmailLinkResult> {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) return "ok";
    return error.code === "otp_expired" ? "otp_expired" : "unknown";
  } catch {
    return "unknown";
  }
}
