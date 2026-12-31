// The shared sets behind reaching definitions (loop 15, sprint 15I, decision 760). The oracle is a plain
// Set of numbers, after every operation of a random sequence; what is shared is counted, never timed.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Facts, factSets, NO_FACTS, union } from './facts';

/** The facts below `count` that `set` holds, in the order it gives them. */
const listOf = (count: number, set: Facts): number[] => factSets(count).within(set, 0, count);
const setOf = (count: number, facts: readonly number[]): Facts =>
  facts.reduce<Facts>((set, fact) => union(set, factSets(count).only(fact)), NO_FACTS);

/** The parts of `sets` that are objects of their own: what they cost in memory. */
function partsOf(sets: readonly Facts[]): number {
  const seen = new Set<Facts>();
  const stack = [...sets];
  for (let set = stack.pop(); set !== undefined; set = stack.pop()) {
    if (typeof set === 'number' || seen.has(set)) continue;
    seen.add(set);
    stack.push(set.low, set.high);
  }
  return seen.size;
}

// The edges of a word (31, 32), of two (63, 64) and of a half (127, 128) are where a tree of words goes wrong.
const COUNTS = [1, 31, 32, 33, 64, 65, 200];

describe('facts: sets of small integers', () => {
  it.each(COUNTS)('holds each fact below %i alone, the first and the last too', (count) => {
    for (let fact = 0; fact < count; fact += 1) {
      expect(listOf(count, factSets(count).only(fact))).toEqual([fact]);
    }
  });

  it('gives its facts in order, whatever the order they came in', () => {
    expect(listOf(200, setOf(200, [199, 0, 64, 31, 32, 63, 128, 127]))).toEqual([
      0, 31, 32, 63, 64, 127, 128, 199,
    ]);
  });

  it('lists the facts of a range: its first is in, its end is not', () => {
    const set = setOf(200, [30, 31, 32, 95, 96, 97]);
    expect(factSets(200).within(set, 31, 96)).toEqual([31, 32, 95]);
    expect(factSets(200).within(set, 40, 40)).toEqual([]);
  });

  it('drops the facts of a range: its first goes, its end stays', () => {
    const set = setOf(200, [30, 31, 32, 95, 96, 97]);
    expect(listOf(200, factSets(200).without(set, 31, 96))).toEqual([30, 96, 97]);
  });

  it('is the empty set, by identity, when its last fact goes', () => {
    expect(factSets(200).without(setOf(200, [5, 70, 199]), 0, 200)).toBe(NO_FACTS);
    expect(factSets(200).without(setOf(200, [70]), 70, 71)).toBe(NO_FACTS);
  });

  it('is the same set, by identity, after a union or a drop that changes nothing', () => {
    const set = setOf(200, [3, 40, 130]);
    expect(union(set, setOf(200, [40]))).toBe(set);
    // Asked again with the same set, and with one that adds after one that did not.
    const some = setOf(200, [3, 130]);
    expect(union(set, some)).toBe(set);
    expect(union(set, some)).toBe(set);
    expect(listOf(200, union(set, setOf(200, [3, 131])))).toEqual([3, 40, 130, 131]);
    expect(union(set, NO_FACTS)).toBe(set);
    expect(union(NO_FACTS, set)).toBe(set);
    expect(factSets(200).without(set, 41, 130)).toBe(set);
  });

  it('equals a plain Set after every step of any sequence of unions and drops, and never changes one it gave', () => {
    const sequence = fc.constantFrom(...COUNTS).chain((count) => {
      const fact = fc.integer({ min: 0, max: count - 1 });
      const step = fc.oneof(
        fc.record({ kind: fc.constant('add' as const), fact }),
        fc.record({ kind: fc.constant('drop' as const), from: fact, size: fc.nat(count) }),
        // Two states of before meet, as two ways into a node do.
        fc.record({ kind: fc.constant('join' as const), a: fc.nat(50), b: fc.nat(50) }),
      );
      return fc.record({ count: fc.constant(count), steps: fc.array(step, { maxLength: 40 }) });
    });
    fc.assert(
      fc.property(sequence, ({ count, steps }) => {
        const sets = factSets(count);
        const none = { set: NO_FACTS, plain: new Set<number>() };
        const states: { readonly set: Facts; readonly plain: ReadonlySet<number> }[] = [none];
        const kept: [boolean, boolean][] = [];
        const at = (index: number) => states[index % states.length] ?? none;
        for (const step of steps) {
          const last = at(states.length - 1);
          if (step.kind === 'add') {
            const set = union(last.set, sets.only(step.fact));
            states.push({ set, plain: new Set([...last.plain, step.fact]) });
          } else if (step.kind === 'drop') {
            const to = step.from + step.size;
            const plain = [...last.plain].filter((fact) => fact < step.from || fact >= to);
            states.push({ set: sets.without(last.set, step.from, to), plain: new Set(plain) });
          } else {
            const [a, b] = [at(step.a), at(step.b)];
            const set = union(a.set, b.set);
            kept.push([set === a.set, [...b.plain].every((fact) => a.plain.has(fact))]);
            states.push({ set, plain: new Set([...a.plain, ...b.plain]) });
          }
        }
        // The set itself comes back exactly when the other adds nothing: how the solver sees growth.
        for (const [isSame, addsNothing] of kept) expect(isSame).toBe(addsNothing);
        for (const { set, plain } of states) {
          expect(listOf(count, set)).toEqual([...plain].toSorted((a, b) => a - b));
        }
      }),
      { numRuns: 500 },
    );
  });

  it('is the second set, by identity, when that was made from the first', () => {
    const some = setOf(200, [3, 130]);
    const all = union(some, factSets(200).only(40));
    expect(union(some, all)).toBe(all);
    expect(union(some, all)).toBe(all);
  });

  it('shares what does not change: 4,096 states one fact apart cost a path of the tree each', () => {
    const count = 4096;
    const sets = factSets(count);
    const states: Facts[] = [NO_FACTS];
    for (let fact = 0; fact < count; fact += 1) {
      states.push(union(states.at(-1) ?? NO_FACTS, sets.only(fact)));
    }
    // 4,096 facts are 128 words: 7 levels of halves over them.
    expect(partsOf(states)).toBeLessThanOrEqual(count * 7);
  });
});
