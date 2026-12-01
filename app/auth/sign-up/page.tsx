import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

// Public sign-up is turned off in Supabase: accounts are created by invitation only.
export default function Page() {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader>
            <CardTitle className="text-2xl">Access is by invitation</CardTitle>
            <CardDescription>Contact us to request a demo.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            Already invited?{" "}
            <Link href="/auth/login" className="underline underline-offset-4">
              Sign in
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
