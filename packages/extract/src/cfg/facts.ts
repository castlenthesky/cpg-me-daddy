// SEAT (loop 15, sprint 15I): sets of small integers that share what does not change. See facts.test.ts.

/** A set: the word itself, or its two halves. 0 is the empty set at any height. */
export type Facts = number | Halves;

interface Halves {
  readonly low: Facts;
  readonly high: Facts;
  /** The last set `union` found to be all in this one, so that the next time is one comparison. */
  holds?: Facts;
}

export const NO_FACTS: Facts = 0;

/** SEAT: `a` and `b` together. */
export function union(_a: Facts, _b: Facts): Facts {
  throw new Error('SEAT: sprint 15I');
}

/** SEAT: the sets of facts below `count`. */
export function factSets(_count: number): {
  /** The set of `fact` alone. */
  only(fact: number): Facts;
  /** `set` less the facts from `from` up to, not with, `to`. */
  without(set: Facts, from: number, to: number): Facts;
  /** The facts of `set` from `from` up to, not with, `to`, in order. */
  within(set: Facts, from: number, to: number): number[];
} {
  throw new Error('SEAT: sprint 15I');
}
