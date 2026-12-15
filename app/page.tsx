import Link from "next/link";
import { Suspense } from "react";

import { LogoutButton } from "@/components/logout-button";
import { APP_NAME } from "@/lib/app-config";
import { Button } from "@/components/ui/button";
import { getUser } from "@/lib/supabase/require-user";

// Temporary home page. The full landing page will come later from the design.

async function HomeActions() {
  // Verified with the Supabase Auth server, so a revoked session shows "Sign in".
  const user = await getUser();

  if (!user) {
    return (
      <Button asChild>
        <Link href="/auth/login">Sign in</Link>
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-3">
      <Button asChild>
        <Link href="/protected/new-case">Open New case</Link>
      </Button>
      <LogoutButton />
    </div>
  );
}

export default function Home() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-6 p-5 text-center">
      <h1 className="text-4xl font-bold">{APP_NAME}</h1>
      <p className="max-w-xl text-muted-foreground">
        Document AML alert investigations faster. Sensitive data is masked in your browser before
        anything reaches AI. AI drafts, the analyst decides.
      </p>
      <Suspense fallback={<div className="h-9" />}>
        <HomeActions />
      </Suspense>
    </main>
  );
}
