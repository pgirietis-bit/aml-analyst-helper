/**
 * Freezes an object and every object and array inside it, so nothing can change it later.
 * Note: a frozen Date still allows setTime(); dates are copies, so this only affects the copy.
 */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
}
