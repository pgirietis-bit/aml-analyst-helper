import { describe, expect, it } from "vitest";
import { AUTH_ERROR_MESSAGES, GENERIC_AUTH_ERROR, authErrorMessage } from "../auth-error";

describe("authErrorMessage", () => {
  it.each(Object.keys(AUTH_ERROR_MESSAGES) as (keyof typeof AUTH_ERROR_MESSAGES)[])(
    "maps known code %s to its fixed message",
    (code) => {
      expect(authErrorMessage(code)).toBe(AUTH_ERROR_MESSAGES[code]);
    },
  );

  const phishing =
    "Your account has been locked. Call +1 555 0100 immediately or visit https://evil.example/login to verify your identity. ".repeat(
      10,
    );

  it.each([
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    phishing,
    "",
    "unknown",
    "__proto__",
    "toString",
    "constructor",
  ])("shows the generic message for injected value %#", (value) => {
    const out = authErrorMessage(value);
    expect(out).toBe(GENERIC_AUTH_ERROR);
    if (value) expect(out).not.toContain(value);
  });

  it.each([undefined, null, 42, ["otp_expired"], { error: "otp_expired" }])(
    "shows the generic message for non-string input %#",
    (value) => {
      expect(authErrorMessage(value)).toBe(GENERIC_AUTH_ERROR);
    },
  );
});
