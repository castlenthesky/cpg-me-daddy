// graph_status (U10.1.1, C-MCP) over a fake source: the status fields, the counts (code-unit key
// order, `(none)` for an untyped edge, string statuses only, unparsed_files from part 1b.2, C-MCP
// I-21; not_ready_files from sprint 90e), error_files (sprint 90e, C-MCP I-25: expected values from
// 04-schema FILE.error_reason and controller decisions 258, 265, worked out by hand) and the
// read-failed path.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { graphStatus } from './answers';
import type { GraphSource, SourceStatus } from './graph-source';

const IDENTITY = { name: '@cpg/engine', version: '9.9.9', languages: ['python', 'typescript'] };
const AT = 1_700_000_000_000;
const AT_ISO = '2023-11-14T22:13:20.000Z';

const READY: SourceStatus = {
  state: 'ready',
  root: '/ws',
  store: 'memory',
  engine: IDENTITY,
  configFile: '/ws/cpg.config.yaml',
  warnings: ['w1'],
  generation: 3,
  updatedAt: AT,
  error: null,
};
const STARTING: SourceStatus = {
  state: 'starting',
  root: '/ws',
  store: null,
  engine: null,
  configFile: null,
  warnings: [],
  generation: 0,
  updatedAt: null,
  error: null,
};

// Six nodes in five types (two lowercase or mixed, so code-unit order differs from localeCompare),
// four edges (one untyped), statuses: three ready, one stale, one numeric (not counted), one absent.
const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [
    { id: 'm2', type: 'METHOD', data: { status: 'stale' } },
    { id: 'a', type: 'alpha', data: { status: 'ready' } },
    { id: 'f', type: 'FILE', data: { status: 'ready' } },
    { id: 's', type: 'SYMBOL' },
    { id: 'z', type: 'Zeta', data: { status: 1 } },
    { id: 'm1', type: 'METHOD', data: { status: 'ready' } },
  ],
  edges: [
    { source: 'm1', target: 's', type: 'DEFINES' },
    { source: 'm1', target: 'm2' },
    { source: 'm2', target: 's', type: 'DEFINES' },
    { source: 'm1', target: 's', type: 'CALLS' },
  ],
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function source(status: SourceStatus, read: () => Promise<GraphPayload | null>): GraphSource {
  return { status: () => status, read, close: () => Promise.resolve() };
}

describe('graph_status', () => {
  it('reports a ready graph with its counts', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(PAYLOAD)));
    expect(env).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        root: '/ws',
        store: 'memory',
        engine: IDENTITY,
        config_file: '/ws/cpg.config.yaml',
        warnings: ['w1'],
        error: null,
        generation: 3,
        updated_at: AT_ISO,
        counts: {
          nodes: 6,
          edges: 4,
          node_labels: { FILE: 1, METHOD: 2, SYMBOL: 1, Zeta: 1, alpha: 1 },
          edge_types: { '(none)': 1, CALLS: 1, DEFINES: 2 },
          node_status: { ready: 3, stale: 1 },
          unparsed_files: 0,
          not_ready_files: 0,
        },
        error_files: { total: 0, truncated: false, files: [] },
      },
    });
  });

  it('keys every count object in code-unit order', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(PAYLOAD)));
    const keysAt = (...path: string[]): string[] => {
      let v: unknown = env.result;
      for (const k of path) v = isRecord(v) ? v[k] : undefined;
      return isRecord(v) ? Object.keys(v) : [];
    };
    expect(keysAt('counts', 'node_labels')).toEqual(['FILE', 'METHOD', 'SYMBOL', 'Zeta', 'alpha']);
    expect(keysAt('counts', 'edge_types')).toEqual(['(none)', 'CALLS', 'DEFINES']);
    expect(keysAt('counts', 'node_status')).toEqual(['ready', 'stale']);
  });

  it('reports a graph with no session yet: null counts, partial', async () => {
    const env = await graphStatus(source(STARTING, () => Promise.resolve(null)));
    expect(env.status).toBe('starting');
    expect(env.partial).toBe(true);
    expect(env.error).toBeUndefined();
    expect(env.result).toStrictEqual({
      root: '/ws',
      store: null,
      engine: null,
      config_file: null,
      warnings: [],
      error: null,
      generation: 0,
      updated_at: null,
      counts: null,
      error_files: null,
    });
  });

  it('reports the error state with its message and no counts', async () => {
    const failed: SourceStatus = { ...STARTING, state: 'error', error: 'cannot reach 127.0.0.1:1' };
    const env = await graphStatus(source(failed, () => Promise.resolve(null)));
    expect(env.status).toBe('error');
    expect(env.partial).toBe(true);
    expect(env.result).toMatchObject({
      error: 'cannot reach 127.0.0.1:1',
      counts: null,
      error_files: null,
    });
  });

  it('counts an indexing graph and stays partial', async () => {
    const indexing: SourceStatus = { ...READY, state: 'indexing', generation: 0, updatedAt: null };
    const env = await graphStatus(source(indexing, () => Promise.resolve(PAYLOAD)));
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(env.result).toMatchObject({ updated_at: null, counts: { nodes: 6, edges: 4 } });
  });

  it('reports updatedAt 0 as the epoch, not null', async () => {
    const env = await graphStatus(
      source({ ...READY, updatedAt: 0 }, () => Promise.resolve(PAYLOAD)),
    );
    expect(env.result).toMatchObject({ updated_at: '1970-01-01T00:00:00.000Z' });
  });

  it('counts an empty graph as zeros, not null', async () => {
    const empty: GraphPayload = { seq: -1, nodes: [], edges: [] };
    const env = await graphStatus(source(READY, () => Promise.resolve(empty)));
    expect(env.result).toMatchObject({
      counts: {
        nodes: 0,
        edges: 0,
        node_labels: {},
        edge_types: {},
        node_status: {},
        unparsed_files: 0,
        not_ready_files: 0,
      },
      error_files: { total: 0, truncated: false, files: [] },
    });
  });

  it('counts the FILE nodes with a string language and no string status as unparsed_files', async () => {
    const files: GraphPayload = {
      seq: -1,
      nodes: [
        // Counted: a code file no code-tier write reached, however its status is missing.
        { id: 'f1', type: 'FILE', data: { path: 'a.py', language: 'python' } },
        { id: 'f2', type: 'FILE', data: { path: 'b.ts', language: 'typescript', status: null } },
        { id: 'f3', type: 'FILE', data: { path: 'c.py', language: 'python', status: 3 } },
        // Not counted: parsed, not code, a language that is not a string, no data, not a FILE.
        { id: 'f4', type: 'FILE', data: { path: 'd.py', language: 'python', status: 'ready' } },
        { id: 'f5', type: 'FILE', data: { path: 'e.py', language: 'python', status: 'error' } },
        { id: 'f6', type: 'FILE', data: { path: 'p.json', language: null } },
        { id: 'f7', type: 'FILE', data: { path: 'q.txt' } },
        { id: 'f8', type: 'FILE', data: { path: 'r.py', language: 5 } },
        { id: 'f9', type: 'FILE' },
        { id: 'm', type: 'MODULE', data: { file: 'a.py', language: 'python' } },
        // Counted too: nodes, not paths (round two): a second FILE at a.py, and one with no path.
        { id: 'f10', type: 'FILE', data: { path: 'a.py', language: 'python' } },
        { id: 'f11', type: 'FILE', data: { language: 'python' } },
      ],
      edges: [],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(files)));
    expect(env.result).toMatchObject({ counts: { nodes: 12, unparsed_files: 5 } });
    // Sprint 90e: the five unparsed FILEs and e.py's error are the not-ready ones; e.py is listed.
    expect(env.result).toMatchObject({
      counts: { not_ready_files: 6 },
      error_files: { total: 1, truncated: false, files: [{ path: 'e.py', error_reason: null }] },
    });
    expect(env.partial).toBe(false);
    expect(env.stale_nodes).toStrictEqual([]);
  });

  it('is read-failed when the read rejects, under the state, with the message', async () => {
    const env = await graphStatus(source(READY, () => Promise.reject(new Error('socket closed'))));
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'socket closed' },
    });
  });

  it('is read-failed with String() of a thrown non-Error', async () => {
    // oxlint-disable-next-line prefer-promise-reject-errors -- the case under test
    const env = await graphStatus(source(READY, () => Promise.reject('plain text')));
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'plain text' });
  });
});

// Sprint 90e: error_files. Paths whose code-unit order is not a locale's ('B' 0x42 before 'a' 0x61,
// '_' 0x5f before 'b' 0x62), and a path after 'null' ('tests/t.py'). No id follows its path's order,
// so an order by id alone fails. Two FILEs at one path, and two with no string path, each pair given
// against its id order, and with ids whose code-unit order is not a locale's ('dupB' before 'dupa',
// 'Z' before 'a'). Round two (both reviewers): the first fixture let an order by id, a null path
// keyed as its id or as the string 'null', and a localeCompare id tie-break all pass.
const ERRORS: GraphPayload = {
  seq: -1,
  nodes: [
    {
      id: 'k1',
      type: 'FILE',
      data: {
        path: 'b.py',
        language: 'python',
        status: 'error',
        error_reason: 'internal: b broke',
      },
    },
    { id: 'a', type: 'FILE', data: { status: 'error', error_reason: 'no path' } },
    {
      id: 'dupa',
      type: 'FILE',
      data: { path: 'dup.py', language: 'python', status: 'error', error_reason: 'two' },
    },
    {
      id: 'b1',
      type: 'FILE',
      data: {
        path: 'tests/t.py',
        language: 'python',
        status: 'error',
        error_reason: 'internal: t',
      },
    },
    {
      id: 'm1',
      type: 'FILE',
      data: { path: 'ab.py', language: 'python', status: 'error', error_reason: 5 },
    },
    { id: 'Z', type: 'FILE', data: { path: 7, status: 'error' } },
    {
      id: 'x1',
      type: 'FILE',
      data: {
        path: 'B.py',
        language: 'python',
        status: 'error',
        error_reason: 'runtime-unavailable: no addon; remedy: reinstall cpg',
      },
    },
    {
      id: 'dupB',
      type: 'FILE',
      data: { path: 'dup.py', language: 'python', status: 'error', error_reason: 'one' },
    },
    {
      id: 'c1',
      type: 'FILE',
      data: { path: 'a_b.py', language: 'python', status: 'error' },
    },
    // Not listed: ready (an error_reason held over), stale, a status that is not exactly 'error', an
    // unparsed FILE, and a node that is not a FILE.
    {
      id: 'file:r.py',
      type: 'FILE',
      data: { path: 'r.py', language: 'python', status: 'ready', error_reason: 'held over' },
    },
    { id: 'file:s.py', type: 'FILE', data: { path: 's.py', language: 'python', status: 'stale' } },
    { id: 'file:u.py', type: 'FILE', data: { path: 'u.py', language: 'python', status: 'ERROR' } },
    { id: 'file:v.py', type: 'FILE', data: { path: 'v.py', language: 'python' } },
    {
      id: 'mod',
      type: 'MODULE',
      data: { name: 'm', file: 'm.py', path: 'm.py', status: 'error', error_reason: 'not a FILE' },
    },
  ],
  edges: [],
};

const pad = (i: number): string => String(i).padStart(2, '0');

/** `count` error FILEs src/f00.py upward, given in reverse path order, each with its own reason. */
function numbered(count: number): GraphPayload {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `file:src/f${pad(i)}.py`,
    type: 'FILE',
    data: {
      path: `src/f${pad(i)}.py`,
      language: 'python',
      status: 'error',
      error_reason: `x: ${i}`,
    },
  }));
  return { seq: -1, nodes: nodes.toReversed(), edges: [] };
}

const listed = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ path: `src/f${pad(i)}.py`, error_reason: `x: ${i}` }));

describe('graph_status: error_files (sprint 90e)', () => {
  it('lists each FILE whose status is error, by path in code-unit order, then id, null path last', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(ERRORS)));
    expect(isRecord(env.result) ? env.result['error_files'] : undefined).toStrictEqual({
      total: 9,
      truncated: false,
      files: [
        { path: 'B.py', error_reason: 'runtime-unavailable: no addon; remedy: reinstall cpg' },
        { path: 'a_b.py', error_reason: null },
        { path: 'ab.py', error_reason: null },
        { path: 'b.py', error_reason: 'internal: b broke' },
        { path: 'dup.py', error_reason: 'one' },
        { path: 'dup.py', error_reason: 'two' },
        { path: 'tests/t.py', error_reason: 'internal: t' },
        { path: null, error_reason: null },
        { path: null, error_reason: 'no path' },
      ],
    });
  });

  it('keeps unparsed_files to FILEs with no status, and counts every not-ready code FILE', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(ERRORS)));
    // Nine error FILEs, s.py stale, u.py 'ERROR', v.py unparsed: twelve; v.py alone is unparsed.
    expect(env.result).toMatchObject({ counts: { unparsed_files: 1, not_ready_files: 12 } });
  });

  it('leaves a ready graph with error FILEs whole: this answer lists them, it misses none', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(ERRORS)));
    expect(env.status).toBe('ready');
    expect(env.partial).toBe(false);
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.truncated).toBe(false);
    expect(env.cursor).toBeNull();
    expect('not_ready' in env).toBe(false);
  });

  it('lists the first 20 by path and states truncated when there are more', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(numbered(21))));
    expect(isRecord(env.result) ? env.result['error_files'] : undefined).toStrictEqual({
      total: 21,
      truncated: true,
      files: listed(20),
    });
    // The page fields stay a page's: graph_status has no cursor.
    expect(env.truncated).toBe(false);
    expect(env.cursor).toBeNull();
  });

  it('leaves out a FILE with no path, not one with a path, when the 20 are full (round two)', async () => {
    // src/... sorts after 'null': a null path keyed as that string would take a place in the 20.
    const base = numbered(20);
    const payload: GraphPayload = {
      ...base,
      nodes: [
        { id: 'a', type: 'FILE', data: { status: 'error', error_reason: 'none' } },
        ...base.nodes,
      ],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(payload)));
    expect(isRecord(env.result) ? env.result['error_files'] : undefined).toStrictEqual({
      total: 21,
      truncated: true,
      files: listed(20),
    });
  });

  it('lists exactly 20 whole, not truncated', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(numbered(20))));
    expect(isRecord(env.result) ? env.result['error_files'] : undefined).toStrictEqual({
      total: 20,
      truncated: false,
      files: listed(20),
    });
  });

  it('lists under any state that reads a graph: indexing too', async () => {
    const indexing: SourceStatus = { ...READY, state: 'indexing' };
    const env = await graphStatus(source(indexing, () => Promise.resolve(numbered(1))));
    expect(env.result).toMatchObject({
      error_files: { total: 1, truncated: false, files: listed(1) },
    });
  });
});
