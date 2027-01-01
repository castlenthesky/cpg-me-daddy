// `betweenness` gives the same bits as before its edges lay in one array (sprint 15L, controller order C6).
// Its sums are floats, so the order of the additions is part of the answer: a finding prints 6 digits and a
// tie is broken on them. What the values must be is centrality.test.ts's subject, by networkx; here they are
// held to the earlier code, kept in test/oracle, on random graphs of every shape the search can meet.

import { describe, expect, it } from 'vitest';
import { betweenness as before } from '../../test/oracle/betweenness';
import { betweenness } from './centrality';

/** Numbers under `below`, the same for the same seed. */
function randomOf(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % below;
  };
}

/** A graph of `n` nodes, each with up to `most` distinct other nodes to point at, in no order. */
function graphOf(seed: number, n: number, most: number): number[][] {
  const random = randomOf(seed);
  return Array.from({ length: n }, (_, i) => {
    const targets = Array.from({ length: random(most + 1) }, () => random(n));
    return [...new Set(targets)].filter((j) => j !== i);
  });
}

/** The places where the two answers are not the same bits. */
const differences = (out: readonly (readonly number[])[]): number[] => {
  const now = betweenness(out);
  const then = before(out);
  if (now.length !== then.length) return [-1];
  return then.flatMap((value, i) => (Object.is(now[i], value) ? [] : [i]));
};

/** Every graph of up to 30 nodes with up to 1, 2, 4 or 8 edges from each. */
const SMALL = Array.from({ length: 31 }, (_, n) =>
  n === 0 ? [[]] : [1, 2, 4, 8].map((most) => graphOf(n * 10 + most, n, most)),
).flat();

describe('betweenness, bit for bit as before', () => {
  it('on small graphs of every size and density', () => {
    expect(SMALL.map((out) => differences(out)).filter((where) => where.length > 0)).toEqual([]);
  });

  it('on one of 2,000 nodes, where the sums are long', () => {
    expect(differences(graphOf(7, 2000, 4))).toEqual([]);
  });

  it('the graphs have what makes the order matter', () => {
    const values = SMALL.flatMap((out) => betweenness(out));
    // Shares of several shortest paths, which no binary fraction writes exactly.
    const inexact = values.filter((value) => value > 0 && !Number.isInteger(value * 2 ** 20));
    expect(inexact.length).toBeGreaterThan(500);
    // Nodes nothing leaves, and nodes that lie on no path.
    expect(SMALL.flat().filter((targets) => targets.length === 0).length).toBeGreaterThan(100);
    expect(values.filter((value) => value === 0).length).toBeGreaterThan(100);
  });
});
