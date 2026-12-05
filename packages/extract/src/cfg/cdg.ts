// Control dependence of one METHOD (CPG layers phase 3, BMO-159; ND-14; sprint L3 design note §2):
// computed on the CFG with each finally copied per way in (build.ts `expandFinally`), projected onto the
// stored nodes. Pure: no I/O, no graph write. emit.ts writes the pairs as CDG edges.

import { immediateDominators } from '@cpg/model';
import type { ExpandedCfg } from './types';

/** A CDG edge between two indices of `MethodCfg.nodes`: whether `to` runs depends on `from`. */
export interface CdgPair {
  readonly from: number;
  readonly to: number;
}

/**
 * REAL (L3): the CDG of one METHOD from its finally-expanded CFG, as pairs of `MethodCfg.nodes` indices
 * (`expanded.origin` of each end), one per pair, sorted by `from`, then `to`.
 *
 * The rule: Y depends on X when some copy X' of X has two successors s1 and s2, both reaching the
 * METHOD_RETURN (node 1), such that every path from s1 to the METHOD_RETURN meets a copy of Y and some
 * path from s2 to it meets none. With one copy per node this is Ferrante, Ottenstein and Warren's
 * control dependence ("The Program Dependence Graph and Its Use in Optimization", TOPLAS 9(3), 1987).
 * Consequences:
 * - a node that cannot reach the METHOD_RETURN (an endless loop) depends on nothing and controls
 *   nothing, and a successor that cannot reach it is ignored: termination-insensitive, as Joern;
 * - a successor repeated (two kinds to one node) counts once, so it makes no branch;
 * - a loop header whose body always comes back to it depends on itself;
 * - the METHOD (one successor) controls nothing, and nothing controls the METHOD_RETURN;
 * - dead code that reaches the METHOD_RETURN keeps its dependences.
 *
 * Computed as the post-dominance frontier: `ipdom` = `immediateDominators` over the expanded CFG's
 * reversed edges from node 1. For each node X' that reaches node 1 with two or more distinct successors
 * that reach it, for each such successor s: walk from s up `ipdom` until ipdom(X'), and record
 * (origin X', origin of each node walked) where that origin has exactly one copy. For each origin Y with
 * two or more copies: one reverse search from node 1 that never enters a copy of Y finds the nodes with
 * a path to the METHOD_RETURN avoiding every copy; each such X' controls Y when one of its successors is
 * among them and another is not.
 */
export function controlDependences(expanded: ExpandedCfg): CdgPair[] {
  const count = expanded.origin.length;
  const succ: number[][] = Array.from({ length: count }, () => []);
  const pred: number[][] = Array.from({ length: count }, () => []);
  for (const edge of expanded.edges) {
    succ[edge.from]!.push(edge.to);
    pred[edge.to]!.push(edge.from);
  }
  const ipdom = immediateDominators(pred, 1);
  const reaches = (n: number): boolean => n === 1 || ipdom[n] !== undefined;
  const copies = new Map<number, number>();
  for (const origin of expanded.origin) copies.set(origin, (copies.get(origin) ?? 0) + 1);
  const isMulti = (n: number): boolean => (copies.get(expanded.origin[n]!) ?? 0) >= 2;
  const branches: { readonly node: number; readonly next: number[] }[] = [];
  for (let node = 0; node < count; node += 1) {
    if (!reaches(node)) continue;
    const next = [...new Set(succ[node])].filter((s) => reaches(s));
    if (next.length >= 2) branches.push({ node, next });
  }
  const found = new Set<string>();
  const pairs: CdgPair[] = [];
  const record = (from: number, to: number): void => {
    const key = `${String(from)}\0${String(to)}`;
    if (found.has(key)) return;
    found.add(key);
    pairs.push({ from, to });
  };
  for (const branch of branches) {
    const stop = ipdom[branch.node];
    for (const s of branch.next) {
      let r: number | undefined = s;
      while (r !== undefined && r !== stop) {
        if (!isMulti(r)) record(expanded.origin[branch.node]!, expanded.origin[r]!);
        r = ipdom[r];
      }
    }
  }
  const multis = new Set<number>();
  for (let node = 0; node < count; node += 1) {
    if (isMulti(node)) multis.add(expanded.origin[node]!);
  }
  for (const y of multis) {
    const avoids = new Set<number>([1]);
    const stack = [1];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const p of pred[current]!) {
        if (avoids.has(p) || expanded.origin[p] === y) continue;
        avoids.add(p);
        stack.push(p);
      }
    }
    for (const branch of branches) {
      const inside = branch.next.some((s) => avoids.has(s));
      const outside = branch.next.some((s) => !avoids.has(s));
      if (inside && outside) record(expanded.origin[branch.node]!, y);
    }
  }
  return pairs.toSorted((a, b) => a.from - b.from || a.to - b.to);
}
