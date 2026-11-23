/**
 * /auth/error must never render text taken from the URL. Only these known
 * codes map to fixed messages; anything else gets the generic message.
 */
export const AUTH_ERROR_MESSAGES = {
  otp_expired: "This link has expired or was already used. Please request a new one.",
  invalid_link: "This link is invalid. Please request a new one.",
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERROR_MESSAGES;

export const GENERIC_AUTH_ERROR = "Something went wrong during sign-in. Please try again.";

export function authErrorMessage(code: unknown): string {
  if (typeof code === "string" && Object.hasOwn(AUTH_ERROR_MESSAGES, code)) {
    return AUTH_ERROR_MESSAGES[code as AuthErrorCode];
  }
  return GENERIC_AUTH_ERROR;
}
