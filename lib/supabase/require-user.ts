import "server-only";

import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "./server";

/**
 * The signed-in user, verified with the Supabase Auth server (not just the
 * cookie). Cached per request. Server-only: importing this from a client
 * component fails the build.
 */
export const getUser = cache(async () => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
});

/** Redirects to the login page when nobody is signed in. Call it in every protected page, route and action. */
export async function requireUser() {
  const user = await getUser();
  if (!user) redirect("/auth/login");
  return user;
}
