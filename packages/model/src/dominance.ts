// Dominance over one METHOD's control-flow graph (CPG layers phase 3, BMO-159; ND-14; owner decision
// 229a). Pure, no I/O, no dependency. DOMINATE and POST_DOMINATE are never stored (04-schema
// statement_tier.computed_not_stored): a query computes them with `dominatorTrees` from the CFG edges
// it read (the phase-6 analyze rules and MCP tools are its callers). The extractor's CDG builds on
// `immediateDominators`.

/** One tree edge between two node ids: `from` immediately (post-)dominates `to`. */
export interface DominanceEdge {
  readonly from: string;
  readonly to: string;
}

/** One METHOD's stored CFG: its METHOD id, its METHOD_RETURN id, and its CFG edges (any kind). */
export interface MethodFlow {
  readonly method: string;
  readonly methodReturn: string;
  readonly edges: readonly DominanceEdge[];
}

/** One METHOD's DOMINATE and POST_DOMINATE edges, each sorted by `from`, then `to`. */
export interface DominatorTrees {
  readonly dominate: readonly DominanceEdge[];
  readonly postDominate: readonly DominanceEdge[];
}

/**
 * REAL (L3): the immediate dominator of every node, by Cooper, Harvey and Kennedy, "A Simple, Fast
 * Dominance Algorithm" (Software Practice and Experience 4, 2001): number the nodes `root` reaches in
 * postorder of a depth-first search (iterative, never recursive: a METHOD may hold many thousands of
 * nodes), then, in reverse postorder until nothing changes, set each node's dominator to the
 * intersection (walking up by postorder number) of its already-processed predecessors' dominators.
 *
 * `successors[n]` lists node n's successors; a repeated successor and a self-loop are allowed and change
 * nothing. Nodes are `0 .. successors.length - 1`. The answer has one entry per node: `undefined` for
 * `root` and for every node `root` does not reach; otherwise its immediate dominator. A predecessor
 * `root` does not reach is ignored. Post-dominators are the same call on the reversed edges, from the
 * exit.
 */
export function immediateDominators(
  successors: readonly (readonly number[])[],
  root: number,
): (number | undefined)[] {
  const count = successors.length;
  const post: number[] = Array.from({ length: count }, () => 0);
  const order: number[] = [];
  const seen: boolean[] = Array.from({ length: count }, () => false);
  const stack: [number, number][] = [[root, 0]];
  seen[root] = true;
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const next = successors[top[0]]![top[1]];
    if (next !== undefined) {
      top[1] += 1;
      if (!seen[next]) {
        seen[next] = true;
        stack.push([next, 0]);
      }
    } else {
      stack.pop();
      post[top[0]] = order.length;
      order.push(top[0]);
    }
  }
  const preds: number[][] = Array.from({ length: count }, () => []);
  for (const node of order) {
    for (const s of successors[node]!) preds[s]!.push(node);
  }
  const idom: (number | undefined)[] = Array.from({ length: count }, () => undefined);
  idom[root] = root;
  const intersect = (first: number, second: number): number => {
    let a = first;
    let b = second;
    while (a !== b) {
      while (post[a]! < post[b]!) a = idom[a]!;
      while (post[b]! < post[a]!) b = idom[b]!;
    }
    return a;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (let at = order.length - 2; at >= 0; at -= 1) {
      const node = order[at]!;
      let next: number | undefined;
      for (const p of preds[node]!) {
        if (idom[p] !== undefined) next = next === undefined ? p : intersect(p, next);
      }
      if (next !== undefined && next !== idom[node]) {
        idom[node] = next;
        changed = true;
      }
    }
  }
  idom[root] = undefined;
  return idom;
}

/**
 * REAL (L3): DOMINATE and POST_DOMINATE (04-schema statement_tier.computed_not_stored) of one METHOD,
 * from its stored CFG.
 *
 * The nodes are `flow.method`, `flow.methodReturn` and every endpoint of `flow.edges`. Parallel edges
 * (two kinds between one pair) count once; their order does not matter.
 * - `dominate`: `idom(n) -> n` for every node `flow.method` reaches other than itself: exactly one
 *   in-edge each, and none into a node the METHOD does not reach (`immediateDominators` from the METHOD).
 * - `postDominate`: `ipdom(n) -> n` for every node that reaches `flow.methodReturn` other than itself
 *   (`immediateDominators` over the reversed edges from the METHOD_RETURN): none for a node only an
 *   endless loop holds, and none at all when no path reaches the METHOD_RETURN. A node the METHOD does
 *   not reach but that reaches the METHOD_RETURN (code after a return) has one.
 * Each list is sorted by `from`, then `to`, in UTF-16 code-unit order.
 */
export function dominatorTrees(flow: MethodFlow): DominatorTrees {
  const ids: string[] = [];
  const numbers = new Map<string, number>();
  const number = (id: string): number => {
    let n = numbers.get(id);
    if (n === undefined) {
      n = ids.length;
      ids.push(id);
      numbers.set(id, n);
    }
    return n;
  };
  number(flow.method);
  number(flow.methodReturn);
  const pairs = flow.edges.map((edge) => [number(edge.from), number(edge.to)] as const);
  const forward: number[][] = Array.from({ length: ids.length }, () => []);
  const backward: number[][] = Array.from({ length: ids.length }, () => []);
  for (const [from, to] of pairs) {
    forward[from]!.push(to);
    backward[to]!.push(from);
  }
  const tree = (idom: (number | undefined)[]): DominanceEdge[] => {
    const edges: DominanceEdge[] = [];
    idom.forEach((parent, n) => {
      if (parent !== undefined) edges.push({ from: ids[parent]!, to: ids[n]! });
    });
    return edges.toSorted((a, b) =>
      a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0,
    );
  };
  return {
    dominate: tree(immediateDominators(forward, 0)),
    postDominate: tree(immediateDominators(backward, 1)),
  };
}
