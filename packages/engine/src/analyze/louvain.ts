/**
 * A deterministic Louvain over a Projection read as undirected (G1b, BMO-216; controller decisions 355c,
 * 355f): the same graph gives the same communities on every run and every store, because every choice is
 * fixed by node index (the projection's id order), every gain is an exact integer, and a tie never depends
 * on a float. Not Leiden (decision 355f): its refinement is randomized, and networkx 3.4.2 has none to
 * check against. Expected values come from networkx (`community.modularity`, `louvain_communities`) and
 * from a reference written from these doc comments, never from this code.
 */
import type { Projection } from './projection';

/**
 * The communities of `graph`, read as undirected: one community index per node index (`result[i]` for
 * node `i`), numbered `0, 1, ...` in the order of each community's smallest node index, so `result[0]` is
 * 0. `[]` for a graph of no node.
 *
 * **The undirected graph.** Nodes `0 .. N-1` (N = `graph.nodes.length`). The pair `i < j` weighs
 * `w(i,j) = [j ∈ out[i]] + [i ∈ out[j]]`: 1, or 2 for a mutual pair (each import or call direction counts
 * once). At level 0 no node has a self weight.
 *
 * **Each level** has nodes `0 .. N-1`, symmetric integer weights `w` and self weights `s`. A node's degree
 * is `k_i = Σ_j w(i,j) + 2·s(i)`, and `2m = Σ_i k_i`. When `2m` is 0 (no edge), every node is its own
 * community and the levels stop.
 *
 * **Local moving.** Every node starts alone: community `c` holds node `c`. A pass visits `i = 0 .. N-1` in
 * that order. Each visit takes `i` out of its community, then computes, for its own community and for each
 * community holding a neighbour `j ≠ i` with `w(i,j) > 0`:
 * `gain(c) = k_{i,c}·2m − tot_c·k_i`, where `k_{i,c}` is the weight from `i` to `c`'s other nodes (its self
 * weight is not counted) and `tot_c` is `c`'s degree sum without `i`. The gains are exact integers (this is
 * the modularity gain times `2m²`). `i` stays in its own community unless another community's gain is
 * strictly greater; among equal greatest gains of other communities, the lowest community index wins. `i`
 * then joins the chosen community. A pass in which no node moved ends local moving.
 *
 * **Levels.** When local moving moved no node at this level, the levels stop. Otherwise the communities
 * become the next level's nodes, numbered in the order of their lowest node at this level, with
 * `w'(a,b) = Σ w(i,j)` over `i ∈ a`, `j ∈ b` for `a ≠ b`, and `s'(a) = Σ_{i ∈ a} s(i) + Σ w(i,j)` over the
 * pairs `i < j` inside `a`; then the next level runs. Each level-0 node belongs to the community its
 * last level's node ended in.
 *
 * **The split.** Then each community is split into its connected parts, in the level-0 graph restricted to
 * its members (two members are joined when `w(i,j) > 0`), so no community is two disconnected pieces. The
 * final numbering is by each part's smallest node index.
 */
// REAL
export function louvain(graph: Projection): readonly number[] {
  return partition(baseLevel(graph));
}

/** An undirected graph: `adj[i]` is neighbour -> weight, a positive integer held at both ends, no self entry. */
export type WeightedGraph = readonly ReadonlyMap<number, number>[];

/** `louvain` with the given weights in place of `w(i,j)`. Integers keep every gain exact. */
// REAL
export function louvainWeighted(graph: WeightedGraph): readonly number[] {
  return partition(weightedLevel(graph));
}

function partition(base: Level): readonly number[] {
  const { n } = base;
  const labels = Array.from({ length: n }, (_, i) => i);
  let level = base;
  while (level.n > 0 && level.twoM > 0) {
    const comm = localMoving(level);
    if (comm === undefined) break;
    const { renumber, next } = aggregate(level, comm);
    for (const [i, node] of labels.entries()) labels[i] = renumber.get(at(comm, node)) ?? 0;
    level = next;
  }
  return split(base, labels);
}

interface Level {
  readonly n: number;
  /** `adj[i]`: neighbour -> weight, each pair held at both ends, no self entry. */
  readonly adj: readonly ReadonlyMap<number, number>[];
  readonly self: readonly number[];
  readonly degree: readonly number[];
  readonly twoM: number;
}

function at<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) throw new RangeError('index out of range');
  return value;
}

function makeLevel(adj: readonly ReadonlyMap<number, number>[], self: readonly number[]): Level {
  const degree = adj.map((row, i) => {
    let k = 2 * at(self, i);
    for (const w of row.values()) k += w;
    return k;
  });
  return { n: adj.length, adj, self, degree, twoM: degree.reduce((a, b) => a + b, 0) };
}

function baseLevel(graph: Projection): Level {
  const adj = graph.out.map(() => new Map<number, number>());
  for (const [i, targets] of graph.out.entries()) {
    for (const j of targets) {
      adj[i]?.set(j, (adj[i]?.get(j) ?? 0) + 1);
      adj[j]?.set(i, (adj[j]?.get(i) ?? 0) + 1);
    }
  }
  return weightedLevel(adj);
}

function weightedLevel(adj: WeightedGraph): Level {
  return makeLevel(
    adj,
    adj.map(() => 0),
  );
}

/** The community of each node after local moving, or undefined when no node moved. */
function localMoving(level: Level): number[] | undefined {
  const { n, adj, degree, twoM } = level;
  const comm = Array.from({ length: n }, (_, i) => i);
  const tot = [...degree];
  let movedAny = false;
  for (let moved = true; moved;) {
    moved = false;
    for (let i = 0; i < n; i++) {
      const own = at(comm, i);
      const k = at(degree, i);
      tot[own] = at(tot, own) - k;
      const toward = new Map<number, number>();
      for (const [j, w] of at(adj, i)) {
        if (w > 0) toward.set(at(comm, j), (toward.get(at(comm, j)) ?? 0) + w);
      }
      const gain = (c: number): number => (toward.get(c) ?? 0) * twoM - at(tot, c) * k;
      let best = own;
      let bestGain = gain(own);
      for (const c of toward.keys()) {
        if (c === own) continue;
        const g = gain(c);
        if (g > bestGain || (g === bestGain && best !== own && c < best)) {
          best = c;
          bestGain = g;
        }
      }
      tot[best] = at(tot, best) + k;
      comm[i] = best;
      if (best !== own) {
        moved = true;
        movedAny = true;
      }
    }
  }
  return movedAny ? comm : undefined;
}

/** The next level, its nodes numbered by the lowest node of each community; `renumber[c]` is c's number. */
function aggregate(
  level: Level,
  comm: readonly number[],
): { renumber: Map<number, number>; next: Level } {
  const renumber = new Map<number, number>();
  for (const c of comm) {
    if (!renumber.has(c)) renumber.set(c, renumber.size);
  }
  const size = renumber.size;
  const adj = Array.from({ length: size }, () => new Map<number, number>());
  const self = Array.from<number>({ length: size }).fill(0);
  for (const [i, row] of level.adj.entries()) {
    const na = renumber.get(at(comm, i)) ?? 0;
    self[na] = at(self, na) + at(level.self, i);
    for (const [j, w] of row) {
      if (j < i) continue;
      const nb = renumber.get(at(comm, j)) ?? 0;
      if (na === nb) {
        self[na] = at(self, na) + w;
      } else {
        adj[na]?.set(nb, (adj[na]?.get(nb) ?? 0) + w);
        adj[nb]?.set(na, (adj[nb]?.get(na) ?? 0) + w);
      }
    }
  }
  return { renumber, next: makeLevel(adj, self) };
}

/** Each community cut into its connected parts of the level-0 graph, numbered by smallest node. */
function split(base: Level, labels: readonly number[]): number[] {
  const result = Array.from<number>({ length: labels.length }).fill(-1);
  let count = 0;
  for (let start = 0; start < labels.length; start++) {
    if (at(result, start) >= 0) continue;
    const id = count++;
    const stack = [start];
    result[start] = id;
    while (stack.length > 0) {
      const i = stack.pop() ?? 0;
      for (const [j, w] of at(base.adj, i)) {
        if (w > 0 && at(result, j) < 0 && at(labels, j) === at(labels, i)) {
          result[j] = id;
          stack.push(j);
        }
      }
    }
  }
  return result;
}

/**
 * The modularity of `labels` (a community label per node index, any integers: equal labels are one
 * community) over `graph` read as louvain reads it: the same weights `w(i,j)` (1, or 2 for a mutual
 * pair). With `m = Σ_{i<j} w(i,j)`, `L_c` the weight of the pairs with both ends in `c` and `d_c` the sum
 * of its nodes' degrees `k_i = Σ_j w(i,j)`:
 * `Q = Σ_c [L_c/m − (d_c/2m)²]`, networkx's `community.modularity(G, parts, weight='weight')` on the
 * weighted undirected graph. 0 for a graph with no edge (`m` = 0), where networkx has no answer. The
 * yggdrasil end proof (decision 355f, gate c) reads it.
 */
// REAL
export function modularity(graph: Projection, labels: readonly number[]): number {
  return modularityOf(baseLevel(graph), labels);
}

/** `modularity` with the given weights in place of `w(i,j)`. */
// REAL
export function modularityWeighted(graph: WeightedGraph, labels: readonly number[]): number {
  return modularityOf(weightedLevel(graph), labels);
}

function modularityOf({ adj, degree }: Level, labels: readonly number[]): number {
  let m = 0;
  const inside = new Map<number, number>();
  const total = new Map<number, number>();
  for (const [i, row] of adj.entries()) {
    const c = at(labels, i);
    total.set(c, (total.get(c) ?? 0) + at(degree, i));
    for (const [j, w] of row) {
      if (j < i) continue;
      m += w;
      if (at(labels, j) === c) inside.set(c, (inside.get(c) ?? 0) + w);
    }
  }
  if (m === 0) return 0;
  let q = 0;
  for (const [c, d] of total) q += (inside.get(c) ?? 0) / m - (d / (2 * m)) ** 2;
  return q;
}
