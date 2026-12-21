/** Small pure helpers every package shares. Imports nothing, so `schema/` can use it without a cycle. */

/** The text of a thrown value: an Error's message, else the value as a string. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** UTF-16 code-unit order: plain `<` on strings, never a locale's. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether `value` is neither undefined nor null. Package-internal: the front door does not export it. */
export function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}
