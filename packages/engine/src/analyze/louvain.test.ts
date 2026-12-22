// G1b (BMO-216; controller decisions 355c, 355f): louvain and modularity (louvain.ts), and the per-index
// memo of the two projections (projection.ts).
// Expected values (node_modules/.ctl/g1b-red-expect.py; round two's by the same reference, in
// g1b-r2-expect.py), never from running louvain:
// - networkx 3.4.2: `community.modularity(G, parts, weight='weight')` on the weighted undirected graph,
//   `planted_partition_graph(4, 8, 0.8, 0.02, seed=s)` and `louvain_communities` (which recovers each
//   planted partition for 20 of 20 of its seeds);
// - the reference `ref_louvain`, written from louvain.ts's doc comment, for every partition no networkx
//   call pins (tie rules, levels, the split). The S1 prototype (s1b-measure.py det_louvain) agrees with
//   the reference on every graph here; it is a second opinion only.
// A partition is written as louvain returns it: a community index per node, numbered by smallest node.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { indexGraph } from './graph';
import { louvain, louvainWeighted, modularity, modularityWeighted } from './louvain';
import { functionGraph, moduleGraph } from './projection';
import type { Projection } from './projection';

const pad = (i: number): string => String(i).padStart(2, '0');

/** A Projection over `out`; node `i` is `n<ii>` (zero-padded: id order is index order). */
function proj(out: readonly (readonly number[])[]): Projection {
  return {
    nodes: out.map((_, i) => ({ id: `n${pad(i)}`, type: 'MODULE', data: {} })),
    out,
    skipped: {},
  };
}

/** `n` nodes and the undirected pairs `a-b ...`, each written once: the smaller index points at the larger. */
function pairs(n: number, text: string): number[][] {
  const out: number[][] = Array.from({ length: n }, () => []);
  for (const pair of text.trim().split(/\s+/)) {
    const [a = 0, b = 0] = pair.split('-').map(Number);
    out[Math.min(a, b)]?.push(Math.max(a, b));
  }
  return out.map((targets) => targets.toSorted((x, y) => x - y));
}

/** `size` nodes of each of `count` blocks, block by block: the planted partition, numbered by first node. */
const blocks = (count: number, size: number): number[] =>
  Array.from({ length: count * size }, (_, i) => Math.floor(i / size));

/** A partition as its sorted member lists, so two labelings of other node orders compare. */
function parts(labels: readonly number[], name: (i: number) => string): string[][] {
  const groups = new Map<number, string[]>();
  for (const [i, label] of labels.entries()) {
    const group = groups.get(label) ?? [];
    group.push(name(i));
    groups.set(label, group);
  }
  return [...groups.values()]
    .map((g) => g.toSorted())
    .toSorted((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
}

/** P1's F1: two 4-cliques a1..a4 (0..3) and b1..b4 (4..7) joined by a1-b1. */
const F1 = pairs(8, '0-1 0-2 0-3 1-2 1-3 2-3 4-5 4-6 4-7 5-6 5-7 6-7 0-4');

/** nx.planted_partition_graph(4, 8, 0.8, 0.02, seed=s): four blocks of 8 (0-7, 8-15, 16-23, 24-31). */
const PLANTED: Record<number, string> = {
  0: '0-2 0-3 0-4 0-5 0-6 0-7 0-9 1-2 1-3 1-4 1-6 1-7 1-18 2-3 2-4 2-5 2-24 3-6 3-7 4-6 4-7 4-14 5-6 5-7 5-14 5-16 6-7 7-30 8-9 8-10 8-11 8-13 8-14 9-10 9-11 9-12 9-15 10-11 10-12 10-13 10-15 11-12 11-13 11-14 11-19 12-13 12-15 13-14 13-15 14-15 16-17 16-18 16-19 16-20 16-21 16-22 17-22 17-23 18-19 18-20 18-30 19-20 19-22 19-23 19-31 20-21 21-22 21-23 22-23 24-25 24-26 24-27 24-28 24-29 24-31 25-26 25-27 25-28 25-29 25-31 26-27 26-28 26-29 26-30 26-31 27-28 27-29 27-31 28-29 28-31 29-30 29-31',
  1: '0-1 0-3 0-4 0-5 0-6 0-7 1-2 1-3 1-4 1-6 1-7 2-3 2-4 2-5 2-6 3-5 3-6 3-7 4-6 4-7 4-10 5-6 5-7 6-7 8-9 8-10 8-11 8-13 8-14 8-15 9-12 9-13 9-14 9-15 10-12 10-14 10-15 10-17 11-12 11-15 12-13 12-14 12-15 12-21 13-14 13-15 13-24 14-15 16-17 16-18 16-19 16-20 16-21 16-22 16-23 17-19 17-20 17-21 17-22 17-26 18-19 18-20 18-22 18-23 19-21 19-22 19-23 20-21 20-23 21-22 21-27 24-25 24-26 24-28 24-29 24-30 24-31 25-26 25-27 25-28 25-29 25-30 25-31 26-27 26-28 26-29 26-30 27-28 27-29 27-31 28-30 28-31 29-30 29-31 30-31',
  2: '0-3 0-4 0-6 0-7 1-2 1-3 1-4 1-5 1-6 1-7 2-3 2-4 2-7 3-4 3-5 3-6 3-7 4-5 4-6 4-7 4-25 4-26 5-7 6-7 6-23 6-30 8-10 8-11 8-13 8-14 8-15 8-28 9-12 9-13 9-14 9-15 10-11 10-12 10-14 11-12 11-15 12-13 12-15 13-14 13-15 14-15 16-18 16-20 16-21 16-22 16-23 16-30 17-18 17-19 17-20 17-21 17-23 18-19 18-21 18-23 19-20 19-21 19-22 19-23 20-21 20-23 21-22 22-23 22-25 24-25 24-26 24-27 24-28 24-29 24-31 25-26 25-27 25-28 25-30 25-31 26-27 26-28 26-29 26-31 27-28 27-29 27-30 27-31 28-29 28-30 28-31 29-30 29-31 30-31',
  3: '0-1 0-2 0-3 0-4 0-5 0-6 0-7 0-14 1-3 1-4 1-6 1-18 2-3 2-4 2-5 2-6 2-15 3-4 3-5 3-6 3-7 3-12 4-5 4-6 4-7 5-6 6-7 6-19 6-23 7-22 8-9 8-11 8-12 8-13 8-14 8-15 9-10 9-11 9-12 9-14 9-27 10-13 10-14 11-14 11-15 12-13 12-15 13-14 13-15 15-24 16-17 16-18 16-20 16-21 16-22 16-23 17-18 17-21 17-23 18-19 18-20 18-21 18-22 18-23 19-20 19-21 19-22 19-25 20-21 21-22 21-23 22-23 22-30 24-26 24-27 24-28 24-29 24-30 25-26 25-27 25-28 25-29 25-30 25-31 26-27 26-28 26-29 26-30 26-31 27-28 27-29 27-30 27-31 28-29 28-30 28-31 29-31 30-31',
  4: '0-1 0-2 0-3 0-4 0-5 0-6 0-27 1-3 1-4 1-5 1-6 1-7 1-27 2-3 2-4 3-5 3-6 3-7 4-5 4-20 5-6 5-7 5-25 6-7 8-10 8-13 8-14 8-15 9-10 9-11 9-12 9-14 9-15 10-11 10-12 10-13 10-14 10-15 11-13 11-14 11-15 12-13 12-14 12-15 13-14 13-15 14-15 16-17 16-18 16-19 16-20 16-21 16-22 16-23 17-18 17-19 17-22 18-19 18-20 18-22 18-23 19-21 19-23 20-21 20-22 20-23 21-22 22-23 24-25 24-26 24-27 24-28 24-29 24-31 25-26 25-27 25-28 25-29 25-30 25-31 26-27 26-28 26-29 26-31 27-28 27-29 27-30 28-29 28-30 28-31 29-30 29-31 30-31',
  5: '0-1 0-2 0-3 0-5 0-7 0-16 0-23 0-25 1-2 1-4 1-6 1-7 2-3 2-4 2-5 2-6 2-7 3-4 3-6 3-7 4-5 4-6 4-7 4-24 5-6 5-7 6-28 8-10 8-13 8-14 8-15 9-10 9-11 9-12 9-13 9-14 9-15 10-11 10-12 10-14 10-15 11-12 11-13 11-14 12-13 12-14 13-14 13-15 14-15 16-17 16-19 16-20 16-23 16-24 17-18 17-19 17-20 17-21 17-22 17-23 18-20 18-22 18-23 19-20 19-22 20-21 20-22 20-23 21-22 21-23 22-23 24-25 24-27 24-28 24-29 24-30 25-26 25-27 25-28 25-30 25-31 26-28 26-29 26-31 27-28 27-29 27-30 27-31 28-30 28-31',
};

/** The modules m<name(v)>.py importing as `out` does, as a payload; `name` maps node `v` to its number. */
function modules(out: readonly (readonly number[])[], name: (v: number) => number): GraphPayload {
  const file = (v: number): string => `m${pad(name(v))}.py`;
  const nodes: GraphPayload['nodes'][number][] = [];
  const edges: GraphPayload['edges'][number][] = [];
  for (const v of out.keys()) {
    nodes.push({ id: `M:${file(v)}`, type: 'MODULE', data: { file: file(v), range: '1:0-9:0' } });
    edges.push({ source: `M:${file(v)}`, target: `S:${file(v)}`, type: 'DEFINES' });
  }
  for (const [v, targets] of out.entries()) {
    for (const u of targets) {
      const imp = `I:${file(v)}:${file(u)}`;
      nodes.push({ id: imp, type: 'IMPORT', data: { file: file(v), range: '1:0-1:9' } });
      edges.push({
        source: imp,
        target: `S:${file(u)}`,
        type: 'IMPORTS',
        data: { status: 'resolved' },
      });
    }
  }
  return { seq: 0, nodes, edges };
}

/** louvain over the module graph of `payload`, as a partition of module file names. */
function modulePartition(payload: GraphPayload): string[][] {
  const graph = moduleGraph(indexGraph(payload));
  return parts(louvain(graph), (i) => String(graph.nodes[i]?.data?.['file']));
}

describe('louvain (decision 355f): planted partitions', () => {
  // Q of that partition: networkx 0.423077.
  it("P1's F1: the two 4-cliques, joined by one edge, are the two communities", () => {
    const labels = louvain(proj(F1));
    expect(labels).toStrictEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(Math.abs(modularity(proj(F1), labels) - 0.42307692307692313)).toBeLessThan(1e-12);
  });

  it.each([0, 1, 2, 3, 4, 5])(
    'planted_partition_graph(4, 8, 0.8, 0.02, seed=%i): the four blocks, exactly',
    (seed) => {
      expect(louvain(proj(pairs(32, PLANTED[seed] ?? '')))).toStrictEqual(blocks(4, 8));
    },
  );
});

/** The planted partition of 4 blocks of 8 as module names, module `v` named m<name(v)>.py. */
const plantedModules = (name: (v: number) => number): string[][] =>
  parts(blocks(4, 8), (v) => `m${pad(name(v))}.py`);

describe('louvain: the order is the id order (decision 355f: two index orders, one partition)', () => {
  // Through the payload: modules m00..m31 import as planted seed 0's pairs. The same graph with its
  // nodes and edges reversed, and the same graph with every module renamed by a fixed permutation (so
  // the id order, and the order louvain visits, is another), give the planted partition, compared as
  // module names. The permutation is red-expect's permuted_ids(32, 355); the reference recovers the
  // planted blocks under it.
  const PERM = [
    23, 11, 22, 0, 8, 20, 21, 26, 9, 18, 13, 14, 5, 7, 2, 27, 15, 16, 28, 6, 25, 30, 24, 29, 17, 4,
    1, 31, 12, 19, 3, 10,
  ];
  const out = pairs(32, PLANTED[0] ?? '');

  it('a reversed payload and a renamed one give the planted partition', () => {
    const p = modules(out, (v) => v);
    expect(modulePartition(p)).toStrictEqual(plantedModules((v) => v));
    const reversed: GraphPayload = {
      seq: 0,
      nodes: p.nodes.toReversed(),
      edges: p.edges.toReversed(),
    };
    expect(louvain(moduleGraph(indexGraph(reversed)))).toStrictEqual(blocks(4, 8));
    const renamed = modules(out, (v) => PERM[v] ?? -1);
    // The renamed graph holds the same ids, so the same sorted node list; what differs is which
    // planted node sits at each index, so the edges louvain reads in index order differ.
    expect(moduleGraph(indexGraph(renamed)).out).not.toStrictEqual(moduleGraph(indexGraph(p)).out);
    expect(modulePartition(renamed)).toStrictEqual(plantedModules((v) => PERM[v] ?? -1));
  });

  // Where the structure is weak, the order decides, so the order must be the id order. This graph's 8
  // nodes in index order end as one community (Q 0); renamed by [2, 7, 6, 0, 1, 5, 3, 4] (node v
  // becomes that list's v-th entry) they end as two (Q 0.0306). Found by search in red-expect's
  // check_determinism.
  it('on a graph without a clear structure, the index order is the one that decides', () => {
    const before = [
      [1, 2, 4, 5, 6, 7],
      [2, 3, 4, 5, 6, 7],
      [3, 6, 7],
      [4, 5, 6],
      [],
      [6, 7],
      [7],
      [],
    ];
    const after = [
      [1, 3, 5],
      [],
      [1, 3, 4, 5, 6, 7],
      [4],
      [],
      [3, 4],
      [0, 3, 4],
      [0, 1, 3, 4, 5, 6],
    ];
    expect(louvain(proj(before))).toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(louvain(proj(after))).toStrictEqual([0, 0, 1, 1, 1, 1, 1, 0]);
  });
});

describe('louvain: the tie rules (exact integer gains)', () => {
  // A triangle 0-1-2 with 3 hanging on 0. Level 0 ends {0, 3}, {1, 2}. Level 1 has two nodes of degree
  // 4 joined by weight 2 (2m = 8): each one's gain to join the other is 2·8 − 4·4 = 0, equal to staying
  // alone (0), so each stays. With no preference for staying (the best of all, ties to the lowest
  // index), {1, 2} would join community 0: all four in one.
  it('staying wins a tie', () => {
    expect(louvain(proj([[1, 2, 3], [2], [], []]))).toStrictEqual([0, 1, 1, 0]);
  });

  // A 4-cycle 0-1-3-2-0 (2m = 8). Node 0 visits first: communities 1 and 2 each gain 1·8 − 2·2 = 4,
  // above staying (0); the lowest index, 1, wins. The highest index would put 0 with 2: {0, 2}, {1, 3}.
  it('among equal gains of other communities, the lowest community index wins', () => {
    expect(louvain(proj([[1, 2], [3], [3], []]))).toStrictEqual([0, 0, 1, 1]);
  });

  // Exact integer gains decide ties exactly. Computing them as networkx writes them in floats
  // (k_ic/m − tot·k/(2m²)) breaks an exact tie the other way on this 12-node graph and ends
  // [0, 0, 1, 2, 0, 2, 0, 1, 1, 1, 1, 0]. Found by search (red-expect check_ties).
  it('gains are exact integers: a float tie-break would give another partition', () => {
    const out = [
      [1, 9],
      [3, 6, 11],
      [5, 8, 9, 10, 11],
      [5, 7, 9, 11],
      [6, 8, 11],
      [],
      [],
      [8, 9, 10],
      [10, 11],
      [10, 11],
      [],
      [],
    ];
    expect(louvain(proj(out))).toStrictEqual([0, 0, 1, 0, 2, 1, 2, 1, 1, 0, 1, 0]);
  });

  // Round two (reviews A1, B1): the lowest community index, not the first community met while walking
  // the neighbours. In the 4-cycle above the two agree.
  // - The path 4-1-0-2-3 (2m = 8). The first pass ends {0} (community 1), {1, 4} (4), {2, 3} (3).
  //   In the second, node 0 gains 1·8 − 3·2 = 2 in community 4 (neighbour 1) and in community 3
  //   (neighbour 2): 3 wins. The first met (4), the highest index (4), and the community with the
  //   smallest member ({1, 4}) give [0, 0, 1, 1, 0].
  // - Pairs 0-4, 2-5, 3-6, 3-7, 5-6 (2m = 10). Node 6 gains 1·10 − 3·2 = 4 in community 7 (nodes 3, 7;
  //   neighbour 3) and in community 5 (nodes 2, 5; neighbour 5): 5 wins. The first met gives
  //   [0, 1, 2, 3, 0, 2, 3, 3].
  it.each([
    { out: [[1, 2], [4], [3], [], []], labels: [0, 1, 0, 0, 1] },
    { out: [[], [], [], [6, 7], [0], [2], [5], []], labels: [0, 1, 2, 3, 0, 2, 2, 3] },
  ])(
    'a tie goes to the lowest community index, not the first community met ($labels)',
    ({ out, labels }) => {
      expect(louvain(proj(out))).toStrictEqual(labels);
    },
  );

  // Round two (review B2): the community index is the node it started with ("community c holds node
  // c"), not the smallest node it holds now. 2m = 26. In the first pass node 10 gains 1·26 − 6·2 = 14
  // in community 3 (nodes 1, 2, 3) and in community 8 (nodes 0, 8): 3 wins. Keyed by the smallest
  // member, community 8 (it holds node 0) would win: [0, 1, 1, 1, 2, 3, 3, 3, 0, 3, 0].
  it('the lowest community index is the starting node, not the smallest current member', () => {
    const out = [[6, 8, 10], [], [3], [1, 10], [], [1, 6], [9], [9], [0], [5, 7], []];
    expect(louvain(proj(out))).toStrictEqual([0, 1, 1, 1, 2, 3, 3, 3, 0, 3, 1]);
  });

  // Round two (review B3): the candidates are the own community and the neighbours' communities. The
  // first level ends {0, 11}, {1, 8}, {2, 5, 9}, {3, 4}, {6, 10}, {7}. At the second (2m = 44), in its
  // second pass, the node {1, 8} (degree 7) gains 3·44 − 19·7 = −1 in its own community (with
  // {2, 5, 9} and {3, 4}) and 2·44 − 18·7 = −38 in its one other neighbour's ({0, 11}, {6, 10}), so it
  // stays. A community holding no neighbour gains −tot·7: 0 for node 7's (tot 0), or for an empty one.
  // Scanning every community takes that 0, so {1, 8} leaves: [0, 1, 2, 2, 2, 2, 0, 3, 1, 2, 0, 0].
  it("only the own community and the neighbours' are candidates, not every community", () => {
    const out = [
      [5, 11],
      [8],
      [5, 11],
      [4, 5, 9],
      [],
      [8],
      [11],
      [],
      [0, 4, 9, 11],
      [2, 5],
      [0, 2, 3, 6],
      [0, 10],
    ];
    expect(louvain(proj(out))).toStrictEqual([0, 1, 1, 1, 1, 1, 0, 2, 1, 1, 0, 0]);
  });
});

describe('louvain: levels, weights and the split', () => {
  // 12 triangles in a ring, each joined to the next by one edge. Level 0 finds the 12 triangles; level 1
  // joins them in pairs (2 levels move; a third moves nothing). Q 0.708333, networkx's maximum over
  // seeds 0-19; its minimum is 0.701389, so this is above the minimum minus 0.005 (decision 355f c).
  it('aggregates over two levels: a ring of 12 triangles becomes 6 pairs of triangles', () => {
    const out = pairs(
      36,
      Array.from({ length: 12 }, (_, b) => {
        const t = 3 * b;
        return `${t}-${t + 1} ${t}-${t + 2} ${t + 1}-${t + 2} ${t + 2}-${(t + 3) % 36}`;
      }).join(' '),
    );
    const labels = louvain(proj(out));
    expect(labels).toStrictEqual(blocks(6, 6));
    expect(Math.abs(modularity(proj(out), labels) - 0.7083333333333334)).toBeLessThan(1e-12);
    expect(modularity(proj(out), labels)).toBeGreaterThanOrEqual(0.701389 - 0.005);
  });

  // 1 and 4 import each other (weight 2); 0-4, 0-2, 2-3, 2-4 and 3-4 are single edges. Weighing the
  // mutual pair 2: {0, 2, 3}, {1, 4} (Q 0.071429 on these weights). Weighing it 1 would give one
  // community of all five. networkx Louvain gives each answer on its graph for 10 of 10 seeds. Found by
  // search (red-expect check_mutual2).
  it('a mutual pair weighs 2', () => {
    const labels = louvain(proj([[4], [4], [0], [2], [1, 2, 3]]));
    expect(labels).toStrictEqual([0, 1, 0, 0, 1]);
    expect(
      Math.abs(modularity(proj([[4], [4], [0], [2], [1, 2, 3]]), labels) - 0.07142857142857145),
    ).toBeLessThan(1e-12);
  });

  // After the levels this 19-node graph has a community {0, 1, 4, 16} with no edge between {0, 1} and
  // {4, 16} in the level-0 graph (0-1, 0-15, 4-16, 6-16; 6-15 and 9-12 are mutual). The split makes them
  // two, and the numbering by smallest node puts {4, 16} fourth: Q 0.5144, against 0.5072 unsplit
  // ([0, 0, 1, 2, 0, 1, 3, 3, 2, 2, 2, 1, 2, 3, 3, 3, 0, 1, 2]). Found by search (red-expect
  // search_split, minimized); the S1 prototype's split_components agrees.
  it('splits a community into its connected parts in the level-0 graph, then renumbers', () => {
    const out = [
      [15],
      [0],
      [5, 12],
      [],
      [],
      [],
      [14, 15, 16],
      [6, 14],
      [9],
      [10, 12, 14],
      [],
      [2],
      [9],
      [6],
      [2, 13],
      [6, 13],
      [4],
      [2, 11],
      [3, 12],
    ];
    const labels = louvain(proj(out));
    expect(labels).toStrictEqual([0, 0, 1, 2, 3, 1, 4, 4, 2, 2, 2, 1, 2, 4, 4, 4, 3, 1, 2]);
    expect(Math.abs(modularity(proj(out), labels) - 0.5144)).toBeLessThan(1e-12);
  });
});

describe('louvain: no edge, one edge', () => {
  it('with no edge (2m = 0) every node is its own community; no node is []', () => {
    expect(louvain(proj([[], [], [], []]))).toStrictEqual([0, 1, 2, 3]);
    expect(louvain(proj([[]]))).toStrictEqual([0]);
    expect(louvain(proj([]))).toStrictEqual([]);
  });

  it('one edge joins its two nodes; the rest stay alone, numbered by their node', () => {
    expect(louvain(proj([[], [], [3], []]))).toStrictEqual([0, 1, 2, 2]);
    expect(louvain(proj([[1], [], []]))).toStrictEqual([0, 0, 1]);
    expect(louvain(proj([[1], [0]]))).toStrictEqual([0, 0]);
  });
});

describe('modularity (networkx community.modularity, weight 1 or 2)', () => {
  const MUTUAL = [[1, 2], [0, 3], [0], [4], [3, 5], [3]];
  it.each([
    ["F1's two cliques", F1, [0, 0, 0, 0, 1, 1, 1, 1], 0.42307692307692313],
    ['F1 as one community', F1, [0, 0, 0, 0, 0, 0, 0, 0], 0],
    ['F1, every node alone', F1, [0, 1, 2, 3, 4, 5, 6, 7], -0.12721893491124261],
    ['F1 cut across the cliques', F1, [0, 0, 1, 1, 0, 0, 1, 1], -0.11834319526627216],
    // 0-1 and 3-4 are mutual (weight 2); any integers label a community.
    ['mutual pairs, labels 7 and 2', MUTUAL, [7, 7, 7, 2, 2, 2], 0.38888888888888884],
    ['mutual pairs, a worse cut', MUTUAL, [1, 2, 1, 2, 1, 2], -0.05555555555555558],
    ['planted seed 1, its blocks', pairs(32, PLANTED[1] ?? ''), blocks(4, 8), 0.6863711911357342],
  ])('%s', (_what, out, labels, q) => {
    expect(Math.abs(modularity(proj(out), labels) - q)).toBeLessThan(1e-12);
  });

  it('a graph with no edge is 0', () => {
    expect(modularity(proj([[], []]), [0, 1])).toBe(0);
    expect(modularity(proj([]), [])).toBe(0);
  });
});

describe('the projections: one per GraphIndex (G1b, decision 355f)', () => {
  const p = modules(pairs(4, '0-1 1-2 2-3'), (v) => v);

  it('the same index gives the same object; another index its own; every index keeps its own', () => {
    const index = indexGraph(p);
    const first = moduleGraph(index);
    const calls = functionGraph(index);
    expect(moduleGraph(index)).toBe(first);
    expect(functionGraph(index)).toBe(calls);
    const copy: GraphPayload = { seq: p.seq, nodes: [...p.nodes], edges: [...p.edges] };
    const other = indexGraph(copy);
    expect(other).not.toBe(index);
    const second = moduleGraph(other);
    expect(second).not.toBe(first);
    expect(second).toStrictEqual(first);
    expect(functionGraph(other)).not.toBe(calls);
    expect(moduleGraph(other)).toBe(second);
    // The first index still gives its first projections after the second (a one-slot memo would not).
    expect(moduleGraph(index)).toBe(first);
    expect(functionGraph(index)).toBe(calls);
  });
});

/** A ring of four, `w[i]` between i and i + 1. */
const ring = (w: readonly number[]): Map<number, number>[] =>
  w.map(
    (weight, i) =>
      new Map([
        [(i + 1) % 4, weight],
        [(i + 3) % 4, w[(i + 3) % 4] ?? 0],
      ]),
  );

describe('louvainWeighted', () => {
  it('groups by weight: the heavy sides of one ring decide', () => {
    expect(louvainWeighted(ring([5, 1, 5, 1]))).toEqual([0, 0, 1, 1]);
    expect(louvainWeighted(ring([1, 5, 1, 5]))).toEqual([0, 1, 1, 0]);
  });

  it('scores by weight', () => {
    // m = 12; each pair has L = 5, d = 12: 2 * (5/12 - 1/4).
    expect(modularityWeighted(ring([5, 1, 5, 1]), [0, 0, 1, 1])).toBeCloseTo(1 / 3, 12);
  });
});
