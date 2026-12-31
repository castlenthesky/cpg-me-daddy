// wait_for_ready (U10.1 part 1b.2, C-MCP I-19, I-20) over a scripted source, a fake clock and a real
// temp workspace. The checks, sleeps and answers follow ready.ts's doc step by step: the clock
// records every sleep and advances by it, and the world the source reports changes between checks.
// Each FILE's revision_id is the sha256 of bytes the test writes (04-schema).

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EngineError, type QueryResult } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { POLL_MS, SYSTEM_CLOCK, WAIT_DEFAULT_TIMEOUT_MS, waitForReady } from './ready';
import type { Clock } from './ready';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const A = 'a = 1\n';
const A_OLD = 'a = 0\n';
const B = 'b = 1\n';

let top = '';
let root = '';

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'cpg-mcp-ready-'));
  root = join(top, 'ws');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/a.py'), A);
  await writeFile(join(root, 'src/b.py'), B);
  await writeFile(join(root, 'src/only-disk.py'), B);
  await symlink(join(root, 'src/a.py'), join(root, 'link.py'));
});

afterAll(async () => {
  await rm(top, { recursive: true, force: true });
});

const file = (path: string, text: string) => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', status: 'ready', version: 1, revision_id: sha(text) },
});

/** A graph holding src/a.py at `aText`, src/b.py, src/del.py (gone from disk) and link.py. */
function graph(aText: string): GraphPayload {
  return {
    seq: -1,
    nodes: [
      file('src/a.py', aText),
      file('src/b.py', B),
      file('src/del.py', B),
      file('link.py', A),
    ],
    edges: [],
  };
}

const ONE: QueryResult = { columns: ['1'], rows: [{ 1: 1 }], rowCount: 1, elapsedMs: 1 };

interface World {
  state: GraphState;
  store: 'memory' | 'falkor' | null;
  generation: number;
  error: string | null;
  payload: GraphPayload | null;
  /** When set, read() rejects with it. */
  fail?: unknown;
}

interface Harness {
  readonly world: World;
  readonly source: GraphSource;
  readonly calls: { status: number; read: number; query: number };
  readonly sleeps: number[];
  readonly clock: Clock;
}

/** `onSleep(n)` runs after the n-th sleep (1-based), before the next check. */
function harness(
  world: Partial<World>,
  onSleep: (n: number, w: World) => void | Promise<void> = () => {},
): Harness {
  const w: World = {
    state: 'ready',
    store: 'memory',
    generation: 1,
    error: null,
    payload: graph(A),
    ...world,
  };
  const calls = { status: 0, read: 0, query: 0 };
  const sleeps: number[] = [];
  let t = 1000;
  const status = (): SourceStatus => ({
    state: w.state,
    root,
    store: w.store,
    engine: null,
    configFile: null,
    warnings: [],
    generation: w.generation,
    updatedAt: null,
    error: w.error,
  });
  return {
    world: w,
    calls,
    sleeps,
    clock: {
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
        await onSleep(sleeps.length, w);
      },
    },
    source: {
      status: () => {
        calls.status += 1;
        return status();
      },
      read: () => {
        calls.read += 1;
        if (w.fail !== undefined) return Promise.reject(w.fail);
        return Promise.resolve(w.payload);
      },
      query: () => {
        calls.query += 1;
        return w.fail === undefined ? Promise.resolve(ONE) : Promise.reject(w.fail);
      },
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function resultOf(env: Envelope): Record<string, unknown> {
  if (!isRecord(env.result)) throw new Error(`no result in ${JSON.stringify(env)}`);
  return env.result;
}

describe('wait_for_ready: the answer', () => {
  it('is ready at once for a ready graph and no files, reading nothing', async () => {
    const h = harness({ generation: 7 });
    const env = await waitForReady(h.source, {}, h.clock);
    expect(env).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { ready: true, waited_ms: 0, generation: 7, error: null, files: [] },
    });
    expect(h.calls.read).toBe(0);
    expect(h.sleeps).toStrictEqual([]);
  });

  it('names no file for an empty paths list: files is [], never null (self-review, after sabotage)', async () => {
    const h = harness({ generation: 7 });
    const env = await waitForReady(h.source, { paths: [] }, h.clock);
    expect(resultOf(env)).toStrictEqual({
      ready: true,
      waited_ms: 0,
      generation: 7,
      error: null,
      files: [],
    });
    expect(h.calls.read).toBe(0);
  });

  it('is ready at once when every named file is fresh', async () => {
    const h = harness({});
    const env = await waitForReady(h.source, { paths: ['src/a.py', 'src/b.py'] }, h.clock);
    expect(resultOf(env)).toStrictEqual({
      ready: true,
      waited_ms: 0,
      generation: 1,
      error: null,
      files: [
        { path: 'src/a.py', freshness: 'fresh' },
        { path: 'src/b.py', freshness: 'fresh' },
      ],
    });
    expect(h.calls.read).toBe(1);
    expect(h.sleeps).toStrictEqual([]);
  });

  it('counts a file neither the disk nor the graph holds as settled', async () => {
    const h = harness({});
    const env = await waitForReady(h.source, { paths: ['src/gone.py'], timeout_ms: 0 }, h.clock);
    expect(resultOf(env)).toMatchObject({
      ready: true,
      files: [{ path: 'src/gone.py', freshness: 'absent' }],
    });
  });

  it.each([
    ['src/del.py', 'deleted'],
    ['src/only-disk.py', 'not-indexed'],
    ['link.py', 'unreadable'],
  ])('is not ready while %s is %s', async (path, freshness) => {
    const h = harness({});
    const env = await waitForReady(h.source, { paths: [path], timeout_ms: 0 }, h.clock);
    expect(resultOf(env)).toMatchObject({ ready: false, files: [{ path, freshness }] });
    expect(env.error).toBeUndefined();
  });

  it('names each file once, as a workspace path, in first-named order', async () => {
    const h = harness({ payload: graph(A_OLD) });
    const env = await waitForReady(
      h.source,
      { paths: ['src/b.py', './src/a.py', 'src//b.py', join(root, 'src/a.py')], timeout_ms: 0 },
      h.clock,
    );
    expect(resultOf(env)).toMatchObject({
      ready: false,
      files: [
        { path: 'src/b.py', freshness: 'fresh' },
        { path: 'src/a.py', freshness: 'changed' },
      ],
    });
  });
});

describe('wait_for_ready: waiting', () => {
  it('waits for the graph to catch up with the disk, polling every 100 ms (memory)', async () => {
    const h = harness({ payload: graph(A_OLD) }, (n, w) => {
      if (n === 2) {
        w.payload = graph(A);
        w.generation = 2;
      }
    });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(resultOf(env)).toStrictEqual({
      ready: true,
      waited_ms: 200,
      generation: 2,
      error: null,
      files: [{ path: 'src/a.py', freshness: 'fresh' }],
    });
    expect(h.sleeps).toStrictEqual([POLL_MS.memory, POLL_MS.memory]);
    expect(h.calls.read).toBe(3);
  });

  it('reads the disk again at every check', async () => {
    const path = 'src/moving.py';
    await writeFile(join(root, path), A_OLD);
    const h = harness({ payload: { seq: -1, nodes: [file(path, A)], edges: [] } }, async (n) => {
      if (n === 1) await writeFile(join(root, path), A);
    });
    const env = await waitForReady(h.source, { paths: [path] }, h.clock);
    expect(resultOf(env)).toMatchObject({ ready: true, waited_ms: 100 });
  });

  it('waits for the index with no files, reading nothing', async () => {
    const h = harness({ state: 'indexing', generation: 0 }, (n, w) => {
      if (n === 3) {
        w.state = 'ready';
        w.generation = 1;
      }
    });
    const env = await waitForReady(h.source, {}, h.clock);
    expect(env.status).toBe('ready');
    expect(resultOf(env)).toStrictEqual({
      ready: true,
      waited_ms: 300,
      generation: 1,
      error: null,
      files: [],
    });
    expect(h.calls.read).toBe(0);
  });

  it('answers not ready at the timeout, the last sleep cut to the deadline', async () => {
    const h = harness({ payload: graph(A_OLD) });
    const env = await waitForReady(h.source, { paths: ['src/a.py'], timeout_ms: 250 }, h.clock);
    expect(resultOf(env)).toStrictEqual({
      ready: false,
      waited_ms: 250,
      generation: 1,
      error: null,
      files: [{ path: 'src/a.py', freshness: 'changed' }],
    });
    expect(h.sleeps).toStrictEqual([100, 100, 50]);
    expect(h.calls.read).toBe(4);
    // Four checks, four status() calls: the first check reuses status0 (round two).
    expect(h.calls.status).toBe(4);
    expect(env.status).toBe('ready');
    expect(env.partial).toBe(false);
  });

  it('builds no index again while the payload stays one object (round two)', async () => {
    let reads = 0;
    const base = graph(A_OLD);
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return base.nodes;
      },
      get edges() {
        reads += 1;
        return base.edges;
      },
    };
    let afterFirst = -1;
    const h = harness({ payload: counted }, (n) => {
      if (n === 1) afterFirst = reads;
    });
    const env = await waitForReady(h.source, { paths: ['src/a.py'], timeout_ms: 250 }, h.clock);
    expect(resultOf(env)).toMatchObject({ ready: false, files: [{ freshness: 'changed' }] });
    expect(h.calls.read).toBe(4);
    expect(afterFirst).toBeGreaterThan(0);
    expect(reads).toBe(afterFirst);
  });

  it('checks once and never sleeps with timeout_ms 0', async () => {
    const h = harness({ payload: graph(A_OLD) });
    const env = await waitForReady(h.source, { paths: ['src/a.py'], timeout_ms: 0 }, h.clock);
    expect(resultOf(env)).toMatchObject({ ready: false, waited_ms: 0 });
    expect(h.sleeps).toStrictEqual([]);
    expect(h.calls.read).toBe(1);
  });

  it(`waits ${String(WAIT_DEFAULT_TIMEOUT_MS)} ms by default`, async () => {
    expect(WAIT_DEFAULT_TIMEOUT_MS).toBe(10_000);
    const h = harness({ payload: graph(A_OLD) });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(resultOf(env)).toMatchObject({ ready: false, waited_ms: 10_000 });
    expect(h.sleeps).toHaveLength(100);
    expect(new Set(h.sleeps)).toStrictEqual(new Set([100]));
  });

  it('polls every 1000 ms under falkor, and at memory pace before the store is known', async () => {
    expect(POLL_MS).toStrictEqual({ memory: 100, falkor: 1000 });
    const falkor = harness({ store: 'falkor', payload: graph(A_OLD) });
    await waitForReady(falkor.source, { paths: ['src/a.py'], timeout_ms: 2500 }, falkor.clock);
    expect(falkor.sleeps).toStrictEqual([1000, 1000, 500]);
    const unknown = harness({ state: 'starting', store: null, generation: 0, payload: null });
    const env = await waitForReady(unknown.source, { timeout_ms: 250 }, unknown.clock);
    expect(unknown.sleeps).toStrictEqual([100, 100, 50]);
    // Not ready with no paths named: files is [], not null (round two).
    expect(resultOf(env)).toStrictEqual({
      ready: false,
      waited_ms: 250,
      generation: 0,
      error: null,
      files: [],
    });
  });

  it('takes each pause from the check status: the store may become known while waiting (round two)', async () => {
    const h = harness({ state: 'starting', store: null, generation: 0, payload: null }, (n, w) => {
      if (n === 1) {
        w.state = 'indexing';
        w.store = 'falkor';
      }
    });
    await waitForReady(h.source, { timeout_ms: 2500 }, h.clock);
    expect(h.sleeps).toStrictEqual([100, 1000, 1000, 400]);
  });
});

describe('wait_for_ready: states and failures', () => {
  it('answers [] for files in the error state when no paths were named (round two)', async () => {
    const h = harness({ state: 'error', error: 'boom', generation: 0 });
    const env = await waitForReady(h.source, {}, h.clock);
    expect(resultOf(env)).toStrictEqual({
      ready: false,
      waited_ms: 0,
      generation: 0,
      error: 'boom',
      files: [],
    });
  });

  it('answers at once in the error state: not ready, no files read', async () => {
    const h = harness({ state: 'error', error: 'cannot reach the store', generation: 0 });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(env.status).toBe('error');
    expect(env.partial).toBe(true);
    expect(env.error).toBeUndefined();
    expect(resultOf(env)).toStrictEqual({
      ready: false,
      waited_ms: 0,
      generation: 0,
      error: 'cannot reach the store',
      files: null,
    });
    expect(h.calls.read).toBe(0);
    expect(h.sleeps).toStrictEqual([]);
  });

  it('stops waiting when the graph fails, keeping the files of the last check that read it', async () => {
    const h = harness({ payload: graph(A_OLD) }, (n, w) => {
      if (n === 1) {
        w.state = 'error';
        w.error = 'the watch closed: gone';
      }
    });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(env.status).toBe('error');
    expect(resultOf(env)).toStrictEqual({
      ready: false,
      waited_ms: 100,
      generation: 1,
      error: 'the watch closed: gone',
      files: [{ path: 'src/a.py', freshness: 'changed' }],
    });
  });

  it('gives files null when the graph never became ready to check them', async () => {
    const h = harness({ state: 'indexing', generation: 0 });
    const env = await waitForReady(h.source, { paths: ['src/a.py'], timeout_ms: 150 }, h.clock);
    expect(env.status).toBe('indexing');
    expect(resultOf(env)).toMatchObject({ ready: false, waited_ms: 150, files: null });
    expect(h.calls.read).toBe(0);
  });

  it('refuses a path outside the workspace as invalid-path, before any wait or read', async () => {
    const h = harness({ state: 'indexing' });
    const env = await waitForReady(
      h.source,
      { paths: ['src/a.py', '../x.py', '/elsewhere'] },
      h.clock,
    );
    expect(env.status).toBe('indexing');
    expect(env.error).toStrictEqual({
      code: 'invalid-path',
      message: 'not a path inside the workspace: ../x.py',
    });
    expect(env.result).toBeNull();
    expect(h.calls).toStrictEqual({ status: 1, read: 0, query: 0 });
    expect(h.sleeps).toStrictEqual([]);
  });

  it('is read-failed when a read rejects, under that check state', async () => {
    const h = harness({ state: 'indexing', fail: new Error('socket closed') }, (n, w) => {
      if (n === 1) w.state = 'ready';
    });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(env.status).toBe('ready');
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    // The failure is that check's answer: no wait after it (round two).
    expect(h.sleeps).toStrictEqual([100]);
    expect(h.calls.read).toBe(1);
    const odd = harness({ fail: 42 });
    expect(
      (await waitForReady(odd.source, { paths: ['src/a.py'] }, odd.clock)).error,
    ).toStrictEqual({
      code: 'read-failed',
      message: '42',
    });
    expect(odd.sleeps).toStrictEqual([]);
    expect(odd.calls.read).toBe(1);
  });

  // Sprint 15D: an index of another process is writing the graph, which is what this tool waits for.
  const notWhole = new EngineError({
    kind: 'engine-rejected',
    message: 'the graph at h:1/g is not whole',
    notWhole: true,
  });
  it.each([
    ['named files', { paths: ['src/a.py'] }, [{ path: 'src/a.py', freshness: 'fresh' }]],
    ['no files', {}, []],
  ])('a graph that is not whole is waited for: %s', async (_what, args, files) => {
    const h = harness({ store: 'falkor', fail: notWhole }, (n, w) => {
      if (n === 2) w.fail = undefined;
    });
    const env = await waitForReady(h.source, args, h.clock);
    expect(env.error).toBeUndefined();
    expect(resultOf(env)).toMatchObject({ ready: true, waited_ms: 2000, files });
    expect(h.sleeps).toStrictEqual([1000, 1000]);
  });

  it.each([
    ['named files', { paths: ['src/a.py'] }, null],
    ['no files', {}, []],
  ])('one that stays so: not ready at the timeout, %s', async (_what, args, files) => {
    const h = harness({ store: 'falkor', fail: notWhole });
    const env = await waitForReady(h.source, { ...args, timeout_ms: 1500 }, h.clock);
    expect(env.error).toBeUndefined();
    expect(resultOf(env)).toMatchObject({ ready: false, waited_ms: 1500, files });
  });

  it('no files under falkor: one small query, no read of the graph; its failure is read-failed', async () => {
    const h = harness({ store: 'falkor' });
    expect(resultOf(await waitForReady(h.source, {}, h.clock))).toMatchObject({ ready: true });
    expect([h.calls.query, h.calls.read]).toEqual([1, 0]);
    const down = harness({ store: 'falkor', fail: new Error('socket closed') });
    const env = await waitForReady(down.source, {}, down.clock);
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    expect(down.sleeps).toStrictEqual([]);
  });

  it('no files under memory: nothing is asked at all', async () => {
    const h = harness({ store: 'memory' });
    expect(resultOf(await waitForReady(h.source, {}, h.clock))).toMatchObject({ ready: true });
    expect([h.calls.query, h.calls.read]).toEqual([0, 0]);
  });

  it('is graph-unavailable when a ready source reads null', async () => {
    const h = harness({ payload: null });
    const env = await waitForReady(h.source, { paths: ['src/a.py'] }, h.clock);
    expect(env.error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open yet (state ready)',
    });
    expect(h.sleeps).toStrictEqual([]);
    expect(h.calls.read).toBe(1);
  });
});

describe('SYSTEM_CLOCK', () => {
  it('reads the wall clock and sleeps on a real timer', async () => {
    const before = Date.now();
    const now = SYSTEM_CLOCK.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
    const start = performance.now();
    await SYSTEM_CLOCK.sleep(40);
    expect(performance.now() - start).toBeGreaterThanOrEqual(35);
  });

  it('is the default clock', async () => {
    const h = harness({});
    const env = await waitForReady(h.source, { timeout_ms: 0 });
    expect(resultOf(env)).toMatchObject({ ready: true });
    const waited = resultOf(env)['waited_ms'];
    expect(typeof waited === 'number' && waited >= 0 && waited < 1000).toBe(true);
  });
});
