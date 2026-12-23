// find_symbol (U10.1 part 1b.1, C-MCP I-14, I-16, I-17) over a fake source. Expected rows and order
// follow symbols.ts's doc (match rank, file, start line and column numerically, unparsable ranges
// last, then id), read off the hand-built payload below; paging follows page.ts.

import type { GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { graphStatus } from './answers';
import { FIND_SYMBOL_DEFAULT_LIMIT, findSymbol } from './symbols';

function status(state: GraphState, error: string | null = null): SourceStatus {
  return {
    state,
    root: '/ws',
    store: 'memory',
    engine: null,
    configFile: null,
    warnings: [],
    generation: 1,
    updatedAt: null,
    error,
  };
}

function sourceOf(
  read: () => Promise<GraphPayload | null>,
  states: () => SourceStatus = () => status('ready'),
): GraphSource {
  return {
    status: states,
    read,
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
}

/** A source whose read moves the state on to `after` before it settles (round two). */
function flipping(
  before: SourceStatus,
  after: SourceStatus,
  settle: () => Promise<GraphPayload | null>,
): GraphSource {
  let current = before;
  return {
    status: () => current,
    read: () => {
      current = after;
      return settle();
    },
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
}

function fixed(payload: GraphPayload, state: GraphState = 'ready'): GraphSource {
  return sourceOf(
    () => Promise.resolve(payload),
    () => status(state),
  );
}

function file(path: string): GraphNode {
  return {
    id: `file:${path}`,
    type: 'FILE',
    data: { path, revision_id: `rev:${path}`, version: 1 },
  };
}

function decl(
  id: string,
  type: string,
  name: string,
  path: string,
  range: string | null,
  extra: Record<string, unknown> = {},
): GraphNode {
  return {
    id,
    type,
    name,
    data: {
      name,
      kind: type === 'TYPE_DECL' ? 'class' : 'method',
      file: path,
      revision_id: `rev:${path}`,
      status: 'ready',
      ...(range === null ? {} : { range }),
      ...extra,
    },
  };
}

const A = 'src/a.py';
const B = 'src/b.py';
const C = 'src/c.py';

// Query `get_item`. In src/a.py, the exact rows order J (5:2), then K and C (both 5:4, by id), then B
// (30:4), then I (no range) and L (unparsable), by id. In src/b.py, A2 (line 9) before A (line 10):
// numeric, not text, order. G matches by its exact fqn; H's fqn only contains the query, which is no
// match. D matches ignoring case, E by prefix, F by substring; M is under src2, not src.
const NODES: GraphNode[] = [
  file(A),
  file(B),
  file(C),
  file('src2/x.py'),
  decl('a:F', 'TYPE_DECL', 'forget_item', A, '50:0-55:0', { exported: true }),
  decl('a:E', 'METHOD', 'get_items', A, '40:0-41:0', { exported: true }),
  decl('a:D', 'METHOD', 'GET_ITEM', A, '1:0-1:9'),
  decl('a:I', 'METHOD', 'get_item', A, null),
  decl('a:L', 'METHOD', 'get_item', A, 'start-end'),
  decl('a:B', 'METHOD', 'get_item', A, '30:4-31:0', { exported: false }),
  decl('a:C', 'METHOD', 'get_item', A, '5:4-6:0', { status: 'indexing' }),
  decl('a:K', 'METHOD', 'get_item', A, '5:4-6:0'),
  decl('a:J', 'METHOD', 'get_item', A, '5:2-5:3'),
  decl('b:A', 'METHOD', 'get_item', B, '10:4-12:0', { exported: true }),
  decl('b:A2', 'METHOD', 'get_item', B, '9:0-9:9'),
  decl('c:G', 'METHOD', 'lookup', C, '1:0-2:0'),
  decl('c:H', 'METHOD', 'zzz', C, '3:0-4:0'),
  decl('x:M', 'METHOD', 'get_item', 'src2/x.py', '1:0-1:5'),
  { id: 'sym:G', type: 'SYMBOL', data: { fqn: 'get_item' } },
  { id: 'sym:H', type: 'SYMBOL', data: { fqn: '`src/c.py`/get_item().' } },
  { id: 'sym:B', type: 'SYMBOL', data: { fqn: '`src/a.py`/get_item().' } },
];

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: NODES,
  edges: [
    { source: 'c:G', target: 'sym:G', type: 'DEFINES' },
    { source: 'c:H', target: 'sym:H', type: 'DEFINES' },
    { source: 'a:B', target: 'sym:B', type: 'DEFINES' },
  ],
};

const ORDER = [
  ['a:J', 'exact'],
  ['a:C', 'exact'],
  ['a:K', 'exact'],
  ['a:B', 'exact'],
  ['a:I', 'exact'],
  ['a:L', 'exact'],
  ['b:A2', 'exact'],
  ['b:A', 'exact'],
  ['c:G', 'exact'],
  ['x:M', 'exact'],
  ['a:D', 'exact-ignoring-case'],
  ['a:E', 'prefix'],
  ['a:F', 'substring'],
];

interface Row {
  readonly id: string;
  readonly match: string;
  readonly [key: string]: unknown;
}

interface Result {
  readonly query: string;
  readonly total: number;
  readonly offset: number;
  readonly rows: readonly Row[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isResult(v: unknown): v is Result {
  return (
    isRecord(v) &&
    typeof v['query'] === 'string' &&
    typeof v['total'] === 'number' &&
    typeof v['offset'] === 'number' &&
    Array.isArray(v['rows']) &&
    v['rows'].every(
      (r) => isRecord(r) && typeof r['id'] === 'string' && typeof r['match'] === 'string',
    )
  );
}

function resultOf(envelope: Envelope): Result {
  if (envelope.error !== undefined) {
    throw new Error(`expected a result, got ${envelope.error.code}: ${envelope.error.message}`);
  }
  if (!isResult(envelope.result))
    throw new Error('find_symbol result is not { query, total, offset, rows }');
  return envelope.result;
}

function idsOf(envelope: Envelope): string[] {
  return resultOf(envelope).rows.map((r) => r.id);
}

describe('findSymbol: matching and order (I-16)', () => {
  it('ranks exact, exact-ignoring-case, prefix, substring; then file, line, column, id', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', limit: 100 });
    expect(resultOf(env).rows.map((r) => [r.id, r.match])).toStrictEqual(ORDER);
    expect(resultOf(env).total).toBe(ORDER.length);
  });

  it('gives each row as its declaration plus match', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', path: B });
    expect(resultOf(env)).toStrictEqual({
      query: 'get_item',
      total: 2,
      offset: 0,
      rows: [
        {
          id: 'b:A2',
          name: 'get_item',
          kind: 'method',
          fqn: null,
          file: B,
          range: '9:0-9:9',
          name_range: null,
          signature: null,
          exported: null,
          status: 'ready',
          file_version: 1,
          stale: false,
          match: 'exact',
        },
        {
          id: 'b:A',
          name: 'get_item',
          kind: 'method',
          fqn: null,
          file: B,
          range: '10:4-12:0',
          name_range: null,
          signature: null,
          exported: true,
          status: 'ready',
          file_version: 1,
          stale: false,
          match: 'exact',
        },
      ],
    });
  });

  it('matches an fqn exactly, and never by containing the query', async () => {
    const byFqn = await findSymbol(fixed(PAYLOAD), { query: '`src/a.py`/get_item().' });
    expect(resultOf(byFqn).rows.map((r) => [r.id, r.match])).toStrictEqual([['a:B', 'exact']]);
    const part = await findSymbol(fixed(PAYLOAD), { query: 'get_item().' });
    expect(resultOf(part).total).toBe(0);
  });

  it('answers a name the graph does not declare with no rows: absent, whole and not partial', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'nowhere_declared' });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { query: 'nowhere_declared', total: 0, offset: 0, rows: [] },
    });
  });

  it('matches the case-folded name for a query in another case', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'Forget_ITEM' });
    expect(resultOf(env).rows.map((r) => [r.id, r.match])).toStrictEqual([
      ['a:F', 'exact-ignoring-case'],
    ]);
    expect(resultOf(env).query).toBe('Forget_ITEM');
  });

  it('never matches an fqn by case or by prefix (round two)', async () => {
    const upper = await findSymbol(fixed(PAYLOAD), { query: 'GET_ITEM', limit: 100 });
    expect(idsOf(upper)).not.toContain('c:G');
    const prefix = await findSymbol(fixed(PAYLOAD), { query: '`src/a.py`/get' });
    expect(resultOf(prefix).total).toBe(0);
  });

  it('orders files and ids by code unit, and columns as numbers (round two)', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        file('src/a.py'),
        file('src/B.py'),
        decl('a:b', 'METHOD', 'f', 'src/a.py', '7:1-7:2'),
        decl('a:Z', 'METHOD', 'f', 'src/a.py', '7:1-7:2'),
        decl('a:col10', 'METHOD', 'f', 'src/a.py', '5:10-6:0'),
        decl('a:col9', 'METHOD', 'f', 'src/a.py', '5:9-6:0'),
        decl('B:one', 'METHOD', 'f', 'src/B.py', '9:0-9:1'),
      ],
      edges: [],
    };
    const env = await findSymbol(fixed(payload), { query: 'f' });
    expect(idsOf(env)).toStrictEqual(['B:one', 'a:col9', 'a:col10', 'a:Z', 'a:b']);
  });
});

describe('findSymbol: filters', () => {
  it('keeps only the given kind', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', kind: 'class', limit: 100 });
    expect(idsOf(env)).toStrictEqual(['a:F']);
  });

  it('keeps only exported declarations with exported_only', async () => {
    const env = await findSymbol(fixed(PAYLOAD), {
      query: 'get_item',
      exported_only: true,
      limit: 100,
    });
    expect(idsOf(env)).toStrictEqual(['b:A', 'a:E', 'a:F']);
  });

  it('keeps everything with exported_only false', async () => {
    const env = await findSymbol(fixed(PAYLOAD), {
      query: 'get_item',
      exported_only: false,
      limit: 100,
    });
    expect(resultOf(env).total).toBe(ORDER.length);
  });

  it('keeps a file, or a directory on a / boundary, with or without a trailing /', async () => {
    const q = { query: 'get_item', limit: 100 };
    const inSrc = ORDER.filter(([id]) => id !== 'x:M').map(([id]) => id);
    expect(idsOf(await findSymbol(fixed(PAYLOAD), { ...q, path: 'src' }))).toStrictEqual(inSrc);
    expect(idsOf(await findSymbol(fixed(PAYLOAD), { ...q, path: 'src/' }))).toStrictEqual(inSrc);
    expect(idsOf(await findSymbol(fixed(PAYLOAD), { ...q, path: 'src2' }))).toStrictEqual(['x:M']);
    expect(resultOf(await findSymbol(fixed(PAYLOAD), { ...q, path: 'src/a' })).total).toBe(0);
  });

  it.each(['src//', '/'])(
    'removes only one trailing /: %s matches nothing (round two)',
    async (path) => {
      const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', path });
      expect(resultOf(env).total).toBe(0);
    },
  );

  it('applies every filter together', async () => {
    const env = await findSymbol(fixed(PAYLOAD), {
      query: 'get_item',
      kind: 'method',
      exported_only: true,
      path: A,
    });
    expect(idsOf(env)).toStrictEqual(['a:E']);
  });
});

describe('findSymbol: freshness and the envelope', () => {
  it('names the page rows that are stale in stale_nodes, which makes the answer partial', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', limit: 3 });
    expect(idsOf(env)).toStrictEqual(['a:J', 'a:C', 'a:K']);
    expect(env.stale_nodes).toStrictEqual(['a:C']);
    expect(env.partial).toBe(true);
    expect(env.status).toBe('ready');
  });

  it('leaves out of stale_nodes a stale row that is not on this page', async () => {
    const env = await findSymbol(fixed(PAYLOAD), { query: 'get_item', limit: 1 });
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(false);
  });

  it('answers while indexing, partial', async () => {
    const env = await findSymbol(fixed(PAYLOAD, 'indexing'), { query: 'lookup' });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(idsOf(env)).toStrictEqual(['c:G']);
  });

  it('answers under the state read before the read, not after it', async () => {
    const env = await findSymbol(
      flipping(status('indexing'), status('ready'), () => Promise.resolve(PAYLOAD)),
      { query: 'get_item' },
    );
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
  });

  it('reports graph-unavailable from the state read before the read', async () => {
    const env = await findSymbol(
      flipping(status('starting'), status('error', 'late failure'), () => Promise.resolve(null)),
      { query: 'x' },
    );
    expect(env.status).toBe('starting');
    expect(env.error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open yet (state starting)',
    });
  });

  it('reports read-failed under the state read before the read', async () => {
    const env = await findSymbol(
      flipping(status('indexing'), status('error', 'x'), () => Promise.reject(new Error('gone'))),
      { query: 'x' },
    );
    expect(env.status).toBe('indexing');
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'gone' });
  });

  it('reports a refused cursor under the state read before the read', async () => {
    const first = await findSymbol(fixed(PAYLOAD), { query: 'get_item', limit: 2 });
    const env = await findSymbol(
      flipping(status('indexing'), status('ready'), () => Promise.resolve(PAYLOAD)),
      { query: 'get_items', limit: 2, cursor: first.cursor ?? '' },
    );
    expect(env.status).toBe('indexing');
    expect(env.error?.code).toBe('cursor-invalid');
  });

  it('cuts a page at the 8000-token default budget, measured on the rows as printed (I-15)', async () => {
    // Forty exact rows of 2006 JSON characters each (502 tokens): 15 fit in 8000 (7530), 16 do not
    // (8032). Measured without `match` (16 characters) a row would be 498 tokens and 16 would fit.
    const row = (sig: string) => ({
      id: 'm10',
      name: 'big',
      kind: 'method',
      fqn: null,
      file: A,
      range: '10:0-10:9',
      name_range: null,
      signature: sig,
      exported: null,
      status: 'ready',
      file_version: 1,
      stale: false,
      match: 'exact',
    });
    const sig = 'x'.repeat(2006 - JSON.stringify(row('')).length);
    expect(JSON.stringify(row(sig))).toHaveLength(2006);
    const nodes: GraphNode[] = [file(A)];
    for (let i = 10; i < 50; i += 1) {
      nodes.push(decl(`m${i}`, 'METHOD', 'big', A, `${i}:0-${i}:9`, { signature: sig }));
    }
    const source = fixed({ seq: -1, nodes, edges: [] });
    const first = await findSymbol(source, { query: 'big', limit: 100 });
    expect(resultOf(first).rows[0]).toStrictEqual(row(sig));
    expect(idsOf(first)).toStrictEqual(Array.from({ length: 15 }, (_, i) => `m${i + 10}`));
    expect(first.truncated).toBe(true);
    const second = await findSymbol(source, {
      query: 'big',
      limit: 100,
      cursor: first.cursor ?? '',
    });
    expect(resultOf(second).offset).toBe(15);
    expect(idsOf(second)[0]).toBe('m25');
  });

  it('pages at FIND_SYMBOL_DEFAULT_LIMIT, 20, without a limit', async () => {
    expect(FIND_SYMBOL_DEFAULT_LIMIT).toBe(20);
    const many: GraphNode[] = [file(A)];
    for (let i = 0; i < 25; i += 1) {
      many.push(
        decl(`m${String(i).padStart(2, '0')}`, 'METHOD', 'run', A, `${i + 1}:0-${i + 1}:5`),
      );
    }
    const env = await findSymbol(fixed({ seq: -1, nodes: many, edges: [] }), { query: 'run' });
    expect(resultOf(env).rows).toHaveLength(20);
    expect(resultOf(env).total).toBe(25);
    expect(env.truncated).toBe(true);
    expect(env.cursor).not.toBeNull();
  });
});

describe('findSymbol: the cursor (I-14)', () => {
  it('continues with the same arguments, at the next offset', async () => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', limit: 4 });
    expect(first.truncated).toBe(true);
    const second = await findSymbol(source, {
      query: 'get_item',
      limit: 4,
      cursor: first.cursor ?? '',
    });
    expect(resultOf(second).offset).toBe(4);
    expect(idsOf(second)).toStrictEqual(ORDER.slice(4, 8).map(([id]) => id));
  });

  it('treats an absent exported_only as false, and one trailing / of path as absent', async () => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', path: 'src/', limit: 2 });
    const second = await findSymbol(source, {
      query: 'get_item',
      path: 'src',
      exported_only: false,
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(idsOf(second)).toStrictEqual(['a:K', 'a:B']);
  });

  it('continues the cursor at another limit: limit is not one of its arguments (round two)', async () => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', limit: 2 });
    const second = await findSymbol(source, {
      query: 'get_item',
      limit: 4,
      cursor: first.cursor ?? '',
    });
    expect(resultOf(second).offset).toBe(2);
    expect(idsOf(second)).toStrictEqual(ORDER.slice(2, 6).map(([id]) => id));
  });

  it.each([
    ['another path', { path: 'src' }, { path: 'src/b.py' }],
    ['exported_only turned on', {}, { exported_only: true }],
  ])('refuses the cursor with %s as cursor-invalid (round two)', async (_what, before, after) => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', limit: 2, ...before });
    const env = await findSymbol(source, {
      query: 'get_item',
      limit: 2,
      ...after,
      cursor: first.cursor ?? '',
    });
    expect(env.error?.code).toBe('cursor-invalid');
  });

  it('refuses the cursor with another query as cursor-invalid, an error envelope', async () => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', limit: 2 });
    const env = await findSymbol(source, {
      query: 'get_items',
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: {
        code: 'cursor-invalid',
        message: 'the cursor belongs to another call: repeat the arguments that produced it',
      },
    });
  });

  it('refuses the cursor with another kind', async () => {
    const source = fixed(PAYLOAD);
    const first = await findSymbol(source, { query: 'get_item', limit: 2 });
    const env = await findSymbol(source, {
      query: 'get_item',
      kind: 'method',
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(env.error?.code).toBe('cursor-invalid');
  });

  it('refuses as cursor-stale when the graph gained a matching declaration since', async () => {
    let payload = PAYLOAD;
    const source = sourceOf(() => Promise.resolve(payload));
    const first = await findSymbol(source, { query: 'get_item', limit: 2 });
    payload = { ...PAYLOAD, nodes: [...NODES, decl('a:A0', 'METHOD', 'get_item', A, '2:0-2:9')] };
    const env = await findSymbol(source, {
      query: 'get_item',
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(env.error).toStrictEqual({
      code: 'cursor-stale',
      message: 'the graph changed since the cursor was issued: call again without it',
    });
    expect(env.result).toBeNull();
  });
});

describe('findSymbol: no graph, and failed reads', () => {
  it('is graph-unavailable while no graph is open, under the state', async () => {
    const env = await findSymbol(
      sourceOf(
        () => Promise.resolve(null),
        () => status('starting'),
      ),
      { query: 'x' },
    );
    expect(env).toStrictEqual({
      status: 'starting',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
  });

  it('carries the status error in graph-unavailable', async () => {
    const env = await findSymbol(
      sourceOf(
        () => Promise.resolve(null),
        () => status('error', 'cannot open FalkorDB'),
      ),
      { query: 'x' },
    );
    expect(env.status).toBe('error');
    expect(env.error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open: cannot open FalkorDB',
    });
  });

  it('is read-failed with the message when the read rejects', async () => {
    const env = await findSymbol(
      sourceOf(() => Promise.reject(new Error('socket closed'))),
      { query: 'x' },
    );
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    expect(env.result).toBeNull();
    expect(env.status).toBe('ready');
  });

  it('is read-failed with String() of a thrown non-Error', async () => {
    const env = await findSymbol(
      sourceOf(() => Promise.reject(42)),
      { query: 'x' },
    );
    expect(env.error).toStrictEqual({ code: 'read-failed', message: '42' });
    expect(env.status).toBe('ready');
  });
});

describe('findSymbol: one index per payload (I-17)', () => {
  it('reads a payload it has indexed before no more', async () => {
    let reads = 0;
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return PAYLOAD.nodes;
      },
      get edges() {
        reads += 1;
        return PAYLOAD.edges;
      },
    };
    const source = fixed(counted);
    await findSymbol(source, { query: 'get_item' });
    const afterFirst = reads;
    await findSymbol(source, { query: 'forget' });
    await findSymbol(source, { query: 'get_item', kind: 'class' });
    expect(reads).toBe(afterFirst);
  });
});

// Sprint 90e (controller decision 266; C-MCP I-6, I-27): over a graph holding a code FILE that is not
// ready, a match that FILE would declare is missing, so the answer is partial and says why: the count
// and a pointer, never a path. An error FILE holds no code (C-STORE INV-26).
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';
const BROKEN = 'src/broken.py';

/** A python FILE with `data` (status and error_reason as given), at revision rev:<path>. */
function codeFile(path: string, data: Record<string, unknown>): GraphNode {
  return {
    id: `file:${path}`,
    type: 'FILE',
    data: { path, language: 'python', revision_id: `rev:${path}`, version: 1, ...data },
  };
}

/**
 * src/a.py (ready) declares helper and helper_two. src/broken.py, which on disk declares a helper
 * too, is the FILE `broken`, holding no declaration. README.md is no code FILE (no language).
 */
function withBroken(broken: GraphNode, ...more: GraphNode[]): GraphPayload {
  return {
    seq: -1,
    nodes: [
      codeFile(A, { status: 'ready' }),
      broken,
      ...more,
      { id: 'file:README.md', type: 'FILE', data: { path: 'README.md', revision_id: 'rev:md' } },
      decl('a:helper', 'METHOD', 'helper', A, '1:0-2:0'),
      decl('a:helper2', 'METHOD', 'helper_two', A, '3:0-4:0'),
    ],
    edges: [],
  };
}

const ERROR_BROKEN = codeFile(BROKEN, { status: 'error', error_reason: 'no-tree: no tree' });

describe('findSymbol: code FILEs that are not ready (sprint 90e)', () => {
  it('misses the match an error FILE would hold, and is partial with not_ready', async () => {
    const env = await findSymbol(fixed(withBroken(ERROR_BROKEN)), { query: 'helper' });
    // broken.py's helper is absent: only a.py's two rows.
    expect(idsOf(env)).toStrictEqual(['a:helper', 'a:helper2']);
    expect(env.status).toBe('ready');
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    expect(JSON.stringify(env)).not.toContain('broken');
  });

  it('is partial with not_ready when nothing matches at all', async () => {
    const env = await findSymbol(fixed(withBroken(ERROR_BROKEN)), { query: 'only_in_broken' });
    expect(env.result).toStrictEqual({ query: 'only_in_broken', total: 0, offset: 0, rows: [] });
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it('stays whole on a graph whose code FILEs are all ready', async () => {
    const env = await findSymbol(fixed(withBroken(codeFile(BROKEN, { status: 'ready' }))), {
      query: 'helper',
    });
    expect(idsOf(env)).toStrictEqual(['a:helper', 'a:helper2']);
    expect(env.partial).toBe(false);
    expect('not_ready' in env).toBe(false);
  });

  it('counts every not-ready code FILE, unparsed and indexing too, whatever the path filter', async () => {
    const payload = withBroken(
      ERROR_BROKEN,
      codeFile('src/raw.py', {}),
      codeFile('lib/busy.py', { status: 'indexing' }),
    );
    const env = await findSymbol(fixed(payload), { query: 'helper', path: 'src/a.py' });
    expect(idsOf(env)).toStrictEqual(['a:helper', 'a:helper2']);
    expect(env.not_ready).toStrictEqual({ code_files: 3, see: SEE });
  });

  it('keeps not_ready on a page that continues, and adds none to a refusal', async () => {
    const source = fixed(withBroken(ERROR_BROKEN));
    const first = await findSymbol(source, { query: 'helper', limit: 1 });
    expect(first.truncated).toBe(true);
    expect(first.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    const refused = await findSymbol(source, { query: 'other', cursor: String(first.cursor) });
    expect(refused.error?.code).toBe('cursor-invalid');
    expect('not_ready' in refused).toBe(false);
  });
});

// L5f C21 (decisions 328b, 328c; R9), the cpg-like case: the graph holds one damaged FILE elsewhere,
// ready (the code tier wrote the code it read) but holding a syntax_error. find_symbol of a symbol a
// clean file declares is partial, with not_ready naming one code FILE and the pointer to
// damaged_files; graph_status's damaged_files names that file and its syntax_error.
describe('findSymbol: a damaged FILE elsewhere (L5f, C21)', () => {
  const DAMAGE = '2:13 missing-token';
  const payload = withBroken(codeFile(BROKEN, { status: 'ready', syntax_error: DAMAGE }));

  it('find_symbol of a clean file symbol is partial, not_ready 1 with the damaged_files pointer', async () => {
    const env = await findSymbol(fixed(payload), { query: 'helper_two' });
    expect(idsOf(env)).toStrictEqual(['a:helper2']);
    expect(env.status).toBe('ready');
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it("graph_status's damaged_files names that file and its syntax_error", async () => {
    const env = await graphStatus(fixed(payload));
    expect(env.result).toMatchObject({ counts: { not_ready_files: 1 } });
    expect(env.result).toHaveProperty('damaged_files', {
      total: 1,
      truncated: false,
      files: [{ path: BROKEN, syntax_error: DAMAGE }],
    });
  });
});
