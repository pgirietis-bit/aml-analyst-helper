import { describe, expect, it } from "vitest";
import { deepFreeze } from "../deep-freeze";

describe("deepFreeze", () => {
  it("freezes nested objects and arrays", () => {
    const value = deepFreeze({ a: { b: [{ c: 1 }] } });
    expect(Object.isFrozen(value.a)).toBe(true);
    expect(Object.isFrozen(value.a.b)).toBe(true);
    expect(Object.isFrozen(value.a.b[0])).toBe(true);
  });

  it("goes into a child that is already frozen, so the objects inside it are frozen too", () => {
    const inner = { x: 1 };
    const shallow = Object.freeze({ inner });
    const value = deepFreeze({ shallow });
    expect(Object.isFrozen(shallow.inner)).toBe(true);
    expect(Object.isFrozen(inner)).toBe(true);
    expect(() => {
      (value.shallow.inner as { x: number }).x = 2;
    }).toThrow(TypeError);
  });

  it("handles cycles and shared objects", () => {
    const a: { self?: unknown; shared: { n: number } } = { shared: { n: 1 } };
    a.self = a;
    const b = { first: a.shared, second: a.shared };
    expect(() => deepFreeze({ a, b })).not.toThrow();
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.shared)).toBe(true);
  });

  it("leaves primitives and null alone", () => {
    expect(deepFreeze(5)).toBe(5);
    expect(deepFreeze(null)).toBe(null);
    expect(deepFreeze("x")).toBe("x");
  });
});
