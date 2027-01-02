// path_between (U10.1 part 2d, sprint 90k, C-MCP I-33; controller decisions 280, 283), per path.ts's
// doc, over hand-built payloads. Every expected value is read off the payloads below by the doc's
// rules (the step table, the breadth-first order, the frontier kinds), never from running code.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import {
  PATH_INVALID,
  PATH_MAX_VISITED,
  PATH_NOTES,
  PATH_VERDICTS,
  pathBetween,
  reachUnreadable,
} from './path';
import type { PathArgs } from './path';

const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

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
    analyzeConfig: () => null,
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
  variables: string[] | null;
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
  variables: null,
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

  // Issue 127: top calls leaf on a receiver nobody could type, so no CALLS edge leads back to top.
  describe('a call with no link that names what a backward search reached (C-MCP I-37)', () => {
    const LOOSE = payload(
      [
        ...CHAIN_NODES,
        decl('m:top', 'METHOD', 'top', 'a.py', '20:0-22:0'),
        call('c:loose', 'a.py', { callee_name: 'leaf', resolution_status: 'unresolved' }),
        call('c:other', 'a.py', { callee_name: 'unrelated', resolution_status: 'unresolved' }),
      ],
      [...CHAIN_EDGES, e('c:loose', 'IN_SCOPE', 'm:top'), e('c:other', 'IN_SCOPE', 'm:top')],
    );
    const loose = {
      total: 1,
      kinds: [{ kind: 'unattributed-call', count: 1, sample: ['c:loose'] }],
    };

    it('is counted, so no path is never said of the layers, only of the edges held', async () => {
      const envelope = await ask(LOOSE, { from: 'm:leaf', to: 'm:top', direction: 'backward' });
      expect(resultOf(envelope)).toMatchObject({
        found: false,
        verdict: 'no path among the edges the graph holds',
        frontier: loose,
      });
    });

    it('is counted beside a path that was found', async () => {
      const envelope = await ask(LOOSE, { from: 'm:leaf', to: 'm:main', direction: 'backward' });
      expect(resultOf(envelope)).toMatchObject({ found: true, verdict: 'found', frontier: loose });
    });

    it('one that names only `to` is not: the search did not have to follow it', async () => {
      const named = payload(
        [
          ...CHAIN_NODES,
          call('c:loose', 'a.py', { callee_name: 'main', resolution_status: 'unresolved' }),
        ],
        CHAIN_EDGES,
      );
      const envelope = await ask(named, { from: 'm:leaf', to: 'm:main', direction: 'backward' });
      expect(resultOf(envelope)).toMatchObject({ found: true, frontier: { total: 0, kinds: [] } });
    });

    it('is not counted forward, where the calls of each body reached are read, nor without calls', async () => {
      const forward = await ask(LOOSE, { from: 'm:main', to: 'm:leaf' });
      expect(frontierOf(forward)).toStrictEqual({ total: 0, kinds: [] });
      const inherits = await ask(LOOSE, {
        from: 'm:leaf',
        to: 'm:top',
        direction: 'backward',
        layers: ['inherits'],
      });
      expect(frontierOf(inherits)).toStrictEqual({ total: 0, kinds: [] });
    });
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
    // Two shortest paths main -> helper (through c:1 and c:1b; c:1's second CALLS edge to s:helper,
    // later in the payload, is no step of its own), and a longer one through other.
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
    // c:1 has two CALLS edges to the one SYMBOL s:helper: one alternative, one step (the first edge).
    expect(pathsOf(many).map((x) => x.steps[1])).toStrictEqual([
      step('CALLS', 'c:1', 's:helper', true, CALLS_STEP),
      step('CALLS', 'c:1b', 's:helper', true, CALLS_STEP),
    ]);
    expect(pathsOf(many).map(idsOf)).toStrictEqual([
      ['m:main', 'c:1', 's:helper', 'm:helper'],
      ['m:main', 'c:1b', 's:helper', 'm:helper'],
    ]);
    expect(resultOf(many)).toMatchObject({ length: 3, notes: [PATH_NOTES.shortest] });
    const two = await ask(p, { from: 'm:main', to: 'm:helper', paths: 2 });
    expect(pathsOf(two)).toHaveLength(2);
    // The search stops at helper's depth: m:other (depth 3, beside m:helper) is not expanded.
    expect(resultOf(two)['searched']).toStrictEqual({ visited: 8, depth: 3, cut: 'none' });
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
      notes: [PATH_NOTES.dfg, PATH_NOTES.noReturn],
    });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('REACHING_DEF', 'p:x', 'c:9', true, { layer: 'dfg', variables: ['x'] }),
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
      notes: [PATH_NOTES.dfg],
    });
    expect(pathsOf(envelope)[0]).toStrictEqual({
      length: 1,
      certain: true,
      nodes: [
        node('mem:k', 'MEMBER', 'k', null, '0:0-0:5'),
        node('c:9', 'CALL', null, 'm:f', '3:4-3:10'),
      ],
      steps: [
        step('REACHING_DEF', 'mem:k', 'c:9', true, {
          layer: 'dfg',
          crossing: 'module-data-flow',
          variables: ['k'],
        }),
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

  it("a CALL takes its method from IN_SCOPE alone: a lambda call is its METHOD's, a module-scope call none", async () => {
    const p = payload(
      [...NODES, decl('mod:a', 'MODULE', 'a'), call('c:lam'), call('c:mod')],
      [
        ...EDGES,
        e('st:r', 'HAS_CALL', 'c:lam'),
        e('c:lam', 'IN_SCOPE', 'm:f'),
        e('c:lam', 'CALLS', 's:g', resolved),
        e('st:cs', 'HAS_CALL', 'c:mod'),
        e('c:mod', 'IN_SCOPE', 'mod:a'),
        e('c:mod', 'CALLS', 's:g', resolved),
      ],
    );
    const lam = await ask(p, { from: 'st:r', to: 'm:g', layers: ['cfg', 'calls'] });
    expect(pathsOf(lam)[0]?.nodes.map((x) => [x.id, x.method])).toStrictEqual([
      ['st:r', 'm:f'],
      ['c:lam', 'm:f'],
      ['s:g', null],
      ['m:g', 'm:g'],
    ]);
    const mod = await ask(p, { from: 'st:cs', to: 'c:mod', layers: ['cfg', 'calls'] });
    expect(pathsOf(mod)[0]?.nodes.map((x) => [x.id, x.method])).toStrictEqual([
      ['st:cs', 'm:f'],
      ['c:mod', null],
    ]);
  });

  it('a module-level MEMBER into a module-level call crosses nothing; backward keeps the crossing', async () => {
    const p = payload(
      [...NODES, decl('mod:a', 'MODULE', 'a'), call('c:top')],
      [
        ...EDGES,
        e('c:top', 'IN_SCOPE', 'mod:a'),
        e('mem:k', 'REACHING_DEF', 'c:top', { variable: 'k' }),
      ],
    );
    const flat = await ask(p, { from: 'mem:k', to: 'c:top', layers: ['dfg'] });
    expect(pathsOf(flat)[0]?.steps).toStrictEqual([
      step('REACHING_DEF', 'mem:k', 'c:top', true, { layer: 'dfg', variables: ['k'] }),
    ]);
    const back = await ask(p, { from: 'c:9', to: 'mem:k', layers: ['dfg'], direction: 'backward' });
    expect(pathsOf(back)[0]?.steps).toStrictEqual([
      step('REACHING_DEF', 'mem:k', 'c:9', false, {
        layer: 'dfg',
        crossing: 'module-data-flow',
        variables: ['k'],
      }),
    ]);
  });

  // Reworked in sprint 93c (controller decision 304, Q3): dfg counts no-statement-tier too, so an
  // answer from a METHOD with no tier is never complete under dfg either.
  it('no-statement-tier is counted under cdg and under dfg alone (decision 304)', async () => {
    const cdg = await ask(P, { from: 'm:t', to: 'm:f', layers: ['cdg'] });
    expect(resultOf(cdg)).toMatchObject({
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: ['m:t'] }] },
      notes: [PATH_NOTES.statements],
    });
    const dfg = await ask(P, { from: 'm:t', to: 'm:f', layers: ['dfg'] });
    expect(resultOf(dfg)).toMatchObject({
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: ['m:t'] }] },
      notes: [PATH_NOTES.dfg],
    });
  });

  it('a stale statement on a cfg path is a stale node, and the answer partial', async () => {
    const nodes = NODES.map((n) =>
      n.id === 'st:cs' ? { ...n, data: { ...n.data, revision_id: 'OLD' } } : n,
    );
    const envelope = await ask(payload(nodes, EDGES), {
      from: 'm:f',
      to: 'st:mr',
      layers: ['cfg'],
    });
    expect(envelope).toMatchObject({ partial: true, stale_nodes: ['st:cs'] });
  });

  it('steps are ordered by edge type before the next id: HAS_CALL before REACHING_DEF', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        tier('st:a', 'STATEMENT'),
        call('c:aa'),
        call('c:zz'),
        decl('m:g', 'METHOD', 'g'),
        sym('s:g', 'a.g'),
      ],
      [
        e('st:a', 'REACHING_DEF', 'c:aa', { variable: 'v' }),
        e('st:a', 'HAS_CALL', 'c:zz'),
        e('c:aa', 'CALLS', 's:g', resolved),
        e('c:zz', 'CALLS', 's:g', resolved),
        e('m:g', 'DEFINES', 's:g'),
      ],
    );
    const envelope = await ask(p, {
      from: 'st:a',
      to: 'm:g',
      layers: ['cfg', 'dfg', 'calls'],
      paths: 2,
    });
    expect(pathsOf(envelope).map(idsOf)).toStrictEqual([
      ['st:a', 'c:zz', 's:g', 'm:g'],
      ['st:a', 'c:aa', 's:g', 'm:g'],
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

  it('imports with calls: an edge two layers allow is one step, labelled by the first (calls)', async () => {
    const envelope = await ask(P, {
      from: 'mod:a',
      to: 'mod:c',
      layers: ['imports', 'calls'],
      paths: 10,
    });
    expect(resultOf(envelope)).toMatchObject({
      layers: ['calls', 'imports'],
      length: 7,
      notes: [PATH_NOTES.shortest],
    });
    expect(pathsOf(envelope)).toHaveLength(1);
    expect(pathsOf(envelope)[0]?.steps.map((x) => [x.type, x.layer])).toStrictEqual([
      ['DECLARES', 'imports'],
      ['IMPORTS', 'imports'],
      ['DEFINES', 'calls'],
      ['DECLARES', 'imports'],
      ['DECLARES', 'imports'],
      ['IMPORTS', 'imports'],
      ['DEFINES', 'calls'],
    ]);
  });

  it("an import inside a function is reached down DECLARES; an IMPORT's method by CONTAINS, else a declaring METHOD", async () => {
    const p = payload(
      [
        ...NODES,
        decl('m:run', 'METHOD', 'run', 'a.py'),
        decl('m:run2', 'METHOD', 'run2', 'a.py'),
        { id: 'imp:n', type: 'IMPORT', data: { file: 'a.py', range: '5:4-5:12', ...REV } },
        { id: 'imp:k', type: 'IMPORT', data: { file: 'a.py', range: '9:4-9:12', ...REV } },
      ],
      [
        ...EDGES,
        e('mod:a', 'DECLARES', 'm:run'),
        e('m:run', 'DECLARES', 'imp:n'),
        e('imp:n', 'IMPORTS', 's:c', resolved),
        e('mod:a', 'DECLARES', 'imp:k'),
        e('m:run2', 'CONTAINS', 'imp:k'),
      ],
    );
    const envelope = await ask(p, { from: 'mod:a', to: 'mod:c', layers: ['imports'] });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 4 });
    expect(pathsOf(envelope)[0]?.steps).toStrictEqual([
      step('DECLARES', 'mod:a', 'm:run', true, { layer: 'imports' }),
      step('DECLARES', 'm:run', 'imp:n', true, { layer: 'imports' }),
      step('IMPORTS', 'imp:n', 's:c', true, { layer: 'imports', status: 'resolved' }),
      step('DEFINES', 'mod:c', 's:c', false, { layer: 'imports' }),
    ]);
    expect(pathsOf(envelope)[0]?.nodes.map((x) => x.method)).toStrictEqual([
      null,
      'm:run',
      'm:run',
      null,
      null,
    ]);
    const k = await ask(p, { from: 'mod:a', to: 'imp:k', layers: ['imports'] });
    expect(pathsOf(k)[0]?.nodes.map((x) => x.method)).toStrictEqual([null, 'm:run2']);
    const a = await ask(p, { from: 'mod:a', to: 'imp:a', layers: ['imports'] });
    expect(pathsOf(a)[0]?.nodes.map((x) => x.method)).toStrictEqual([null, null]);
  });

  it('frontier kinds are read only under their layer: a base with no edge counts with inherits alone', async () => {
    const p = payload(
      [
        ...NODES,
        decl('m:iso', 'METHOD', 'iso'),
        {
          id: 't:T',
          type: 'TYPE_DECL',
          data: { name: 'T', file: 'b.py', range: '9:0-9:9', base_target_symbol: [''], ...REV },
        },
        sym('s:T', 'b.T'),
        { id: 'imp:t', type: 'IMPORT', data: { file: 'a.py', range: '6:0-6:9', ...REV } },
      ],
      [
        ...EDGES,
        e('t:T', 'DEFINES', 's:T'),
        e('mod:a', 'DECLARES', 'imp:t'),
        e('imp:t', 'IMPORTS', 's:T', resolved),
      ],
    );
    const imports = await ask(p, { from: 'mod:a', to: 'm:iso', layers: ['imports'] });
    expect(resultOf(imports)).toMatchObject({
      verdict: PATH_VERDICTS.complete,
      frontier: { total: 0, kinds: [] },
    });
    const both = await ask(p, { from: 'mod:a', to: 'm:iso', layers: ['imports', 'inherits'] });
    expect(frontierOf(both)).toStrictEqual({
      total: 1,
      kinds: [{ kind: 'base-no-edge', count: 1, sample: ['t:T'] }],
    });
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

describe('path_between: round two (review findings)', () => {
  it("every shortest path into to, through different parents; the nodes at to's depth are not expanded", async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:len1'), call('c:len2'), sym('s:len', 'builtins.len')],
      [
        ...CHAIN_EDGES,
        e('c:len1', 'IN_SCOPE', 'm:main'),
        e('c:len1', 'CALLS', 's:len', { status: 'external' }),
        e('c:len2', 'IN_SCOPE', 'm:main'),
        e('c:len2', 'CALLS', 's:len', { status: 'external' }),
      ],
    );
    const envelope = await ask(p, { from: 'm:main', to: 'builtins.len', paths: 10 });
    expect(pathsOf(envelope).map(idsOf)).toStrictEqual([
      ['m:main', 'c:len1', 's:len'],
      ['m:main', 'c:len2', 's:len'],
    ]);
    expect(resultOf(envelope)).toMatchObject({
      length: 2,
      searched: { visited: 6, depth: 2, cut: 'none' },
      frontier: { total: 0, kinds: [] },
    });
  });

  it('a node at max_depth with no step: no cut, nothing counted; one with a step: depth-limit', async () => {
    const p = payload([...CHAIN_NODES, decl('m:iso', 'METHOD', 'iso')], CHAIN_EDGES);
    expect(resultOf(await ask(p, { from: 'm:main', to: 'm:iso', max_depth: 6 }))).toMatchObject({
      verdict: PATH_VERDICTS.complete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 7, depth: 6, cut: 'none' },
    });
    expect(resultOf(await ask(p, { from: 'm:main', to: 'm:iso', max_depth: 3 }))).toMatchObject({
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'depth-limit', count: 1, sample: ['m:helper'] }] },
      searched: { visited: 4, depth: 3, cut: 'depth' },
    });
  });

  it('ALIAS_OF backward: one target is walked against its direction, two are not', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:alias', 'pkg.helper'), call('c:3')],
      [
        ...CHAIN_EDGES,
        e('s:alias', 'ALIAS_OF', 's:helper'),
        e('c:3', 'IN_SCOPE', 'm:leaf'),
        e('c:3', 'CALLS', 's:alias', resolved),
      ],
    );
    const back = await ask(p, { from: 'm:helper', to: 'm:leaf', direction: 'backward' });
    expect(pathsOf(back)[0]?.steps).toStrictEqual([
      step('DEFINES', 'm:helper', 's:helper', true),
      step('ALIAS_OF', 's:alias', 's:helper', false),
      step('CALLS', 'c:3', 's:alias', false, CALLS_STEP),
      step('IN_SCOPE', 'c:3', 'm:leaf', true),
    ]);
    const fork = payload(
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
    expect(
      resultOf(await ask(fork, { from: 'm:helper', to: 'm:main', direction: 'backward' })),
    ).toMatchObject({ found: false, verdict: PATH_VERDICTS.complete });
  });

  it('a SYMBOL a declaration defines takes no ALIAS_OF step (as followAliases)', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:alias', 'pkg.helper'), call('c:3'), decl('m:al', 'METHOD', 'al')],
      [
        ...CHAIN_EDGES,
        e('s:alias', 'ALIAS_OF', 's:helper'),
        e('m:al', 'DEFINES', 's:alias'),
        e('c:3', 'IN_SCOPE', 'm:leaf'),
        e('c:3', 'CALLS', 's:alias', resolved),
      ],
    );
    expect(resultOf(await ask(p, { from: 'm:leaf', to: 'm:helper' }))).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.complete,
    });
  });

  it('a call to a class or a value ends at a TYPE_DECL or MEMBER: callee-not-method', async () => {
    const p = payload(
      [
        ...CHAIN_NODES,
        decl('m:iso', 'METHOD', 'iso'),
        decl('t:K', 'TYPE_DECL', 'K'),
        decl('mem:v', 'MEMBER', 'v'),
        sym('s:K', 'a.K'),
        sym('s:v', 'a.v'),
        call('c:k'),
        call('c:v'),
      ],
      [
        ...CHAIN_EDGES,
        e('t:K', 'DEFINES', 's:K'),
        e('mem:v', 'DEFINES', 's:v'),
        e('c:k', 'IN_SCOPE', 'm:main'),
        e('c:k', 'CALLS', 's:K', resolved),
        e('c:v', 'IN_SCOPE', 'm:main'),
        e('c:v', 'CALLS', 's:v', resolved),
      ],
    );
    expect(resultOf(await ask(p, { from: 'm:main', to: 'm:iso' }))).toMatchObject({
      verdict: PATH_VERDICTS.frontier,
      frontier: {
        total: 2,
        kinds: [{ kind: 'callee-not-method', count: 2, sample: ['t:K', 'mem:v'] }],
      },
    });
  });

  it('an fqn through an alias no declaration ends names the SYMBOL the alias walk ends on', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:a', 'pkg.x'), sym('s:b', 'ext.y')],
      [...CHAIN_EDGES, e('s:a', 'ALIAS_OF', 's:b')],
    );
    expect(resultOf(await ask(p, { from: 'pkg.x', to: 'm:main' }))['from']).toMatchObject({
      id: 's:b',
      label: 'SYMBOL',
    });
  });

  it('each endpoint is resolved on its own: to is shown when from names nothing', async () => {
    const r = resultOf(await ask(CHAIN, { from: 'nope', to: 'm:leaf' }));
    expect([r['from'], r['to']]).toStrictEqual([
      null,
      node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
    ]);
  });
});

// Sprint 90k sabotage follow-ups (the sabotage rule): three mutants of path.ts survived the frozen tests.
describe('path_between: sabotage follow-ups', () => {
  it('a stale node on two returned paths is named once (M2)', async () => {
    const nodes = [...CHAIN_NODES, call('c:1b')].map((n) =>
      n.id === 'm:helper' ? { ...n, data: { ...n.data, status: 'stale' } } : n,
    );
    const p = payload(nodes, [
      ...CHAIN_EDGES,
      e('c:1b', 'IN_SCOPE', 'm:main'),
      e('c:1b', 'CALLS', 's:helper', resolved),
    ]);
    const envelope = await ask(p, { from: 'm:main', to: 'm:helper', paths: 2 });
    expect(pathsOf(envelope)).toHaveLength(2);
    expect(envelope).toMatchObject({ partial: true, stale_nodes: ['m:helper'] });
  });

  it('paths 2 carries the shortest note (M26)', async () => {
    const envelope = await ask(CHAIN, { from: 'm:main', to: 'm:leaf', paths: 2 });
    expect(resultOf(envelope)['notes']).toStrictEqual([PATH_NOTES.shortest]);
  });

  it('to found at max_depth, with a step left from it: no cut, no depth-limit (M32)', async () => {
    const envelope = await ask(CHAIN, { from: 'm:main', to: 'm:helper', max_depth: 3 });
    expect(resultOf(envelope)).toMatchObject({
      found: true,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 4, depth: 3, cut: 'none' },
    });
  });

  it('an endpoint matching a SYMBOL with a declaration stands for it; without one, the SYMBOL (decision 292)', async () => {
    const p = payload(
      [...CHAIN_NODES, sym('s:len', 'builtins.len'), call('c:len')],
      [
        ...CHAIN_EDGES,
        e('c:len', 'IN_SCOPE', 'm:leaf'),
        e('c:len', 'CALLS', 's:len', { status: 'external' }),
      ],
    );
    const r = resultOf(await ask(p, { from: 's:main', to: 's:len' }));
    expect([r['from'], r['to']]).toMatchObject([
      { id: 'm:main', label: 'METHOD' },
      { id: 's:len', label: 'SYMBOL' },
    ]);
    expect(r).toMatchObject({ found: true, length: 8 });
  });
});

// ---------------------------------------------------------------------------------------------
// Sprint 90l: the reach mode (impact_of_change; controller decisions 283, 293) and R1's
// depth-limit rule in both modes. Expected values are traced by hand through STEP_TABLE and the
// breadth-first order of path.ts's doc (steps 0 to 5 and R1 to R6), never from running code.
// ---------------------------------------------------------------------------------------------

// I2 (decision 359): these suites pin the rows view, so the helper asks for it.
const reach = (p: GraphPayload, args: PathArgs): Promise<Envelope> =>
  pathBetween(
    sourceOf(() => Promise.resolve(p)),
    { view: 'rows', ...args },
  );
const row = (
  n: ReturnType<typeof node>,
  distance: number,
  via: StepView,
  certain = true,
): Record<string, unknown> => ({ ...n, distance, via, certain });
function rowsOf(envelope: Envelope): Record<string, unknown>[] {
  const rows = resultOf(envelope)['rows'];
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('rows is not a row list');
  return rows;
}
const rowIds = (envelope: Envelope): unknown[] => rowsOf(envelope).map((r) => r['id']);

// Who reaches leaf, backward over calls: leaf's SYMBOL, the call c:2 to it, helper that holds
// c:2, helper's SYMBOL, c:1, main, main's SYMBOL. Nothing calls main.
const LEAF_CALLERS = [
  row(
    node('s:leaf', 'SYMBOL', null, null, null, null),
    1,
    step('DEFINES', 'm:leaf', 's:leaf', true),
  ),
  row(
    node('c:2', 'CALL', null, 'm:helper', '3:4-3:10'),
    2,
    step('CALLS', 'c:2', 's:leaf', false, CALLS_STEP),
  ),
  row(
    node('m:helper', 'METHOD', 'helper', 'm:helper', '6:0-9:0'),
    3,
    step('IN_SCOPE', 'c:2', 'm:helper', true),
  ),
  row(
    node('s:helper', 'SYMBOL', null, null, null, null),
    4,
    step('DEFINES', 'm:helper', 's:helper', true),
  ),
  row(
    node('c:1', 'CALL', null, 'm:main', '3:4-3:10'),
    5,
    step('CALLS', 'c:1', 's:helper', false, CALLS_STEP),
  ),
  row(
    node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
    6,
    step('IN_SCOPE', 'c:1', 'm:main', true),
  ),
  row(
    node('s:main', 'SYMBOL', null, null, null, null),
    7,
    step('DEFINES', 'm:main', 's:main', true),
  ),
];

describe('path_between reach mode (sprint 90l): the answer', () => {
  it('who reaches leaf over calls: every node by distance, each with via and certain, complete', async () => {
    expect(await reach(CHAIN, { from: 'm:leaf', layers: ['calls'] })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        mode: 'reach',
        from: node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
        layers: ['calls'],
        direction: 'backward',
        max_depth: 40,
        complete: true,
        verdict: PATH_VERDICTS.reachComplete,
        total: 7,
        offset: 0,
        rows: LEAF_CALLERS,
        frontier: { total: 0, kinds: [] },
        searched: { visited: 8, depth: 7, cut: 'none' },
        notes: [PATH_NOTES.reach],
      },
    });
  });

  it('the defaults: backward over calls and imports (no DECLARES or IMPORTS here, so the same rows)', async () => {
    const envelope = await reach(CHAIN, { from: 'm:leaf' });
    expect(resultOf(envelope)).toMatchObject({
      mode: 'reach',
      layers: ['calls', 'imports'],
      direction: 'backward',
      max_depth: 40,
      complete: true,
      total: 7,
    });
    // DEFINES is in both layers: its layer is the first admitted row's, calls.
    expect(rowsOf(envelope)).toStrictEqual(LEAF_CALLERS);
  });

  it('forward: what main reaches, down the call chain', async () => {
    const envelope = await reach(CHAIN, {
      from: 'm:main',
      layers: ['calls'],
      direction: 'forward',
    });
    expect(rowIds(envelope)).toStrictEqual([
      'c:1',
      's:helper',
      'm:helper',
      'c:2',
      's:leaf',
      'm:leaf',
    ]);
    expect(rowsOf(envelope)[0]).toStrictEqual(
      row(
        node('c:1', 'CALL', null, 'm:main', '3:4-3:10'),
        1,
        step('IN_SCOPE', 'c:1', 'm:main', false),
      ),
    );
    expect(resultOf(envelope)).toMatchObject({
      direction: 'forward',
      complete: true,
      searched: { visited: 7, depth: 6, cut: 'none' },
    });
  });

  it('an fqn from names its declaration (decision 292), as path mode does', async () => {
    const envelope = await reach(CHAIN, { from: 'a.leaf', layers: ['calls'] });
    expect(resultOf(envelope)['from']).toStrictEqual(
      node('m:leaf', 'METHOD', 'leaf', 'm:leaf', '10:0-12:0'),
    );
    expect(rowIds(envelope)).toStrictEqual(LEAF_CALLERS.map((r) => r['id']));
  });

  it('a from that names nothing: noFrom, never complete, nothing searched', async () => {
    expect(resultOf(await reach(CHAIN, { from: 'nope' }))).toStrictEqual({
      mode: 'reach',
      from: null,
      layers: ['calls', 'imports'],
      direction: 'backward',
      max_depth: 40,
      complete: false,
      verdict: PATH_VERDICTS.noFrom,
      total: 0,
      offset: 0,
      rows: [],
      frontier: { total: 0, kinds: [] },
      searched: { visited: 0, depth: 0, cut: 'none' },
      notes: [PATH_NOTES.reach],
    });
  });

  it('step 7 notes come before the reach note', async () => {
    const envelope = await reach(CHAIN, { from: 'm:leaf', layers: ['calls', 'dfg'] });
    expect(resultOf(envelope)['notes']).toStrictEqual([
      PATH_NOTES.dfg,
      PATH_NOTES.noReturn,
      PATH_NOTES.reach,
    ]);
  });

  it('within a depth, rows keep visit order (by the next node id, not payload order); via is the first step', async () => {
    // helper is called by c:9 and c:3, both in main: c:9's edges come first in the payload.
    const p = payload(
      [...CHAIN_NODES, call('c:9'), call('c:3')],
      [
        e('c:9', 'IN_SCOPE', 'm:main'),
        e('c:9', 'CALLS', 's:helper', resolved),
        ...CHAIN_EDGES,
        e('c:3', 'IN_SCOPE', 'm:main'),
        e('c:3', 'CALLS', 's:helper', resolved),
      ],
    );
    const envelope = await reach(p, { from: 'm:helper', layers: ['calls'] });
    expect(rowIds(envelope)).toStrictEqual(['s:helper', 'c:1', 'c:3', 'c:9', 'm:main', 's:main']);
    // main is first visited from c:1, the first call expanded at depth 2.
    expect(rowsOf(envelope)[4]).toStrictEqual(
      row(
        node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
        3,
        step('IN_SCOPE', 'c:1', 'm:main', true),
      ),
    );
  });
});

describe('path_between reach mode (sprint 90l): certain', () => {
  // helper is called by c:amb in main (ambiguous: helper or alt) and by c:m in mid (resolved); mid
  // is called by c:1 in main. So main is reached first through the ambiguous call (distance 3) and
  // also, at distance 6, through resolved calls only.
  const NODES: Node[] = [
    fileNode('a.py'),
    decl('m:main', 'METHOD', 'main', 'a.py', '1:0-5:0'),
    decl('m:mid', 'METHOD', 'mid', 'a.py', '13:0-15:0'),
    decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
    decl('m:alt', 'METHOD', 'alt', 'a.py', '16:0-18:0'),
    sym('s:main', 'a.main'),
    sym('s:mid', 'a.mid'),
    sym('s:helper', 'a.helper'),
    sym('s:alt', 'a.alt'),
    call('c:1'),
    call('c:amb'),
    call('c:m'),
  ];
  const AMBIGUOUS = { status: 'ambiguous' };
  const EDGES: Edge[] = [
    e('m:main', 'DEFINES', 's:main'),
    e('m:mid', 'DEFINES', 's:mid'),
    e('m:helper', 'DEFINES', 's:helper'),
    e('m:alt', 'DEFINES', 's:alt'),
    e('c:1', 'IN_SCOPE', 'm:main'),
    e('c:1', 'CALLS', 's:mid', resolved),
    e('c:amb', 'IN_SCOPE', 'm:main'),
    e('c:amb', 'CALLS', 's:helper', AMBIGUOUS),
    e('c:amb', 'CALLS', 's:alt', AMBIGUOUS),
    e('c:m', 'IN_SCOPE', 'm:mid'),
    e('c:m', 'CALLS', 's:helper', resolved),
  ];
  const P = payload(NODES, EDGES);

  it('a node reached only through an ambiguous call is not certain; one a longer resolved route reaches is', async () => {
    const envelope = await reach(P, { from: 'm:helper', layers: ['calls'] });
    expect(rowsOf(envelope)).toStrictEqual([
      row(
        node('s:helper', 'SYMBOL', null, null, null, null),
        1,
        step('DEFINES', 'm:helper', 's:helper', true),
      ),
      row(
        node('c:amb', 'CALL', null, 'm:main', '3:4-3:10'),
        2,
        step('CALLS', 'c:amb', 's:helper', false, {
          status: 'ambiguous',
          alternatives: 2,
          crossing: 'call',
        }),
        false,
      ),
      row(
        node('c:m', 'CALL', null, 'm:mid', '3:4-3:10'),
        2,
        step('CALLS', 'c:m', 's:helper', false, CALLS_STEP),
      ),
      row(
        node('m:main', 'METHOD', 'main', 'm:main', '1:0-5:0'),
        3,
        step('IN_SCOPE', 'c:amb', 'm:main', true),
      ),
      row(
        node('m:mid', 'METHOD', 'mid', 'm:mid', '13:0-15:0'),
        3,
        step('IN_SCOPE', 'c:m', 'm:mid', true),
      ),
      row(
        node('s:main', 'SYMBOL', null, null, null, null),
        4,
        step('DEFINES', 'm:main', 's:main', true),
      ),
      row(
        node('s:mid', 'SYMBOL', null, null, null, null),
        4,
        step('DEFINES', 'm:mid', 's:mid', true),
      ),
      row(
        node('c:1', 'CALL', null, 'm:main', '3:4-3:10'),
        5,
        step('CALLS', 'c:1', 's:mid', false, CALLS_STEP),
      ),
    ]);
    expect(resultOf(envelope)).toMatchObject({ complete: true, total: 8 });
  });

  it('certain looks only within max_depth: at 5 the resolved route to main (6 steps) is too long', async () => {
    const envelope = await reach(P, { from: 'm:helper', layers: ['calls'], max_depth: 5 });
    const main = rowsOf(envelope).find((r) => r['id'] === 'm:main');
    expect(main).toMatchObject({ distance: 3, certain: false });
    expect(rowsOf(envelope).find((r) => r['id'] === 'm:mid')).toMatchObject({ certain: true });
  });

  it('with no ambiguous step anywhere, every row is certain', async () => {
    const envelope = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'] });
    expect(rowsOf(envelope).map((r) => r['certain'])).toStrictEqual(
      Array.from({ length: 7 }, () => true),
    );
  });
});

describe('path_between reach mode (sprint 90l): completeness and the frontier', () => {
  it('a lower bound is never complete: a call to a symbol no declaration defines', async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:ext'), sym('s:ext', 'lib.ext')],
      [
        ...CHAIN_EDGES,
        e('c:ext', 'IN_SCOPE', 'm:main'),
        e('c:ext', 'CALLS', 's:ext', { status: 'external' }),
      ],
    );
    const envelope = await reach(p, { from: 'm:main', layers: ['calls'], direction: 'forward' });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: {
        total: 1,
        kinds: [{ kind: 'symbol-no-declaration', count: 1, sample: ['s:ext'] }],
      },
    });
    expect(JSON.stringify(envelope)).not.toContain('unreachable');
  });

  it('a max_depth node keeps its other kinds: a call with no edge is call-no-edge, not depth-limit', async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:none')],
      [...CHAIN_EDGES, e('c:none', 'IN_SCOPE', 'm:main')],
    );
    const envelope = await reach(p, {
      from: 'm:main',
      layers: ['calls'],
      direction: 'forward',
      max_depth: 1,
    });
    expect(rowIds(envelope)).toStrictEqual(['c:1', 'c:none']);
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: {
        total: 2,
        kinds: [
          { kind: 'call-no-edge', count: 1, sample: ['c:none'] },
          { kind: 'depth-limit', count: 1, sample: ['c:1'] },
        ],
      },
      searched: { visited: 3, depth: 1, cut: 'depth' },
    });
  });

  it('rows are the nodes visited before the budget cut, and the answer is a lower bound', async () => {
    // A star: PATH_MAX_VISITED calls into helper; backward from helper, the budget stops the search.
    const calls = Array.from(
      { length: PATH_MAX_VISITED },
      (_, i) => `c:${String(i).padStart(6, '0')}`,
    );
    const p = payload(
      [...CHAIN_NODES, ...calls.map((id) => call(id))],
      [...CHAIN_EDGES, ...calls.map((id) => e(id, 'CALLS', 's:helper', resolved))],
    );
    const envelope = await reach(p, { from: 'm:helper', layers: ['calls'], limit: 1 });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      total: PATH_MAX_VISITED - 1,
      searched: { visited: PATH_MAX_VISITED, cut: 'budget' },
    });
    // 250,000 nodes: under a second locally, 3 to 7 s on CI under coverage (sprint 92a), past the
    // 5 s default.
  }, 60_000);
});

describe('R1, decision 293: depth-limit only for a step to a node not visited (both modes)', () => {
  // mod:x declares f and g (imports: DECLARES down from a module, and up from a declaration).
  const DECL_NODES: Node[] = [
    fileNode('a.py'),
    decl('mod:x', 'MODULE', 'x', 'a.py', '1:0-30:0'),
    decl('m:f', 'METHOD', 'f', 'a.py', '1:0-2:0'),
    decl('m:g', 'METHOD', 'g', 'a.py', '3:0-4:0'),
  ];
  const DECL = payload(DECL_NODES, [e('mod:x', 'DECLARES', 'm:f'), e('mod:x', 'DECLARES', 'm:g')]);
  const IMPORTS_STEP = { layer: 'imports' };

  // Decision 296 (sprint 90l fix round): reach mode walks DECLARES one way only, down from a
  // container to its members forward (dependencies), up from a member to its container backward
  // (dependents). The cases that walked up and then down to a sibling were replaced.
  it('imports reach backward from f: its module x, never its sibling g; complete (decision 296)', async () => {
    const envelope = await reach(DECL, { from: 'm:f', layers: ['imports'] });
    expect(resultOf(envelope)).toMatchObject({
      complete: true,
      verdict: PATH_VERDICTS.reachComplete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 2, depth: 1, cut: 'none' },
      rows: [
        row(
          node('mod:x', 'MODULE', 'x', null, '1:0-30:0'),
          1,
          step('DECLARES', 'mod:x', 'm:f', false, IMPORTS_STEP),
        ),
      ],
    });
  });

  it('imports reach forward: x reaches its members; f reaches nothing (never up to x)', async () => {
    const down = await reach(DECL, { from: 'mod:x', layers: ['imports'], direction: 'forward' });
    expect(rowsOf(down)).toStrictEqual([
      row(
        node('m:f', 'METHOD', 'f', 'm:f', '1:0-2:0'),
        1,
        step('DECLARES', 'mod:x', 'm:f', true, IMPORTS_STEP),
      ),
      row(
        node('m:g', 'METHOD', 'g', 'm:g', '3:0-4:0'),
        1,
        step('DECLARES', 'mod:x', 'm:g', true, IMPORTS_STEP),
      ),
    ]);
    const up = await reach(DECL, { from: 'm:f', layers: ['imports'], direction: 'forward' });
    expect(resultOf(up)).toMatchObject({
      complete: true,
      total: 0,
      rows: [],
      searched: { visited: 1, depth: 0, cut: 'none' },
    });
  });

  // main calls mid (c:1) and helper (c:h); mid calls helper (c:m). Backward from helper over calls:
  // s:helper 1; c:h, c:m 2; main, mid 3; s:main, s:mid 4; c:1 5, whose only step is back to main.
  const CALLERS_NODES: Node[] = [
    fileNode('a.py'),
    decl('m:main', 'METHOD', 'main', 'a.py', '1:0-5:0'),
    decl('m:mid', 'METHOD', 'mid', 'a.py', '13:0-15:0'),
    decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
    decl('m:iso', 'METHOD', 'iso', 'a.py', '20:0-21:0'),
    sym('s:main', 'a.main'),
    sym('s:mid', 'a.mid'),
    sym('s:helper', 'a.helper'),
    call('c:1'),
    call('c:h'),
    call('c:m'),
  ];
  const CALLERS = payload(CALLERS_NODES, [
    e('m:main', 'DEFINES', 's:main'),
    e('m:mid', 'DEFINES', 's:mid'),
    e('m:helper', 'DEFINES', 's:helper'),
    e('c:1', 'IN_SCOPE', 'm:main'),
    e('c:1', 'CALLS', 's:mid', resolved),
    e('c:h', 'IN_SCOPE', 'm:main'),
    e('c:h', 'CALLS', 's:helper', resolved),
    e('c:m', 'IN_SCOPE', 'm:mid'),
    e('c:m', 'CALLS', 's:helper', resolved),
  ]);

  it('reach: c:1 at max_depth 5 steps only to main, visited: complete', async () => {
    const envelope = await reach(CALLERS, { from: 'm:helper', layers: ['calls'], max_depth: 5 });
    expect(rowIds(envelope)).toStrictEqual([
      's:helper',
      'c:h',
      'c:m',
      'm:main',
      'm:mid',
      's:main',
      's:mid',
      'c:1',
    ]);
    expect(resultOf(envelope)).toMatchObject({
      complete: true,
      verdict: PATH_VERDICTS.reachComplete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 9, depth: 5, cut: 'none' },
    });
  });

  it('reach: at max_depth 4, s:mid has a step to c:1, not visited: depth-limit (s:main has no step)', async () => {
    const envelope = await reach(CALLERS, { from: 'm:helper', layers: ['calls'], max_depth: 4 });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: { total: 1, kinds: [{ kind: 'depth-limit', count: 1, sample: ['s:mid'] }] },
      searched: { visited: 8, depth: 4, cut: 'depth' },
    });
  });

  it('path mode: the same search toward iso; at max_depth 5 no depth-limit, the complete verdict', async () => {
    const envelope = await ask(CALLERS, {
      from: 'm:helper',
      to: 'm:iso',
      direction: 'backward',
      max_depth: 5,
    });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.complete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 9, depth: 5, cut: 'none' },
    });
  });

  it('path mode: at max_depth 4, s:mid is depth-limit and the verdict names the frontier', async () => {
    const envelope = await ask(CALLERS, {
      from: 'm:helper',
      to: 'm:iso',
      direction: 'backward',
      max_depth: 4,
    });
    expect(resultOf(envelope)).toMatchObject({
      found: false,
      verdict: PATH_VERDICTS.frontier,
      frontier: { total: 1, kinds: [{ kind: 'depth-limit', count: 1, sample: ['s:mid'] }] },
      searched: { visited: 8, depth: 4, cut: 'depth' },
    });
  });

  it('path mode, imports: g at max_depth steps only back to x: no depth-limit', async () => {
    const p = payload(
      [...DECL_NODES, decl('m:iso', 'METHOD', 'iso', 'a.py', '20:0-21:0')],
      DECL.edges,
    );
    const envelope = await ask(p, { from: 'm:f', to: 'm:iso', layers: ['imports'], max_depth: 2 });
    expect(resultOf(envelope)).toMatchObject({
      verdict: PATH_VERDICTS.complete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 3, depth: 2, cut: 'none' },
    });
  });
});

describe('path_between reach mode (sprint 90l): pages, cursors, stale rows and refused arguments', () => {
  it('pages by limit: the cursor carries on where the page ended, and the last page has none', async () => {
    const first = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'], limit: 3 });
    expect(rowIds(first)).toStrictEqual(['s:leaf', 'c:2', 'm:helper']);
    expect(first).toMatchObject({ truncated: true });
    expect(resultOf(first)).toMatchObject({ total: 7, offset: 0 });
    const cursor = first.cursor;
    if (typeof cursor !== 'string') throw new Error('no cursor');
    const second = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'], limit: 3, cursor });
    expect(rowIds(second)).toStrictEqual(['s:helper', 'c:1', 'm:main']);
    expect(resultOf(second)).toMatchObject({ total: 7, offset: 3 });
    const next = second.cursor;
    if (typeof next !== 'string') throw new Error('no second cursor');
    const last = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'], limit: 3, cursor: next });
    expect(rowIds(last)).toStrictEqual(['s:main']);
    expect(last).toMatchObject({ truncated: false, cursor: null });
    // The frontier, searched and the verdict are the whole answer's on every page.
    expect(resultOf(last)).toMatchObject({ complete: true, offset: 6, searched: { visited: 8 } });
  });

  it('the default limit is 50: 60 callers give 50 rows and a cursor', async () => {
    const calls = Array.from({ length: 59 }, (_, i) => `c:x${String(i).padStart(2, '0')}`);
    const p = payload(
      [...CHAIN_NODES, ...calls.map((id) => call(id))],
      [...CHAIN_EDGES, ...calls.map((id) => e(id, 'CALLS', 's:leaf', resolved))],
    );
    // Backward from s:leaf's declaration: s:leaf, then c:2 and the 59 calls, then helper and on.
    const envelope = await reach(p, { from: 'm:leaf', layers: ['calls'] });
    expect(rowsOf(envelope)).toHaveLength(50);
    expect(resultOf(envelope)).toMatchObject({ total: 66 });
    expect(envelope.truncated).toBe(true);
  });

  it('a cursor from other arguments (layers, direction or max_depth) is cursor-invalid', async () => {
    const first = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'], limit: 2 });
    const cursor = first.cursor ?? '';
    for (const other of [
      { layers: ['calls', 'imports'] as const },
      { layers: ['calls'] as const, direction: 'forward' as const },
      { layers: ['calls'] as const, max_depth: 39 },
      { layers: ['calls'] as const, from: 'm:helper' },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one case after another
      const envelope = await reach(CHAIN, { from: 'm:leaf', limit: 2, cursor, ...other });
      expect(envelope).toMatchObject({ result: null, error: { code: 'cursor-invalid' } });
    }
  });

  it('a cursor over rows that changed is cursor-stale', async () => {
    const first = await reach(CHAIN, { from: 'm:leaf', layers: ['calls'], limit: 2 });
    const p = payload(
      [...CHAIN_NODES, call('c:new')],
      [...CHAIN_EDGES, e('c:new', 'CALLS', 's:leaf', resolved)],
    );
    const envelope = await reach(p, {
      from: 'm:leaf',
      layers: ['calls'],
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(envelope).toMatchObject({ result: null, error: { code: 'cursor-stale' } });
  });

  it("stale_nodes are the page's stale rows only, in row order", async () => {
    const nodes = CHAIN_NODES.map((n) =>
      // Round two: from (m:leaf) is stale too, and is no row, so never in stale_nodes.
      n.id === 'm:helper' || n.id === 'm:main' || n.id === 'm:leaf'
        ? { ...n, data: { ...n.data, status: 'stale' } }
        : n,
    );
    const p = payload(nodes, CHAIN_EDGES);
    const first = await reach(p, { from: 'm:leaf', layers: ['calls'], limit: 2 });
    expect(first.stale_nodes).toStrictEqual([]);
    const all = await reach(p, { from: 'm:leaf', layers: ['calls'] });
    expect(all).toMatchObject({ partial: true, stale_nodes: ['m:helper', 'm:main'] });
  });

  it.each([
    ['paths without to', { from: 'm:leaf', paths: 2 }, PATH_INVALID.pathsInReach],
    ['limit with to', { from: 'm:leaf', to: 'm:main', limit: 5 }, PATH_INVALID.pagingInPath],
    ['cursor with to', { from: 'm:leaf', to: 'm:main', cursor: 'x' }, PATH_INVALID.pagingInPath],
  ] as const)(
    '%s: invalid-arguments under the status, and nothing is read',
    async (_w, args, message) => {
      let reads = 0;
      const s = sourceOf(
        () => {
          reads += 1;
          return Promise.resolve(CHAIN);
        },
        { state: 'indexing' },
      );
      expect(await pathBetween(s, args)).toStrictEqual({
        status: 'indexing',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: null,
        error: { code: 'invalid-arguments', message },
      });
      expect(reads).toBe(0);
    },
  );

  it('a rejected read and a null read answer as path mode does', async () => {
    expect(
      await pathBetween(
        sourceOf(() => Promise.reject(new Error('boom'))),
        { from: 'a' },
      ),
    ).toMatchObject({
      error: { code: 'read-failed', message: 'boom' },
    });
    expect(
      await pathBetween(
        sourceOf(() => Promise.resolve(null), { state: 'starting' }),
        { from: 'a' },
      ),
    ).toMatchObject({
      status: 'starting',
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
  });
});

// Round two (RED review, two reviewers): what the first round's cases let a wrong implementation pass.
describe('path_between reach mode (sprint 90l): round two', () => {
  it('R1 reads only steps: an edge that is no step in these layers and direction never counts', async () => {
    // g also DEFINES s:g (a forward imports walk takes DEFINES only from a SYMBOL) and holds c:z
    // (IN_SCOPE is a calls edge): neither is a step of a forward imports walk.
    const p = payload(
      [
        fileNode('a.py'),
        decl('mod:x', 'MODULE', 'x', 'a.py', '1:0-30:0'),
        decl('m:f', 'METHOD', 'f', 'a.py', '1:0-2:0'),
        decl('m:g', 'METHOD', 'g', 'a.py', '3:0-4:0'),
        decl('m:iso', 'METHOD', 'iso', 'a.py', '20:0-21:0'),
        sym('s:g', 'a.g'),
        call('c:z'),
      ],
      [
        e('mod:x', 'DECLARES', 'm:f'),
        e('mod:x', 'DECLARES', 'm:g'),
        e('m:g', 'DEFINES', 's:g'),
        e('c:z', 'IN_SCOPE', 'm:g'),
      ],
    );
    // Decision 296: the reach walk goes down from x (f and g at depth 1, max_depth 1); g's DEFINES
    // is a backward step only and IN_SCOPE is a calls edge. Path mode keeps the 90k walk from f.
    expect(
      resultOf(
        await reach(p, { from: 'mod:x', layers: ['imports'], direction: 'forward', max_depth: 1 }),
      ),
    ).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 3, depth: 1, cut: 'none' },
    });
    const args = { from: 'm:f', layers: ['imports'], direction: 'forward', max_depth: 2 } as const;
    expect(resultOf(await ask(p, { ...args, to: 'm:iso' }))).toMatchObject({
      verdict: PATH_VERDICTS.complete,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 3, depth: 2, cut: 'none' },
    });
  });

  it('R1: two max_depth nodes that step only to each other are not depth-limit (both modes)', async () => {
    // Decision 298 refuses cfg in reach mode, so the loop is dfg: p reaches st:1 and st:2 (depth 1),
    // which reach each other (a loop-carried definition) and nothing else. Reach backward follows
    // REACHING_DEF along (decision 296: the use depends on the definition); path mode forward does.
    const p = payload(
      [
        fileNode('a.py'),
        tier('p', 'PARAM'),
        tier('st:1', 'STATEMENT'),
        tier('st:2', 'STATEMENT'),
        tier('st:iso', 'STATEMENT'),
      ],
      [
        e('p', 'REACHING_DEF', 'st:1', { variable: 'v' }),
        e('p', 'REACHING_DEF', 'st:2', { variable: 'v' }),
        e('st:1', 'REACHING_DEF', 'st:2', { variable: 'v' }),
        e('st:2', 'REACHING_DEF', 'st:1', { variable: 'v' }),
      ],
    );
    const reached = await reach(p, { from: 'p', layers: ['dfg'], max_depth: 1 });
    expect(rowIds(reached)).toStrictEqual(['st:1', 'st:2']);
    expect(resultOf(reached)).toMatchObject({
      direction: 'backward',
      complete: true,
      frontier: { total: 0, kinds: [] },
      searched: { visited: 3, depth: 1, cut: 'none' },
    });
    expect(
      resultOf(await ask(p, { from: 'p', to: 'st:iso', layers: ['dfg'], max_depth: 1 })),
    ).toMatchObject({
      verdict: PATH_VERDICTS.complete,
      searched: { cut: 'none' },
    });
  });

  it('R1: two max_depth nodes stepping to the same node not visited are both depth-limit', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
        decl('m:mid', 'METHOD', 'mid', 'a.py', '13:0-15:0'),
        sym('s:helper', 'a.helper'),
        call('c:h'),
        call('c:m'),
      ],
      [
        e('m:helper', 'DEFINES', 's:helper'),
        e('c:h', 'CALLS', 's:helper', resolved),
        e('c:m', 'CALLS', 's:helper', resolved),
        e('c:h', 'IN_SCOPE', 'm:mid'),
        e('c:m', 'IN_SCOPE', 'm:mid'),
      ],
    );
    expect(
      resultOf(await reach(p, { from: 'm:helper', layers: ['calls'], max_depth: 2 })),
    ).toMatchObject({
      complete: false,
      frontier: { total: 2, kinds: [{ kind: 'depth-limit', count: 2, sample: ['c:h', 'c:m'] }] },
      searched: { visited: 4, depth: 2, cut: 'depth' },
    });
  });

  it('R1 counts an ambiguous CALLS step: a call whose only targets are ambiguous is depth-limit', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:main', 'METHOD', 'main', 'a.py', '1:0-5:0'),
        decl('m:mid', 'METHOD', 'mid', 'a.py', '13:0-15:0'),
        decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
        sym('s:mid', 'a.mid'),
        sym('s:helper', 'a.helper'),
        call('c:1'),
        call('c:amb'),
      ],
      [
        e('m:mid', 'DEFINES', 's:mid'),
        e('m:helper', 'DEFINES', 's:helper'),
        e('c:1', 'IN_SCOPE', 'm:main'),
        e('c:1', 'CALLS', 's:mid', resolved),
        e('c:amb', 'IN_SCOPE', 'm:main'),
        e('c:amb', 'CALLS', 's:helper', { status: 'ambiguous' }),
      ],
    );
    const envelope = await reach(p, {
      from: 'm:main',
      layers: ['calls'],
      direction: 'forward',
      max_depth: 1,
    });
    expect(rowIds(envelope)).toStrictEqual(['c:1', 'c:amb']);
    expect(resultOf(envelope)).toMatchObject({
      frontier: {
        total: 2,
        kinds: [{ kind: 'depth-limit', count: 2, sample: ['c:1', 'c:amb'] }],
      },
      searched: { visited: 3, depth: 1, cut: 'depth' },
    });
  });

  it('a node that is depth-limit keeps its other kinds (an ambiguous alias at max_depth)', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:x', 'METHOD', 'x', 'a.py', '1:0-2:0'),
        sym('s:a', 'a.x'),
        sym('s:t1', 'p.t1'),
        sym('s:t2', 'p.t2'),
        call('c:k'),
      ],
      [
        e('m:x', 'DEFINES', 's:a'),
        e('s:a', 'ALIAS_OF', 's:t1'),
        e('s:a', 'ALIAS_OF', 's:t2'),
        e('c:k', 'CALLS', 's:a', resolved),
      ],
    );
    expect(
      resultOf(await reach(p, { from: 'm:x', layers: ['calls'], max_depth: 1 })),
    ).toMatchObject({
      complete: false,
      frontier: {
        total: 2,
        kinds: [
          { kind: 'alias-ambiguous', count: 1, sample: ['s:a'] },
          { kind: 'depth-limit', count: 1, sample: ['s:a'] },
        ],
      },
    });
  });

  it('certain skips every ambiguous edge, not only CALLS: an ambiguous IMPORTS edge', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        fileNode('b.py'),
        decl('mod:a', 'MODULE', 'a', 'a.py'),
        decl('mod:b', 'MODULE', 'b', 'b.py'),
        decl('m:bh', 'METHOD', 'helper', 'b.py'),
        sym('s:bh', 'b.helper'),
        { id: 'imp:a', type: 'IMPORT', data: { file: 'a.py', range: '1:0-1:20', ...REV } },
      ],
      [
        e('mod:a', 'DECLARES', 'imp:a'),
        e('imp:a', 'IMPORTS', 's:bh', { status: 'ambiguous' }),
        e('m:bh', 'DEFINES', 's:bh'),
        e('mod:b', 'DECLARES', 'm:bh'),
      ],
    );
    const envelope = await reach(p, { from: 'm:bh', layers: ['imports'] });
    expect(rowsOf(envelope).map((r) => [r['id'], r['distance'], r['certain']])).toStrictEqual([
      ['mod:b', 1, true],
      ['s:bh', 1, true],
      ['imp:a', 2, false],
      ['mod:a', 3, false],
    ]);
  });

  it('the cursor args are the chosen layers in PATH_LAYERS order with the defaults, never limit', async () => {
    const first = await reach(CHAIN, { from: 'm:leaf', limit: 2 });
    const cursor = first.cursor;
    if (typeof cursor !== 'string') throw new Error('no cursor');
    for (const same of [
      { limit: 3 },
      { layers: ['imports', 'calls', 'calls'] as const, limit: 2 },
      { direction: 'backward' as const, max_depth: 40, limit: 2 },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one case after another
      const envelope = await reach(CHAIN, { from: 'm:leaf', cursor, ...same });
      expect(envelope.error).toBeUndefined();
      expect(resultOf(envelope)['offset']).toBe(2);
      expect(rowIds(envelope)[0]).toBe('m:helper');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The sprint 90l fix round: controller decisions 296 (reach follows one dependency direction per
// row: backward dependents, forward dependencies), 298 (cfg refused in reach mode; never complete
// while the graph is not ready or holds stale code) and 299 (unlinked sites that could be
// dependents are counted). Expected values are traced from those rules, never from running code.
// ---------------------------------------------------------------------------------------------

// I2 (Q4): the verdict names the first cause; the retired reachNotReady named none.
const notComplete = (verdict: string) => ({
  complete: false,
  verdict,
  frontier: { total: 0, kinds: [] },
});
const CFG_REFUSED =
  'cfg is execution order, not dependence: for impact use cdg and dfg (cfg works with to)';
const importNode = (id: string, file: string, extra: Record<string, unknown> = {}): Node => ({
  id,
  type: 'IMPORT',
  data: { file, range: '1:0-1:8', ...REV, ...extra },
});
const via = (envelope: Envelope): unknown[][] =>
  rowsOf(envelope).map((r) => {
    const v = isRecord(r['via']) ? r['via'] : {};
    return [r['id'], r['distance'], v['type'], v['along']];
  });

// The controller's probe (briefs/90l-probe-expect.md) by hand: m.py has x, sib, caller (calls x),
// other (calls sib); n.py has import m (resolved here), user (calls m.caller), lone.
const PROBE_NODES: Node[] = [
  fileNode('m.py'),
  fileNode('n.py'),
  decl('mod:m', 'MODULE', 'm', 'm.py', '1:0-20:0'),
  decl('mod:n', 'MODULE', 'n', 'n.py', '1:0-20:0'),
  decl('m:x', 'METHOD', 'x', 'm.py', '1:0-2:0'),
  decl('m:sib', 'METHOD', 'sib', 'm.py', '3:0-4:0'),
  decl('m:caller', 'METHOD', 'caller', 'm.py', '5:0-6:0'),
  decl('m:other', 'METHOD', 'other', 'm.py', '7:0-8:0'),
  decl('m:user', 'METHOD', 'user', 'n.py', '3:0-4:0'),
  decl('m:lone', 'METHOD', 'lone', 'n.py', '5:0-6:0'),
  sym('s:m', 'm'),
  sym('s:n', 'n'),
  sym('s:x', 'm.x'),
  sym('s:sib', 'm.sib'),
  sym('s:caller', 'm.caller'),
  sym('s:other', 'm.other'),
  sym('s:user', 'n.user'),
  sym('s:lone', 'n.lone'),
  call('c:caller', 'm.py', { callee_name: 'x' }),
  call('c:other', 'm.py', { callee_name: 'sib' }),
  call('c:user', 'n.py', { callee_name: 'caller' }),
  importNode('imp:n', 'n.py'),
];
const PROBE_EDGES: Edge[] = [
  e('mod:m', 'DEFINES', 's:m'),
  e('mod:n', 'DEFINES', 's:n'),
  e('m:x', 'DEFINES', 's:x'),
  e('m:sib', 'DEFINES', 's:sib'),
  e('m:caller', 'DEFINES', 's:caller'),
  e('m:other', 'DEFINES', 's:other'),
  e('m:user', 'DEFINES', 's:user'),
  e('m:lone', 'DEFINES', 's:lone'),
  e('mod:m', 'DECLARES', 'm:x'),
  e('mod:m', 'DECLARES', 'm:sib'),
  e('mod:m', 'DECLARES', 'm:caller'),
  e('mod:m', 'DECLARES', 'm:other'),
  e('mod:n', 'DECLARES', 'imp:n'),
  e('mod:n', 'DECLARES', 'm:user'),
  e('mod:n', 'DECLARES', 'm:lone'),
  e('imp:n', 'IMPORTS', 's:m', resolved),
  e('c:caller', 'IN_SCOPE', 'm:caller'),
  e('c:caller', 'CALLS', 's:x', resolved),
  e('c:other', 'IN_SCOPE', 'm:other'),
  e('c:other', 'CALLS', 's:sib', resolved),
  e('c:user', 'IN_SCOPE', 'm:user'),
  e('c:user', 'CALLS', 's:caller', resolved),
];
const PROBE = payload(PROBE_NODES, PROBE_EDGES);
const NEVER = ['m:sib', 'm:other', 'm:lone', 's:sib', 's:other', 's:lone', 'c:other'];

describe('path_between reach mode, decision 296: one dependency direction per row', () => {
  it('I1: backward from x reaches its module, the module importers, the callers; never sib, other or lone', async () => {
    const envelope = await reach(PROBE, { from: 'm:x' });
    expect(via(envelope)).toStrictEqual([
      ['mod:m', 1, 'DECLARES', false],
      ['s:x', 1, 'DEFINES', true],
      ['s:m', 2, 'DEFINES', true],
      ['c:caller', 2, 'CALLS', false],
      ['imp:n', 3, 'IMPORTS', false],
      ['m:caller', 3, 'IN_SCOPE', true],
      ['mod:n', 4, 'DECLARES', false],
      ['s:caller', 4, 'DEFINES', true],
      ['s:n', 5, 'DEFINES', true],
      ['c:user', 5, 'CALLS', false],
      ['m:user', 6, 'IN_SCOPE', true],
      ['s:user', 7, 'DEFINES', true],
    ]);
    for (const id of NEVER) expect(rowIds(envelope)).not.toContain(id);
    // Every dependent is linked and no unlinked site matches: complete.
    expect(resultOf(envelope)).toMatchObject({
      complete: true,
      verdict: PATH_VERDICTS.reachComplete,
      frontier: { total: 0, kinds: [] },
    });
  });

  it('I2: forward from user reaches caller and x by its call; never n, sib, other or lone', async () => {
    const envelope = await reach(PROBE, { from: 'm:user', direction: 'forward' });
    expect(via(envelope)).toStrictEqual([
      ['c:user', 1, 'IN_SCOPE', false],
      ['s:caller', 2, 'CALLS', true],
      ['m:caller', 3, 'DEFINES', false],
      ['c:caller', 4, 'IN_SCOPE', false],
      ['s:x', 5, 'CALLS', true],
      ['m:x', 6, 'DEFINES', false],
    ]);
    for (const id of [...NEVER, 'mod:n', 'mod:m']) expect(rowIds(envelope)).not.toContain(id);
    expect(resultOf(envelope)).toMatchObject({ complete: true });
  });

  it('path mode keeps the 90k table: x to its sibling sib through module m (DECLARES up, then down)', async () => {
    const envelope = await ask(PROBE, { from: 'm:x', to: 'm:sib', layers: ['imports'] });
    expect(resultOf(envelope)).toMatchObject({ found: true, length: 2 });
  });

  it('cdg: backward from a controller reaches what it controls (along); forward the other way', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:f', 'METHOD', 'f'),
        tier('st:if', 'CONTROL_STRUCTURE'),
        tier('st:a', 'STATEMENT'),
      ],
      [e('m:f', 'CONTAINS', 'st:if'), e('m:f', 'CONTAINS', 'st:a'), e('st:if', 'CDG', 'st:a')],
    );
    const back = await reach(p, { from: 'st:if', layers: ['cdg'] });
    expect(via(back)).toStrictEqual([['st:a', 1, 'CDG', true]]);
    expect(resultOf(back)).toMatchObject({ complete: true });
    const fwd = await reach(p, { from: 'st:a', layers: ['cdg'], direction: 'forward' });
    expect(via(fwd)).toStrictEqual([['st:if', 1, 'CDG', false]]);
  });

  it('dfg: backward from a definition reaches its uses (along); forward reaches the definitions', async () => {
    const p = payload(
      [fileNode('a.py'), tier('p', 'PARAM'), tier('st:1', 'STATEMENT'), call('c:1')],
      [
        e('p', 'REACHING_DEF', 'st:1', { variable: 'p' }),
        e('st:1', 'REACHING_DEF', 'c:1', { variable: 'y' }),
      ],
    );
    expect(via(await reach(p, { from: 'p', layers: ['dfg'] }))).toStrictEqual([
      ['st:1', 1, 'REACHING_DEF', true],
      ['c:1', 2, 'REACHING_DEF', true],
    ]);
    expect(
      via(await reach(p, { from: 'c:1', layers: ['dfg'], direction: 'forward' })),
    ).toStrictEqual([
      ['st:1', 1, 'REACHING_DEF', false],
      ['p', 2, 'REACHING_DEF', false],
    ]);
  });

  it('HAS_CALL (calls with cdg): a call is depended on by its statement, then what that statement controls', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:main', 'METHOD', 'main', 'a.py', '1:0-5:0'),
        decl('m:helper', 'METHOD', 'helper', 'a.py', '6:0-9:0'),
        sym('s:main', 'a.main'),
        sym('s:helper', 'a.helper'),
        call('c:1'),
        tier('st:if', 'CONTROL_STRUCTURE'),
        tier('st:a', 'STATEMENT'),
        tier('st:h', 'STATEMENT'),
      ],
      [
        e('m:main', 'DEFINES', 's:main'),
        e('m:helper', 'DEFINES', 's:helper'),
        e('c:1', 'IN_SCOPE', 'm:main'),
        e('c:1', 'CALLS', 's:helper', resolved),
        e('st:if', 'HAS_CALL', 'c:1'),
        e('st:if', 'CDG', 'st:a'),
        e('m:main', 'CONTAINS', 'st:if'),
        e('m:main', 'CONTAINS', 'st:a'),
        e('m:helper', 'CONTAINS', 'st:h'),
      ],
    );
    const envelope = await reach(p, { from: 'm:helper', layers: ['calls', 'cdg'] });
    expect(via(envelope)).toStrictEqual([
      ['s:helper', 1, 'DEFINES', true],
      ['c:1', 2, 'CALLS', false],
      ['st:if', 3, 'HAS_CALL', false],
      ['m:main', 3, 'IN_SCOPE', true],
      ['st:a', 4, 'CDG', true],
      ['s:main', 4, 'DEFINES', true],
    ]);
    expect(resultOf(envelope)).toMatchObject({ complete: true });
  });

  it('HAS_PARAM (calls with dfg): a parameter is depended on by its method (against) and its uses', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:g', 'METHOD', 'g', 'a.py', '1:0-3:0'),
        decl('m:main', 'METHOD', 'main', 'a.py', '4:0-6:0'),
        sym('s:g', 'a.g'),
        sym('s:main', 'a.main'),
        tier('p', 'PARAM'),
        tier('st:u', 'STATEMENT'),
        call('c:x'),
      ],
      [
        e('m:g', 'HAS_PARAM', 'p'),
        e('p', 'REACHING_DEF', 'st:u', { variable: 'p' }),
        e('m:g', 'DEFINES', 's:g'),
        e('m:main', 'DEFINES', 's:main'),
        e('c:x', 'IN_SCOPE', 'm:main'),
        e('c:x', 'CALLS', 's:g', resolved),
      ],
    );
    expect(via(await reach(p, { from: 'p', layers: ['calls', 'dfg'] }))).toStrictEqual([
      ['m:g', 1, 'HAS_PARAM', false],
      ['st:u', 1, 'REACHING_DEF', true],
      ['s:g', 2, 'DEFINES', true],
      ['c:x', 3, 'CALLS', false],
      ['m:main', 4, 'IN_SCOPE', true],
      ['s:main', 5, 'DEFINES', true],
    ]);
  });

  it('inherits: backward from a base reaches its subclass; forward from the subclass, its base', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('t:base', 'TYPE_DECL', 'Base'),
        decl('t:sub', 'TYPE_DECL', 'Sub'),
        sym('s:base', 'a.Base'),
      ],
      [e('t:base', 'DEFINES', 's:base'), e('t:sub', 'INHERITS_FROM', 's:base', resolved)],
    );
    expect(via(await reach(p, { from: 't:base', layers: ['inherits'] }))).toStrictEqual([
      ['s:base', 1, 'DEFINES', true],
      ['t:sub', 2, 'INHERITS_FROM', false],
    ]);
    expect(
      via(await reach(p, { from: 't:sub', layers: ['inherits'], direction: 'forward' })),
    ).toStrictEqual([
      ['s:base', 1, 'INHERITS_FROM', true],
      ['t:base', 2, 'DEFINES', false],
    ]);
  });
});

describe('path_between reach mode, decision 298: cfg refused, and never complete when not ready', () => {
  it.each([[['cfg']], [['calls', 'cfg']]] as const)(
    'layers %j without to: invalid-arguments, nothing read',
    async (layers) => {
      let reads = 0;
      const s = sourceOf(() => {
        reads += 1;
        return Promise.resolve(CHAIN);
      });
      expect(await pathBetween(s, { from: 'm:leaf', layers })).toStrictEqual({
        status: 'ready',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: null,
        error: { code: 'invalid-arguments', message: CFG_REFUSED },
      });
      expect(reads).toBe(0);
    },
  );

  it('cfg still works with to', async () => {
    const p = payload(
      [fileNode('a.py'), decl('m', 'METHOD', 'm'), tier('st:1', 'STATEMENT')],
      [e('m', 'CONTAINS', 'st:1'), e('m', 'CFG', 'st:1')],
    );
    expect(resultOf(await ask(p, { from: 'm', to: 'st:1', layers: ['cfg'] }))).toMatchObject({
      found: true,
    });
  });

  it('a state other than ready is never complete, with the empty frontier', async () => {
    const s = sourceOf(() => Promise.resolve(CHAIN), { state: 'indexing' });
    const envelope = await pathBetween(s, { from: 'm:leaf', layers: ['calls'], view: 'rows' });
    expect(envelope.status).toBe('indexing');
    expect(resultOf(envelope)).toMatchObject({
      ...notComplete(PATH_VERDICTS.reachIndexing),
      total: 7,
    });
  });

  it('a not-ready code FILE anywhere in the graph: not complete', async () => {
    const p = payload([...CHAIN_NODES, fileNode('z.py', { status: 'error' })], CHAIN_EDGES);
    expect(resultOf(await reach(p, { from: 'm:leaf', layers: ['calls'] }))).toMatchObject(
      notComplete(reachUnreadable(1)),
    );
  });

  it.each([
    ['a reached node', 'm:helper'],
    ['from itself', 'm:leaf'],
  ])('a stale node (%s): not complete', async (_what, staleId) => {
    const nodes = CHAIN_NODES.map((n) =>
      n.id === staleId ? { ...n, data: { ...n.data, status: 'stale' } } : n,
    );
    const envelope = await reach(payload(nodes, CHAIN_EDGES), {
      from: 'm:leaf',
      layers: ['calls'],
    });
    expect(resultOf(envelope)).toMatchObject(notComplete(PATH_VERDICTS.reachStale));
  });

  it('a non-empty frontier keeps the frontier verdict, ready or not', async () => {
    const p = payload(
      [...CHAIN_NODES, call('c:ext'), sym('s:ext', 'lib.ext')],
      [
        ...CHAIN_EDGES,
        e('c:ext', 'IN_SCOPE', 'm:main'),
        e('c:ext', 'CALLS', 's:ext', { status: 'external' }),
      ],
    );
    const s = sourceOf(() => Promise.resolve(p), { state: 'indexing' });
    const envelope = await pathBetween(s, {
      from: 'm:main',
      layers: ['calls'],
      direction: 'forward',
      view: 'rows',
    });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
    });
  });
});

describe('path_between reach mode, decision 299: unlinked sites that could be dependents', () => {
  it('a dotted unresolved obj.x() beside x makes backward from x a lower bound (unattributed-call)', async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        call('c:dot', 'n.py', { callee_name: 'obj.x' }),
        call('c:bare', 'n.py', { callee_name: 'x' }),
      ],
      [...PROBE_EDGES, e('c:dot', 'IN_SCOPE', 'm:lone'), e('c:bare', 'IN_SCOPE', 'm:lone')],
    );
    const envelope = await reach(p, { from: 'm:x' });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: {
        total: 2,
        kinds: [{ kind: 'unattributed-call', count: 2, sample: ['c:dot', 'c:bare'] }],
      },
    });
    // Counted, never rows.
    expect(rowIds(envelope)).not.toContain('c:dot');
    expect(rowIds(envelope)).not.toContain('m:lone');
  });

  it("unresolved calls that match no reached declaration, or only a module's name, are not counted", async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        call('c:y', 'n.py', { callee_name: 'y' }),
        call('c:mod', 'n.py', { callee_name: 'm' }),
        call('c:objm', 'n.py', { callee_name: 'obj.m' }),
      ],
      [
        ...PROBE_EDGES,
        e('c:y', 'IN_SCOPE', 'm:lone'),
        e('c:mod', 'IN_SCOPE', 'm:lone'),
        e('c:objm', 'IN_SCOPE', 'm:lone'),
      ],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
  });

  it('the probe as the real index writes it: import m with no edge, target m.py, is unattributed-import', async () => {
    const nodes = PROBE_NODES.map((n) =>
      n.id === 'imp:n'
        ? importNode('imp:n', 'n.py', {
            bound_names: ['m'],
            bound_imports: [''],
            target_module: ['m.py'],
            target_symbol: [''],
            resolution_status: ['unresolved'],
          })
        : n,
    );
    const edges = PROBE_EDGES.filter((x) => x.type !== 'IMPORTS');
    const envelope = await reach(payload(nodes, edges), { from: 'm:x' });
    expect(resultOf(envelope)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: {
        total: 1,
        kinds: [{ kind: 'unattributed-import', count: 1, sample: ['imp:n#0'] }],
      },
    });
    expect(rowIds(envelope)).not.toContain('imp:n');
  });

  it('a whole-module import site whose target_module is a reached MODULE file counts, even beside an edge', async () => {
    // imp:w imports o (resolved, not reached) and m as a whole module (site 1, no edge of its own
    // named): the second site's target m.py is module m's file, and m is reached from x.
    const p = payload(
      [
        ...PROBE_NODES,
        sym('s:o', 'o'),
        importNode('imp:w', 'n.py', {
          bound_names: ['o', 'm'],
          bound_imports: ['', ''],
          target_module: ['o.py', 'm.py'],
        }),
      ],
      [...PROBE_EDGES, e('mod:n', 'DECLARES', 'imp:w'), e('imp:w', 'IMPORTS', 's:o', resolved)],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      complete: false,
      frontier: {
        total: 1,
        kinds: [{ kind: 'unattributed-import', count: 1, sample: ['imp:w#1'] }],
      },
    });
  });

  it('an edgeless import site whose target_module is no reached file is not counted', async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        importNode('imp:z', 'n.py', {
          bound_names: ['z'],
          bound_imports: [''],
          target_module: ['z.py'],
          target_symbol: [''],
        }),
      ],
      [...PROBE_EDGES, e('mod:n', 'DECLARES', 'imp:z')],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
  });

  it('forward reach and path mode count no unattributed site', async () => {
    const p = payload(
      [...PROBE_NODES, call('c:dot', 'n.py', { callee_name: 'obj.x' })],
      [...PROBE_EDGES, e('c:dot', 'IN_SCOPE', 'm:lone')],
    );
    expect(resultOf(await reach(p, { from: 'm:user', direction: 'forward' }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
    expect(resultOf(await ask(p, { from: 'm:caller', to: 'm:x' }))).toMatchObject({
      frontier: { total: 0, kinds: [] },
    });
  });

  it('only with the layer chosen: calls for unattributed-call, imports for unattributed-import', async () => {
    const p = payload(
      [...PROBE_NODES, call('c:dot', 'n.py', { callee_name: 'obj.x' })],
      [...PROBE_EDGES, e('c:dot', 'IN_SCOPE', 'm:lone')],
    );
    expect(resultOf(await reach(p, { from: 'm:x', layers: ['imports'] }))).toMatchObject({
      frontier: { total: 0, kinds: [] },
    });
  });
});

// Fix-round review (one Opus reviewer): cases a wrong implementation of decisions 298 and 299 passed.
// The frontier order puts the two new kinds after no-statement-tier, before depth-limit.
const REAL_IMPORT = importNode('imp:n', 'n.py', {
  bound_names: ['m'],
  bound_imports: [''],
  target_module: ['m.py'],
  target_symbol: [''],
  resolution_status: ['unresolved'],
});
const REAL_NODES = PROBE_NODES.map((n) => (n.id === 'imp:n' ? REAL_IMPORT : n));
const REAL_EDGES = PROBE_EDGES.filter((x) => x.type !== 'IMPORTS');
const inLone = (...ids: string[]): Edge[] => ids.map((id) => e(id, 'IN_SCOPE', 'm:lone'));

describe('path_between reach mode, decisions 298 and 299: review follow-ups', () => {
  it('unattributed-call needs no CALLS edge, a visited name, and the whole last name part', async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        sym('s:lx', 'lib.x'),
        call('c:linked', 'n.py', { callee_name: 'x' }),
        call('c:sibname', 'n.py', { callee_name: 'sib' }),
        call('c:max', 'n.py', { callee_name: 'max' }),
        call('c:xother', 'n.py', { callee_name: 'x.other' }),
      ],
      [
        ...PROBE_EDGES,
        e('c:linked', 'CALLS', 's:lx', { status: 'external' }),
        ...inLone('c:linked', 'c:sibname', 'c:max', 'c:xother'),
      ],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
  });

  it('a visited TYPE_DECL or MEMBER name counts too', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('t:Base', 'TYPE_DECL', 'Base'),
        decl('mb:f', 'MEMBER', 'field'),
        call('c:B', 'a.py', { callee_name: 'Base' }),
        call('c:f', 'a.py', { callee_name: 'obj.field' }),
      ],
      [],
    );
    expect(resultOf(await reach(p, { from: 't:Base', layers: ['calls'] }))).toMatchObject({
      frontier: { total: 1, kinds: [{ kind: 'unattributed-call', count: 1, sample: ['c:B'] }] },
    });
    expect(resultOf(await reach(p, { from: 'mb:f', layers: ['calls'] }))).toMatchObject({
      frontier: { total: 1, kinds: [{ kind: 'unattributed-call', count: 1, sample: ['c:f'] }] },
    });
  });

  it('the sample is the first 5 in payload order; the count is all of them', async () => {
    const ids = ['c:u6', 'c:u2', 'c:u5', 'c:u1', 'c:u4', 'c:u3'];
    const p = payload(
      [...PROBE_NODES, ...ids.map((id) => call(id, 'n.py', { callee_name: 'x' }))],
      [...PROBE_EDGES, ...inLone(...ids)],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      frontier: {
        total: 6,
        kinds: [{ kind: 'unattributed-call', count: 6, sample: ids.slice(0, 5) }],
      },
    });
  });

  it('a visited unlinked call is call-no-edge, never unattributed-call', async () => {
    const p = payload(
      [
        fileNode('a.py'),
        decl('m:x', 'METHOD', 'x'),
        tier('p', 'PARAM'),
        call('c:u', 'a.py', { callee_name: 'x' }),
      ],
      [e('m:x', 'HAS_PARAM', 'p'), e('p', 'REACHING_DEF', 'c:u', { variable: 'p' })],
    );
    const envelope = await reach(p, { from: 'p', layers: ['calls', 'dfg'] });
    expect(rowIds(envelope)).toStrictEqual(['m:x', 'c:u']);
    // Reworked in sprint 93c (decision 304, Q3): under dfg, p's METHOD m:x has no tier (counted once,
    // for p and for itself), and c:u, with no IN_SCOPE, is code outside any METHOD.
    expect(resultOf(envelope)).toMatchObject({
      frontier: {
        total: 3,
        kinds: [
          { kind: 'call-no-edge', count: 1, sample: ['c:u'] },
          { kind: 'no-statement-tier', count: 2, sample: ['m:x', 'c:u'] },
        ],
      },
    });
  });

  it('a visited import with an edgeless site is import-no-edge, never unattributed-import', async () => {
    const nodes = PROBE_NODES.map((n) =>
      n.id === 'imp:n'
        ? importNode('imp:n', 'n.py', {
            bound_names: ['m', 'q'],
            bound_imports: ['', ''],
            target_symbol: ['m', ''],
            target_module: ['m.py', 'm.py'],
          })
        : n,
    );
    expect(resultOf(await reach(payload(nodes, PROBE_EDGES), { from: 'm:x' }))).toMatchObject({
      frontier: { total: 1, kinds: [{ kind: 'import-no-edge', count: 1, sample: ['imp:n'] }] },
    });
  });

  it('the edgeless branch alone: from m import gone (target_symbol empty), and no edge with a resolution_status list', async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        importNode('imp:g', 'n.py', {
          bound_names: ['gone'],
          bound_imports: ['gone'],
          target_symbol: [''],
          target_module: ['m.py'],
        }),
        importNode('imp:r', 'n.py', {
          bound_names: ['r'],
          bound_imports: ['r'],
          target_module: ['m.py'],
          resolution_status: ['unresolved'],
        }),
      ],
      [...PROBE_EDGES, e('mod:n', 'DECLARES', 'imp:g'), e('mod:n', 'DECLARES', 'imp:r')],
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      frontier: {
        total: 2,
        kinds: [{ kind: 'unattributed-import', count: 2, sample: ['imp:g#0', 'imp:r#0'] }],
      },
    });
  });

  it('several sites of one import count in k order', async () => {
    const p = payload(
      [
        ...PROBE_NODES,
        importNode('imp:k', 'n.py', {
          bound_names: ['a', 'b'],
          bound_imports: ['a', 'b'],
          target_symbol: ['', ''],
          target_module: ['m.py', 'm.py'],
        }),
      ],
      PROBE_EDGES,
    );
    expect(resultOf(await reach(p, { from: 'm:x' }))).toMatchObject({
      frontier: {
        total: 2,
        kinds: [{ kind: 'unattributed-import', count: 2, sample: ['imp:k#0', 'imp:k#1'] }],
      },
    });
  });

  it('the kinds order: unattributed-call, unattributed-import, then depth-limit', async () => {
    const p = payload(
      [...REAL_NODES, call('c:dot', 'n.py', { callee_name: 'obj.x' })],
      [...REAL_EDGES, ...inLone('c:dot')],
    );
    expect(resultOf(await reach(p, { from: 'm:x', max_depth: 1 }))).toMatchObject({
      frontier: {
        total: 4,
        kinds: [
          { kind: 'unattributed-call', count: 1, sample: ['c:dot'] },
          { kind: 'unattributed-import', count: 1, sample: ['imp:n#0'] },
          { kind: 'depth-limit', count: 2, sample: ['mod:m', 's:x'] },
        ],
      },
    });
  });

  it('unattributed-import only with imports chosen, only backward, never in path mode', async () => {
    const p = payload(REAL_NODES, REAL_EDGES);
    expect(resultOf(await reach(p, { from: 'm:x', layers: ['calls'] }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
    expect(resultOf(await reach(p, { from: 'm:user', direction: 'forward' }))).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
    expect(
      resultOf(await ask(p, { from: 'm:caller', to: 'm:x', layers: ['calls', 'imports'] })),
    ).toMatchObject({
      frontier: { total: 0, kinds: [] },
    });
  });

  it('only visited nodes count as stale: a stale node outside the walk leaves it complete', async () => {
    const nodes = PROBE_NODES.map((n) =>
      n.id === 'm:lone' ? { ...n, data: { ...n.data, status: 'stale' } } : n,
    );
    expect(resultOf(await reach(payload(nodes, PROBE_EDGES), { from: 'm:x' }))).toMatchObject({
      complete: true,
    });
  });

  it("a visited node stale by revision (its revision_id not its FILE's) is not complete", async () => {
    const nodes = PROBE_NODES.map((n) =>
      n.id === 'm:caller' ? { ...n, data: { ...n.data, revision_id: 'OLD' } } : n,
    );
    expect(resultOf(await reach(payload(nodes, PROBE_EDGES), { from: 'm:x' }))).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachStale,
    });
  });

  it('the cfg refusal answers under the state it read', async () => {
    const s = sourceOf(() => Promise.resolve(CHAIN), { state: 'indexing' });
    expect(await pathBetween(s, { from: 'm:leaf', layers: ['cfg'] })).toMatchObject({
      status: 'indexing',
      error: { code: 'invalid-arguments', message: CFG_REFUSED },
    });
  });
});

// Sabotage gaps (sprint 90l fix round, M21 to M24): the import-site branches with no MODULE
// reached, so the edgeless branch and the whole-module branch can be told apart. Decision 299.
const siteBase = (imports: Node[], edges: Edge[] = []): ReturnType<typeof payload> =>
  payload(
    [fileNode('a.py'), fileNode('b.py'), decl('m:f', 'METHOD', 'f'), sym('s:o', 'o'), ...imports],
    edges,
  );

describe('path_between reach mode, decision 299: import sites with no MODULE reached (sabotage gaps)', () => {
  it('an edgeless site lands in a visited file without a MODULE: counted; a whole-module site with an edge there: not', async () => {
    const p = siteBase(
      [
        importNode('imp:e', 'b.py', {
          bound_names: ['f'],
          bound_imports: ['f'],
          target_symbol: [''],
          target_module: ['a.py'],
        }),
        importNode('imp:w', 'b.py', {
          bound_names: ['a'],
          bound_imports: [''],
          target_module: ['a.py'],
        }),
      ],
      [e('imp:w', 'IMPORTS', 's:o', resolved)],
    );
    expect(resultOf(await reach(p, { from: 'm:f' }))).toMatchObject({
      complete: false,
      frontier: {
        total: 1,
        kinds: [{ kind: 'unattributed-import', count: 1, sample: ['imp:e#0'] }],
      },
    });
  });

  it('no IMPORTS edge with a resolution_status list is edgeless whatever target_symbol says; with neither, not', async () => {
    const p = siteBase([
      importNode('imp:t', 'b.py', {
        bound_names: ['f'],
        bound_imports: ['f'],
        target_symbol: ['f'],
        target_module: ['a.py'],
        resolution_status: ['unresolved'],
      }),
      importNode('imp:n', 'b.py', {
        bound_names: ['g'],
        bound_imports: ['g'],
        target_module: ['a.py'],
      }),
    ]);
    expect(resultOf(await reach(p, { from: 'm:f' }))).toMatchObject({
      complete: false,
      frontier: {
        total: 1,
        kinds: [{ kind: 'unattributed-import', count: 1, sample: ['imp:t#0'] }],
      },
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Sprint 93c (controller decision 304): no-statement-tier under dfg (Q3) and each dfg step's
// variables (Q4), read off the payloads below by step 4's and step 5's text.
// ---------------------------------------------------------------------------------------------
const tierless = (sample: string[]): unknown => ({
  total: sample.length,
  kinds: [{ kind: 'no-statement-tier', count: sample.length, sample }],
});
describe('path_between, sprint 93c: no-statement-tier under dfg (Q3)', () => {
  // f has a tier (CONTAINS st:f); inner has none. inner's parameter k reaches the call c:in inside
  // inner (the sparse rule); the module-level MEMBER mem reaches st:f; MODULE mod declares f.
  const p = payload(
    [
      fileNode('a.py'),
      decl('mod', 'MODULE', 'a'),
      decl('m:f', 'METHOD', 'f'),
      decl('m:inner', 'METHOD', 'inner'),
      decl('mem', 'MEMBER', 'G'),
      tier('st:f', 'STATEMENT'),
      tier('p:k', 'PARAM'),
      call('c:in'),
      decl('td:K', 'TYPE_DECL', 'K'),
      tier('imp', 'IMPORT'),
      tier('imp:f', 'IMPORT'),
      tier('st:lost', 'STATEMENT'),
    ],
    [
      e('m:f', 'CONTAINS', 'st:f'),
      e('m:f', 'CONTAINS', 'imp:f'),
      e('m:inner', 'HAS_PARAM', 'p:k'),
      e('c:in', 'IN_SCOPE', 'm:inner'),
      e('p:k', 'REACHING_DEF', 'c:in', { variable: 'k' }),
      e('mem', 'REACHING_DEF', 'st:f', { variable: 'G' }),
    ],
  );

  it('a reach from a METHOD with no tier is never complete under dfg', async () => {
    const env = await reach(p, { from: 'm:inner', layers: ['dfg'] });
    expect(resultOf(env)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      rows: [],
      frontier: tierless(['m:inner']),
    });
  });

  it('nodes inside a METHOD with no tier count that METHOD once, though it is not visited', async () => {
    const env = await reach(p, { from: 'p:k', layers: ['dfg'] });
    expect(rowIds(env)).toStrictEqual(['c:in']);
    expect(resultOf(env)).toMatchObject({ complete: false, frontier: tierless(['m:inner']) });
  });

  it('module-level code counts itself: a MEMBER and a MODULE, but a statement of a tier METHOD never', async () => {
    const env = await reach(p, { from: 'mem', layers: ['dfg'] });
    expect(rowIds(env)).toStrictEqual(['st:f']);
    expect(resultOf(env)).toMatchObject({ frontier: tierless(['mem']) });
    const mod = await reach(p, { from: 'mod', layers: ['cdg'] });
    expect(resultOf(mod)).toMatchObject({ complete: false, frontier: tierless(['mod']) });
    const fromTier = await reach(p, { from: 'st:f', layers: ['dfg'], direction: 'forward' });
    // forward walks st:f's definition back to mem, module-level code: only mem counts.
    expect(resultOf(fromTier)).toMatchObject({ frontier: tierless(['mem']) });
  });

  it('a TYPE_DECL and a module-level IMPORT count themselves; an IMPORT of a tier METHOD and a lost statement never', async () => {
    for (const id of ['td:K', 'imp']) {
      const env = await reach(p, { from: id, layers: ['dfg'] });
      expect(resultOf(env)).toMatchObject({ complete: false, frontier: tierless([id]) });
    }
    for (const id of ['imp:f', 'st:lost']) {
      const env = await reach(p, { from: id, layers: ['dfg'] });
      expect(resultOf(env)).toMatchObject({ frontier: { total: 0, kinds: [] } });
    }
  });

  it('under cdg and under cfg too, a node inside a METHOD with no tier counts that METHOD', async () => {
    const cdg = await reach(p, { from: 'p:k', layers: ['cdg'] });
    expect(resultOf(cdg)).toMatchObject({ complete: false, frontier: tierless(['m:inner']) });
    const cfg = await ask(p, { from: 'p:k', to: 'st:f', layers: ['cfg'] });
    expect(resultOf(cfg)).toMatchObject({ frontier: tierless(['m:inner']) });
  });

  it('under calls alone nothing is no-statement-tier', async () => {
    const env = await reach(p, { from: 'm:inner', layers: ['calls'] });
    expect(resultOf(env)).toMatchObject({ frontier: { total: 0, kinds: [] } });
  });
});

describe('path_between, sprint 93c: each dfg step names its variables (Q4)', () => {
  // st:a defines a and b (a, b = ...) and st:u reads both: two REACHING_DEF edges between the same
  // nodes, plus a repeat of b, and one with no variable (st:a to st:w).
  const p = payload(
    [
      fileNode('a.py'),
      decl('m:f', 'METHOD', 'f'),
      tier('st:a', 'STATEMENT'),
      tier('st:u', 'STATEMENT'),
      tier('st:w', 'STATEMENT'),
    ],
    [
      e('m:f', 'CONTAINS', 'st:a'),
      e('m:f', 'CONTAINS', 'st:u'),
      e('m:f', 'CONTAINS', 'st:w'),
      e('st:a', 'REACHING_DEF', 'st:u', { variable: 'b' }),
      e('st:a', 'REACHING_DEF', 'st:u', { variable: 'a' }),
      e('st:a', 'REACHING_DEF', 'st:u', { variable: 'b' }),
      // Neither is st:a to st:u's: a variable that is not a string, and an edge the other way.
      e('st:a', 'REACHING_DEF', 'st:u', { variable: 7 }),
      e('st:u', 'REACHING_DEF', 'st:a', { variable: 'z' }),
      e('st:a', 'REACHING_DEF', 'st:w'),
      e('st:a', 'CDG', 'st:u'),
    ],
  );

  it('a step carries every variable between its nodes, once, in payload order', async () => {
    const env = await reach(p, { from: 'st:a', layers: ['dfg'] });
    expect(
      rowsOf(env).map((r) => [r['id'], isRecord(r['via']) ? r['via']['variables'] : undefined]),
    ).toStrictEqual([
      ['st:u', ['b', 'a']],
      ['st:w', []],
    ]);
  });

  it('a path step names them too, and a step of another layer is null', async () => {
    const dfg = await ask(p, { from: 'st:a', to: 'st:u', layers: ['dfg'] });
    expect(pathsOf(dfg)[0]?.steps).toStrictEqual([
      step('REACHING_DEF', 'st:a', 'st:u', true, { layer: 'dfg', variables: ['b', 'a'] }),
    ]);
    const cdg = await ask(p, { from: 'st:a', to: 'st:u', layers: ['cdg'] });
    expect(pathsOf(cdg)[0]?.steps).toStrictEqual([
      step('CDG', 'st:a', 'st:u', true, { layer: 'cdg' }),
    ]);
  });
});
