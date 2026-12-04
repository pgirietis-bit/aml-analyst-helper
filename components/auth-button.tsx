import Link from "next/link";
import { Button } from "./ui/button";
import { getUser } from "@/lib/supabase/require-user";
import { UserMenu } from "./user-menu";

export async function AuthButton() {
  // Verified with the Supabase Auth server; cached, so it costs nothing extra per request.
  const user = await getUser();

  return user ? (
    <UserMenu email={user.email ?? ""} />
  ) : (
    <Button asChild size="sm" variant={"outline"}>
      <Link href="/auth/login">Sign in</Link>
    </Button>
  );
}
