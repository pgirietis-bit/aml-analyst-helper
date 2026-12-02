import { AuthApiError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { GENERIC_LOGIN_ERROR, loginErrorMessage } from "../login-error";

const SUPABASE_TEXT = "Supabase text for jonas@example.com: visit https://evil.example";

describe("loginErrorMessage", () => {
  it.each([
    ["invalid_credentials", "Incorrect email or password."],
    ["email_not_confirmed", "Please confirm your email address before logging in."],
    ["over_request_rate_limit", "Too many attempts. Please wait a moment and try again."],
  ])("maps %s to its fixed message, never Supabase's own", (code, message) => {
    expect(loginErrorMessage(new AuthApiError(SUPABASE_TEXT, 400, code))).toBe(message);
  });

  it.each(["unexpected_failure", "toString", "__proto__", SUPABASE_TEXT, undefined])(
    "gives the generic message for the unknown code %s",
    (code) => {
      expect(loginErrorMessage(new AuthApiError(SUPABASE_TEXT, 400, code))).toBe(GENERIC_LOGIN_ERROR);
    },
  );

  it.each([new Error(SUPABASE_TEXT), new TypeError("Failed to fetch"), SUPABASE_TEXT, { message: SUPABASE_TEXT }, { code: 400 }, null, undefined])(
    "gives the generic message for a non-AuthError (%s)",
    (error) => {
      expect(loginErrorMessage(error)).toBe(GENERIC_LOGIN_ERROR);
    },
  );
});
