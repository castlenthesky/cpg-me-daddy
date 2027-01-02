// query_cypher (U10.1 part 2c, sprint 90j, C-MCP I-32; controller decision 280), against a scripted
// GraphSource: the memory refusal, the three reads and their arguments, the trust counts before and
// after, error mapping, truncation and value rendering. Expected values come from the doc in
// cypher.ts and C-MCP I-32, and the hand-built driver-shaped values below; FalkorDB itself is
// cypher.integration.test.ts's.

import { EngineError } from '@cpg/engine';
import type { QueryResult } from '@cpg/engine';
import { isWorkspacePath, makeNodeId } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { TRUST_COUNTER_QUERY, queryCypher } from './cypher';
import type { QueryCypherArgs } from './cypher';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { UNLINKED_CALLS_BY_NAME, UNLINKED_CALLS_NOTE, UNLINKED_CALLS_QUERY } from './unlinked';

// L5f (decision 328b; R9): the count read also returns `damaged`: a syntax_error, or an unextracted list (loop 13 decision 630). Its
// place, after language, follows the spec's (status, language, damaged, n, versions) tuple.
const COUNT =
  'MATCH (f:FILE) RETURN f.status AS status, f.language AS language, f.syntax_error IS NOT NULL OR f.unextracted IS NOT NULL AS damaged, count(f) AS n, sum(coalesce(f.version, 0)) AS versions';
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';
const NEEDS_FALKOR =
  "query_cypher runs Cypher on FalkorDB, and this server's store is memory. Set consumers.store: falkor (with store.falkor host, port and graph) in cpg.config.yaml, run cpg index to fill that graph, and restart the server.";

type CountRow =
  | readonly [unknown, unknown, unknown]
  | readonly [unknown, unknown, unknown, unknown];
/**
 * A FILE count read's answer: one row per [status, language, n, versions] (versions 0 when the
 * tuple has three entries); a key whose value is undefined is left out.
 */
function counts(rows: readonly CountRow[]): QueryResult {
  return {
    columns: ['status', 'language', 'n', 'versions'],
    rows: rows.map((r) => {
      const [status, language, n] = r;
      const versions = r.length > 3 ? r[3] : 0;
      const row: Record<string, unknown> = {};
      if (status !== undefined) row['status'] = status;
      if (language !== undefined) row['language'] = language;
      if (n !== undefined) row['n'] = n;
      if (versions !== undefined) row['versions'] = versions;
      return row;
    }),
    rowCount: rows.length,
    elapsedMs: 1,
  };
}
const CLEAN = counts([['ready', 'python', 3]]);

function result(columns: string[], rows: Record<string, unknown>[], elapsedMs = 3.5): QueryResult {
  return { columns, rows, rowCount: rows.length, elapsedMs };
}

/** One scripted reply of source.query: a result (or null), or a rejection; `during` runs first. */
interface Reply {
  readonly value?: QueryResult | null;
  readonly reject?: unknown;
  readonly during?: () => void;
}

/** The created_at of the default counter reading. */
const CREATED = '2026-12-05T00:00:00.000Z';
/** One write counter reading (sprint 90l): a META_DATA row, or none. */
function counter(writeSeq: unknown, createdAt: unknown = CREATED): QueryResult {
  const row: Record<string, unknown> = {};
  if (writeSeq !== undefined) row['write_seq'] = writeSeq;
  if (createdAt !== undefined) row['created_at'] = createdAt;
  return { columns: ['write_seq', 'created_at'], rows: [row], rowCount: 1, elapsedMs: 1 };
}
/** A reading whose row has write_seq 9 and no created_at key (round two, RED review). */
const NO_CREATED: QueryResult = {
  columns: ['write_seq', 'created_at'],
  rows: [{ write_seq: 9 }],
  rowCount: 1,
  elapsedMs: 1,
};
const NO_META: QueryResult = {
  columns: ['write_seq', 'created_at'],
  rows: [],
  rowCount: 0,
  elapsedMs: 1,
};

interface Scripted {
  readonly source: GraphSource;
  /** Every read but the write counter's, in order. */
  readonly calls: { cypher: string; timeoutMs: number; params: unknown }[];
  /** The write counter reads (TRUST_COUNTER_QUERY), in order. */
  readonly counterCalls: { cypher: string; timeoutMs: number; params: unknown }[];
  /** Every read in order: 'counter' or 'read'. */
  readonly order: ('counter' | 'read')[];
  generation: number;
  /** The status fields every later status() gives; a test may change them between reads. */
  over: Partial<SourceStatus>;
}

/**
 * A source whose reads answer `replies` in order; the write counter reads (TRUST_COUNTER_QUERY) answer
 * `counters` in order instead, and counter(5) once those run out.
 */
function scripted(
  replies: readonly Reply[],
  status: Partial<SourceStatus> = {},
  counters: readonly Reply[] = [],
): Scripted {
  const queue = [...replies];
  const counterQueue = [...counters];
  const s: Scripted = {
    calls: [],
    counterCalls: [],
    order: [],
    generation: 1,
    over: status,
    source: {
      status: () => ({
        state: 'ready',
        root: '/ws',
        store: 'falkor',
        engine: null,
        configFile: null,
        warnings: [],
        generation: s.generation,
        updatedAt: 1,
        error: null,
        ...s.over,
      }),
      read: () => Promise.reject(new Error('read: not used by query_cypher')),
      query: (cypher, timeoutMs, params) => {
        if (cypher === TRUST_COUNTER_QUERY) {
          s.counterCalls.push({ cypher, timeoutMs, params });
          s.order.push('counter');
          const c = counterQueue.shift() ?? { value: counter(5) };
          c.during?.();
          if (c.reject !== undefined) return Promise.reject(c.reject);
          return Promise.resolve(c.value ?? null);
        }
        s.calls.push({ cypher, timeoutMs, params });
        s.order.push('read');
        const reply = queue.shift();
        if (reply === undefined) return Promise.reject(new Error('no reply scripted'));
        reply.during?.();
        if (reply.reject !== undefined) return Promise.reject(reply.reject);
        return Promise.resolve(reply.value ?? null);
      },
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    },
  };
  return s;
}

/** The three replies of a clean answer around `answer`. */
const around = (answer: QueryResult, before = CLEAN, after = before): Reply[] => [
  { value: before },
  { value: answer },
  { value: after },
];

const ask = (s: Scripted, args: Partial<QueryCypherArgs> = {}): Promise<Envelope> =>
  queryCypher(s.source, { query: 'MATCH (n) RETURN n', ...args });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resultOf(envelope: Envelope): Record<string, unknown> {
  const r = envelope.result;
  if (!isRecord(r)) throw new Error(`no result: ${JSON.stringify(envelope)}`);
  return r;
}
const rowsOf = (envelope: Envelope): unknown => resultOf(envelope)['rows'];
const trustOf = (envelope: Envelope): unknown => resultOf(envelope)['trust'];

/** The rendered first row's first value of one answer over `value`. */
async function rendered(value: unknown, more: Record<string, unknown>[] = []): Promise<unknown> {
  const s = scripted(around(result(['v'], [{ v: value }, ...more])));
  const rows = rowsOf(await ask(s));
  if (!Array.isArray(rows)) throw new Error('rows is not an array');
  const first: unknown = rows[0];
  return Array.isArray(first) ? first[0] : undefined;
}

const node = (id: number, labels: unknown[], properties: Record<string, unknown>) => ({
  id,
  labels,
  properties,
});
const edge = (
  id: number,
  relationshipType: unknown,
  sourceId: unknown,
  destinationId: unknown,
  properties: Record<string, unknown> = {},
) => ({ id, relationshipType, sourceId, destinationId, properties });

function fileId(path: string): string {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return makeNodeId({ form: 'file', path });
}
function directoryId(path: string): string {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return makeNodeId({ form: 'directory', path });
}

describe('query_cypher: the memory store', () => {
  it('refuses with how to configure falkor, and calls nothing', async () => {
    const s = scripted([], { store: 'memory', state: 'ready' });
    expect(await ask(s)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'cypher-needs-falkor', message: NEEDS_FALKOR },
    });
    expect(s.calls).toStrictEqual([]);
    // Round two (RED review): no write counter read either.
    expect(s.order).toStrictEqual([]);
  });

  it('refuses under the state it reads (indexing)', async () => {
    const s = scripted([], { store: 'memory', state: 'indexing' });
    expect(await ask(s)).toMatchObject({
      status: 'indexing',
      error: { code: 'cypher-needs-falkor' },
    });
  });
});

describe('query_cypher: a store not known yet', () => {
  it('only memory is refused: a null store reads, and no session is graph-unavailable', async () => {
    const s = scripted([{ value: null }], { store: null, state: 'starting' });
    expect(await ask(s)).toMatchObject({
      status: 'starting',
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    expect(s.calls).toHaveLength(1);
  });
});

describe("query_cypher: the first status() is the answer's", () => {
  it('its state is the status and trust.state, whatever a later status() says', async () => {
    const s = scripted([
      {
        value: CLEAN,
        during: () => {
          s.over = { state: 'error', error: 'later' };
        },
      },
      { value: result(['n'], [{ n: 1 }]) },
      { value: CLEAN },
    ]);
    const envelope = await ask(s);
    expect(envelope).toMatchObject({ status: 'ready', partial: false });
    expect(trustOf(envelope)).toMatchObject({ state: 'ready', counted: 'before-and-after' });
  });

  it("graph-unavailable names the first status()'s error, not a later one", async () => {
    const s = scripted(
      [
        {
          value: null,
          during: () => {
            s.over = { state: 'ready', error: null };
          },
        },
      ],
      { state: 'error', error: 'lost FalkorDB' },
    );
    expect(await ask(s)).toMatchObject({
      status: 'error',
      error: { code: 'graph-unavailable', message: 'no graph is open: lost FalkorDB' },
    });
  });
});

describe('query_cypher: the three reads', () => {
  it('counts, runs the query unchanged with the default timeout and no params, then counts again', async () => {
    const s = scripted(around(result(['n'], [])));
    await ask(s, { query: '  MATCH (n)\n RETURN n  ' });
    expect(s.calls).toStrictEqual([
      { cypher: COUNT, timeoutMs: 5000, params: undefined },
      { cypher: '  MATCH (n)\n RETURN n  ', timeoutMs: 5000, params: undefined },
      { cypher: COUNT, timeoutMs: 5000, params: undefined },
    ]);
  });

  it('hands timeout_ms and the params object to the query read only; the count reads keep 5000', async () => {
    const s = scripted(around(result(['n'], [])));
    const params = { name: 'f', ids: [1, 2], none: null };
    await ask(s, { query: 'RETURN $name AS n', timeout_ms: 1234, params });
    expect(s.calls.map((c) => c.timeoutMs)).toStrictEqual([5000, 1234, 5000]);
    expect(s.calls[1]?.params).toBe(params);
    expect([s.calls[0]?.params, s.calls[2]?.params]).toStrictEqual([undefined, undefined]);
  });
});

describe('query_cypher: a clean answer', () => {
  it('is columns, rows in column order, the counts and the envelope, not partial', async () => {
    const s = scripted(
      around(
        result(['a', 'b'], [{ a: 1, b: 'x' }, { a: 2 }], 3.5),
        counts([
          ['ready', 'python', 3],
          [null, null, 2],
        ]),
      ),
    );
    s.generation = 4;
    expect(await ask(s)).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        columns: ['a', 'b'],
        rows: [
          [1, 'x'],
          [2, null],
        ],
        row_count: 2,
        returned: 2,
        elapsed_ms: 3.5,
        trust: {
          state: 'ready',
          generation: 4,
          counted: 'before-and-after',
          write_seq: { before: 5, after: 5 },
          created_at: CREATED,
          code_files_not_ready: 0,
          stale_files: 0,
          error_files: 0,
        },
      },
    });
  });

  it('row_count is QueryResult.rowCount, and truncated when more rows were counted than returned', async () => {
    const answer: QueryResult = { columns: ['n'], rows: [{ n: 1 }], rowCount: 4, elapsedMs: 1 };
    const envelope = await ask(scripted(around(answer)));
    expect(envelope).toMatchObject({ truncated: true });
    expect(resultOf(envelope)).toMatchObject({ row_count: 4, returned: 1 });
  });

  it('a row is laid out by columns, never by its own key order', async () => {
    const s = scripted(around(result(['a', 'b', 'c'], [{ c: 3, b: 2, a: 1 }, { b: 'y' }])));
    expect(rowsOf(await ask(s))).toStrictEqual([
      [1, 2, 3],
      [null, 'y', null],
    ]);
  });

  it('no rows: columns [], rows [], not truncated', async () => {
    const s = scripted(around(result([], [])));
    expect(resultOf(await ask(s))).toMatchObject({
      columns: [],
      rows: [],
      row_count: 0,
      returned: 0,
    });
  });

  it('a state other than ready makes it partial, and trust says the state', async () => {
    const s = scripted(around(result(['n'], [{ n: 1 }])), { state: 'indexing' });
    const envelope = await ask(s);
    expect(envelope).toMatchObject({ status: 'indexing', partial: true });
    expect(trustOf(envelope)).toMatchObject({ state: 'indexing' });
  });
});

describe('query_cypher: trust counts', () => {
  it('sums n by the not-ready, stale and error rules, and says not_ready like every tool', async () => {
    const files = counts([
      ['stale', 'python', 2],
      ['error', 'typescript', 1],
      ['indexing', 'python', 4],
      [null, 'python', 5],
      ['ready', 'python', 9],
      [null, null, 7],
      ['error', null, 3],
      [5, 'python', 1],
      [null, 6, 8],
    ]);
    const s = scripted(around(result(['n'], [{ n: 1 }]), files));
    const envelope = await ask(s);
    // not ready: 2 + 1 + 4 + 5 + 3 + 1 (status 5 is no string: null, with a language: unparsed).
    expect(trustOf(envelope)).toStrictEqual({
      state: 'ready',
      generation: 1,
      counted: 'before-and-after',
      write_seq: { before: 5, after: 5 },
      created_at: CREATED,
      code_files_not_ready: 16,
      stale_files: 2,
      error_files: 4,
    });
    expect(envelope).toMatchObject({ partial: true, not_ready: { code_files: 16, see: SEE } });
  });

  it('a graph with no FILE rows counts zero everywhere', async () => {
    const s = scripted(around(result(['n'], []), counts([])));
    expect(trustOf(await ask(s))).toMatchObject({
      code_files_not_ready: 0,
      stale_files: 0,
      error_files: 0,
    });
  });

  it.each([
    ['not-ready only', [['indexing', null, 1]], [['indexing', null, 2]], [2, 0, 0]],
    [
      'stale only',
      [
        ['stale', null, 1],
        ['indexing', null, 1],
      ],
      [['stale', null, 2]],
      [2, 2, 0],
    ],
    [
      'error only',
      [
        ['error', null, 1],
        ['indexing', null, 1],
      ],
      [['error', null, 2]],
      [2, 0, 2],
    ],
    // The three sums stay equal below; the rows do not (round two, RED review).
    ['a ready file added', [['ready', 'python', 2]], [['ready', 'python', 3]], [0, 0, 0]],
    ['a ready file removed', [['ready', 'python', 2, 2]], [['ready', 'python', 1, 1]], [0, 0, 0]],
    [
      'a ready file rewritten in place',
      [['ready', 'python', 3, 5]],
      [['ready', 'python', 3, 6]],
      [0, 0, 0],
    ],
    [
      'two files trading statuses',
      [
        ['stale', 'python', 1],
        ['ready', 'typescript', 1],
      ],
      [
        ['ready', 'python', 1],
        ['stale', 'typescript', 1],
      ],
      [1, 1, 0],
    ],
    [
      'a file moving between languages',
      [['ready', 'python', 1, 1]],
      [['ready', 'typescript', 1, 1]],
      [0, 0, 0],
    ],
  ] as const)(
    'rows that differ before and after (%s): changed-during-query, the after counts, partial',
    async (_name, before, after, [notReady, stale, error]) => {
      const s = scripted(around(result(['n'], [{ n: 1 }]), counts(before), counts(after)));
      const envelope = await ask(s);
      expect(envelope.partial).toBe(true);
      expect(trustOf(envelope)).toStrictEqual({
        state: 'ready',
        generation: 1,
        counted: 'changed-during-query',
        write_seq: { before: 5, after: 5 },
        created_at: CREATED,
        code_files_not_ready: notReady,
        stale_files: stale,
        error_files: error,
      });
    },
  );

  it('the same rows in another order are not a change', async () => {
    const rows: CountRow[] = [
      ['ready', 'python', 3, 7],
      ['ready', 'typescript', 2, 2],
      [null, null, 4, 0],
    ];
    const s = scripted(around(result(['n'], [{ n: 1 }]), counts(rows), counts(rows.toReversed())));
    const envelope = await ask(s);
    expect(envelope.partial).toBe(false);
    expect(trustOf(envelope)).toMatchObject({ counted: 'before-and-after' });
  });

  it('rows that normalise alike are alike (a non-string status is null)', async () => {
    const s = scripted(
      around(
        result(['n'], [{ n: 1 }]),
        counts([[5, 'python', 1, 1]]),
        counts([[null, 'python', 1, 1]]),
      ),
    );
    expect(trustOf(await ask(s))).toMatchObject({ counted: 'before-and-after' });
  });

  it('the generation moving during the first count read is seen (it is read just before it)', async () => {
    const s = scripted([
      {
        value: CLEAN,
        during: () => {
          s.generation = 2;
        },
      },
      { value: result(['n'], [{ n: 1 }]) },
      { value: CLEAN },
    ]);
    expect(trustOf(await ask(s))).toMatchObject({ generation: 2, counted: 'changed-during-query' });
  });

  it('the generation moving during the query, counts equal: changed, partial, the later generation', async () => {
    const s = scripted([
      { value: CLEAN },
      {
        value: result(['n'], [{ n: 1 }]),
        during: () => {
          s.generation = 2;
        },
      },
      { value: CLEAN },
    ]);
    const envelope = await ask(s);
    expect(envelope.partial).toBe(true);
    expect(envelope.not_ready).toBeUndefined();
    expect(trustOf(envelope)).toStrictEqual({
      state: 'ready',
      generation: 2,
      counted: 'changed-during-query',
      write_seq: { before: 5, after: 5 },
      created_at: CREATED,
      code_files_not_ready: 0,
      stale_files: 0,
      error_files: 0,
    });
  });

  it('the generation moving during the last count read is seen (it is read just after it)', async () => {
    const s = scripted([
      { value: CLEAN },
      { value: result(['n'], [{ n: 1 }]) },
      {
        value: CLEAN,
        during: () => {
          s.generation = 3;
        },
      },
    ]);
    // The generation is read after the third read resolves, so 3 is the later reading.
    expect(trustOf(await ask(s))).toMatchObject({ generation: 3, counted: 'changed-during-query' });
  });

  it.each([
    ['a string', '3'],
    ['negative', -1],
    ['fractional', 1.5],
    ['missing', undefined],
    ['null', null],
  ])('a count row whose n is %s fails the answer (read-failed)', async (_name, n) => {
    const s = scripted(around(result(['n'], [{ n: 1 }]), counts([['ready', 'python', n]])));
    expect(await ask(s)).toMatchObject({
      result: null,
      error: { code: 'read-failed', message: 'the FILE count read gave a row without a count' },
    });
    expect(s.calls).toHaveLength(1);
  });

  it.each([
    ['a string', '3'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['missing', undefined],
    ['null', null],
  ])('a count row whose versions is %s fails the answer (read-failed)', async (_name, versions) => {
    const s = scripted(
      around(result(['n'], [{ n: 1 }]), counts([['ready', 'python', 1, versions]])),
    );
    expect(await ask(s)).toMatchObject({
      result: null,
      error: { code: 'read-failed', message: 'the FILE count read gave a row without a count' },
    });
    expect(s.calls).toHaveLength(1);
  });

  it('a negative or fractional version sum is still a sum (any finite number)', async () => {
    const s = scripted(around(result(['n'], [{ n: 1 }]), counts([['ready', 'python', 1, -2.5]])));
    expect(trustOf(await ask(s))).toMatchObject({ counted: 'before-and-after' });
  });

  it('a bad count in the after read fails it too, after all three reads', async () => {
    const s = scripted(around(result(['n'], [{ n: 1 }]), CLEAN, counts([['ready', null, 'x']])));
    expect(await ask(s)).toMatchObject({ error: { code: 'read-failed' } });
    expect(s.calls).toHaveLength(3);
  });
});

// L5f (decisions 328b, 328c; R9): a count row's damaged is true only when the value is exactly true;
// code_files_not_ready sums n over rows with fileNotReady(status, language, damaged), and the change
// check compares (status, language, damaged, n, versions) multisets.
type DamagedRow = readonly [unknown, unknown, unknown, number, number];
function damagedCounts(rows: readonly DamagedRow[]): QueryResult {
  return {
    columns: ['status', 'language', 'damaged', 'n', 'versions'],
    rows: rows.map(([status, language, damaged, n, versions]) => ({
      status,
      language,
      damaged,
      n,
      versions,
    })),
    rowCount: rows.length,
    elapsedMs: 1,
  };
}

describe('query_cypher: damaged count rows (L5f)', () => {
  it('counts a damaged ready row as not ready; only exactly true is damaged', async () => {
    const files = damagedCounts([
      ['ready', 'python', true, 2, 0],
      ['ready', 'python', false, 3, 0],
      ['ready', 'python', 'true', 4, 0],
      ['ready', 'typescript', 1, 5, 0],
      ['ready', 'typescript', null, 6, 0],
      ['stale', 'python', true, 1, 0],
      ['error', 'python', false, 7, 0],
    ]);
    const s = scripted(around(result(['n'], [{ n: 1 }]), files));
    const envelope = await ask(s);
    // not ready: 2 (damaged) + 1 (stale) + 7 (error); 'true', 1 and null are not true.
    expect(trustOf(envelope)).toMatchObject({
      counted: 'before-and-after',
      code_files_not_ready: 10,
      stale_files: 1,
      error_files: 7,
    });
    expect(envelope).toMatchObject({ partial: true, not_ready: { code_files: 10, see: SEE } });
  });

  it('rows differing only in damaged are a change; the same multiset in another order is not', async () => {
    const before = damagedCounts([
      ['ready', 'python', true, 1, 3],
      ['ready', 'typescript', false, 1, 4],
    ]);
    const after = damagedCounts([
      ['ready', 'python', false, 1, 3],
      ['ready', 'typescript', true, 1, 4],
    ]);
    const changed = await ask(scripted(around(result(['n'], [{ n: 1 }]), before, after)));
    expect(trustOf(changed)).toMatchObject({
      counted: 'changed-during-query',
      code_files_not_ready: 1,
    });
    // A guard: the same rows reordered stay unchanged.
    const reordered = damagedCounts([
      ['ready', 'typescript', false, 1, 4],
      ['ready', 'python', true, 1, 3],
    ]);
    const same = await ask(scripted(around(result(['n'], [{ n: 1 }]), before, reordered)));
    expect(trustOf(same)).toMatchObject({ counted: 'before-and-after', code_files_not_ready: 1 });
  });
});

describe('query_cypher: no session', () => {
  it.each([
    ['the first count read', 1],
    ['the query', 2],
    ['the second count read', 3],
  ])('null from %s: graph-unavailable at once', async (_name, at) => {
    const replies: Reply[] = around(result(['n'], [{ n: 1 }]));
    replies[at - 1] = { value: null };
    const s = scripted(replies, { state: 'starting' });
    expect(await ask(s)).toStrictEqual({
      status: 'starting',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    expect(s.calls).toHaveLength(at);
  });

  it("graph-unavailable names the source's error when it has one", async () => {
    const s = scripted([{ value: null }], { state: 'error', error: 'lost FalkorDB' });
    expect(await ask(s)).toMatchObject({
      status: 'error',
      error: { code: 'graph-unavailable', message: 'no graph is open: lost FalkorDB' },
    });
  });
});

describe('query_cypher: errors are envelopes, never empty results', () => {
  const timeout = new EngineError({
    kind: 'engine-timeout',
    budgetMs: 5,
    elapsedMs: 6,
    message: 'the query ran past its 5 ms budget: Query timed out',
  });
  const rejected = new EngineError({
    kind: 'engine-rejected',
    message: 'graph.RO_QUERY is to be executed only on read-only queries',
    query: 'CREATE (:X)',
  });
  const unavailable = new EngineError({
    kind: 'engine-unavailable',
    endpoint: '127.0.0.1:6385',
    message: 'lost FalkorDB at 127.0.0.1:6385: closed',
  });

  const notWhole = new EngineError({
    kind: 'engine-rejected',
    message: 'the graph at 127.0.0.1:6385/g is not whole',
    notWhole: true,
  });

  it.each([
    ['engine-timeout', timeout, 'query-timeout', timeout.message],
    ['engine-rejected', rejected, 'query-rejected', rejected.message],
    ['engine-unavailable', unavailable, 'read-failed', unavailable.message],
    // Sprint 15D: the graph was refused, not the query.
    ['a graph that is not whole', notWhole, 'read-failed', notWhole.message],
    ['a plain Error', new Error('boom'), 'read-failed', 'boom'],
    ['a non-Error', 'just a string', 'read-failed', 'just a string'],
  ] as const)('the query rejecting with %s: %s', async (_name, error, code, message) => {
    const s = scripted([{ value: CLEAN }, { reject: error }, { value: CLEAN }]);
    expect(await ask(s)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code, message },
    });
    expect(s.calls).toHaveLength(2);
  });

  it.each([
    ['the first count read', 1, 'before', timeout, timeout.message],
    ['the first count read', 1, 'before', rejected, rejected.message],
    ['the first count read', 1, 'before', unavailable, unavailable.message],
    ['the first count read', 1, 'before', 'just a string', 'just a string'],
    ['the second count read', 3, 'after', timeout, timeout.message],
    ['the second count read', 3, 'after', rejected, rejected.message],
    ['the second count read', 3, 'after', new Error('boom'), 'boom'],
  ] as const)(
    "%s rejecting is read-failed in its own name, never the query's (%#)",
    async (_name, at, when, error, message) => {
      const replies: Reply[] = around(result(['n'], [{ n: 1 }]));
      replies[at - 1] = { reject: error };
      const s = scripted(replies);
      expect(await ask(s)).toStrictEqual({
        status: 'ready',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: null,
        error: {
          code: 'read-failed',
          message: `the FILE count read ${when} the query failed: ${message}`,
        },
      });
      expect(s.calls).toHaveLength(at);
    },
  );
});

// tokensOf(row) = ceil(JSON.stringify(row).length / 4); ["x...x"] is n + 4 characters.
const cell = (tokens: number) => ({ v: 'x'.repeat(tokens * 4 - 4) });

describe('query_cypher: truncation by the token budget, no cursor', () => {
  it('takes rows while their sum stays at or under 8000 tokens, and cuts the rest', async () => {
    const s = scripted(around(result(['v'], [cell(4000), cell(4000), cell(1)])));
    const envelope = await ask(s);
    expect(envelope).toMatchObject({ truncated: true, cursor: null });
    expect(resultOf(envelope)).toMatchObject({ row_count: 3, returned: 2 });
    expect(rowsOf(envelope)).toHaveLength(2);
  });

  it('stops at the first row over, even when a later one would fit', async () => {
    const s = scripted(around(result(['v'], [cell(4000), cell(4001), cell(1)])));
    expect(resultOf(await ask(s))).toMatchObject({ row_count: 3, returned: 1 });
  });

  it('a first row alone over the budget is not returned', async () => {
    const s = scripted(around(result(['v'], [cell(8001), cell(1)])));
    const envelope = await ask(s);
    expect(envelope).toMatchObject({ truncated: true, cursor: null });
    expect(resultOf(envelope)).toMatchObject({ rows: [], row_count: 2, returned: 0 });
  });

  it('exactly the budget in one row is returned whole', async () => {
    const s = scripted(around(result(['v'], [cell(8000)])));
    expect(await ask(s)).toMatchObject({ truncated: false });
  });
});

describe('query_cypher: values', () => {
  it.each([
    ['a string', 'a', 'a'],
    ['true', true, true],
    ['false', false, false],
    ['zero', 0, 0],
    ['a double', -1.5, -1.5],
    ['NaN', Number.NaN, 'NaN'],
    ['Infinity', Number.POSITIVE_INFINITY, 'Infinity'],
    ['-Infinity', Number.NEGATIVE_INFINITY, '-Infinity'],
    ['null', null, null],
    ['undefined', undefined, null],
  ])('%s', async (_name, value, expected) => {
    expect(await rendered(value)).toStrictEqual(expected);
  });

  it('a list, nested, each element rendered', async () => {
    expect(await rendered([1, [Number.NaN, 'a'], null])).toStrictEqual([1, ['NaN', 'a'], null]);
  });

  it('a map: keys in code-unit order, at every depth', async () => {
    const value = { b: 1, B: { d: 2, c: Number.NaN }, a: [{ z: 1, y: 2 }], _: null };
    expect(JSON.stringify(await rendered(value))).toBe(
      '{"B":{"c":"NaN","d":2},"_":null,"a":[{"y":2,"z":1}],"b":1}',
    );
  });

  it('a null-prototype map is a map', async () => {
    const value = { __proto__: null, b: 2, a: 1 };
    expect(Object.getPrototypeOf(value)).toBeNull();
    expect(JSON.stringify(await rendered(value))).toBe('{"a":1,"b":2}');
  });

  it('anything else is its String() (a temporal value, say)', async () => {
    class Instant {
      toString(): string {
        return '2026-12-05T10:00:00';
      }
    }
    expect(await rendered(new Instant())).toBe('2026-12-05T10:00:00');
  });

  it('a node: the CPG id, labels sorted, properties as a map', async () => {
    const value = node(7, ['METHOD', 'CPG'], {
      name: 'f',
      id: 'm1',
      file: 'a.py',
      range: '1:0-2:0',
    });
    const out = await rendered(value);
    expect(out).toStrictEqual({
      kind: 'node',
      id: 'm1',
      labels: ['CPG', 'METHOD'],
      properties: { file: 'a.py', id: 'm1', name: 'f', range: '1:0-2:0' },
    });
    expect(JSON.stringify(out)).toBe(
      '{"kind":"node","id":"m1","labels":["CPG","METHOD"],"properties":{"file":"a.py","id":"m1","name":"f","range":"1:0-2:0"}}',
    );
  });

  it("a node's and an edge's property values are rendered too, at every depth", async () => {
    const props = { z: Number.NaN, a: { d: 1, c: [Number.POSITIVE_INFINITY] } };
    const n = await rendered(node(1, ['X'], props));
    expect(JSON.stringify(n)).toBe(
      '{"kind":"node","id":null,"labels":["X"],"properties":{"a":{"c":["Infinity"],"d":1},"z":"NaN"}}',
    );
    const e = await rendered(edge(2, 'CALLS', 8, 9, props));
    expect(JSON.stringify(e)).toBe(
      '{"kind":"edge","type":"CALLS","from":null,"to":null,"falkor_internal_from":8,"falkor_internal_to":9,"properties":{"a":{"c":["Infinity"],"d":1},"z":"NaN"}}',
    );
  });

  it.each([
    ['FILE by makeNodeId', ['FILE'], { path: 'src/a.py' }, fileId('src/a.py')],
    ['DIRECTORY by makeNodeId', ['DIRECTORY'], { path: 'src' }, directoryId('src')],
    ['the root DIRECTORY', ['DIRECTORY'], { path: '.' }, directoryId('.')],
    ['a FILE at the root path: null', ['FILE'], { path: '.' }, null],
    ['a FILE path outside the workspace: null', ['FILE'], { path: '../x.py' }, null],
    ['a FILE path that is no string: null', ['FILE'], { path: 5 }, null],
    ['SYMBOL by its fqn', ['SYMBOL'], { fqn: 'pkg.f', id: 'ignored' }, 'pkg.f'],
    ['TAG by its name', ['TAG'], { name: 'hot' }, 'hot'],
    ['a CPG node by its id', ['CALL', 'CPG'], { id: 'c1' }, 'c1'],
    ['the first known label decides', ['CPG', 'X', 'SYMBOL', 'METHOD'], { fqn: 'q', id: 'm' }, 'q'],
    ['META_DATA (no key): null', ['META_DATA'], { schema_version: 9 }, null],
    ['no known label: null', ['X'], { id: 'x' }, null],
    ['no labels: null', [], { id: 'x' }, null],
    ['a key that is no string: null', ['METHOD'], { id: 3 }, null],
    ['a missing key: null', ['METHOD'], { name: 'f' }, null],
  ])('node id: %s', async (_name, labels, properties, id) => {
    expect(await rendered(node(1, labels, properties))).toMatchObject({ kind: 'node', id });
  });

  it('an edge whose endpoints are in the same row: CPG ids, no internal ids', async () => {
    const s = scripted(
      around(
        result(
          ['a', 'r', 'b'],
          [
            {
              a: node(1, ['CALL'], { id: 'c1' }),
              r: edge(9, 'CALLS', 1, 2, { status: 'resolved' }),
              b: node(2, ['SYMBOL'], { fqn: 'pkg.f' }),
            },
          ],
        ),
      ),
    );
    const rows = rowsOf(await ask(s));
    expect(JSON.stringify(Array.isArray(rows) ? rows[0] : null)).toBe(
      JSON.stringify([
        { kind: 'node', id: 'c1', labels: ['CALL'], properties: { id: 'c1' } },
        {
          kind: 'edge',
          type: 'CALLS',
          from: 'c1',
          to: 'pkg.f',
          falkor_internal_from: null,
          falkor_internal_to: null,
          properties: { status: 'resolved' },
        },
        { kind: 'node', id: 'pkg.f', labels: ['SYMBOL'], properties: { fqn: 'pkg.f' } },
      ]),
    );
  });

  it('an endpoint outside the result: null, with the raw internal id', async () => {
    expect(await rendered(edge(9, 'CALLS', 11, 12))).toStrictEqual({
      kind: 'edge',
      type: 'CALLS',
      from: null,
      to: null,
      falkor_internal_from: 11,
      falkor_internal_to: 12,
      properties: {},
    });
  });

  it('endpoints from other rows, nested values and rows past the budget all count (one snapshot)', async () => {
    const big = { v: 'x'.repeat(40_000) };
    const out = await rendered(edge(9, 'IMPORTS', 1, 2), [
      { v: { inner: [node(1, ['IMPORT', 'CPG'], { id: 'i1' })] } },
      big,
      { v: node(2, ['SYMBOL'], { fqn: 'm.g' }) },
    ]);
    expect(out).toMatchObject({
      from: 'i1',
      to: 'm.g',
      falkor_internal_from: null,
      falkor_internal_to: null,
    });
  });

  it('an endpoint in the result whose CPG id is null: null, with the raw internal id', async () => {
    const out = await rendered(edge(9, 'X', 1, 2), [
      { v: node(1, ['META_DATA'], {}) },
      { v: node(2, ['SYMBOL'], { fqn: 'm.g' }) },
    ]);
    expect(out).toMatchObject({
      from: null,
      falkor_internal_from: 1,
      to: 'm.g',
      falkor_internal_to: null,
    });
  });

  it('a path: its nodes and edges, ids resolved from its own nodes', async () => {
    const path = {
      edges: [edge(5, 'CALLS', 1, 2)],
      nodes: [node(1, ['CALL'], { id: 'c1' }), node(2, ['SYMBOL'], { fqn: 'pkg.f' })],
    };
    const out = await rendered(path);
    expect(Object.keys(out ?? {})).toStrictEqual(['kind', 'nodes', 'edges']);
    expect(out).toStrictEqual({
      kind: 'path',
      nodes: [
        { kind: 'node', id: 'c1', labels: ['CALL'], properties: { id: 'c1' } },
        { kind: 'node', id: 'pkg.f', labels: ['SYMBOL'], properties: { fqn: 'pkg.f' } },
      ],
      edges: [
        {
          kind: 'edge',
          type: 'CALLS',
          from: 'c1',
          to: 'pkg.f',
          falkor_internal_from: null,
          falkor_internal_to: null,
          properties: {},
        },
      ],
    });
  });

  it.each([
    ['a node with a string id', { id: '7', labels: ['CALL'], properties: { id: 'c' } }],
    ['a node with an extra key', { id: 7, labels: ['CALL'], properties: {}, extra: 1 }],
    // Sabotage follow-up (sprint 90j): an extra key sorting after the shape's own keys.
    ['a node with an extra key sorting last', { id: 7, labels: ['CALL'], properties: {}, zzz: 1 }],
    ['an edge with an extra key sorting last', { ...edge(1, 'CALLS', 1, 2), zzz: 1 }],
    ['a path with an extra key sorting last', { nodes: [], edges: [], zzz: 0 }],
    ['a node with a label that is no string', { id: 7, labels: [3], properties: {} }],
    ['a node whose properties are a list', { id: 7, labels: ['CALL'], properties: [] }],
    ['a node whose properties are null', { id: 7, labels: ['CALL'], properties: null }],
    ['an edge whose type is no string', edge(1, 4, 1, 2)],
    ['an edge whose source is no number', edge(1, 'CALLS', '1', 2)],
    ['an edge whose target is no number', edge(1, 'CALLS', 1, null)],
    ['a path holding a non-node', { nodes: [{ a: 1 }], edges: [] }],
    ['a path holding a non-edge', { nodes: [], edges: [{ a: 1 }] }],
    ['a path with an extra key', { nodes: [], edges: [], length: 0 }],
    ['an edge whose properties are a list', { ...edge(1, 'CALLS', 1, 2), properties: [] }],
    ['an edge whose properties are null', { ...edge(1, 'CALLS', 1, 2), properties: null }],
    ['an edge with an extra key', { ...edge(1, 'CALLS', 1, 2), extra: 1 }],
    ['a node whose id is no number', { id: null, labels: ['CALL'], properties: {} }],
  ])('%s is a map', async (_name, value) => {
    const out = await rendered(value);
    if (typeof out !== 'object' || out === null) throw new Error('not a map');
    expect(out).not.toHaveProperty('kind');
    expect(Object.keys(out)).toStrictEqual(Object.keys(value).toSorted());
  });

  it("an object with a node's or an edge's keys but a class prototype is no plain object: its String()", async () => {
    class Shaped {
      id = 1;
      labels = ['CALL'];
      properties = { id: 'c1' };
      toString(): string {
        return 'a shaped instance';
      }
    }
    class EdgeShaped {
      id = 1;
      relationshipType = 'CALLS';
      sourceId = 1;
      destinationId = 2;
      properties = {};
      toString(): string {
        return 'an edge-shaped instance';
      }
    }
    expect(await rendered(new Shaped())).toBe('a shaped instance');
    expect(await rendered(new EdgeShaped())).toBe('an edge-shaped instance');
  });

  it('a node whose properties have a class prototype is no node (properties must be a plain object)', async () => {
    class Props {
      id = 'c1';
    }
    const out = await rendered({ id: 1, labels: ['CALL'], properties: new Props() });
    expect(out).not.toHaveProperty('kind');
  });

  it("a map literal with exactly a node's keys and types renders as a node (the driver gives both as plain objects)", async () => {
    expect(await rendered({ properties: { id: 'x' }, labels: ['CALL'], id: 1 })).toMatchObject({
      kind: 'node',
      id: 'x',
    });
  });
});

// Sprint 90l (controller decision 284; C-STORE INV-28): the write counter, read first and last.
/** A clean answer's three replies, for the write counter cases. */
function cleanReplies(): Reply[] {
  return around(result(['n'], [{ n: 1 }]));
}

describe('query_cypher: the write counter (sprint 90l)', () => {
  it('reads the counter first and last, each with 5000 and no params, around the three reads', async () => {
    const s = scripted(cleanReplies());
    // Round two: the query's own timeout and params never reach the counter reads.
    await ask(s, { timeout_ms: 20000, params: { x: 1 } });
    expect(s.order).toStrictEqual(['counter', 'read', 'read', 'read', 'counter']);
    expect(s.counterCalls).toStrictEqual([
      { cypher: TRUST_COUNTER_QUERY, timeoutMs: 5000, params: undefined },
      { cypher: TRUST_COUNTER_QUERY, timeoutMs: 5000, params: undefined },
    ]);
    expect(TRUST_COUNTER_QUERY).toBe(
      'MATCH (m:META_DATA) RETURN m.write_seq AS write_seq, m.created_at AS created_at LIMIT 1',
    );
  });

  it('equal valid readings, rows and generation unchanged: before-and-after, not partial', async () => {
    const envelope = await ask(
      scripted(cleanReplies(), {}, [{ value: counter(9) }, { value: counter(9) }]),
    );
    expect(envelope.partial).toBe(false);
    expect(trustOf(envelope)).toMatchObject({
      counted: 'before-and-after',
      write_seq: { before: 9, after: 9 },
      created_at: CREATED,
    });
  });

  it('write_seq moving with every FILE row equal (a resolver edge, say): changed, partial', async () => {
    const envelope = await ask(
      scripted(cleanReplies(), {}, [{ value: counter(9) }, { value: counter(10) }]),
    );
    expect(envelope.partial).toBe(true);
    expect(trustOf(envelope)).toMatchObject({
      counted: 'changed-during-query',
      write_seq: { before: 9, after: 10 },
    });
  });

  it('created_at changing with write_seq equal (GRAPH.DELETE and a fresh bootstrap): changed', async () => {
    const envelope = await ask(
      scripted(cleanReplies(), {}, [
        { value: counter(0, '2026-12-05T00:00:00.000Z') },
        { value: counter(0, '2026-12-05T00:00:09.000Z') },
      ]),
    );
    expect(envelope.partial).toBe(true);
    expect(trustOf(envelope)).toMatchObject({
      counted: 'changed-during-query',
      write_seq: { before: 0, after: 0 },
      created_at: '2026-12-05T00:00:09.000Z',
    });
  });

  it.each([
    ['no META_DATA before', NO_META, counter(9), { before: null, after: 9 }, CREATED],
    ['no META_DATA after', counter(9), NO_META, { before: 9, after: null }, null],
    ['a string write_seq', counter('9'), counter(9), { before: null, after: 9 }, CREATED],
    ['a negative write_seq', counter(-1), counter(-1), { before: null, after: null }, null],
    ['a fractional write_seq', counter(1.5), counter(1.5), { before: null, after: null }, null],
    ['a null write_seq', counter(null), counter(null), { before: null, after: null }, null],
    ['no created_at after', counter(9), NO_CREATED, { before: 9, after: null }, null],
    ['a numeric created_at before', counter(9, 5), counter(9), { before: null, after: 9 }, CREATED],
  ] as const)(
    '%s, nothing else moved: no-write-counter, partial (INV-28: it proves nothing unchanged)',
    async (_name, before, after, writeSeq, createdAt) => {
      const envelope = await ask(
        scripted(cleanReplies(), {}, [{ value: before }, { value: after }]),
      );
      expect(envelope.partial).toBe(true);
      expect(trustOf(envelope)).toMatchObject({
        counted: 'no-write-counter',
        write_seq: writeSeq,
        created_at: createdAt,
      });
    },
  );

  it('a FILE row change is changed-during-query even with no counter', async () => {
    const s = scripted(
      around(result(['n'], [{ n: 1 }]), CLEAN, counts([['ready', 'python', 4]])),
      {},
      [{ value: NO_META }, { value: NO_META }],
    );
    expect(trustOf(await ask(s))).toMatchObject({ counted: 'changed-during-query' });
  });

  it('the counter read before rejecting: read-failed in its own name, and nothing else is read', async () => {
    const s = scripted(cleanReplies(), {}, [{ reject: new Error('boom') }]);
    expect(await ask(s)).toMatchObject({
      partial: true,
      result: null,
      error: {
        code: 'read-failed',
        message: 'the write counter read before the query failed: boom',
      },
    });
    expect(s.calls).toStrictEqual([]);
  });

  it('the counter read after rejecting: read-failed in its own name, after all three reads', async () => {
    const s = scripted(cleanReplies(), {}, [{ value: counter(1) }, { reject: 'gone' }]);
    expect(await ask(s)).toMatchObject({
      result: null,
      error: {
        code: 'read-failed',
        message: 'the write counter read after the query failed: gone',
      },
    });
    expect(s.calls).toHaveLength(3);
  });

  it('a counter read rejecting with an engine timeout is still read-failed in its own name', async () => {
    const timeout = new EngineError({
      kind: 'engine-timeout',
      budgetMs: 5000,
      elapsedMs: 5001,
      message: 'the query ran past its 5000 ms budget: Query timed out',
    });
    const s = scripted(cleanReplies(), {}, [{ reject: timeout }]);
    expect(await ask(s)).toMatchObject({
      result: null,
      error: {
        code: 'read-failed',
        message: `the write counter read before the query failed: ${timeout.message}`,
      },
    });
  });

  it('the after counter read giving null is graph-unavailable, after the three reads', async () => {
    const s = scripted(cleanReplies(), { state: 'error', error: 'lost FalkorDB' }, [
      { value: counter(1) },
      { value: null },
    ]);
    expect(await ask(s)).toMatchObject({
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open: lost FalkorDB' },
    });
    expect(s.calls).toHaveLength(3);
  });

  it('a counter read giving null (no session) is graph-unavailable at once', async () => {
    const s = scripted(cleanReplies(), { state: 'error', error: 'lost FalkorDB' }, [
      { value: null },
    ]);
    expect(await ask(s)).toMatchObject({
      error: { code: 'graph-unavailable', message: 'no graph is open: lost FalkorDB' },
    });
    expect(s.calls).toStrictEqual([]);
  });

  it('the generation is read just before the first counter read and just after the last', async () => {
    const first = scripted(cleanReplies(), {}, [
      {
        value: counter(1),
        during: () => {
          first.generation = 2;
        },
      },
    ]);
    expect(trustOf(await ask(first))).toMatchObject({
      generation: 2,
      counted: 'changed-during-query',
    });
    const last = scripted(cleanReplies(), {}, [
      { value: counter(1) },
      {
        value: counter(1),
        during: () => {
          last.generation = 7;
        },
      },
    ]);
    expect(trustOf(await ask(last))).toMatchObject({
      generation: 7,
      counted: 'changed-during-query',
    });
  });
});

// Issue 127: an answer read from CALLS or REFERENCES edges says how many calls have none.
describe('query_cypher: the calls with no link (C-MCP I-37)', () => {
  const CALLS_QUERY = 'MATCH (c:CALL)-[:CALLS]->(s:SYMBOL) RETURN s.fqn AS s';
  const ROWS = result(
    ['status', 'reason', 'linked', 'n'],
    [
      { status: 'unresolved', reason: 'receiver-unknown', linked: false, n: 7 },
      { status: 'unresolved', reason: 'no-definition', linked: false, n: 2 },
      { status: 'external', reason: 'builtin', linked: false, n: 40 },
      { status: null, reason: null, linked: true, n: 11 },
    ],
  );
  const answered = (third: Reply): Scripted =>
    scripted([{ value: CLEAN }, { value: result(['s'], [{ s: 'a.f' }]) }, third, { value: CLEAN }]);

  it('says how many, by reason, with the external ones apart, and how to list them; partial stays false', async () => {
    const envelope = await ask(answered({ value: ROWS }), { query: CALLS_QUERY });
    expect(envelope).toMatchObject({ status: 'ready', partial: false });
    expect(envelope).not.toHaveProperty('not_ready');
    expect(trustOf(envelope)).toMatchObject({ counted: 'before-and-after' });
    expect(trustOf(envelope)).toHaveProperty('unlinked_calls', {
      total: 9,
      by_reason: { 'no-definition': 2, 'receiver-unknown': 7 },
      external: 40,
      of_calls: 60,
      note: UNLINKED_CALLS_NOTE,
      list_by_name: UNLINKED_CALLS_BY_NAME,
    });
    expect(UNLINKED_CALLS_NOTE).toContain('does not mean no call');
    expect(UNLINKED_CALLS_BY_NAME).toContain('$name');
  });

  it('costs an agent under 600 characters', async () => {
    const envelope = await ask(answered({ value: ROWS }), { query: CALLS_QUERY });
    const trust = trustOf(envelope);
    const added = isRecord(trust) ? JSON.stringify(trust['unlinked_calls']) : '';
    expect(added.length).toBeGreaterThan(0);
    expect(added.length).toBeLessThan(600);
  });

  it('reads the counts once, after the query and inside both pairs of trust reads', async () => {
    const s = answered({ value: ROWS });
    await ask(s, { query: CALLS_QUERY, timeout_ms: 900, params: { x: 1 } });
    expect(s.order).toStrictEqual(['counter', 'read', 'read', 'read', 'read', 'counter']);
    expect(s.calls.map((c) => c.cypher)).toStrictEqual([
      COUNT,
      CALLS_QUERY,
      UNLINKED_CALLS_QUERY,
      COUNT,
    ]);
    expect(s.calls[2]).toMatchObject({ timeoutMs: 5000, params: undefined });
  });

  it('a query that reads no such edge has neither the read nor the key', async () => {
    const s = scripted(around(result(['n'], [{ n: 1 }])));
    const trust = trustOf(await ask(s, { query: 'MATCH (f:FILE) RETURN count(f) AS n' }));
    expect(trust).not.toHaveProperty('unlinked_calls');
    expect(s.calls).toHaveLength(3);
  });

  it('an answer with no rows says it too: that is when it matters most', async () => {
    const s = scripted([
      { value: CLEAN },
      { value: result(['s'], []) },
      { value: ROWS },
      { value: CLEAN },
    ]);
    expect(trustOf(await ask(s, { query: CALLS_QUERY }))).toMatchObject({
      unlinked_calls: { total: 9 },
    });
  });

  it.each([
    ['rejecting', { reject: new Error('boom') }, 'the unlinked call count read failed: boom'],
    [
      'giving a row without a count',
      { value: result(['n'], [{ n: 'many' }]) },
      'the unlinked call count read gave a row without a count',
    ],
  ] as const)(
    'the count read %s fails the answer in its own name, never rows that say nothing',
    async (_what, third, message) => {
      expect(await ask(answered(third), { query: CALLS_QUERY })).toMatchObject({
        partial: true,
        result: null,
        error: { code: 'read-failed', message },
      });
    },
  );

  it('the count read giving null (no session) is graph-unavailable', async () => {
    expect(await ask(answered({ value: null }), { query: CALLS_QUERY })).toMatchObject({
      result: null,
      error: { code: 'graph-unavailable' },
    });
  });
});
