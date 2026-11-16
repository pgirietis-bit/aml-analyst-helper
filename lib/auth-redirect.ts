import type { EmailOtpType } from "@supabase/supabase-js";

const OTP_TYPES: readonly EmailOtpType[] = ["signup", "invite", "magiclink", "recovery", "email_change", "email"];

/** Narrows an untrusted "type" query value to a Supabase email OTP type. */
export function parseOtpType(value: string | null): EmailOtpType | null {
  return OTP_TYPES.find((t) => t === value) ?? null;
}

/**
 * Only a relative path inside this app is a safe redirect target: it must
 * start with a single "/" (not "//" or "/\"), and contain no backslash or
 * control character. Anything else becomes "/".
 */
export function safeNextPath(next: string | null): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return "/";
  if (/[\\\x00-\x1f\x7f]/.test(next)) return "/";
  return next;
}
