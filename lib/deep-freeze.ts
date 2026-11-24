/**
 * Freezes an object and every object and array inside it, so nothing can change it later. It always
 * goes into children, also into one that is already frozen (that may hold unfrozen objects); a
 * `seen` set stops cycles and shared objects.
 * Note: a frozen Date still allows setTime(); the payload holds no Dates (dates are strings).
 */
export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child, seen);
  }
  return value;
}
