/**
 * The login form must never render Supabase's error text. Only these known
 * error codes map to fixed messages; anything else gets the generic message.
 */
export const LOGIN_ERROR_MESSAGES = {
  invalid_credentials: "Incorrect email or password.",
  email_not_confirmed: "Please confirm your email address before logging in.",
  over_request_rate_limit: "Too many attempts. Please wait a moment and try again.",
} as const;

export type LoginErrorCode = keyof typeof LOGIN_ERROR_MESSAGES;

export const GENERIC_LOGIN_ERROR = "Login failed. Please try again.";

/** Reads only the error's code, never its message. */
export function loginErrorMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (typeof code === "string" && Object.hasOwn(LOGIN_ERROR_MESSAGES, code)) {
    return LOGIN_ERROR_MESSAGES[code as LoginErrorCode];
  }
  return GENERIC_LOGIN_ERROR;
}
