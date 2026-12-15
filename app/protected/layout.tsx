import { EnvVarWarning } from "@/components/env-var-warning";
import { AuthButton } from "@/components/auth-button";
import { ShortcutsDialog } from "@/components/shortcuts-dialog";
import { APP_NAME } from "@/lib/app-config";
import { requireUser } from "@/lib/supabase/require-user";
import { hasEnvVars } from "@/lib/utils";
import Link from "next/link";
import { Suspense } from "react";

/**
 * Second gate behind the proxy: nothing below renders for a signed-out user.
 * Pages that load data must still call requireUser() themselves.
 */
async function AuthGate({ children }: { children: React.ReactNode }) {
  await requireUser();
  return <>{children}</>;
}

/**
 * App shell: one 56 px header (the app name, the main nav, the user menu). Theme lives in the user menu.
 * The content column below is a temporary shared width; later the pages will own their width.
 */
export default function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 shrink-0 items-center gap-4 border-b px-5 sm:gap-8 wide:px-8">
        <Link href="/protected/new-case" className="whitespace-nowrap text-base font-semibold tracking-[-0.01em] text-foreground no-underline sm:text-lg">
          {APP_NAME}
        </Link>
        <nav aria-label="Main" className="flex gap-6 whitespace-nowrap">
          <Link href="/protected/new-case" className="text-foreground underline underline-offset-[6px]">
            New case
          </Link>
        </nav>
        <div className="ml-auto min-w-0">
          {!hasEnvVars ? (
            <EnvVarWarning />
          ) : (
            <Suspense>
              <AuthButton />
            </Suspense>
          )}
        </div>
      </header>
      {/* w-full + min-w-0: without them a wide table sets the page width and it overflows. */}
      <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-1 flex-col p-5">
        <Suspense>
          <AuthGate>{children}</AuthGate>
        </Suspense>
      </div>
      <ShortcutsDialog />
    </div>
  );
}
