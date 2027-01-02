// graph_status (U10.1.1, C-MCP) over a fake source: the status fields, the counts (code-unit key
// order, `(none)` for an untyped edge, string statuses only, unparsed_files from part 1b.2, C-MCP
// I-21; not_ready_files from sprint 90e), error_files (sprint 90e, C-MCP I-25: expected values from
// 04-schema FILE.error_reason and controller decisions 258, 265, worked out by hand), stale_files
// (sprint 90h, C-MCP I-25: 04-schema FILE.stale_reason, decisions 264, 265, by hand) and the
// read-failed path.

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANALYZE_DEFAULTS } from '@cpg/engine';
import type { AnalyzeConfig } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { graphStatus } from './answers';
import { FINDINGS_NOTE } from './findings';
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
  return {
    status: () => status,
    read,
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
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
          // Issue 127: no CALL node.
          unlinked_calls: { total: 0, by_reason: {}, external: 0, of_calls: 0 },
        },
        error_files: { total: 0, truncated: false, files: [] },
        // Sprint 90h: m2 is stale, but a METHOD: only FILE nodes are listed.
        stale_files: { total: 0, truncated: false, files: [] },
        // L5f (decisions 328b, 328c): no FILE holds a syntax_error.
        damaged_files: { total: 0, truncated: false, files: [] },
        // Loop 13 decision 630: no FILE holds an unextracted list.
        unextracted: [],
        packages: { first_party: [], external: 0, coupling: [] },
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
      stale_files: null,
      damaged_files: null,
      unextracted: null,
      packages: null,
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
      stale_files: null,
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
        unlinked_calls: { total: 0, by_reason: {}, external: 0, of_calls: 0 },
      },
      error_files: { total: 0, truncated: false, files: [] },
      stale_files: { total: 0, truncated: false, files: [] },
    });
  });

  it('counts the calls with no CALLS edge by reason, the external ones apart, and stays whole (issue 127)', async () => {
    const calls: GraphPayload = {
      seq: -1,
      nodes: [
        { id: 's', type: 'SYMBOL', data: { fqn: 'a.f' } },
        { id: 'c1', type: 'CALL', data: { file: 'a.js' } },
        {
          id: 'c2',
          type: 'CALL',
          data: {
            file: 'a.js',
            resolution_status: 'unresolved',
            resolution_reason: 'receiver-unknown',
          },
        },
        {
          id: 'c3',
          type: 'CALL',
          data: { file: 'a.js', resolution_status: 'external', resolution_reason: 'builtin' },
        },
      ],
      edges: [{ source: 'c1', target: 's', type: 'CALLS' }],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(calls)));
    expect(env).toMatchObject({
      partial: false,
      result: {
        counts: {
          unlinked_calls: {
            total: 1,
            by_reason: { 'receiver-unknown': 1 },
            external: 1,
            of_calls: 3,
          },
        },
      },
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
      stale_files: { total: 0, truncated: false, files: [] },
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

  it('lists the stale FILE apart: s.py in stale_files, never in error_files (sprint 90h)', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(ERRORS)));
    expect(isRecord(env.result) ? env.result['stale_files'] : undefined).toStrictEqual({
      total: 1,
      truncated: false,
      files: [{ path: 's.py', stale_reason: null }],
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

// Sprint 90h (controller decisions 264, 265; 04-schema FILE.stale_reason, written with status stale
// only; C-MCP I-25): stale_files, listed by error_files' rule. Expected values by hand. The same
// traps as ERRORS: code-unit path order ('B' before 'a', '_' before 'b'), ids against their path
// order, two FILEs at one path ('Q' before 'q' by id), two with no string path, a wrong-typed reason.
const STALES: GraphPayload = {
  seq: -1,
  nodes: [
    {
      id: 'q',
      type: 'FILE',
      data: { path: 'dup.py', language: 'python', status: 'stale', stale_reason: 'file:second' },
    },
    { id: 'n2', type: 'FILE', data: { status: 'stale', stale_reason: 'no path' } },
    {
      id: 'a1',
      type: 'FILE',
      data: { path: 'b.ts', language: 'typescript', status: 'stale', stale_reason: 'file:a.ts' },
    },
    { id: 'z1', type: 'FILE', data: { path: 'B.py', language: 'python', status: 'stale' } },
    {
      id: 'Q',
      type: 'FILE',
      data: { path: 'dup.py', language: 'python', status: 'stale', stale_reason: 'file:first' },
    },
    {
      id: 'm1',
      type: 'FILE',
      data: { path: 'a_b.py', language: 'python', status: 'stale', stale_reason: 9 },
    },
    // A stale FILE that also holds an error_reason (no store leaves one): listed, its reason not.
    {
      id: 'k1',
      type: 'FILE',
      data: {
        path: 'ab.py',
        language: 'python',
        status: 'stale',
        stale_reason: 'file:x.py, file:y.py',
        error_reason: 'held over',
      },
    },
    { id: 'n1', type: 'FILE', data: { path: 3, status: 'stale' } },
    // Not listed: an error FILE holding a stale_reason (in error_files), a ready FILE holding one,
    // a status that is not exactly 'stale', an indexing FILE, an unparsed one, a stale non-FILE.
    {
      id: 'e1',
      type: 'FILE',
      data: { path: 'e.py', language: 'python', status: 'error', stale_reason: 'file:old' },
    },
    {
      id: 'r1',
      type: 'FILE',
      data: { path: 'r.py', language: 'python', status: 'ready', stale_reason: 'file:old' },
    },
    { id: 'u1', type: 'FILE', data: { path: 'u.py', language: 'python', status: 'STALE' } },
    { id: 'i1', type: 'FILE', data: { path: 'i.py', language: 'python', status: 'indexing' } },
    { id: 'v1', type: 'FILE', data: { path: 'v.py', language: 'python' } },
    {
      id: 'meth',
      type: 'METHOD',
      data: { name: 'f', file: 'b.ts', path: 'b.ts', status: 'stale', stale_reason: 'not a FILE' },
    },
  ],
  edges: [],
};

/** `count` stale FILEs src/s00.py upward, given in reverse path order, each with its own reason. */
function staleNumbered(count: number): GraphPayload {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `file:src/s${pad(i)}.py`,
    type: 'FILE',
    data: {
      path: `src/s${pad(i)}.py`,
      language: 'python',
      status: 'stale',
      stale_reason: `file:${i}`,
    },
  }));
  return { seq: -1, nodes: nodes.toReversed(), edges: [] };
}

const staleListed = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    path: `src/s${pad(i)}.py`,
    stale_reason: `file:${i}`,
  }));

const staleFilesOf = (env: { result: unknown }): unknown =>
  isRecord(env.result) ? env.result['stale_files'] : undefined;

describe('graph_status: stale_files (sprint 90h)', () => {
  it('lists each FILE whose status is stale, by path in code-unit order, then id, null path last', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(STALES)));
    expect(staleFilesOf(env)).toStrictEqual({
      total: 8,
      truncated: false,
      files: [
        { path: 'B.py', stale_reason: null },
        { path: 'a_b.py', stale_reason: null },
        { path: 'ab.py', stale_reason: 'file:x.py, file:y.py' },
        { path: 'b.ts', stale_reason: 'file:a.ts' },
        { path: 'dup.py', stale_reason: 'file:first' },
        { path: 'dup.py', stale_reason: 'file:second' },
        { path: null, stale_reason: null },
        { path: null, stale_reason: 'no path' },
      ],
    });
  });

  it('keeps the error FILE in error_files alone, and counts every not-ready code FILE', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(STALES)));
    expect(env.result).toMatchObject({
      error_files: { total: 1, truncated: false, files: [{ path: 'e.py', error_reason: null }] },
      // Eight stale, e1 error, u1 'STALE', i1 indexing, v1 unparsed: twelve; v1 alone unparsed.
      counts: { unparsed_files: 1, not_ready_files: 12 },
    });
  });

  it('leaves a ready graph with stale FILEs whole: this answer lists them, it misses none', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(STALES)));
    expect(env.status).toBe('ready');
    expect(env.partial).toBe(false);
    expect(env.stale_nodes).toStrictEqual([]);
    expect('not_ready' in env).toBe(false);
  });

  it('lists the first 20 by path and states truncated when there are more', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(staleNumbered(21))));
    expect(staleFilesOf(env)).toStrictEqual({ total: 21, truncated: true, files: staleListed(20) });
    expect(env.truncated).toBe(false);
    expect(env.cursor).toBeNull();
  });

  it('leaves out a FILE with no path, not one with a path, when the 20 are full', async () => {
    const base = staleNumbered(20);
    const payload: GraphPayload = {
      ...base,
      nodes: [
        { id: 'a', type: 'FILE', data: { status: 'stale', stale_reason: 'none' } },
        ...base.nodes,
      ],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(payload)));
    expect(staleFilesOf(env)).toStrictEqual({ total: 21, truncated: true, files: staleListed(20) });
  });

  it('lists exactly 20 whole, not truncated', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(staleNumbered(20))));
    expect(staleFilesOf(env)).toStrictEqual({
      total: 20,
      truncated: false,
      files: staleListed(20),
    });
  });

  it('counts both lists apart in one graph, each capped on its own', async () => {
    const both: GraphPayload = {
      seq: -1,
      nodes: [...numbered(21).nodes, ...staleNumbered(3).nodes],
      edges: [],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(both)));
    expect(env.result).toMatchObject({
      error_files: { total: 21, truncated: true, files: listed(20) },
      stale_files: { total: 3, truncated: false, files: staleListed(3) },
    });
  });
});

// L5f (decisions 328b, 328c; R9): damaged_files lists the FILE nodes whose data.syntax_error is a
// string, whatever their status, as `{ path, syntax_error }`, by error_files' order and limit. Paths
// and ids are given out of order (an order by id, or by input, fails); 'B' (0x42) sorts before 'a'.
const DAMAGES: GraphPayload = {
  seq: -1,
  nodes: [
    {
      id: 'd1',
      type: 'FILE',
      data: { path: 'b.py', language: 'python', status: 'ready', syntax_error: '3:4 error' },
    },
    // Stale and damaged: in stale_files and in damaged_files.
    {
      id: 'd2',
      type: 'FILE',
      data: {
        path: 'a.ts',
        language: 'typescript',
        status: 'stale',
        stale_reason: 'file:b.py',
        syntax_error: '1:7 missing-token',
      },
    },
    // No string path: listed last, with a null path.
    {
      id: 'd3',
      type: 'FILE',
      data: { language: 'python', status: 'ready', syntax_error: '2:0 missing' },
    },
    // Two at one path, given against their id order.
    {
      id: 'dupb',
      type: 'FILE',
      data: { path: 'B.py', status: 'indexing', syntax_error: '9:1 error' },
    },
    { id: 'dupa', type: 'FILE', data: { path: 'B.py', syntax_error: '8:1 error' } },
    // Not listed: no syntax_error, one that is not a string, and a node that is not a FILE.
    { id: 'd4', type: 'FILE', data: { path: 'c.py', language: 'python', status: 'ready' } },
    {
      id: 'd5',
      type: 'FILE',
      data: { path: 'd.py', language: 'python', status: 'ready', syntax_error: 4 },
    },
    {
      id: 'm',
      type: 'MODULE',
      data: { name: 'm', file: 'b.py', path: 'b.py', syntax_error: '1:0 error' },
    },
  ],
  edges: [],
};

/** `count` damaged ready FILEs src/g00.py upward, given in reverse path order. */
function damagedNumbered(count: number): GraphPayload {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `file:src/g${pad(i)}.py`,
    type: 'FILE',
    data: {
      path: `src/g${pad(i)}.py`,
      language: 'python',
      status: 'ready',
      syntax_error: `${i + 1}:0 error`,
    },
  }));
  return { seq: -1, nodes: nodes.toReversed(), edges: [] };
}
const damagedListed = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    path: `src/g${pad(i)}.py`,
    syntax_error: `${i + 1}:0 error`,
  }));
const damagedFilesOf = (env: { result: unknown }): unknown =>
  isRecord(env.result) ? env.result['damaged_files'] : undefined;

describe('graph_status: damaged_files (L5f)', () => {
  // D2 (controller decision 346e Q2): a `misread` syntax_error is damage like any other kind.
  it('lists a FILE whose syntax_error is a misread (D2)', async () => {
    const misread: GraphPayload = {
      seq: -1,
      nodes: [
        {
          id: 'm1',
          type: 'FILE',
          data: {
            path: 'm.ts',
            language: 'typescript',
            status: 'ready',
            syntax_error: '2:22 misread',
          },
        },
        { id: 'm2', type: 'FILE', data: { path: 'n.ts', language: 'typescript', status: 'ready' } },
      ],
      edges: [],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(misread)));
    expect(damagedFilesOf(env)).toStrictEqual({
      total: 1,
      truncated: false,
      files: [{ path: 'm.ts', syntax_error: '2:22 misread' }],
    });
  });

  it('lists each FILE holding a string syntax_error, whatever its status, by path, then id, null path last', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(DAMAGES)));
    expect(damagedFilesOf(env)).toStrictEqual({
      total: 5,
      truncated: false,
      files: [
        { path: 'B.py', syntax_error: '8:1 error' },
        { path: 'B.py', syntax_error: '9:1 error' },
        { path: 'a.ts', syntax_error: '1:7 missing-token' },
        { path: 'b.py', syntax_error: '3:4 error' },
        { path: null, syntax_error: '2:0 missing' },
      ],
    });
  });

  it('a damaged stale FILE is in both lists; every damaged FILE counts as not ready', async () => {
    const env = await graphStatus(source(READY, () => Promise.resolve(DAMAGES)));
    expect(env.result).toMatchObject({
      // d1, d2, d3, dupb (indexing too) and dupa: the five damaged FILEs, each once.
      counts: { not_ready_files: 5 },
      stale_files: {
        total: 1,
        truncated: false,
        files: [{ path: 'a.ts', stale_reason: 'file:b.py' }],
      },
      error_files: { total: 0, truncated: false, files: [] },
    });
  });

  it('lists the first 20 by path and states truncated when there are more; exactly 20 whole', async () => {
    const over = await graphStatus(source(READY, () => Promise.resolve(damagedNumbered(21))));
    expect(damagedFilesOf(over)).toStrictEqual({
      total: 21,
      truncated: true,
      files: damagedListed(20),
    });
    const exact = await graphStatus(source(READY, () => Promise.resolve(damagedNumbered(20))));
    expect(damagedFilesOf(exact)).toStrictEqual({
      total: 20,
      truncated: false,
      files: damagedListed(20),
    });
  });

  it('is null when read() gives null', async () => {
    const env = await graphStatus(source(STARTING, () => Promise.resolve(null)));
    expect(
      isRecord(env.result) && 'damaged_files' in env.result
        ? env.result['damaged_files']
        : 'absent',
    ).toBeNull();
  });
});

// Loop 13 decision 630: a C# FILE is ready and says what nothing reads of it yet. One row per language and
// list, never one per FILE: a C# repository has thousands, and every one of them says the same.
const cs = (path: string, unextracted: unknown) => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'csharp', status: 'ready', unextracted },
});

describe('graph_status: unextracted', () => {
  it('counts the FILEs of each language and list, and every one as not ready', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        cs('b/B.cs', ['bases', 'calls']),
        cs('a/A.cs', ['bases', 'calls']),
        {
          id: 'file:m.py',
          type: 'FILE',
          data: { path: 'm.py', language: 'python', status: 'ready' },
        },
        cs('c/C.cs', ['calls']),
        cs('d/D.cs', []),
      ],
      edges: [],
    };
    const env = await graphStatus(source(READY, () => Promise.resolve(payload)));
    expect(env.result).toMatchObject({
      counts: { not_ready_files: 3 },
      damaged_files: { total: 0 },
      unextracted: [
        { language: 'csharp', files: 2, unextracted: ['bases', 'calls'] },
        { language: 'csharp', files: 1, unextracted: ['calls'] },
      ],
    });
  });

  it('is null when read() gives null', async () => {
    const env = await graphStatus(source(STARTING, () => Promise.resolve(null)));
    expect(isRecord(env.result) ? env.result['unextracted'] : 'no result').toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Sprint 93c (controller decision 304, Q5 and Q6): graph_status's findings, wired through the
// source's analyzeConfig and the disk (answers.ts graphStatus's doc). Two files: a.py on disk as the
// graph holds it, b.py on disk changed. Each holds one METHOD with 3 parameters, a long-parameter-list
// finding under maxParams 2 (size.ts).
// ---------------------------------------------------------------------------------------------
const A = 'def a(x, y, z):\n    pass\n';
const B = 'def b(x, y, z):\n    pass\n';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const file = (path: string, rev: string, status = 'ready') => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', revision_id: rev, status, version: 1 },
});
const method = (id: string, path: string, rev: string) => ({
  id,
  type: 'METHOD',
  data: {
    name: id,
    file: path,
    range: '1:0-2:8',
    params_count: 3,
    revision_id: rev,
    status: 'ready',
  },
});
const graph = (bStatus = 'ready'): GraphPayload => ({
  seq: 1,
  nodes: [
    file('a.py', sha(A)),
    file('b.py', sha(B), bStatus),
    method('ma', 'a.py', sha(A)),
    method('mb', 'b.py', sha(B)),
  ],
  edges: [],
});
const off = { enabled: false, severity: 'info' } as const;
const CONFIG: AnalyzeConfig = {
  rules: {
    'import-cycle': off,
    hub: { ...ANALYZE_DEFAULTS.rules.hub, enabled: false },
    'unresolved-import': off,
    size: { ...ANALYZE_DEFAULTS.rules.size, enabled: true, severity: 'warning', maxParams: 2 },
    'unreachable-code': off,
    'constant-condition': off,
    'always-raises': off,
    centrality: { ...ANALYZE_DEFAULTS.rules.centrality, enabled: false },
    // G1b (BMO-216): community off too, as every rule here but size.
    community: { ...ANALYZE_DEFAULTS.rules.community, enabled: false },
    // ND-17 (U7): the dependency rules off too.
    'undeclared-dependency': off,
    'unused-dependency': off,
    // BMO-226 (U-b): duplicate-definition off too.
    'duplicate-definition': off,
    // Loop 13 decision 625: unused-function off too.
    'unused-function': { ...ANALYZE_DEFAULTS.rules['unused-function'], enabled: false },
    // Loop 14 decision 647: complexity off too.
    complexity: { ...ANALYZE_DEFAULTS.rules.complexity, enabled: false },
    // Loop 14 decision 651: cd-depth off too.
    'cd-depth': { ...ANALYZE_DEFAULTS.rules['cd-depth'], enabled: false },
  },
};
const withConfig = (
  status: SourceStatus,
  read: () => Promise<GraphPayload | null>,
  config: AnalyzeConfig | null,
): GraphSource => ({ ...source(status, read), analyzeConfig: () => config });
const finding = (id: string, path: string, freshness: string) => ({
  id: `size@${id}`,
  rule: 'size',
  severity: 'warning',
  message: `long parameter list: ${id} has 3 parameters (more than 2)`,
  file: path,
  range: { startRow: 0, startColumn: 0, endRow: 1, endColumn: 8 },
  node_ids: [id],
  freshness,
});
const findingsIn = (env: { result: unknown }): unknown =>
  isRecord(env.result) ? env.result['findings'] : undefined;

describe('graph_status findings (sprint 93c)', () => {
  let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'cpg-mcp-findings-'));
    await writeFile(join(root, 'a.py'), A);
    await writeFile(join(root, 'b.py'), `${B}# saved since\n`);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("lists the workspace's findings with each file's freshness; a changed file's finding is a stale node", async () => {
    const env = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph()), CONFIG),
      { findings: {} },
    );
    expect(findingsIn(env)).toStrictEqual({
      path: null,
      rules: [
        'import-cycle',
        'hub',
        'unresolved-import',
        'size',
        'unreachable-code',
        'constant-condition',
        'always-raises',
        'centrality',
        'community',
        'undeclared-dependency',
        'unused-dependency',
        'duplicate-definition',
        'unused-function',
        'complexity',
        'cd-depth',
      ],
      rules_run: ['size'],
      complete: false,
      total: 2,
      offset: 0,
      rows: [finding('ma', 'a.py', 'fresh'), finding('mb', 'b.py', 'changed')],
      frontier: { total: 0, kinds: [] },
      note: FINDINGS_NOTE,
    });
    expect(env).toMatchObject({
      partial: true,
      stale_nodes: ['mb'],
      truncated: false,
      cursor: null,
    });
    expect(isRecord(env.result) ? env.result['counts'] : null).toMatchObject({ nodes: 4 });
  });

  it('a fresh file alone is complete, and the envelope not partial', async () => {
    const env = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph()), CONFIG),
      { findings: { path: 'a.py' } },
    );
    expect(findingsIn(env)).toMatchObject({
      complete: true,
      rows: [finding('ma', 'a.py', 'fresh')],
    });
    expect(env).toMatchObject({ partial: false, stale_nodes: [] });
  });

  it('a not-ready code file makes it incomplete, and graph_status adds no not_ready key', async () => {
    const env = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph('error')), CONFIG),
      { findings: { path: 'a.py' } },
    );
    expect(findingsIn(env)).toMatchObject({ complete: false });
    expect(Object.keys(env)).not.toContain('not_ready');
  });

  it('a graph that is not ready is never complete, though every file is fresh', async () => {
    const env = await graphStatus(
      withConfig({ ...READY, state: 'indexing', root }, () => Promise.resolve(graph()), CONFIG),
      { findings: { path: 'a.py' } },
    );
    expect(findingsIn(env)).toMatchObject({
      complete: false,
      rows: [finding('ma', 'a.py', 'fresh')],
    });
  });

  it('a refused cursor is the envelope error, with no result', async () => {
    const env = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph()), CONFIG),
      { findings: { cursor: 'not-a-cursor' } },
    );
    expect(env).toMatchObject({ result: null, error: { code: 'cursor-invalid' } });
  });

  it('pages carry the cursor in the envelope', async () => {
    const src = withConfig({ ...READY, root }, () => Promise.resolve(graph()), CONFIG);
    const first = await graphStatus(src, { findings: { limit: 1 } });
    expect(first).toMatchObject({ truncated: true, stale_nodes: [] });
    const second = await graphStatus(src, { findings: { limit: 1, cursor: first.cursor ?? '' } });
    expect(second).toMatchObject({ truncated: false, cursor: null, stale_nodes: ['mb'] });
  });

  it('findings is null with no graph or no config; a path outside is invalid-path', async () => {
    const none = await graphStatus(
      withConfig(STARTING, () => Promise.resolve(null), CONFIG),
      {
        findings: {},
      },
    );
    expect(findingsIn(none)).toBeNull();
    const noConfig = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph()), null),
      { findings: {} },
    );
    expect(findingsIn(noConfig)).toBeNull();
    const outside = await graphStatus(
      withConfig({ ...READY, root }, () => Promise.resolve(graph()), CONFIG),
      { findings: { path: '../x.py' } },
    );
    expect(outside).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'invalid-path', message: 'not a path inside the workspace: ../x.py' },
    });
  });
});
