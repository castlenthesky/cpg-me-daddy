// The search behind path_between and `cpg impact`: endpoints, node views, the step table, the frontier
// and the impact rows. Expected values are read off the hand-built graphs below by the rules in the
// modules' doc comments; the MCP's path tests drive the same code through path_between.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { callIndexOf } from './calls';
import { indexOf } from './graph-index';
import { groupImpact, impactRowsOf, moduleDeclarations, reachOf, sampleText } from './impact';
import type { ImpactRow } from './impact';
import {
  endpointOf,
  isStale,
  nodeView,
  parseRange,
  pathIndexOf,
  qualifiedName,
} from './path-index';
import { admittedRows, search } from './steps';
import type { PathLayer, Step } from './steps';

type Node = GraphPayload['nodes'][number];

/** A node of `file`, `a.py` unless named. */
const node = (id: string, type: string, data: Record<string, unknown> = {}): Node => ({
  id,
  type,
  data: { file: 'a.py', revision_id: 'R', status: 'ready', ...data },
});
const file = (path: string, data: Record<string, unknown> = {}): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, revision_id: 'R', status: 'ready', language: 'python', ...data },
});
const symbol = (id: string, fqn = id): Node => ({ id, type: 'SYMBOL', data: { fqn } });

/** Edges written `TYPE source target`, or with data. */
type EdgeSpec = string | readonly [string, Record<string, unknown>];
function graph(nodes: readonly Node[], edges: readonly EdgeSpec[]): GraphPayload {
  return {
    seq: -1,
    nodes: [...nodes],
    edges: edges.map((spec, i) => {
      const [text, data] = typeof spec === 'string' ? [spec, undefined] : spec;
      const [type = '', source = '', target = ''] = text.split(' ');
      return { id: `e${i}`, type, source, target, ...(data === undefined ? {} : { data }) };
    }),
  };
}

const CLASS = graph(
  [
    file('a.py'),
    node('m', 'MODULE', { name: 'a' }),
    node('C', 'TYPE_DECL', { name: 'C', range: '1:0-9:0' }),
    node('C.run', 'METHOD', { name: 'run', range: '2:2-5:0' }),
    node('C.x', 'MEMBER', { name: 'x', range: '6:2-6:7' }),
    node('other', 'METHOD', { name: 'other', file: 'b.py' }),
    node('p', 'PARAM', { name: 'arg' }),
    node('s', 'STATEMENT'),
    node('loose', 'STATEMENT'),
    node('inFn', 'IMPORT'),
    node('contained', 'IMPORT'),
    node('atTop', 'IMPORT'),
    node('callIn', 'CALL', { callee_name: 'self.go', range: '3:4-3:9' }),
    node('callTop', 'CALL'),
    symbol('S:run', 'a/C#run().'),
    symbol('S:again', 'b/run.'),
    symbol('S:free', 'ext/free.'),
  ],
  [
    'DECLARES m C',
    'DECLARES C C.run',
    'DECLARES C C.x',
    'DECLARES m other',
    'DECLARES m atTop',
    'DECLARES C.run inFn',
    'CONTAINS C.run s',
    'CONTAINS C.run contained',
    'HAS_PARAM C.run p',
    'IN_SCOPE callIn C.run',
    'IN_SCOPE callTop m',
    'DEFINES C.run S:run',
    'ALIAS_OF S:again S:run',
  ],
);

const nameOf = (id: string) => {
  const found = pathIndexOf(CLASS).nodes.get(id);
  return found && qualifiedName(pathIndexOf(CLASS), found);
};

describe('path-index', () => {
  const index = pathIndexOf(CLASS);
  const end = (name: string, path: string | null = null) =>
    endpointOf(index, callIndexOf(CLASS), indexOf(CLASS).files, name, path);

  it.each([
    ['a node id is itself', 'C.run', null, 'C.run'],
    ['a FILE is its MODULE', 'file:a.py', null, 'm'],
    ['a SYMBOL is what declares it', 'S:run', null, 'C.run'],
    ['an fqn is what declares it, through a re-export', 'b/run.', null, 'C.run'],
    ['a SYMBOL nothing declares is itself', 'ext/free.', null, 'S:free'],
    ['the path of a file the graph holds is its MODULE', './a.py', 'a.py', 'm'],
    ['a path the graph does not hold is nothing', 'z.py', 'z.py', null],
    ['any other name is nothing', 'nope', null, null],
  ])('%s', (_, name, path, expected) => {
    expect(end(name, path)).toBe(expected);
  });

  it.each([
    ['C.run', 'C.run'],
    ['s', 'C.run'],
    ['loose', null],
    ['p', 'C.run'],
    ['inFn', 'C.run'],
    ['contained', 'C.run'],
    ['atTop', null],
    ['callIn', 'C.run'],
    ['callTop', null],
    ['C', null],
  ])('%s sits in the method %s', (id, method) => {
    const found = index.nodes.get(id);
    expect(found && nodeView(index, found).method).toBe(method);
  });

  it('a view gives only strings, null for what the node lacks', () => {
    const found = index.nodes.get('p');
    expect(found && nodeView(index, found)).toEqual({
      id: 'p',
      label: 'PARAM',
      name: 'arg',
      file: 'a.py',
      range: null,
      method: 'C.run',
    });
  });

  it('a qualified name stops below the module, and a module has none', () => {
    expect([nameOf('C.run'), nameOf('C'), nameOf('m')]).toEqual(['C.run', 'C', null]);
  });

  it('a declaration cycle ends', () => {
    const g = graph(
      [node('a', 'TYPE_DECL', { name: 'a' }), node('b', 'TYPE_DECL', { name: 'b' })],
      ['DECLARES a b', 'DECLARES b a'],
    );
    const found = pathIndexOf(g).nodes.get('a');
    expect(found && qualifiedName(pathIndexOf(g), found)).toBe('b.a');
  });

  it('a range that is not one is null', () => {
    expect(parseRange('3:4-5:6')).toEqual({ sr: 3, sc: 4, er: 5, ec: 6 });
    expect([parseRange('3:4'), parseRange(3)]).toEqual([null, null]);
  });

  it('repeated edges count once, and keep every variable', () => {
    const g = graph(
      [node('s', 'STATEMENT'), node('t', 'STATEMENT')],
      [
        ['REACHING_DEF s t', { variable: 'x' }],
        ['REACHING_DEF s t', { variable: 'y' }],
        ['REACHING_DEF s t', { variable: 'x' }],
      ],
    );
    expect(pathIndexOf(g).out.get('s')).toHaveLength(1);
    expect(pathIndexOf(g).variables.get('s\u0000t')).toEqual(['x', 'y']);
  });

  it.each([
    ['ready at its file’s revision', {}, false],
    ['at another revision', { revision_id: 'OLD' }, true],
    ['with no revision', { revision_id: null }, true],
    ['not ready', { status: 'indexing' }, true],
    ['of a file the graph does not hold', { file: 'z.py' }, true],
    ['of a file with no revision', { file: 'n.py' }, true],
    ['of no file', { file: null, revision_id: null }, false],
  ])('a node %s: stale is %s', (_, data, stale) => {
    const g = graph([file('a.py'), file('n.py', { revision_id: null })], []);
    expect(isStale(node('x', 'METHOD', data), indexOf(g).files)).toBe(stale);
  });
});

const row = (id: string, path: string, hops: number, line: number, name: string | null) =>
  ({ id, file: path, tuple: [hops, 'METHOD', name, line, 'call', true] }) satisfies ImpactRow;

describe('impact rows', () => {
  it('a module’s declarations are those of its own file, at any depth, by id', () => {
    expect(moduleDeclarations(pathIndexOf(CLASS), 'm')).toEqual(['C', 'C.run', 'C.x']);
  });

  it('a sample is a place and a name, or the id of what has no file', () => {
    const index = pathIndexOf(CLASS);
    expect(['callIn', 'C.run', 's', 'S:run', 'gone'].map((id) => sampleText(index, id))).toEqual([
      'a.py:3 self.go',
      'a.py:2 run',
      'a.py:0 STATEMENT',
      'S:run',
      'gone',
    ]);
  });

  it('groups by nearest, then most rows, then file; rows by hops, line, no name first, name, id', () => {
    const groups = groupImpact([
      row('1', 'far.py', 2, 1, 'x'),
      row('2', 'b.py', 1, 1, 'x'),
      row('3', 'a.py', 1, 1, 'x'),
      row('9', 'many.py', 1, 5, 'b'),
      row('8', 'many.py', 1, 5, 'b'),
      row('7', 'many.py', 1, 5, 'a'),
      row('6', 'many.py', 1, 5, null),
      row('5', 'many.py', 1, 4, 'z'),
      row('4', 'many.py', 2, 1, 'z'),
    ]);
    expect(groups.map((g) => [g.file, g.nearest, g.declarations])).toEqual([
      ['many.py', 1, 6],
      ['a.py', 1, 1],
      ['b.py', 1, 1],
      ['far.py', 2, 1],
    ]);
    expect(groups[0]?.rows.map((r) => r.id)).toEqual(['5', '6', '7', '8', '9', '4']);
  });
});

/** f is called by g, g by h, and h calls g through an ambiguous edge; the last call has no edge. */
const CALLS = graph(
  [
    file('a.py'),
    file('bad.py', { status: 'error' }),
    file('bad.ts', { status: 'error', language: 'typescript' }),
    node('m', 'MODULE', { name: 'a' }),
    ...['f', 'g', 'h'].map((name, i) =>
      node(name, 'METHOD', { name, range: `${i + 1}:0-${i + 1}:9` }),
    ),
    symbol('S:f'),
    symbol('S:g'),
    node('g>f', 'CALL', { callee_name: 'f' }),
    node('h>g', 'CALL', { callee_name: 'g' }),
    node('lost', 'CALL', { callee_name: 'x.f' }),
    node('linkedElsewhere', 'CALL', { callee_name: 'f' }),
    symbol('S:else'),
  ],
  [
    'DEFINES f S:f',
    'DEFINES g S:g',
    'IN_SCOPE g>f g',
    'IN_SCOPE h>g h',
    'IN_SCOPE lost m',
    'CALLS g>f S:f',
    ['CALLS h>g S:g', { status: 'ambiguous' }],
    'CALLS linkedElsewhere S:else',
  ],
);
const layers = (...names: PathLayer[]): ReadonlySet<PathLayer> => new Set(names);

describe('reachOf', () => {
  const reach = reachOf(CALLS, ['f'], {
    layers: layers('calls'),
    direction: 'backward',
    maxDepth: 20,
  });

  it('finds callers of callers; a walk with an ambiguous step is not certain', () => {
    expect(impactRowsOf(reach, ['f']).map((r) => r.tuple)).toEqual([
      [1, 'METHOD', 'g', 2, 'call', true],
      [2, 'METHOD', 'h', 3, 'call', false],
    ]);
    expect(reach.searched.cut).toBe('none');
    expect(reach.staleOnWay).toBe(false);
  });

  it('a declaration that is passed through has no row and costs no hop', () => {
    expect(impactRowsOf(reach, ['f'], (id) => id === 'g').map((r) => r.tuple)).toEqual([
      [1, 'METHOD', 'h', 3, 'call', false],
    ]);
  });

  it('counts the calls that name a visited declaration and have no edge, and the unreadable files', () => {
    expect(reach.frontier).toEqual({
      total: 1,
      kinds: [{ kind: 'unattributed-call', count: 1, sample: ['lost'] }],
    });
    // bad.py is the answer's language; bad.ts is not.
    expect(reach.unreadable).toBe(1);
  });

  it('a search cut by depth says where', () => {
    const cut = reachOf(CALLS, ['f'], {
      layers: layers('calls'),
      direction: 'backward',
      maxDepth: 3,
    });
    expect(cut.searched).toEqual({ visited: 4, depth: 3, cut: 'depth' });
    expect(cut.frontier.kinds).toContainEqual({ kind: 'depth-limit', count: 1, sample: ['g'] });
  });

  it('steps the caller refuses are not taken', () => {
    const none = reachOf(CALLS, ['f'], {
      layers: layers('calls'),
      direction: 'backward',
      maxDepth: 20,
      follows: (_, id) => id !== 'S:f',
    });
    expect(none.found.order).toEqual(['f', 'S:f']);
  });

  it('forward from a caller, a call with no edge and an outside symbol are on the frontier', () => {
    const forward = reachOf(
      graph(
        [
          file('a.py'),
          node('f', 'METHOD', { name: 'f' }),
          node('c1', 'CALL', { callee_name: 'x' }),
          node('c2', 'CALL', { callee_name: 'C' }),
          node('c3', 'CALL', { callee_name: 'o' }),
          node('c4', 'CALL', { callee_name: 'two' }),
          node('C', 'TYPE_DECL', { name: 'C', base_target_symbol: ['', 'S:o'] }),
          symbol('S:C'),
          symbol('S:o'),
          symbol('S:two'),
          symbol('S:x'),
        ],
        [
          'IN_SCOPE c1 f',
          'IN_SCOPE c2 f',
          'IN_SCOPE c3 f',
          'IN_SCOPE c4 f',
          'CALLS c2 S:C',
          'CALLS c3 S:o',
          'CALLS c4 S:two',
          'DEFINES C S:C',
          'ALIAS_OF S:two S:o',
          'ALIAS_OF S:two S:x',
        ],
      ),
      ['f'],
      { layers: layers('calls', 'inherits'), direction: 'forward', maxDepth: 20 },
    );
    // An alias of two symbols is not followed, so S:x is never reached.
    expect(forward.found.order).not.toContain('S:x');
    expect(forward.frontier.kinds).toEqual([
      { kind: 'call-no-edge', count: 1, sample: ['c1'] },
      { kind: 'callee-not-method', count: 1, sample: ['C'] },
      { kind: 'base-no-edge', count: 1, sample: ['C'] },
      { kind: 'symbol-no-declaration', count: 1, sample: ['S:o'] },
      { kind: 'alias-ambiguous', count: 1, sample: ['S:two'] },
    ]);
  });

  it('backward over imports: importers, sites with no edge, and the package gap', () => {
    const g = graph(
      [
        file('p/__init__.py'),
        file('b.py'),
        node('p', 'MODULE', { name: 'p', file: 'p/__init__.py' }),
        node('b', 'MODULE', { name: 'b', file: 'b.py' }),
        symbol('S:p'),
        node('i', 'IMPORT', { file: 'b.py', target_module: ['p/__init__.py'] }),
        node('j', 'IMPORT', {
          file: 'b.py',
          bound_names: ['one', 'two', 'three'],
          bound_imports: ['one', 'two', ''],
          target_module: ['p/__init__.py', 'p/__init__.py', 'p/__init__.py'],
          target_symbol: ['', 'S:q', 'S:q'],
        }),
        node('k', 'IMPORT', { file: 'b.py', target_module: 'p/__init__.py' }),
      ],
      ['DEFINES p S:p', 'DECLARES b i', 'IMPORTS i S:p'],
    );
    const found = reachOf(g, ['p'], {
      layers: layers('imports'),
      direction: 'backward',
      maxDepth: 20,
    });
    expect(impactRowsOf(found, ['p']).map((r) => r.tuple)).toEqual([
      [1, 'MODULE', null, 0, 'import', true],
    ]);
    expect(found.packageGap).toBe(true);
    // one has no target; three imports the module itself; two is an edge the graph has.
    expect(found.frontier.kinds).toEqual([
      { kind: 'unattributed-import', count: 2, sample: ['j#0', 'j#2'] },
    ]);
  });

  it('forward over imports, an import with an unresolved name is on the frontier', () => {
    const g = graph(
      [
        file('a.py'),
        node('m', 'MODULE', { name: 'a' }),
        node('i', 'IMPORT', { target_symbol: ['', 'S:x'] }),
        node('j', 'IMPORT', { resolution_status: ['unresolved'] }),
        node('k', 'IMPORT', { target_symbol: ['S:x'] }),
      ],
      ['DECLARES m i', 'DECLARES m j', 'DECLARES m k'],
    );
    const { frontier } = reachOf(g, ['m'], {
      layers: layers('imports'),
      direction: 'forward',
      maxDepth: 20,
    });
    expect(frontier.kinds).toEqual([{ kind: 'import-no-edge', count: 2, sample: ['i', 'j'] }]);
  });

  it('a statement layer names the code that has no statements, once each', () => {
    const g = graph(
      [
        file('a.py'),
        node('m', 'MODULE', { name: 'a' }),
        node('bare', 'METHOD', { name: 'bare' }),
        node('full', 'METHOD', { name: 'full' }),
        node('s', 'STATEMENT'),
        node('p', 'PARAM', { name: 'x' }),
      ],
      ['CONTAINS full s', 'HAS_PARAM bare p', 'CFG full s'],
    );
    const { frontier } = reachOf(g, ['m', 'bare', 'p', 'full'], {
      layers: layers('cfg'),
      direction: 'forward',
      maxDepth: 5,
    });
    expect(frontier.kinds).toEqual([
      { kind: 'no-statement-tier', count: 2, sample: ['m', 'bare'] },
    ]);
  });

  it('reach follows what a condition controls and a definition feeds, against path mode', () => {
    const g = graph(
      [file('a.py'), node('if', 'CONTROL_STRUCTURE'), node('s', 'STATEMENT'), node('u', 'RETURN')],
      ['CDG if s', 'REACHING_DEF s u'],
    );
    const visited = (seed: string, direction: 'forward' | 'backward') =>
      reachOf(g, [seed], { layers: layers('cdg', 'dfg'), direction, maxDepth: 9 }).found.order;
    expect(visited('if', 'backward')).toEqual(['if', 's', 'u']);
    expect(visited('u', 'forward')).toEqual(['u', 's', 'if']);
  });
});

const declaresRows = (reach: boolean) =>
  admittedRows(layers('imports'), reach).get('DECLARES')?.length;

describe('the step table and the search', () => {
  it.each([
    [['calls'], false, false],
    [['calls', 'cfg'], true, false],
    [['calls', 'cdg'], true, false],
    [['calls', 'dfg'], false, true],
    [['cfg', 'dfg'], false, false],
  ] as const)('%j bridges: HAS_CALL %s, HAS_PARAM %s', (chosen, hasCall, hasParam) => {
    const rows = admittedRows(layers(...chosen), false);
    expect([rows.has('HAS_CALL'), rows.has('HAS_PARAM')]).toEqual([hasCall, hasParam]);
  });

  it('climbing to a container is path mode’s alone', () => {
    expect([declaresRows(false), declaresRows(true)]).toEqual([2, 1]);
  });

  it('stops at the target’s level and keeps every shortest way in', () => {
    const ways: Record<string, string[]> = { a: ['b', 'c'], b: ['t'], c: ['t'], t: ['z'] };
    const stepsFrom = (id: string): Step[] =>
      (ways[id] ?? []).map((next, index) => ({
        ed: { index, type: 'CFG', source: id, target: next, data: undefined },
        next,
        along: true,
        layer: 'cfg',
      }));
    const found = search(stepsFrom, ['a'], 9, 't');
    expect(found.toDepth).toBe(2);
    expect(found.order).toEqual(['a', 'b', 'c', 't']);
    expect(['b', 'c'].map((id) => found.dag.get(id)?.length)).toEqual([1, 1]);
    expect(search(stepsFrom, ['t'], 9, 't').toDepth).toBe(0);
  });
});
