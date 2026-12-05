// graph_status (U10.1.1, C-MCP) over a fake source: the status fields, the counts (code-unit key
// order, `(none)` for an untyped edge, string statuses only, unparsed_files from part 1b.2, C-MCP
// I-21) and the read-failed path.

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
        },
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
    });
  });

  it('reports the error state with its message and no counts', async () => {
    const failed: SourceStatus = { ...STARTING, state: 'error', error: 'cannot reach 127.0.0.1:1' };
    const env = await graphStatus(source(failed, () => Promise.resolve(null)));
    expect(env.status).toBe('error');
    expect(env.partial).toBe(true);
    expect(env.result).toMatchObject({ error: 'cannot reach 127.0.0.1:1', counts: null });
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
