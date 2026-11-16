import { describe, expect, it } from "vitest";
import { parseOtpType, safeNextPath } from "../auth-redirect";

describe("safeNextPath", () => {
  it.each(["/", "/protected/new-case", "/auth/update-password", "/a?b=c#d"])("keeps %s", (p) => {
    expect(safeNextPath(p)).toBe(p);
  });

  it.each([
    null,
    "",
    "protected",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "https://evil.example",
    "http://evil.example/x",
    "javascript:alert(1)",
    "/ok\\..\\evil",
    "/ok\nSet-Cookie: x=1",
    "/\tevil",
  ])("falls back to / for %j", (p) => {
    expect(safeNextPath(p)).toBe("/");
  });
});

describe("parseOtpType", () => {
  it.each(["signup", "invite", "magiclink", "recovery", "email_change", "email"])("accepts %s", (t) => {
    expect(parseOtpType(t)).toBe(t);
  });

  it.each([null, "", "sms", "phone_change", "RECOVERY", "recovery ", "__proto__"])("rejects %j", (t) => {
    expect(parseOtpType(t)).toBeNull();
  });
});
