// SEAT (BMO-161 RED, controller decision 323): a statistic over the runs of one configuration.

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
export function spread(_values: readonly number[]): Spread | null {
  throw new Error('SEAT: spread');
}
