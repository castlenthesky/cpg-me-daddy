// Sets of small integers for the reaching definitions of one METHOD (reaching-facts.ts). Each step of a
// function makes a set that differs from the one before it in a fact or two, so a set is a binary tree of
// 32-bit words that shares every part that did not change: a step costs the depth of the tree in time and
// memory, never the size of the set. Pure.

/** A set: the word itself, or its two halves. 0 is the empty set at any height. */
export type Facts = number | Halves;

interface Halves {
  readonly low: Facts;
  readonly high: Facts;
  /** The last set `union` found to be all in this one, so that the next time is one comparison. */
  holds?: Facts;
}

export const NO_FACTS: Facts = 0;

const WORD = 32;
const lowOf = (set: Facts): Facts => (typeof set === 'number' ? 0 : set.low);
const highOf = (set: Facts): Facts => (typeof set === 'number' ? 0 : set.high);

/**
 * `a` and `b` together: `a` itself when `b` adds nothing, so a caller sees growth by `!==`. When `b` was made
 * from `a`, `b` itself: what grew in one place stays shared by every set that takes it over.
 */
export function union(a: Facts, b: Facts): Facts {
  if (a === b || b === 0) return a;
  if (a === 0) return b;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) | Number(b);
  if (a.holds === b) return a;
  if (b.holds === a) return b;
  const low = union(a.low, b.low);
  const high = union(a.high, b.high);
  if (low === a.low && high === a.high) {
    a.holds = b;
    return a;
  }
  if (low !== b.low || high !== b.high) return { low, high };
  b.holds = a;
  return b;
}

/** The sets of facts below `count`. */
export function factSets(count: number): {
  /** The set of `fact` alone. */
  only(fact: number): Facts;
  /** `set` less the facts from `from` up to, not with, `to`. */
  without(set: Facts, from: number, to: number): Facts;
  /** The facts of `set` from `from` up to, not with, `to`, in order. */
  within(set: Facts, from: number, to: number): number[];
} {
  let size = WORD;
  while (size < count) size *= 2;

  const only = (fact: number, span: number): Facts => {
    if (span === WORD) return 1 << fact;
    const half = span / 2;
    return fact < half
      ? { low: only(fact, half), high: 0 }
      : { low: 0, high: only(fact - half, half) };
  };
  const without = (set: Facts, from: number, to: number, span: number): Facts => {
    if (set === 0 || from >= span || to <= 0) return set;
    if (from <= 0 && to >= span) return 0;
    if (span === WORD) {
      let word = Number(set);
      for (let bit = Math.max(from, 0); bit < Math.min(to, WORD); bit += 1) word &= ~(1 << bit);
      return word;
    }
    const half = span / 2;
    const low = without(lowOf(set), from, to, half);
    const high = without(highOf(set), from - half, to - half, half);
    if (low === lowOf(set) && high === highOf(set)) return set;
    return low === 0 && high === 0 ? 0 : { low, high };
  };
  return {
    only: (fact) => only(fact, size),
    without: (set, from, to) => without(set, from, to, size),
    within: (set, from, to) => {
      const found: number[] = [];
      const visit = (part: Facts, start: number, span: number): void => {
        if (part === 0 || from >= start + span || to <= start) return;
        if (span > WORD) {
          visit(lowOf(part), start, span / 2);
          visit(highOf(part), start + span / 2, span / 2);
          return;
        }
        for (let fact = Math.max(from, start); fact < Math.min(to, start + span); fact += 1) {
          if ((Number(part) & (1 << (fact - start))) !== 0) found.push(fact);
        }
      };
      visit(set, 0, size);
      return found;
    },
  };
}
