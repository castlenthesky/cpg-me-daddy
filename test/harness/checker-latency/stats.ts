// REAL (BMO-161 RED, controller decision 323): a statistic over the runs of one configuration.

/** Decision 323: the median across runs, and the spread (min to max). */
export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly runs: number;
}

/**
 * Over the values of one statistic, one per run: `median` is the middle value of the sorted values,
 * or the mean of the two middle ones for an even count; `min`, `max`; `runs` the count. null for none.
 * The input is not reordered.
 */
export function spread(values: readonly number[]): Spread | null {
  const n = values.length;
  if (n === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median =
    n % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return { median, min: sorted[0] ?? 0, max: sorted[n - 1] ?? 0, runs: n };
}
