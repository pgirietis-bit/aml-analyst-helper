import Link from "next/link";
import { Button } from "./ui/button";
import { getUser } from "@/lib/supabase/require-user";
import { LogoutButton } from "./logout-button";

export async function AuthButton() {
  // Verified with the Supabase Auth server; cached, so it costs nothing extra per request.
  const user = await getUser();

  return user ? (
    <div className="flex min-w-0 items-center gap-4">
      <span className="hidden truncate sm:inline">Hey, {user.email}!</span>
      <LogoutButton />
    </div>
  ) : (
    <Button asChild size="sm" variant={"outline"}>
      <Link href="/auth/login">Sign in</Link>
    </Button>
  );
}
