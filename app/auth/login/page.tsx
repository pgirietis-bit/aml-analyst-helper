import { LoginForm } from "@/components/login-form";
import { loginNotice } from "@/lib/session-end";
import { Suspense } from "react";

// Shows only fixed text for a known code, never text taken from the URL.
async function Notice({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  const message = loginNotice((await searchParams)?.notice);
  return message ? (
    <p role="alert" className="mb-4 rounded-md border border-red-500/50 p-3 text-sm text-red-500">
      {message}
    </p>
  ) : null;
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string | string[] }>;
}) {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Suspense>
          <Notice searchParams={searchParams} />
        </Suspense>
        <LoginForm />
      </div>
    </div>
  );
}
