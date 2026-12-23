// list_files (U10.1 part 2a, sprint 90g, C-MCP I-29) over a fake source. Every expected row, the rows'
// code-unit order and each filter's set are read off the hand-built payload below by list-files.ts's
// doc, 04-schema (FILE.status is node_status), I-21 (unparsed: a language and no status) and
// fileNotReady; none comes from running code.

import type { GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { LIST_FILES_DEFAULT_LIMIT, listFiles } from './list-files';
import type { ListFilesArgs } from './list-files';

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

interface Probe {
  readonly source: GraphSource;
  readonly calls: { status: number; read: number };
}

function probe(
  read: () => Promise<GraphPayload | null>,
  states: () => SourceStatus = () => status('ready'),
): Probe {
  const calls = { status: 0, read: 0 };
  return {
    calls,
    source: {
      status: () => {
        calls.status += 1;
        return states();
      },
      read: () => {
        calls.read += 1;
        return read();
      },
      query: () => Promise.resolve(null),
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    },
  };
}

const fixed = (payload: GraphPayload): GraphSource => probe(() => Promise.resolve(payload)).source;

const file = (id: string, data: Record<string, unknown>): GraphNode => ({ id, type: 'FILE', data });

// Payload order is not path order, and no id follows its path's order.
const FILES: GraphPayload = {
  seq: -1,
  nodes: [
    file('f-b', {
      path: 'src/b.py',
      language: 'python',
      status: 'ready',
      version: 2,
      loc: 10,
      revision_id: 'R1',
    }),
    file('f-B', { path: 'src/B.py', language: 'python', status: 'ready', version: 1, loc: 3 }),
    file('f-adir', { path: 'src/a/b.py', language: 'python', status: 'ready' }),
    file('f-a_b', {
      path: 'src/a_b.py',
      language: 'python',
      status: 'error',
      error_reason: 'no-tree: the parser gave no tree',
    }),
    // Stale (sprint 90h, decision 264): stale_reason names the saves that left it so.
    file('f-ab', {
      path: 'src/ab.py',
      language: 'python',
      status: 'stale',
      stale_reason: 'file:src/b.py',
      version: 4,
      loc: 7,
    }),
    // Unparsed (I-21): a language and no status.
    file('f-raw', { path: 'src/raw.py', language: 'python' }),
    // No code FILE: no language, no status.
    file('f-notes', { path: 'docs/notes.txt' }),
    file('f-x', { path: 'src/x.ts', language: 'typescript', status: 'indexing' }),
    // Every field of the wrong type is null: no language and no status, so neither unparsed nor
    // not ready.
    file('f-odd', {
      path: 'src/odd.py',
      language: 5,
      status: 7,
      syntax_error: 6,
      error_reason: 3,
      stale_reason: 8,
      version: '1',
      loc: '2',
    }),
    // Not rows: a second FILE at src/b.py, a FILE with no string path, nodes of other types.
    file('f-b2', { path: 'src/b.py', language: 'typescript', status: 'error', error_reason: 'x' }),
    file('f-nopath', { path: 4, language: 'python', status: 'error' }),
    { id: 'mod', type: 'MODULE', data: { name: 'b', file: 'src/b.py', path: 'src/zz.py' } },
    { id: 'dir', type: 'DIRECTORY', data: { path: 'src/dir.py' } },
  ],
  edges: [],
};

const ROW = {
  notes: {
    id: 'f-notes',
    path: 'docs/notes.txt',
    language: null,
    status: null,
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: null,
    loc: null,
  },
  B: {
    id: 'f-B',
    path: 'src/B.py',
    language: 'python',
    status: 'ready',
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: 1,
    loc: 3,
  },
  adir: {
    id: 'f-adir',
    path: 'src/a/b.py',
    language: 'python',
    status: 'ready',
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: null,
    loc: null,
  },
  a_b: {
    id: 'f-a_b',
    path: 'src/a_b.py',
    language: 'python',
    status: 'error',
    syntax_error: null,
    unextracted: null,
    error_reason: 'no-tree: the parser gave no tree',
    stale_reason: null,
    version: null,
    loc: null,
  },
  ab: {
    id: 'f-ab',
    path: 'src/ab.py',
    language: 'python',
    status: 'stale',
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: 'file:src/b.py',
    version: 4,
    loc: 7,
  },
  b: {
    id: 'f-b',
    path: 'src/b.py',
    language: 'python',
    status: 'ready',
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: 2,
    loc: 10,
  },
  odd: {
    id: 'f-odd',
    path: 'src/odd.py',
    language: null,
    status: null,
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: null,
    loc: null,
  },
  raw: {
    id: 'f-raw',
    path: 'src/raw.py',
    language: 'python',
    status: null,
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: null,
    loc: null,
  },
  x: {
    id: 'f-x',
    path: 'src/x.ts',
    language: 'typescript',
    status: 'indexing',
    syntax_error: null,
    unextracted: null,
    error_reason: null,
    stale_reason: null,
    version: null,
    loc: null,
  },
} as const;

// Code-unit order: 'B' (66) before 'a' (97); '/' (47) before '_' (95) before 'b' (98). A locale
// order would differ on each.
const ALL = [ROW.notes, ROW.B, ROW.adir, ROW.a_b, ROW.ab, ROW.b, ROW.odd, ROW.raw, ROW.x];

async function rowsFor(args: ListFilesArgs, payload: GraphPayload = FILES): Promise<unknown> {
  const env = await listFiles(fixed(payload), args);
  const result = env.result;
  return typeof result === 'object' && result !== null && 'rows' in result ? result.rows : env;
}

describe('list_files: the rows', () => {
  it('lists every FILE with a string path, the first at each path, by path in code-unit order', async () => {
    // The graph holds not-ready code FILEs (error, stale, indexing, unparsed), yet the answer is whole:
    // it misses no file (I-29), so no not_ready and no stale node.
    expect(await listFiles(fixed(FILES), {})).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { total: 9, offset: 0, rows: ALL },
    });
  });

  it('lists nothing from a graph with no FILE', async () => {
    expect(
      await listFiles(fixed({ seq: -1, nodes: [{ id: 'm', type: 'MODULE' }], edges: [] }), {}),
    ).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { total: 0, offset: 0, rows: [] },
    });
  });

  it('is partial while the graph is not ready, still with no not_ready', async () => {
    const env = await listFiles(
      probe(
        () => Promise.resolve(FILES),
        () => status('indexing'),
      ).source,
      {},
    );
    expect(env).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { total: 9, offset: 0, rows: ALL },
    });
  });
});

describe('list_files: the filters', () => {
  it.each([
    ['ready', [ROW.B, ROW.adir, ROW.b]],
    ['indexing', [ROW.x]],
    ['stale', [ROW.ab]],
    // Not f-b2 (the second FILE at src/b.py) nor f-nopath: neither is a row.
    ['error', [ROW.a_b]],
    // Not notes.txt or odd.py: no language.
    ['unparsed', [ROW.raw]],
    ['not_ready', [ROW.a_b, ROW.ab, ROW.raw, ROW.x]],
  ] as const)('status %s keeps exactly its files', async (filter, rows) => {
    expect(await rowsFor({ status: filter })).toStrictEqual(rows);
  });

  it.each([
    ['python', [ROW.B, ROW.adir, ROW.a_b, ROW.ab, ROW.b, ROW.raw]],
    ['typescript', [ROW.x]],
    ['Python', []],
    ['pyth', []],
  ] as const)('language %j keeps exactly the files of that language', async (language, rows) => {
    expect(await rowsFor({ language })).toStrictEqual(rows);
  });

  it.each([
    ['src/a', [ROW.adir]],
    ['src/a/', [ROW.adir]],
    ['src/b.py', [ROW.b]],
    ['src/a_b.py/', [ROW.a_b]],
    ['docs', [ROW.notes]],
    ['src', [ROW.B, ROW.adir, ROW.a_b, ROW.ab, ROW.b, ROW.odd, ROW.raw, ROW.x]],
    ['sr', []],
    ['src/b', []],
    // Only one trailing '/' is removed.
    ['src//', []],
  ] as const)('path %j keeps the file it names or the files under it', async (path, rows) => {
    expect(await rowsFor({ path })).toStrictEqual(rows);
  });

  it('applies every filter given', async () => {
    expect(await rowsFor({ path: 'src', language: 'python', status: 'not_ready' })).toStrictEqual([
      ROW.a_b,
      ROW.ab,
      ROW.raw,
    ]);
    expect(await rowsFor({ path: 'src/a', status: 'error' })).toStrictEqual([]);
  });
});

// L5f (owner decision 328: damage is never silent; controller decisions 328b, 328d; R9, R11): a row
// carries syntax_error, the FILE's data.syntax_error when a string, else null, right after status; and
// a FILE holding one is not ready whatever its status, so the not_ready filter keeps it.
const DAMAGED: GraphPayload = {
  seq: -1,
  nodes: [
    file('f-dmg', {
      path: 'src/dmg.py',
      language: 'python',
      status: 'ready',
      syntax_error: '2:4 error',
      version: 1,
      loc: 3,
    }),
    file('f-ok', { path: 'src/ok.py', language: 'python', status: 'ready', version: 1, loc: 2 }),
  ],
  edges: [],
};
const DMG_ROW = {
  id: 'f-dmg',
  path: 'src/dmg.py',
  language: 'python',
  status: 'ready',
  syntax_error: '2:4 error',
  unextracted: null,
  error_reason: null,
  stale_reason: null,
  version: 1,
  loc: 3,
};
const OK_ROW = { ...DMG_ROW, id: 'f-ok', path: 'src/ok.py', syntax_error: null, loc: 2 };

/** The row ids list_files gives over DAMAGED under a status filter. */
async function ids(filter: ListFilesArgs['status']): Promise<unknown> {
  const rows = await rowsFor({ status: filter }, DAMAGED);
  return Array.isArray(rows) ? rows.map((r: { id: string }) => r.id) : rows;
}

describe('list_files: a damaged FILE (L5f)', () => {
  it("shows a damaged FILE's syntax_error and a clean FILE's null, right after status", async () => {
    const rows = await rowsFor({}, DAMAGED);
    expect(rows).toStrictEqual([DMG_ROW, OK_ROW]);
    expect(Array.isArray(rows) && rows.map((r: object) => Object.keys(r))).toStrictEqual([
      Object.keys(DMG_ROW),
      Object.keys(DMG_ROW),
    ]);
    expect(Object.keys(DMG_ROW).slice(3, 6)).toStrictEqual([
      'status',
      'syntax_error',
      'unextracted',
    ]);
  });

  it('keeps a ready FILE with a syntax_error under not_ready, and still under ready', async () => {
    // Ids only, so this test fails on the filter alone, not on the row's new key.
    expect(await ids('not_ready')).toStrictEqual(['f-dmg']);
    expect(await ids('ready')).toStrictEqual(['f-dmg', 'f-ok']);
  });
});

// Loop 13 decision 630: a C# FILE whose calls nothing reads yet is ready, and still not whole.
describe('list_files: a FILE not read whole (unextracted)', () => {
  const PARTIAL: GraphPayload = {
    ...DAMAGED,
    nodes: DAMAGED.nodes.map((n) =>
      n.id === 'f-dmg'
        ? {
            ...n,
            data: { path: 'src/A.cs', language: 'csharp', status: 'ready', unextracted: ['calls'] },
          }
        : n,
    ),
  };

  it('prints the list, and keeps the FILE under not_ready', async () => {
    const rows = await rowsFor({ status: 'not_ready' }, PARTIAL);
    expect(rows).toMatchObject([
      { id: 'f-dmg', status: 'ready', syntax_error: null, unextracted: ['calls'] },
    ]);
  });
});

describe('list_files: paging', () => {
  it('pages by limit, and the cursor continues the same answer', async () => {
    const source = fixed(FILES);
    const first = await listFiles(source, { limit: 4 });
    expect(first).toMatchObject({
      partial: false,
      truncated: true,
      result: { total: 9, offset: 0, rows: ALL.slice(0, 4) },
    });
    expect(typeof first.cursor).toBe('string');
    const second = await listFiles(source, { limit: 4, cursor: first.cursor ?? undefined });
    expect(second).toMatchObject({
      truncated: true,
      result: { total: 9, offset: 4, rows: ALL.slice(4, 8) },
    });
    // limit apart (I-14): the cursor continues under the default limit.
    const third = await listFiles(source, { cursor: second.cursor ?? undefined });
    expect(third).toMatchObject({
      truncated: false,
      cursor: null,
      result: { total: 9, offset: 8, rows: ALL.slice(8) },
    });
  });

  it('continues a cursor made with a trailing slash under the trimmed path', async () => {
    const source = fixed(FILES);
    const first = await listFiles(source, { path: 'src/', limit: 2 });
    expect(first.truncated).toBe(true);
    const next = await listFiles(source, { path: 'src', cursor: first.cursor ?? undefined });
    expect(next.error).toBeUndefined();
    expect(next).toMatchObject({
      result: { total: 8, offset: 2, rows: [ROW.a_b, ROW.ab, ROW.b, ROW.odd, ROW.raw, ROW.x] },
    });
  });

  it.each([
    ['another status', { status: 'error' }],
    ['another language', { language: 'python' }],
    ['another path', { path: 'src' }],
  ] as const)('refuses a cursor passed with %s as cursor-invalid', async (_what, args) => {
    const source = fixed(FILES);
    const first = await listFiles(source, { limit: 2 });
    const env = await listFiles(source, { ...args, cursor: first.cursor ?? undefined });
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

  it('refuses a cursor over a changed answer as cursor-stale', async () => {
    const first = await listFiles(fixed(FILES), { limit: 2 });
    const grown: GraphPayload = {
      ...FILES,
      nodes: [...FILES.nodes, file('f-new', { path: 'src/aa.py', language: 'python' })],
    };
    const env = await listFiles(fixed(grown), { limit: 2, cursor: first.cursor ?? undefined });
    expect(env.error).toStrictEqual({
      code: 'cursor-stale',
      message: 'the graph changed since the cursor was issued: call again without it',
    });
  });

  it('refuses a cursor it never issued as cursor-invalid', async () => {
    const env = await listFiles(fixed(FILES), { cursor: 'not-a-cursor' });
    expect(env.error).toStrictEqual({
      code: 'cursor-invalid',
      message: 'the cursor is not one this server issued',
    });
  });

  it(`pages ${String(LIST_FILES_DEFAULT_LIMIT)} rows by default`, async () => {
    expect(LIST_FILES_DEFAULT_LIMIT).toBe(100);
    const many: GraphPayload = {
      seq: -1,
      nodes: Array.from({ length: 101 }, (_, i) =>
        file(`f${String(i)}`, { path: `f${String(1000 + i)}.py`, language: 'python' }),
      ),
      edges: [],
    };
    const env = await listFiles(fixed(many), {});
    expect(env).toMatchObject({ truncated: true, result: { total: 101, offset: 0 } });
    const result = env.result;
    const rows =
      typeof result === 'object' && result !== null && 'rows' in result ? result.rows : [];
    expect(Array.isArray(rows) && rows.length).toBe(100);
  });
});

describe('list_files: failures', () => {
  it('reads the state once, before the read, and answers under it', async () => {
    // The store turns ready during the read: the answer stays under the state read before it.
    let state = status('starting');
    const p = probe(
      () => {
        state = status('ready');
        return Promise.resolve(FILES);
      },
      () => state,
    );
    const env = await listFiles(p.source, {});
    expect(env.status).toBe('starting');
    expect(p.calls).toStrictEqual({ status: 1, read: 1 });
  });

  it('is read-failed when the read rejects, with the message', async () => {
    let state = status('indexing');
    const env = await listFiles(
      probe(
        () => {
          state = status('ready');
          return Promise.reject(new Error('store went away'));
        },
        () => state,
      ).source,
      {},
    );
    expect(env).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'store went away' },
    });
    // A rejection that is not an Error: its String().
    const other = await listFiles(probe(() => Promise.reject(42)).source, {});
    expect(other.error).toStrictEqual({ code: 'read-failed', message: '42' });
  });

  it('is graph-unavailable when no graph is open, naming the state or its error', async () => {
    let state = status('starting');
    const starting = await listFiles(
      probe(
        () => {
          state = status('error', 'too late');
          return Promise.resolve(null);
        },
        () => state,
      ).source,
      {},
    );
    expect(starting).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    const failed = await listFiles(
      probe(
        () => Promise.resolve(null),
        () => status('error', 'connect refused'),
      ).source,
      {},
    );
    expect(failed.error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open: connect refused',
    });
  });
});
