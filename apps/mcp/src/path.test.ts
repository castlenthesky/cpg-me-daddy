// path_between (U10.1 part 2d, sprint 90k, C-MCP I-33; controller decisions 280, 283), per path.ts's
// doc, over hand-built payloads. Every expected value is read off the payloads below by the doc's
// rules (the step table, the breadth-first order, the frontier kinds), never from running code.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { PATH_MAX_VISITED, PATH_NOTES, PATH_VERDICTS, pathBetween } from './path';
import type { PathArgs } from './path';

const SEE =
  'graph_status lists the error FILEs (error_files) and the stale FILEs (stale_files), and counts every not-ready code FILE (counts.not_ready_files)';

const REV = { revision_id: 'R', status: 'ready' };
type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];
const fileNode = (path: string, extra: Record<string, unknown> = {}): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', revision_id: 'R', version: 1, status: 'ready', ...extra },
});
const decl = (id: string, type: string, name: string, file = 'a.py', range = '1:0-2:0'): Node => ({
  id,
  type,
  data: { name, file, range, ...REV },
});
const sym = (id: string, fqn: string): Node => ({ id, type: 'SYMBOL', data: { fqn } });
const call = (id: string, file = 'a.py', extra: Record<string, unknown> = {}): Node => ({
  id,
  type: 'CALL',
  data: { callee_name: 'x', kind: 'call', file, range: '3:4-3:10', ...REV, ...extra },
});
const tier = (id: string, type: string, file = 'a.py'): Node => ({
  id,
  type,
  data: { file, range: '4:4-4:20', ...REV },
});
const e = (source: string, type: string, target: string, data?: Record<string, unknown>): Edge =>
  data === undefined ? { source, target, type } : { source, target, type, data };
const resolved = { status: 'resolved' };

function payload(nodes: readonly Node[], edges: readonly Edge[]): GraphPayload {
  return { seq: 1, nodes, edges };
}

function sourceOf(
  read: () => Promise<GraphPayload | null>,
  over: Partial<SourceStatus> = {},
): GraphSource {
  return {
    status: () => ({
      state: 'ready',
      root: '/ws',
      store: 'memory',
      engine: null,
      configFile: null,
      warnings: [],
      generation: 1,
      updatedAt: 1,
      error: null,
      ...over,
    }),
    read,
    query: () => Promise.resolve(null),
    close: () => Promise.resolve(),
  };
}

const ask = (
  p: GraphPayload,
  args: Partial<PathArgs> & { from: string; to: string },
): Promise<Envelope> =>
  pathBetween(
    sourceOf(() => Promise.resolve(p)),
    args,
  );

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resultOf(envelope: Envelope): Record<string, unknown> {
  const r = envelope.result;
  if (!isRecord(r)) throw new Error(`no result: ${JSON.stringify(envelope)}`);
  return r;
}
interface StepView {
  type: string;
  source: string;
  target: string;
  along: boolean;
  layer: string;
  status: string | null;
  alternatives: number | null;
  crossing: string | null;
}
interface PathView {
  length: number;
  certain: boolean;
  nodes: { id: string; method: string | null }[];
  steps: StepView[];
}
function isPathView(value: unknown): value is PathView {
  return isRecord(value) && Array.isArray(value['nodes']) && Array.isArray(value['steps']);
}
function pathsOf(envelope: Envelope): PathView[] {
  const paths = resultOf(envelope)['paths'];
  if (!Array.isArray(paths) || !paths.every(isPathView))
    throw new Error('paths is not a path list');
  return paths;
}
const idsOf = (p: PathView | undefined): string[] => (p?.nodes ?? []).map((n) => n.id);
const typesOf = (p: PathView | undefined): string[] => (p?.steps ?? []).map((s) => s.type);
const frontierOf = (envelope: Envelope): unknown => resultOf(envelope)['frontier'];

// ---------------------------------------------------------------------------------------------
// The calls chain: main calls helper (c:1), helper calls leaf (c:2). In a.py, every node ready.
// ---------------------------------------------------------------------------------------------
const CHAIN_NODES: Node[] = [
  fileNode('a.py'),
  decl('mod:a', 'MODULE', 'a', 'a.py', '1:0-30:0'),
  decl('m:main', 'METHOD', 'main', 'a.py', '1:0-5:0'),
  decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
  decl('m:leaf', 'METHOD', 'leaf', 'a.py', '10:0-12:0'),
  sym('s:main', 'a.main'),
  sym('s:helper', 'a.helper'),
  sym('s:leaf', 'a.leaf'),
  call('c:1'),
  call('c:2'),
];
const CHAIN_EDGES: Edge[] = [
  e('m:main', 'DEFINES', 's:main'),
  e('m:helper', 'DEFINES', 's:helper'),
  e('m:leaf', 'DEFINES', 's:leaf'),
  e('c:1', 'IN_SCOPE', 'm:main'),
  e('c:1', 'CALLS', 's:helper', resolved),
  e('c:2', 'IN_SCOPE', 'm:helper'),
  e('c:2', 'CALLS', 's:leaf', resolved),
];
const CHAIN = payload(CHAIN_NODES, CHAIN_EDGES);

const node = (
  id: string,
  label: string,
  name: string | null,
  method: string | null,
  range: string | null,
  file: string | null = 'a.py',
) => ({
  id,
  label,
  name,
  file,
  range,
  method,
});
const step = (
  type: string,
  source: string,
  target: string,
  along: boolean,
  extra: Partial<StepView> = {},
): StepView => ({
  type,
  source,
  target,
  along,
  layer: 'calls',
  status: null,
  alternatives: null,
  crossing: null,
  ...extra,
});
const CALLS_STEP = { status: 'resolved', alternatives: 1, crossing: 'call' };

describe('path_between: failures, as every tool', () => {
  it('a rejected read is read-failed with its message', async () => {
    const s = sourceOf(() => Promise.reject(new Error('boom')));
    expect(await pathBetween(s, { from: 'a', to: 'b' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'boom' },
    });
  });

  it('a null read is graph-unavailable under the first status', async () => {
    const s = sourceOf(() => Promise.resolve(null), { state: 'starting' });
    expect(await pathBetween(s, { from: 'a', to: 'b' })).toMatchObject({
      status: 'starting',
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
  });
});

describe('path_between: the calls layer', () => {
  it('main to leaf: six steps through two calls, the whole answer', async () => {
    expect(await ask(CHAIN, { from: 'm:main', to: 'm:leaf' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        from: node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
        to: node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
        layers: ['calls'],
        direction: 'forward',
        max_depth: 40,
        found: true,
        verdict: 'found',
        length: 6,
        paths: [
          {
            length: 6,
            certain: true,
            nodes: [
              node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
              node('c:1', 'CALL', null, 'm:main', '3:4-3:10'),
              node('s:helper', 'SYMBOL', null, null, null, null),
              node('m:helper', 'METHOD', 'helper', 'm:helper', '6:0-9:0'),
              node('c:2', 'CALL', null, 'm:helper', '3:4-3:10'),
              node('s:leaf', 'SYMBOL', null, null, null, null),
              node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
            ],
            steps: [
              step('IN_SCOPE', 'c:1', 'm:main', false),
              step('CALLS', 'c:1', 's:helper', true, CALLS_STEP),
              step('DEFINES', 'm:helper', 's:helper', false),
              step('IN_SCOPE', 'c:2', 'm:helper', false),
              step('CALLS', 'c:2', 's:leaf', true, CALLS_STEP),
              step('DEFINES', 'm:leaf', 's:leaf', false),
            ],
          },
        ],
        frontier: { total: 0, kinds: [] },
        searched: { visited: 7, depth: 6, cut: 'none' },
        notes: [],
      },
    });
  });

  it('names its endpoints by exact SYMBOL fqn, read as resolveTarget reads them', async () => {
    const envelope = await ask(CHAIN, { from: 'a.main', to: 'a.leaf' });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 6 });
    expect(idsOf(pathsOf(envelope)[0])).toStrictEqual([
      'm:main',
      'c:1',
      's:helper',
      'm:helper',
      'c:2',
      's:leaf',
      'm:leaf',
    ]);
  });

  it('a node id wins over an fqn of the same text', async () => {
    const p = payload([...CHAIN_NODES, sym('a.main', 'a.leaf')], CHAIN_EDGES);
    // 'a.leaf' is the fqn of s:leaf (first in payload order) and also of the SYMBOL whose id is
    // 'a.main'; 'a.main' as `from` is that SYMBOL node by id, not m:main by fqn.
    const envelope = await ask(p, { from: 'a.main', to: 'm:leaf' });
    expect(resultOf(envelope)['from']).toMatchObject({ id: 'a.main', label: 'SYMBOL' });
  });

  it('an fqn no declaration defines names the SYMBOL itself (an external call target)', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:len', 'builtins.len'), call('c:len')],
      [
        ...CHAIN_EDGES,
        e('c:len', 'IN_SCOPE', 'm:leaf'),
        e('c:len', 'CALLS', 's:len', { status: 'external' }),
      ],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'builtins.len' });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 8, to: { id: 's:len' } });
    expect(pathsOf(envelope)[0]?.steps.at(-1)).toStrictEqual(
      step('CALLS', 'c:len', 's:len', true, {
        status: 'external',
        alternatives: 1,
        crossing: 'call',
      }),
    );
    // `to` itself is never counted as a symbol no declaration defines.
    expect(frontierOf(envelope)).toStrictEqual({ total: 0, kinds: [] });
  });

  it.each([
    ['from', { from: 'nope', to: 'm:leaf' }, PATH_VERDICTS.noFrom],
    ['to', { from: 'm:main', to: 'nope' }, PATH_VERDICTS.noTo],
    ['both (from is named first)', { from: 'nope', to: 'nope2' }, PATH_VERDICTS.noFrom],
  ])('an unknown %s: null, nothing searched, its verdict', async (_name, args, verdict) => {
    const envelope = await ask(CHAIN, args);
    expect(envelope.error).toBeUndefined();
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict,
      length: null,
      paths: [],
      frontier: { total: 0, kinds: [] },
      searched: { visited: 0, depth: 0, cut: 'none' },
    });
    expect(resultOf(envelope)[args.from === 'nope' ? 'from' : 'to']).toBeNull();
  });

  it('from equal to to is a path of length 0', async () => {
    const envelope = await ask(CHAIN, { from: 'm:helper', to: 'a.helper' });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 0 });
    expect(pathsOf(envelope)).toStrictEqual([
      {
        length: 0,
        certain: true,
        nodes: [node('m:helper', 'METHOD', 'helper', 'm:helper', '6:0-9:0')],
        steps: [],
      },
    ]);
  });

  it('backward walks every step the other way: leaf back to main, along flags flipped', async () => {
    const envelope = await ask(CHAIN, { from: 'm:leaf', to: 'm:main', direction: 'backward' });
    expect(resultOf(envelope)).toMatchObject({
      direction: 'backward',
      found: true,
      length: 6,
      searched: { visited: 7, depth: 6, cut: 'none' },
    });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('DEFINES', 'm:leaf', 's:leaf', true),
      step('CALLS', 'c:2', 's:leaf', false, CALLS_STEP),
      step('IN_SCOPE', 'c:2', 'm:helper', true),
      step('DEFINES', 'm:helper', 's:helper', true),
      step('CALLS', 'c:1', 's:helper', false, CALLS_STEP),
      step('IN_SCOPE', 'c:1', 'm:main', true),
    ]);
  });

  it('forward from leaf to main finds nothing: calls only go down a chain', async () => {
    const envelope = await ask(CHAIN, { from: 'm:leaf', to: 'm:main' });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.complete,
      length: null,
      paths: [],
      frontier: { total: 0, kinds: [] },
      searched: { visited: 1, depth: 0, cut: 'none' },
    });
  });

  it('a METHOD no step reaches: no path in these layers, never unreachable', async () => {
    const p = payload([...CHAIN_NODES, decl('m:iso', 'METHOD', 'iso')], CHAIN_EDGES);
    const envelope = await ask(p, { from: 'm:main', to: 'm:iso' });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: 'no path in these layers',
      searched: { visited: 7, depth: 6, cut: 'none' },
    });
    expect(JSON.stringify(envelope)).not.toContain('unreachable');
  });

  it('max_depth cuts the search: the depth-limit frontier and its verdict', async () => {
    const envelope = await ask(CHAIN, { from: 'm:main', to: 'm:leaf', max_depth: 5 });
    expect(resultOf(envelope)).toMatchObject({
      max_depth: 5,
      found: false,
      verdict: 'no path among the edges the graph holds',
      paths: [],
      searched: { visited: 6, depth: 5, cut: 'depth' },
      frontier: { total: 1, kinds: [{ kind: 'depth-limit', count: 1, sample: ['s:leaf'] }] },
    });
  });

  it('max_depth exactly the length finds the path, with no cut', async () => {
    const envelope = await ask(CHAIN, { from: 'm:main', to: 'm:leaf', max_depth: 6 });
    expect(resultOf(envelope)).toMatchObject({ found: true, searched: { cut: 'none' } });
  });

  it('a calls-only search follows no other layer (a CFG edge is no step)', async () => {
    const p = payload(
      [...CHAIN_NODES, tier('st:1', 'STATEMENT')],
      [
        ...CHAIN_EDGES,
        e('m:main', 'CFG', 'st:1', { kind: 'next' }),
        e('m:main', 'CONTAINS', 'st:1'),
      ],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'st:1' });
    expect(resultOf(envelope)).toMatchObject({ found: false, verdict: PATH_VERDICTS.complete });
  });
});

describe('path_between: ambiguous calls, aliases and what the search could not follow', () => {
  it('an ambiguous call is followed to each target, never one chosen: status, alternatives, certain false', async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:amb')],
      [
        ...CHAIN_EDGES,
        e('c:amb', 'IN_SCOPE', 'm:main'),
        e('c:amb', 'CALLS', 's:helper', { status: 'ambiguous' }),
        e('c:amb', 'CALLS', 's:leaf', { status: 'ambiguous' }),
      ],
    );
    const toLeaf = await ask(p, { from: 'm:main', to: 'm:leaf' });
    expect(resultOf(toLeaf)).toMatchObject({ found: true, length: 3 });
    expect(pathsOf(toLeaf)).toStrictEqual([
      {
        length: 3,
        certain: false,
        nodes: [
          node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
          node('c:amb', 'CALL', null, 'm:main', '3:4-3:10'),
          node('s:leaf', 'SYMBOL', null, null, null, null),
          node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
        ],
        steps: [
          step('IN_SCOPE', 'c:amb', 'm:main', false),
          step('CALLS', 'c:amb', 's:leaf', true, {
            status: 'ambiguous',
            alternatives: 2,
            crossing: 'call',
          }),
          step('DEFINES', 'm:leaf', 's:leaf', false),
        ],
      },
    ]);
    // To helper there are two shortest paths: through c:1 (resolved) and through c:amb (ambiguous);
    // c:1 comes first by the next node's id, and both are returned when asked for.
    const toHelper = await ask(p, { from: 'm:main', to: 'm:helper', paths: 5 });
    const [first, second] = pathsOf(toHelper);
    expect(pathsOf(toHelper)).toHaveLength(2);
    expect([idsOf(first), first?.certain]).toStrictEqual([
      ['m:main', 'c:1', 's:helper', 'm:helper'],
      true,
    ]);
    expect([idsOf(second), second?.certain]).toStrictEqual([
      ['m:main', 'c:amb', 's:helper', 'm:helper'],
      false,
    ]);
  });

  it('paths: the first k shortest by step keys, never a longer one; notes say so', async () => {
    // Three shortest paths main -> helper (through c:1, c:1b, and c:1 again by a second CALLS edge
    // later in the payload), and a longer one through other.
    const p = payload(
      [
        ...CHAIN_NODES,
        call('c:1b'),
        call('c:x'),
        decl('m:other', 'METHOD', 'other'),
        sym('s:other', 'a.other'),
        call('c:y'),
      ],
      [
        ...CHAIN_EDGES,
        e('c:1b', 'IN_SCOPE', 'm:main'),
        e('c:1b', 'CALLS', 's:helper', resolved),
        e('c:1', 'CALLS', 's:helper', { status: 'resolved', reason: 'second' }),
        e('c:x', 'IN_SCOPE', 'm:main'),
        e('c:x', 'CALLS', 's:other', resolved),
        e('m:other', 'DEFINES', 's:other'),
        e('c:y', 'IN_SCOPE', 'm:other'),
        e('c:y', 'CALLS', 's:helper', resolved),
      ],
    );
    const one = await ask(p, { from: 'm:main', to: 'm:helper' });
    expect(pathsOf(one).map(idsOf)).toStrictEqual([['m:main', 'c:1', 's:helper', 'm:helper']]);
    expect(resultOf(one)['notes']).toStrictEqual([]);
    const many = await ask(p, { from: 'm:main', to: 'm:helper', paths: 10 });
    // c:1 has two CALLS edges to s:helper: the earlier payload edge first (alternatives 2 each).
    expect(pathsOf(many).map((x) => x.steps[1])).toStrictEqual([
      step('CALLS', 'c:1', 's:helper', true, {
        status: 'resolved',
        alternatives: 2,
        crossing: 'call',
      }),
      step('CALLS', 'c:1', 's:helper', true, {
        status: 'resolved',
        alternatives: 2,
        crossing: 'call',
      }),
      step('CALLS', 'c:1b', 's:helper', true, CALLS_STEP),
    ]);
    expect(pathsOf(many).map(idsOf)).toStrictEqual([
      ['m:main', 'c:1', 's:helper', 'm:helper'],
      ['m:main', 'c:1', 's:helper', 'm:helper'],
      ['m:main', 'c:1b', 's:helper', 'm:helper'],
    ]);
    expect(resultOf(many)).toMatchObject({ length: 3, notes: [PATH_NOTES.shortest] });
    const two = await ask(p, { from: 'm:main', to: 'm:helper', paths: 2 });
    expect(pathsOf(two)).toHaveLength(2);
  });

  it('ALIAS_OF is followed as a re-export (a hand-built edge: the graph does not write it yet)', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:alias', 'pkg.helper'), call('c:3')],
      [
        ...CHAIN_EDGES,
        e('s:alias', 'ALIAS_OF', 's:helper'),
        e('c:3', 'IN_SCOPE', 'm:leaf'),
        e('c:3', 'CALLS', 's:alias', resolved),
      ],
    );
    const envelope = await ask(p, { from: 'm:leaf', to: 'm:helper' });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('IN_SCOPE', 'c:3', 'm:leaf', false),
      step('CALLS', 'c:3', 's:alias', true, CALLS_STEP),
      step('ALIAS_OF', 's:alias', 's:helper', true),
      step('DEFINES', 'm:helper', 's:helper', false),
    ]);
    // An fqn endpoint through the alias names the declaration it stands for.
    expect(resultOf(await ask(p, { from: 'pkg.helper', to: 'm:leaf' }))['from']).toMatchObject({
      id: 'm:helper',
    });
  });

  it('an alias with two targets is followed to neither: alias-ambiguous in the frontier', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:fork', 'pkg.fork'), call('c:f')],
      [
        e('m:helper', 'DEFINES', 's:helper'),
        e('m:leaf', 'DEFINES', 's:leaf'),
        e('s:fork', 'ALIAS_OF', 's:helper'),
        e('s:fork', 'ALIAS_OF', 's:leaf'),
        e('c:f', 'IN_SCOPE', 'm:main'),
        e('c:f', 'CALLS', 's:fork', resolved),
      ],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'm:helper' });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'alias-ambiguous', count: 1, sample: ['s:fork'] }] },
    });
  });

  it('a call with no edge, an edge to no node, and a symbol nothing defines: each counted and sampled', async () => {
    const p = payload(
      [
        ...CHAIN_NODES,
        call('c:u', 'a.py', {
          resolution_status: 'unresolved',
          resolution_reason: 'receiver-unknown',
        }),
        call('c:ghost'),
        call('c:ext'),
        sym('s:len', 'builtins.len'),
      ],
      [
        ...CHAIN_EDGES,
        e('c:u', 'IN_SCOPE', 'm:main'),
        e('c:ghost', 'IN_SCOPE', 'm:main'),
        e('c:ghost', 'CALLS', 's:missing', resolved),
        e('c:ext', 'IN_SCOPE', 'm:main'),
        e('c:ext', 'CALLS', 's:len', { status: 'external' }),
      ],
    );
    // A `to` that names nothing: nothing is searched, so nothing is counted.
    const unnamed = await ask(p, { from: 'm:main', to: 'm:main2' });
    expect(resultOf(unnamed)['frontier']).toStrictEqual({ total: 0, kinds: [] });
    const p2 = payload([...p.nodes, decl('m:iso', 'METHOD', 'iso')], p.edges);
    const found = await ask(p2, { from: 'm:main', to: 'm:iso' });
    // Visit order: m:main; then c:1, c:ext, c:ghost, c:u (by id); then s:helper, s:len; ...
    expect(resultOf(found)).toMatchObject({
      found: false,
      verdict: 'no path among the edges the graph holds',
      frontier: {
        total: 3,
        kinds: [
          { kind: 'call-no-edge', count: 2, sample: ['c:ghost', 'c:u'] },
          { kind: 'symbol-no-declaration', count: 1, sample: ['s:len'] },
        ],
      },
    });
  });

  it('a frontier is reported beside a found path too', async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:u', 'a.py', { resolution_status: 'dynamic' })],
      [...CHAIN_EDGES, e('c:u', 'IN_SCOPE', 'm:main')],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'm:leaf' });
    expect(resultOf(envelope)).toMatchObject({
      found: true,
      verdict: 'found',
      frontier: { total: 1, kinds: [{ kind: 'call-no-edge', count: 1, sample: ['c:u'] }] },
    });
  });

  it('the frontier samples at most five ids, in visit order, and counts them all', async () => {
    const calls = ['c:u1', 'c:u2', 'c:u3', 'c:u4', 'c:u5', 'c:u6', 'c:u7'];
    const p = payload(
      [...CHAIN_NODES, ...calls.map((id) => call(id))],
      [...CHAIN_EDGES, ...calls.toReversed().map((id) => e(id, 'IN_SCOPE', 'm:leaf'))],
    );
    const envelope = await ask(p, { from: 'm:leaf', to: 'm:main' });
    expect(frontierOf(envelope)).toStrictEqual({
      total: 7,
      kinds: [{ kind: 'call-no-edge', count: 7, sample: ['c:u1', 'c:u2', 'c:u3', 'c:u4', 'c:u5'] }],
    });
  });

  it('the visit budget stops the search: cut budget, every visited node not expanded in the frontier', async () => {
    const n = PATH_MAX_VISITED + 1;
    const ids = Array.from({ length: n }, (_, i) => `c:${String(i).padStart(7, '0')}`);
    const p = payload(
      [
        decl('m:hub', 'METHOD', 'hub'),
        decl('m:far', 'METHOD', 'far'),
        fileNode('a.py'),
        ...ids.map((id) => call(id)),
      ],
      ids.map((id) => e(id, 'IN_SCOPE', 'm:hub')),
    );
    const envelope = await ask(p, { from: 'm:hub', to: 'm:far' });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.frontier,
      searched: { visited: PATH_MAX_VISITED, depth: 1, cut: 'budget' },
      frontier: {
        total: PATH_MAX_VISITED - 1,
        kinds: [{ kind: 'budget', count: PATH_MAX_VISITED - 1, sample: ids.slice(0, 5) }],
      },
    });
  }, 60_000);
});

describe('path_between: statement layers, bridges and crossings', () => {
  // f (in a.py) has a tier: f -CFG-> s1 -CFG-> cs -CFG-> r -CFG-> mr; cs -CDG-> r; s1 HAS_CALL c:9,
  // which calls g; g has a tier: g -CFG-> g1. f's parameter p:x reaches c:9 (REACHING_DEF); the
  // module-level MEMBER mem:k reaches c:9 too. t (a TypeScript METHOD in b.ts) has no tier.
  const NODES: Node[] = [
    fileNode('a.py'),
    fileNode('b.ts', { language: 'typescript' }),
    decl('m:f', 'METHOD', 'f'),
    decl('m:g', 'METHOD', 'g', 'a.py', '20:0-22:0'),
    decl('m:t', 'METHOD', 't', 'b.ts'),
    decl('mem:k', 'MEMBER', 'k', 'a.py', '0:0-0:5'),
    sym('s:g', 'a.g'),
    sym('s:t', 'b.t'),
    tier('st:s1', 'STATEMENT'),
    tier('st:cs', 'CONTROL_STRUCTURE'),
    tier('st:r', 'RETURN'),
    tier('st:mr', 'METHOD_RETURN'),
    tier('st:g1', 'STATEMENT'),
    call('c:9'),
    call('c:t'),
    { id: 'p:x', type: 'PARAM', data: { name: 'x', file: 'a.py', range: '1:6-1:7', ...REV } },
  ];
  const EDGES: Edge[] = [
    e('m:g', 'DEFINES', 's:g'),
    e('m:t', 'DEFINES', 's:t'),
    e('m:f', 'CONTAINS', 'st:s1'),
    e('m:f', 'CONTAINS', 'st:cs'),
    e('m:f', 'CONTAINS', 'st:r'),
    e('m:f', 'CONTAINS', 'st:mr'),
    e('m:g', 'CONTAINS', 'st:g1'),
    e('m:f', 'CFG', 'st:s1', { kind: 'next' }),
    e('st:s1', 'CFG', 'st:cs', { kind: 'next' }),
    e('st:cs', 'CFG', 'st:r', { kind: 'true' }),
    e('st:r', 'CFG', 'st:mr', { kind: 'next' }),
    e('st:cs', 'CDG', 'st:r'),
    e('m:g', 'CFG', 'st:g1', { kind: 'next' }),
    e('st:s1', 'HAS_CALL', 'c:9'),
    e('c:9', 'IN_SCOPE', 'm:f'),
    e('c:9', 'CALLS', 's:g', resolved),
    e('st:g1', 'HAS_CALL', 'c:t'),
    e('c:t', 'IN_SCOPE', 'm:g'),
    e('c:t', 'CALLS', 's:t', resolved),
    e('m:f', 'HAS_PARAM', 'p:x'),
    e('p:x', 'REACHING_DEF', 'c:9', { variable: 'x' }),
    e('mem:k', 'REACHING_DEF', 'c:9', { variable: 'k' }),
  ];
  const P = payload(NODES, EDGES);

  it('cfg: a method entry to its return, each node in that method', async () => {
    const envelope = await ask(P, { from: 'm:f', to: 'st:mr', layers: ['cfg'] });
    expect(resultOf(envelope)).toMatchObject({
      layers: ['cfg'],
      found: true,
      length: 4,
      notes: [PATH_NOTES.statements],
    });
    const [path] = pathsOf(envelope);
    expect(typesOf(path)).toStrictEqual(['CFG', 'CFG', 'CFG', 'CFG']);
    expect(path?.nodes.map((x) => x.method)).toStrictEqual(['m:f', 'm:f', 'm:f', 'm:f', 'm:f']);
    expect(path?.steps.map((x) => [x.layer, x.crossing, x.status])).toStrictEqual([
      ['cfg', null, null],
      ['cfg', null, null],
      ['cfg', null, null],
      ['cfg', null, null],
    ]);
  });

  it('cdg: a control structure to the statement it controls', async () => {
    const envelope = await ask(P, { from: 'st:cs', to: 'st:r', layers: ['cdg'] });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('CDG', 'st:cs', 'st:r', true, { layer: 'cdg' }),
    ]);
  });

  it('cfg with calls: a statement reaches its call (HAS_CALL), the call crosses into g, g goes on by CFG', async () => {
    const envelope = await ask(P, { from: 'st:s1', to: 'st:g1', layers: ['cfg', 'calls'] });
    expect(resultOf(envelope)).toMatchObject({
      layers: ['calls', 'cfg'],
      found: true,
      length: 4,
      notes: [PATH_NOTES.statements, PATH_NOTES.noReturn],
    });
    const [path] = pathsOf(envelope);
    expect(path?.steps).toStrictEqual([
      step('HAS_CALL', 'st:s1', 'c:9', true, { layer: 'bridge' }),
      step('CALLS', 'c:9', 's:g', true, CALLS_STEP),
      step('DEFINES', 'm:g', 's:g', false),
      step('CFG', 'm:g', 'st:g1', true, { layer: 'cfg' }),
    ]);
    expect(path?.nodes.map((x) => x.method)).toStrictEqual(['m:f', 'm:f', null, 'm:g', 'm:g']);
  });

  it('cfg without calls: HAS_CALL is no step, so the search stays in f', async () => {
    const envelope = await ask(P, { from: 'st:s1', to: 'st:g1', layers: ['cfg'] });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.complete,
      searched: { visited: 4, depth: 3, cut: 'none' },
    });
  });

  it('a METHOD with no statement tier is in the frontier when a statement layer is chosen', async () => {
    const envelope = await ask(P, { from: 'st:g1', to: 'st:mr', layers: ['cfg', 'calls'] });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: ['m:t'] }] },
    });
  });

  it('calls alone never counts a missing statement tier', async () => {
    const envelope = await ask(P, { from: 'm:g', to: 'm:f' });
    expect(frontierOf(envelope)).toStrictEqual({ total: 0, kinds: [] });
  });

  it('dfg: a parameter reaches a call argument, and with calls the callee; the sparse note is in the answer', async () => {
    const envelope = await ask(P, { from: 'p:x', to: 'm:g', layers: ['dfg', 'calls'] });
    expect(resultOf(envelope)).toMatchObject({
      layers: ['calls', 'dfg'],
      found: true,
      notes: [PATH_NOTES.dfg, PATH_NOTES.statements, PATH_NOTES.noReturn],
    });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('REACHING_DEF', 'p:x', 'c:9', true, { layer: 'dfg' }),
      step('CALLS', 'c:9', 's:g', true, CALLS_STEP),
      step('DEFINES', 'm:g', 's:g', false),
    ]);
    expect(pathsOf(envelope)[0]?.nodes.map((x) => x.method)).toStrictEqual([
      'm:f',
      'm:f',
      null,
      'm:g',
    ]);
  });

  it('dfg with calls bridges a method to its parameters (HAS_PARAM)', async () => {
    const envelope = await ask(P, { from: 'm:f', to: 'p:x', layers: ['dfg', 'calls'] });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('HAS_PARAM', 'm:f', 'p:x', true, { layer: 'bridge' }),
    ]);
    const alone = await ask(P, { from: 'm:f', to: 'p:x', layers: ['dfg'] });
    expect(resultOf(alone)).toMatchObject({ found: false });
  });

  it('a module-level MEMBER into a call inside a method: crossing module-data-flow (decision 283)', async () => {
    const envelope = await ask(P, { from: 'mem:k', to: 'c:9', layers: ['dfg'] });
    expect(resultOf(envelope)).toMatchObject({
      found: true,
      notes: [PATH_NOTES.dfg, PATH_NOTES.statements],
    });
    expect(pathsOf(envelope)[0]).toStrictEqual({
      length: 1,
      certain: true,
      nodes: [
        node('mem:k', 'MEMBER', 'k', null, '0:0-0:5'),
        node('c:9', 'CALL', null, 'm:f', '3:4-3:10'),
      ],
      steps: [
        step('REACHING_DEF', 'mem:k', 'c:9', true, { layer: 'dfg', crossing: 'module-data-flow' }),
      ],
    });
  });

  it('a call in a module-level statement sits in no METHOD', async () => {
    const p = payload(
      [...NODES, decl('mod:a', 'MODULE', 'a'), call('c:top')],
      [...EDGES, e('c:top', 'IN_SCOPE', 'mod:a'), e('c:top', 'CALLS', 's:g', resolved)],
    );
    const envelope = await ask(p, { from: 'mod:a', to: 'm:g' });
    expect(pathsOf(envelope)[0]?.nodes.map((x) => [x.id, x.method])).toStrictEqual([
      ['mod:a', null],
      ['c:top', null],
      ['s:g', null],
      ['m:g', 'm:g'],
    ]);
  });

  it('a CALL whose scope is no METHOD takes its method from its statement (HAS_CALL, CONTAINS)', async () => {
    const p = payload(
      [...NODES, call('c:lam')],
      [...EDGES, e('st:r', 'HAS_CALL', 'c:lam'), e('c:lam', 'CALLS', 's:g', resolved)],
    );
    const envelope = await ask(p, { from: 'st:r', to: 'm:g', layers: ['cfg', 'calls'] });
    expect(pathsOf(envelope)[0]?.nodes.map((x) => [x.id, x.method])).toStrictEqual([
      ['st:r', 'm:f'],
      ['c:lam', 'm:f'],
      ['s:g', null],
      ['m:g', 'm:g'],
    ]);
  });
});

describe('path_between: imports and inherits', () => {
  // a imports b.helper; helper is declared by module b, which imports module c.
  const NODES: Node[] = [
    fileNode('a.py'),
    fileNode('b.py'),
    fileNode('c.py'),
    decl('mod:a', 'MODULE', 'a', 'a.py'),
    decl('mod:b', 'MODULE', 'b', 'b.py'),
    decl('mod:c', 'MODULE', 'c', 'c.py'),
    decl('m:bh', 'METHOD', 'helper', 'b.py'),
    sym('s:bh', 'b.helper'),
    sym('s:c', 'c'),
    { id: 'imp:a', type: 'IMPORT', data: { file: 'a.py', range: '1:0-1:20', ...REV } },
    { id: 'imp:b', type: 'IMPORT', data: { file: 'b.py', range: '1:0-1:8', ...REV } },
  ];
  const EDGES: Edge[] = [
    e('mod:a', 'DECLARES', 'imp:a'),
    e('imp:a', 'IMPORTS', 's:bh', resolved),
    e('m:bh', 'DEFINES', 's:bh'),
    e('mod:b', 'DECLARES', 'm:bh'),
    e('mod:b', 'DECLARES', 'imp:b'),
    e('imp:b', 'IMPORTS', 's:c', resolved),
    e('mod:c', 'DEFINES', 's:c'),
  ];
  const P = payload(NODES, EDGES);

  it('imports: down to an IMPORT, to the SYMBOL, back to the declaration, up to its module, and on', async () => {
    const envelope = await ask(P, { from: 'mod:a', to: 'mod:c', layers: ['imports'] });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 7, notes: [] });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('DECLARES', 'mod:a', 'imp:a', true, { layer: 'imports' }),
      step('IMPORTS', 'imp:a', 's:bh', true, { layer: 'imports', status: 'resolved' }),
      step('DEFINES', 'm:bh', 's:bh', false, { layer: 'imports' }),
      step('DECLARES', 'mod:b', 'm:bh', false, { layer: 'imports' }),
      step('DECLARES', 'mod:b', 'imp:b', true, { layer: 'imports' }),
      step('IMPORTS', 'imp:b', 's:c', true, { layer: 'imports', status: 'resolved' }),
      step('DEFINES', 'mod:c', 's:c', false, { layer: 'imports' }),
    ]);
  });

  it('imports is not calls: the same payload under calls has no path', async () => {
    const envelope = await ask(P, { from: 'mod:a', to: 'mod:c' });
    expect(resultOf(envelope)).toMatchObject({ found: false, verdict: PATH_VERDICTS.complete });
  });

  it('an import site that wrote no edge is import-no-edge (INV-28 target_symbol entry empty)', async () => {
    const p = payload(
      [
        ...NODES,
        {
          id: 'imp:miss',
          type: 'IMPORT',
          data: { file: 'a.py', range: '2:0-2:20', target_symbol: ['', 'b.helper'], ...REV },
        },
        {
          id: 'imp:old',
          type: 'IMPORT',
          data: { file: 'a.py', range: '3:0-3:20', resolution_status: ['unresolved'], ...REV },
        },
        {
          id: 'imp:ok',
          type: 'IMPORT',
          data: { file: 'a.py', range: '4:0-4:20', target_symbol: ['b.helper'], ...REV },
        },
      ],
      [
        ...EDGES,
        e('mod:a', 'DECLARES', 'imp:miss'),
        e('imp:miss', 'IMPORTS', 's:bh', resolved),
        e('mod:a', 'DECLARES', 'imp:old'),
        e('mod:a', 'DECLARES', 'imp:ok'),
        e('imp:ok', 'IMPORTS', 's:bh', resolved),
      ],
    );
    const envelope = await ask(p, { from: 'mod:a', to: 'mod:c', layers: ['imports'] });
    expect(frontierOf(envelope)).toStrictEqual({
      total: 2,
      kinds: [{ kind: 'import-no-edge', count: 2, sample: ['imp:miss', 'imp:old'] }],
    });
  });

  it('inherits: a class to its base through INHERITS_FROM; a base with no edge is base-no-edge', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        {
          id: 't:A',
          type: 'TYPE_DECL',
          data: {
            name: 'A',
            kind: 'class',
            file: 'a.py',
            range: '1:0-3:0',
            base_target_symbol: ['a.B', ''],
            ...REV,
          },
        },
        decl('t:B', 'TYPE_DECL', 'B'),
        decl('m:B', 'METHOD', 'B'),
        sym('s:B', 'a.B'),
      ],
      [
        e('t:A', 'INHERITS_FROM', 's:B', { relation: 'extends' }),
        e('t:B', 'DEFINES', 's:B'),
        e('m:B', 'DEFINES', 's:B'),
      ],
    );
    const envelope = await ask(p, { from: 't:A', to: 't:B', layers: ['inherits'] });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 2 });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('INHERITS_FROM', 't:A', 's:B', true, { layer: 'inherits' }),
      step('DEFINES', 't:B', 's:B', false, { layer: 'inherits' }),
    ]);
    expect(frontierOf(envelope)).toStrictEqual({
      total: 1,
      kinds: [{ kind: 'base-no-edge', count: 1, sample: ['t:A'] }],
    });
    // inherits' DEFINES leads to a TYPE_DECL only: the METHOD defining the same SYMBOL is no step.
    expect(resultOf(await ask(p, { from: 't:A', to: 'm:B', layers: ['inherits'] }))).toMatchObject({
      found: false,
    });
  });
});

describe('path_between: the answer', () => {
  it('layers are a set, in PATH_LAYERS order, duplicates once', async () => {
    const envelope = await ask(CHAIN, {
      from: 'm:main',
      to: 'm:leaf',
      layers: ['dfg', 'calls', 'calls'],
    });
    expect(resultOf(envelope)['layers']).toStrictEqual(['calls', 'dfg']);
  });

  it('stale nodes on a returned path, in path order; not_ready from a not-ready code FILE; partial', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        fileNode('b.py', { status: 'stale', stale_reason: 'file:x' }),
        decl('m:main', 'METHOD', 'main'),
        {
          id: 'm:helper',
          type: 'METHOD',
          data: {
            name: 'helper',
            file: 'b.py',
            range: '1:0-2:0',
            revision_id: 'R',
            status: 'stale',
          },
        },
        decl('m:leaf', 'METHOD', 'leaf'),
        sym('s:helper', 'b.helper'),
        sym('s:leaf', 'a.leaf'),
        call('c:1'),
        call('c:2', 'b.py', { revision_id: 'OLD' }),
      ],
      [
        e('m:helper', 'DEFINES', 's:helper'),
        e('m:leaf', 'DEFINES', 's:leaf'),
        e('c:1', 'IN_SCOPE', 'm:main'),
        e('c:1', 'CALLS', 's:helper', resolved),
        e('c:2', 'IN_SCOPE', 'm:helper'),
        e('c:2', 'CALLS', 's:leaf', resolved),
      ],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'm:leaf' });
    expect(envelope).toMatchObject({
      partial: true,
      stale_nodes: ['m:helper', 'c:2'],
      not_ready: { code_files: 1, see: SEE },
      truncated: false,
      cursor: null,
    });
  });

  it('a node in a file the graph holds no FILE for is stale', async () => {
    const p = payload(
      [
        decl('m:a', 'METHOD', 'a', 'gone.py'),
        decl('m:b', 'METHOD', 'b', 'gone.py'),
        sym('s:b', 'b'),
        call('c:1', 'gone.py'),
      ],
      [e('c:1', 'IN_SCOPE', 'm:a'), e('c:1', 'CALLS', 's:b', resolved), e('m:b', 'DEFINES', 's:b')],
    );
    const envelope = await ask(p, { from: 'm:a', to: 'm:b' });
    expect(envelope.stale_nodes).toStrictEqual(['m:a', 'c:1', 'm:b']);
  });
});
