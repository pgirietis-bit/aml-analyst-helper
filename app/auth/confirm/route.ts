import { parseOtpType, safeNextPath } from "@/lib/auth-redirect";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { type NextRequest } from "next/server";

const errorUrl = (message: string) => `/auth/error?error=${encodeURIComponent(message)}`;

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const token_hash = searchParams.get("token_hash");
  const type = parseOtpType(searchParams.get("type"));
  const next = safeNextPath(searchParams.get("next"));

  if (token_hash && type) {
    const supabase = await createClient();

    const { error } = await supabase.auth.verifyOtp({
      type,
      token_hash,
    });
    if (!error) {
      // redirect user to a relative path inside the app, or to the root
      redirect(next);
    } else {
      // redirect the user to an error page with some instructions
      redirect(errorUrl(error.message));
    }
  }

  // redirect the user to an error page with some instructions
  redirect(errorUrl("Missing or invalid token hash or type"));
}
