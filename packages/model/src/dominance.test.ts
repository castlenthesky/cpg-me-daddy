// Dominance over one METHOD's CFG (CPG layers phase 3, BMO-159; owner decision 229a: DOMINATE and
// POST_DOMINATE are computed, never stored). Expected trees are written by hand from the CFGs (sprint L3
// hand checks H1-H3, `.ctl/l3/hand-checks.md`) or by a test-local naive dominator-set computation; never
// from running the code under test.

import { describe, expect, it } from 'vitest';
import { dominatorTrees, immediateDominators, type DominanceEdge } from './index';

const M = 'M';
const EXIT = 'EXIT';
/** Edges from `a->b` strings. */
const edges = (...list: string[]): DominanceEdge[] =>
  list.map((item) => {
    const [from = '', to = ''] = item.split('->');
    return { from, to };
  });
/** The order dominatorTrees promises: by `from`, then `to`, in code-unit order. */
const sorted = (list: DominanceEdge[]): DominanceEdge[] =>
  list.toSorted((a, b) =>
    a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0,
  );

describe('immediateDominators (Cooper, Harvey and Kennedy 2001)', () => {
  it.each([
    ['a diamond', [[1, 2], [3], [3], []], 0, [undefined, 0, 0, 0]],
    ['a loop with one exit', [[1], [2, 3], [1], []], 0, [undefined, 0, 1, 1]],
    [
      'an irreducible cycle: two ways into it',
      [[1, 2], [2, 3], [1, 3], []],
      0,
      [undefined, 0, 0, 0],
    ],
    ['a self-loop and a repeated successor', [[1], [1, 2, 2], []], 0, [undefined, 0, 1]],
    ['an edge back into the root', [[1], [0, 2], []], 0, [undefined, 0, 1]],
    [
      'a node the root never reaches, with an edge into the reached part',
      [[1], [2], [], [1]],
      0,
      [undefined, 0, 1, undefined],
    ],
    ['an isolated node', [[1], [], []], 0, [undefined, 0, undefined]],
    ['a root that is not node 0', [[], [0], [1, 0]], 2, [2, 2, undefined]],
    [
      'a join below a nested branch',
      [[1, 4], [2, 3], [5], [5], [5], []],
      0,
      [undefined, 0, 1, 1, 0, 0],
    ],
  ] as const)('%s', (_name, successors, root, expected) => {
    expect(immediateDominators(successors, root)).toEqual(expected);
  });

  it('a chain of 100,000 nodes: no recursion limit, each node dominated by the one before', () => {
    const count = 100_000;
    const successors = Array.from({ length: count }, (_, i) => (i + 1 < count ? [i + 1] : []));
    const idom = immediateDominators(successors, 0);
    expect(idom[0]).toBeUndefined();
    expect(idom[count - 1]).toBe(count - 2);
    expect(idom.every((d, i) => (i === 0 ? d === undefined : d === i - 1))).toBe(true);
  });
});

/** Dominator SETS by iteration to a fixpoint, then idom = the strict dominator with the most dominators. */
function naiveIdom(
  successors: readonly (readonly number[])[],
  root: number,
): (number | undefined)[] {
  const count = successors.length;
  const reached = new Set([root]);
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop() ?? root;
    for (const next of successors[node] ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        stack.push(next);
      }
    }
  }
  const preds = Array.from({ length: count }, (): number[] => []);
  for (const [from, list] of successors.entries()) for (const to of list) preds[to]?.push(from);
  const dom = new Map<number, Set<number>>();
  for (const node of reached) dom.set(node, node === root ? new Set([root]) : new Set(reached));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of reached) {
      if (node === root) continue;
      const sets = (preds[node] ?? [])
        .filter((p) => reached.has(p))
        .map((p) => dom.get(p) ?? new Set<number>());
      const next = new Set([...(sets[0] ?? [])].filter((d) => sets.every((s) => s.has(d))));
      next.add(node);
      if (next.size !== dom.get(node)?.size) {
        dom.set(node, next);
        changed = true;
      }
    }
  }
  return Array.from({ length: count }, (_, node) => {
    if (node === root || !reached.has(node)) return undefined;
    const strict = [...(dom.get(node) ?? [])].filter((d) => d !== node);
    return strict.reduce((best, d) =>
      (dom.get(d)?.size ?? 0) > (dom.get(best)?.size ?? 0) ? d : best,
    );
  });
}

/** An LCG drawing from its high bits (its low bits alternate). */
function lcg(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % bound;
  };
}

describe('immediateDominators against the naive O(n^2) computation (fixed seeds)', () => {
  const graphs = Array.from({ length: 400 }, (_, seed) => {
    const draw = lcg(seed + 1);
    const count = 1 + draw(30);
    const successors = Array.from({ length: count }, () =>
      Array.from({ length: draw(4) }, () => draw(count)),
    );
    return { successors, root: draw(count) };
  });

  it('agrees on every node of 400 random graphs, from forward and reversed edges', () => {
    for (const { successors, root } of graphs) {
      expect(immediateDominators(successors, root)).toEqual(naiveIdom(successors, root));
      const reversed = successors.map((): number[] => []);
      for (const [from, list] of successors.entries())
        for (const to of list) reversed[to]?.push(from);
      expect(immediateDominators(reversed, root)).toEqual(naiveIdom(reversed, root));
    }
  });

  it('the graphs hold the shapes that matter: cycles through other nodes, self-loops, unreached nodes, idoms that are no predecessor', () => {
    let selfLoops = 0;
    let unreached = 0;
    let farIdoms = 0;
    let cycles = 0;
    for (const { successors, root } of graphs) {
      if (successors.some((list, node) => list.includes(node))) selfLoops += 1;
      const idom = naiveIdom(successors, root);
      if (idom.some((d, node) => d === undefined && node !== root)) unreached += 1;
      if (idom.some((d, node) => d !== undefined && !(successors[d] ?? []).includes(node)))
        farIdoms += 1;
      const onCycle = (start: number): boolean => {
        const seen = new Set<number>();
        const stack = (successors[start] ?? []).filter((to) => to !== start);
        while (stack.length > 0) {
          const node = stack.pop() ?? start;
          if (node === start) return true;
          if (seen.has(node)) continue;
          seen.add(node);
          stack.push(...(successors[node] ?? []));
        }
        return false;
      };
      if (successors.some((_, node) => onCycle(node))) cycles += 1;
    }
    expect(selfLoops).toBeGreaterThan(50);
    expect(unreached).toBeGreaterThan(50);
    expect(farIdoms).toBeGreaterThan(50);
    expect(cycles).toBeGreaterThan(50);
  });
});

describe('dominatorTrees over a METHOD stored CFG (owner decision 229a; sprint L3 hand checks)', () => {
  it('H1 if/elif/else chain', () => {
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->assignment@1:4',
        'assignment@1:4->IF@2:4',
        'IF@2:4->assignment@3:8',
        'IF@2:4->IF@4:4',
        'assignment@3:8->RETURN@9:4',
        'IF@4:4->assignment@5:8',
        'IF@4:4->assignment@8:8',
        'assignment@5:8->expression@6:8',
        'expression@6:8->RETURN@9:4',
        'assignment@8:8->RETURN@9:4',
        'RETURN@9:4->EXIT',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(
        edges(
          'M->assignment@1:4',
          'assignment@1:4->IF@2:4',
          'IF@2:4->assignment@3:8',
          'IF@2:4->IF@4:4',
          'IF@4:4->assignment@5:8',
          'assignment@5:8->expression@6:8',
          'IF@4:4->assignment@8:8',
          'IF@2:4->RETURN@9:4',
          'RETURN@9:4->EXIT',
        ),
      ),
    );
    expect(trees.postDominate).toEqual(
      sorted(
        edges(
          'EXIT->RETURN@9:4',
          'RETURN@9:4->assignment@3:8',
          'RETURN@9:4->expression@6:8',
          'expression@6:8->assignment@5:8',
          'RETURN@9:4->assignment@8:8',
          'RETURN@9:4->IF@4:4',
          'RETURN@9:4->IF@2:4',
          'IF@2:4->assignment@1:4',
          'assignment@1:4->M',
        ),
      ),
    );
  });

  it('H2 a loop with break and else', () => {
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->FOR@1:4',
        'FOR@1:4->IF@2:8',
        'FOR@1:4->expression@6:8',
        'IF@2:8->BREAK@3:12',
        'IF@2:8->expression@4:8',
        'BREAK@3:12->expression@7:4',
        'expression@4:8->FOR@1:4',
        'expression@6:8->expression@7:4',
        'expression@7:4->EXIT',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(
        edges(
          'M->FOR@1:4',
          'FOR@1:4->IF@2:8',
          'IF@2:8->BREAK@3:12',
          'IF@2:8->expression@4:8',
          'FOR@1:4->expression@6:8',
          'FOR@1:4->expression@7:4',
          'expression@7:4->EXIT',
        ),
      ),
    );
    expect(trees.postDominate).toEqual(
      sorted(
        edges(
          'EXIT->expression@7:4',
          'expression@7:4->expression@6:8',
          'expression@7:4->BREAK@3:12',
          'FOR@1:4->expression@4:8',
          'expression@7:4->IF@2:8',
          'expression@7:4->FOR@1:4',
          'FOR@1:4->M',
        ),
      ),
    );
  });

  it('H3 try/except/finally: parallel kinds between one pair are one tree edge', () => {
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->TRY@1:4',
        'TRY@1:4->assignment@2:8',
        'assignment@2:8->IF@3:8',
        'assignment@2:8->CATCH@6:4',
        'IF@3:8->RETURN@4:12',
        'IF@3:8->assignment@5:8',
        'IF@3:8->CATCH@6:4',
        'RETURN@4:12->FINALLY@8:4',
        'assignment@5:8->FINALLY@8:4',
        'assignment@5:8->CATCH@6:4',
        'CATCH@6:4->assignment@7:8',
        'CATCH@6:4->FINALLY@8:4',
        'CATCH@6:4->FINALLY@8:4',
        'assignment@7:8->FINALLY@8:4',
        'FINALLY@8:4->expression@9:8',
        'expression@9:8->RETURN@10:4',
        'expression@9:8->EXIT',
        'RETURN@10:4->EXIT',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(
        edges(
          'M->TRY@1:4',
          'TRY@1:4->assignment@2:8',
          'assignment@2:8->IF@3:8',
          'assignment@2:8->CATCH@6:4',
          'IF@3:8->RETURN@4:12',
          'IF@3:8->assignment@5:8',
          'CATCH@6:4->assignment@7:8',
          'assignment@2:8->FINALLY@8:4',
          'FINALLY@8:4->expression@9:8',
          'expression@9:8->RETURN@10:4',
          'expression@9:8->EXIT',
        ),
      ),
    );
    expect(trees.postDominate).toEqual(
      sorted(
        edges(
          'EXIT->expression@9:8',
          'EXIT->RETURN@10:4',
          'expression@9:8->FINALLY@8:4',
          'FINALLY@8:4->RETURN@4:12',
          'FINALLY@8:4->assignment@7:8',
          'FINALLY@8:4->CATCH@6:4',
          'FINALLY@8:4->assignment@5:8',
          'FINALLY@8:4->IF@3:8',
          'FINALLY@8:4->assignment@2:8',
          'assignment@2:8->TRY@1:4',
          'TRY@1:4->M',
        ),
      ),
    );
  });

  // The two corpus METHODs whose METHOD_RETURN no path reaches (sprint L2b): yggdrasil meeting_service
  // queue.py `_loop` and the stdlib's email.header `_maxlengths`, as same-shape fixtures.
  it('a `while True` worker loop (queue `_loop` shape): no DOMINATE into the exit, no POST_DOMINATE at all', () => {
    // def loop(self):
    //     while True:                 WHILE@1:4
    //         item = self.q.get()     assignment@2:8
    //         if item is None:        IF@3:8
    //             self.idle()         expression@4:12
    //             with self.lock:     WITH@5:12
    //                 self.flush()    expression@6:16 (next and exception to the CONTINUE)
    //             continue            CONTINUE@7:12
    //         self.handle(item)       expression@8:8
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->WHILE@1:4',
        'WHILE@1:4->assignment@2:8',
        'assignment@2:8->IF@3:8',
        'IF@3:8->expression@4:12',
        'IF@3:8->expression@8:8',
        'expression@4:12->WITH@5:12',
        'WITH@5:12->expression@6:16',
        'expression@6:16->CONTINUE@7:12',
        'expression@6:16->CONTINUE@7:12',
        'CONTINUE@7:12->WHILE@1:4',
        'expression@8:8->WHILE@1:4',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(
        edges(
          'M->WHILE@1:4',
          'WHILE@1:4->assignment@2:8',
          'assignment@2:8->IF@3:8',
          'IF@3:8->expression@4:12',
          'IF@3:8->expression@8:8',
          'expression@4:12->WITH@5:12',
          'WITH@5:12->expression@6:16',
          'expression@6:16->CONTINUE@7:12',
        ),
      ),
    );
    expect(trees.postDominate).toEqual([]);
  });

  it('a generator that yields forever (email.header `_maxlengths` shape): the same', () => {
    // def lengths():
    //     yield first()          expression@1:4
    //     while True:            WHILE@2:4
    //         yield more()       expression@3:8
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->expression@1:4',
        'expression@1:4->WHILE@2:4',
        'WHILE@2:4->expression@3:8',
        'expression@3:8->WHILE@2:4',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(edges('M->expression@1:4', 'expression@1:4->WHILE@2:4', 'WHILE@2:4->expression@3:8')),
    );
    expect(trees.postDominate).toEqual([]);
  });

  it('an endless loop beside a way out: only the loop nodes lack POST_DOMINATE; dead code that reaches the exit keeps it', () => {
    // def f(a):
    //     if a:               IF@1:4
    //         while True:     WHILE@2:8
    //             spin()      expression@3:12
    //     done()              expression@4:4
    //     return              RETURN@5:4
    //     after()             expression@6:4 (unreachable: after a return)
    const trees = dominatorTrees({
      method: M,
      methodReturn: EXIT,
      edges: edges(
        'M->IF@1:4',
        'IF@1:4->WHILE@2:8',
        'IF@1:4->expression@4:4',
        'WHILE@2:8->expression@3:12',
        'expression@3:12->WHILE@2:8',
        'expression@4:4->RETURN@5:4',
        'RETURN@5:4->EXIT',
        'expression@6:4->EXIT',
      ),
    });
    expect(trees.dominate).toEqual(
      sorted(
        edges(
          'M->IF@1:4',
          'IF@1:4->WHILE@2:8',
          'WHILE@2:8->expression@3:12',
          'IF@1:4->expression@4:4',
          'expression@4:4->RETURN@5:4',
          'RETURN@5:4->EXIT',
        ),
      ),
    );
    expect(trees.postDominate).toEqual(
      sorted(
        edges(
          'EXIT->RETURN@5:4',
          'EXIT->expression@6:4',
          'RETURN@5:4->expression@4:4',
          'expression@4:4->IF@1:4',
          'IF@1:4->M',
        ),
      ),
    );
  });

  it('a METHOD with no CFG edges: no tree edge', () => {
    expect(dominatorTrees({ method: M, methodReturn: EXIT, edges: [] })).toEqual({
      dominate: [],
      postDominate: [],
    });
  });

  it('every node the METHOD reaches but the METHOD has exactly one DOMINATE in-edge, whatever the edge order', () => {
    const list = edges('M->b', 'b->c', 'b->d', 'c->e', 'd->e', 'e->b', 'e->EXIT', 'z->c');
    const forward = dominatorTrees({ method: M, methodReturn: EXIT, edges: list });
    const backward = dominatorTrees({ method: M, methodReturn: EXIT, edges: list.toReversed() });
    expect(backward).toEqual(forward);
    expect(forward.dominate.map((edge) => edge.to).toSorted()).toEqual([
      'EXIT',
      'b',
      'c',
      'd',
      'e',
    ]);
    expect(forward.dominate).toContainEqual({ from: 'b', to: 'e' });
    expect(forward.postDominate.map((edge) => edge.to).toSorted()).toEqual([
      'M',
      'b',
      'c',
      'd',
      'e',
      'z',
    ]);
  });
});
