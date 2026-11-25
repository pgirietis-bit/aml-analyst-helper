import { describe, expect, it } from "vitest";
import { isPublicPath } from "../public-paths";

describe("isPublicPath", () => {
  it.each(["/", "/auth/login", "/auth/sign-up", "/auth/confirm", "/auth/error"])("allows %s", (p) => {
    expect(isPublicPath(p)).toBe(true);
  });

  it.each([
    "/protected",
    "/protected/new-case",
    "/login",
    "/login/anything",
    "/loginx",
    "/auth",
    "/authx/login",
    "/authentic",
    "//auth/login",
    "/api/narrative",
    "",
  ])("blocks %s", (p) => {
    expect(isPublicPath(p)).toBe(false);
  });
});

describe("API routes are never public", () => {
  it("/api/narrative requires sign-in at the proxy too", () => {
    expect(isPublicPath("/api/narrative")).toBe(false);
  });
});
