// CDG on the finally-expanded CFG, projected onto the stored nodes (CPG layers phase 3, BMO-159; ND-14;
// sprint L3 design note §2). Expected sets are written by hand from each graph (H1-H3 are the sprint's
// hand checks, `.ctl/l3/hand-checks.md`) or by a test-local implementation of the definition itself;
// never from running the code under test.

import { describe, expect, it } from 'vitest';
import { controlDependences } from './cdg';
import type { CfgEdge, ExpandedCfg } from './types';

/**
 * An expanded CFG from `a->b` edges between names. `M` is the METHOD (index 0), `EXIT` its METHOD_RETURN
 * (index 1). `X#k` is a copy of the stored node `X` (a finally body's node, one copy per way in); a name
 * with no `#` is its own only copy. Stored and expanded indices follow first appearance.
 */
function expanded(...list: string[]): { cfg: ExpandedCfg; name: (stored: number) => string } {
  const stored = ['M', 'EXIT'];
  const copies = ['M', 'EXIT'];
  const at = (copy: string): number => {
    const found = copies.indexOf(copy);
    if (found >= 0) return found;
    copies.push(copy);
    const base = copy.split('#')[0] ?? copy;
    if (!stored.includes(base)) stored.push(base);
    return copies.length - 1;
  };
  const edges: CfgEdge[] = list.map((item) => {
    const [from = '', to = ''] = item.split('->');
    return { from: at(from), to: at(to), kind: 'next' };
  });
  const origin = copies.map((copy) => stored.indexOf(copy.split('#')[0] ?? copy));
  return { cfg: { origin, edges }, name: (index) => stored[index] ?? '?' };
}

/** controlDependences' pairs as `from->to` names, in the order it returns them. */
function cdg(...list: string[]): string[] {
  const { cfg, name } = expanded(...list);
  return controlDependences(cfg).map((pair) => `${name(pair.from)}->${name(pair.to)}`);
}

const set = (list: string[]): string[] => list.toSorted();

describe('controlDependences: Ferrante-Ottenstein-Warren where every node has one copy', () => {
  it('a diamond: each arm depends on the branch, the join on nothing', () => {
    expect(set(cdg('M->A', 'A->B', 'A->C', 'B->D', 'C->D', 'D->EXIT'))).toEqual(['A->B', 'A->C']);
  });

  it('a loop whose body always returns to its header: the body and the header itself depend on it', () => {
    expect(set(cdg('M->W', 'W->B', 'B->W', 'W->X', 'X->EXIT'))).toEqual(['W->B', 'W->W']);
  });

  it('H1 if/elif/else chain', () => {
    expect(
      set(
        cdg(
          'M->n',
          'n->IF2',
          'IF2->x3',
          'IF2->IF4',
          'x3->RET',
          'IF4->x5',
          'IF4->x8',
          'x5->h6',
          'h6->RET',
          'x8->RET',
          'RET->EXIT',
        ),
      ),
    ).toEqual(set(['IF2->x3', 'IF2->IF4', 'IF4->x5', 'IF4->h6', 'IF4->x8']));
  });

  it('H2 a loop with break and else: the loop header depends on the if, not on itself', () => {
    expect(
      set(
        cdg(
          'M->FOR',
          'FOR->IF',
          'FOR->done',
          'IF->BREAK',
          'IF->use',
          'BREAK->end',
          'use->FOR',
          'done->end',
          'end->EXIT',
        ),
      ),
    ).toEqual(set(['FOR->IF', 'FOR->done', 'IF->BREAK', 'IF->use', 'IF->FOR']));
  });

  it('a may-raise statement in a try controls the next statement, the handler and what follows only the handler', () => {
    expect(
      set(
        cdg(
          'M->TRY',
          'TRY->s1',
          's1->s2',
          's1->CATCH',
          's2->s3',
          's2->CATCH',
          's3->EXIT',
          'CATCH->h',
          'h->EXIT',
        ),
      ),
    ).toEqual(set(['s1->s2', 's1->CATCH', 's1->h', 's2->s3', 's2->CATCH', 's2->h']));
  });

  it('two edges between one pair (next and exception) are one successor: no branch, no dependence', () => {
    const { cfg } = expanded('M->s', 's->t', 't->EXIT');
    const doubled: ExpandedCfg = {
      origin: cfg.origin,
      edges: [...cfg.edges, { from: 2, to: 3, kind: 'exception' }],
    };
    expect(controlDependences(doubled)).toEqual([]);
  });

  it('returns one pair per (from, to), sorted by from then to (stored indices)', () => {
    const { cfg } = expanded(
      'M->A',
      'A->B',
      'A->C',
      'B->D',
      'C->D',
      'D->E',
      'D->F',
      'E->EXIT',
      'F->EXIT',
    );
    expect(controlDependences(cfg)).toEqual([
      { from: 2, to: 3 },
      { from: 2, to: 4 },
      { from: 5, to: 6 },
      { from: 5, to: 7 },
    ]);
  });
});

describe('controlDependences: a finally copied per way in, projected by the copy-set rule', () => {
  it('H3 try/except/finally: the finally and its body depend on nothing; nothing depends on log()', () => {
    // F#e, F#r, F#n: the FINALLY entered by exception, return and normal; L#k its log(path) in each.
    expect(
      set(
        cdg(
          'M->TRY',
          'TRY->a2',
          'a2->IF3',
          'a2->CATCH6',
          'IF3->RET4',
          'IF3->a5',
          'IF3->CATCH6',
          'RET4->F#r',
          'a5->F#n',
          'a5->CATCH6',
          'CATCH6->a7',
          'CATCH6->F#e',
          'a7->F#n',
          'F#e->L#e',
          'F#r->L#r',
          'F#n->L#n',
          'L#e->EXIT',
          'L#r->EXIT',
          'L#n->RET10',
          'RET10->EXIT',
        ),
      ),
    ).toEqual(
      set([
        'a2->IF3',
        'a2->CATCH6',
        'IF3->RET4',
        'IF3->a5',
        'IF3->CATCH6',
        'a5->RET10',
        'a5->CATCH6',
        'CATCH6->a7',
        'CATCH6->RET10',
      ]),
    );
  });

  it('a return that may raise reaches two copies of the finally: they run either way, so it controls neither', () => {
    // A per-copy projection would say RET controls F and L (each copy post-dominates only its own way).
    expect(
      cdg('M->RET', 'RET->F#r', 'RET->F#e', 'F#r->L#r', 'F#e->L#e', 'L#r->EXIT', 'L#e->EXIT'),
    ).toEqual([]);
  });

  it('a branch whose taken arm always reaches some copy of the finally controls the finally', () => {
    // if c:                       C
    //     try:                    T
    //         if d: return        D, R
    //     finally: log()          F#n, F#r and L#n, L#r
    //     more()                  X (normal way only)
    // end()                       E (c false)
    // A per-copy projection misses C -> F and C -> L: neither copy alone post-dominates T.
    expect(
      set(
        cdg(
          'M->C',
          'C->T',
          'C->E',
          'T->D',
          'D->R',
          'D->F#n',
          'R->F#r',
          'F#n->L#n',
          'F#r->L#r',
          'L#n->X',
          'L#r->EXIT',
          'X->EXIT',
          'E->EXIT',
        ),
      ),
    ).toEqual(set(['C->T', 'C->D', 'C->F', 'C->L', 'C->E', 'D->R', 'D->X']));
  });

  it('a branch inside a copied finally body: its copies give one pair; a node after the try depends on the way in', () => {
    // S may raise; the finally body is `if c: y()`, copied for the normal way (#n) and the exception way (#e).
    expect(
      set(
        cdg(
          'M->S',
          'S->F#n',
          'S->F#e',
          'F#n->I#n',
          'F#e->I#e',
          'I#n->Y#n',
          'I#n->X',
          'Y#n->X',
          'I#e->Y#e',
          'I#e->EXIT',
          'Y#e->EXIT',
          'X->EXIT',
        ),
      ),
    ).toEqual(set(['I->Y', 'S->X']));
  });
});

describe('controlDependences: a node that cannot reach METHOD_RETURN takes no part (Joern-equivalent)', () => {
  it('a METHOD whose exit no path reaches (queue `_loop` shape): no dependence, though its if branches', () => {
    expect(
      cdg(
        'M->W',
        'W->a',
        'a->IF',
        'IF->e4',
        'IF->e8',
        'e4->WITH',
        'WITH->e6',
        'e6->CONT',
        'CONT->W',
        'e8->W',
      ),
    ).toEqual([]);
  });

  it('a generator that yields forever (`_maxlengths` shape): no dependence', () => {
    expect(cdg('M->e1', 'e1->W', 'W->e3', 'e3->W')).toEqual([]);
  });

  it('a branch into an endless loop makes no dependence; the loop nodes have none', () => {
    expect(cdg('M->IF', 'IF->W', 'IF->done', 'W->spin', 'spin->W', 'done->EXIT')).toEqual([]);
  });

  it('dead code that reaches the exit keeps its dependences (unreachable from the METHOD is no exemption)', () => {
    expect(set(cdg('M->RET', 'RET->EXIT', 'IF->A', 'IF->B', 'A->EXIT', 'B->EXIT'))).toEqual([
      'IF->A',
      'IF->B',
    ]);
  });
});

/** The copy-set rule from its definition: one reverse search per stored node, no tree. */
function naive(cfg: ExpandedCfg): string[] {
  const count = cfg.origin.length;
  const succ = Array.from({ length: count }, (): number[] => []);
  const pred = Array.from({ length: count }, (): number[] => []);
  for (const edge of cfg.edges) {
    succ[edge.from]?.push(edge.to);
    pred[edge.to]?.push(edge.from);
  }
  const avoiding = (blocked: ReadonlySet<number>): Set<number> => {
    const seen = new Set([1]);
    const stack = [1];
    while (stack.length > 0) {
      const node = stack.pop() ?? 1;
      for (const p of pred[node] ?? []) {
        if (seen.has(p) || blocked.has(p)) continue;
        seen.add(p);
        stack.push(p);
      }
    }
    return seen;
  };
  const reaching = avoiding(new Set());
  const found = new Set<string>();
  for (const y of new Set(cfg.origin)) {
    if (y === 0 || y === 1) continue;
    const mine = new Set(cfg.origin.flatMap((at, node) => (at === y ? [node] : [])));
    const free = avoiding(mine);
    for (let x = 0; x < count; x += 1) {
      if (!reaching.has(x)) continue;
      const next = [...new Set(succ[x] ?? [])].filter((s) => reaching.has(s));
      if (next.length < 2) continue;
      if (next.some((s) => !free.has(s)) && next.some((s) => free.has(s))) {
        found.add(`${String(cfg.origin[x])}->${String(y)}`);
      }
    }
  }
  return [...found].toSorted();
}

function lcg(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % bound;
  };
}

describe('controlDependences against the definition (fixed seeds)', () => {
  // Expanded CFGs of 3-24 nodes: node 0 the METHOD (no in-edge, one or two successors), node 1 the exit
  // (no out-edge), every other node a copy of one of the stored nodes 2..k.
  const graphs = Array.from({ length: 500 }, (_, seed) => {
    const draw = lcg(seed + 7);
    const count = 3 + draw(22);
    const kinds = 2 + draw(Math.max(1, count - 2));
    const origin = Array.from({ length: count }, (_slot, node) =>
      node < 2 ? node : 2 + draw(kinds - 1),
    );
    const edges: CfgEdge[] = [];
    for (let from = 0; from < count; from += 1) {
      if (from === 1) continue;
      const out = from === 0 ? 1 : draw(4);
      for (let i = 0; i < out; i += 1) {
        const to = 1 + draw(count - 1);
        edges.push({ from, to, kind: 'next' });
      }
    }
    return { origin, edges };
  });

  it('agrees with the definition on 500 random expanded CFGs', () => {
    for (const cfg of graphs) {
      const got = controlDependences(cfg).map((p) => `${String(p.from)}->${String(p.to)}`);
      expect(got.toSorted()).toEqual(naive(cfg));
    }
  });

  it('the graphs hold the shapes that matter: copies, self-dependences, nodes that never reach the exit, dependences', () => {
    let copied = 0;
    let endless = 0;
    let selfDependent = 0;
    let dependences = 0;
    for (const cfg of graphs) {
      if (new Set(cfg.origin).size < cfg.origin.length) copied += 1;
      const pairs = naive(cfg);
      dependences += pairs.length;
      if (pairs.some((pair) => pair.split('->')[0] === pair.split('->')[1])) selfDependent += 1;
      const reachesExit = new Set([1]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const edge of cfg.edges) {
          if (reachesExit.has(edge.to) && !reachesExit.has(edge.from)) {
            reachesExit.add(edge.from);
            grew = true;
          }
        }
      }
      if (cfg.edges.some((edge) => !reachesExit.has(edge.from))) endless += 1;
    }
    expect(copied).toBeGreaterThan(300);
    expect(endless).toBeGreaterThan(50);
    expect(selfDependent).toBeGreaterThan(50);
    expect(dependences).toBeGreaterThan(1000);
  });
});
