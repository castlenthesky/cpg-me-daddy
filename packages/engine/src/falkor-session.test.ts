// consumers.store 'falkor' (U5.2.1, the U5 gate's `cpg watch . --store falkor` wiring) and
// CpgEngine.read, from C-CLI (read is ALWAYS read-only; I-17 a missing key errors, never created;
// I-18 the engine classifies a store error, StoreError TIMEOUT -> engine-timeout), C-STORE (the
// FalkorStore is written after the memory store, sequentially) and the U5.2.1 acceptance (a write
// clause refused server-side surfaces as engine-rejected). FalkorDB is a fake: nothing dials a port.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerError } from '@cpg/falkordb-service';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import {
  storeError,
  type CpgStoreConfig,
  type FalkorStore,
  type OpenCpgStoreOptions,
  type OpenedCpgStore,
  type WriteOp,
} from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { wholeRead } from '../test/support/whole-read';
import { createEngine, type EngineConfig, type EngineDeps } from './engine';
import {
  EngineError,
  engineFailureOf,
  falkorConfigOf,
  readQuery,
  storeFailure,
  unavailable,
} from './falkor-session';
import type { ConsumerSwitches, EngineFailure, StoreTarget } from './port';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-falkor-session-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return root;
}

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };
const FALKOR: ConsumerSwitches = { inspect: false, store: 'falkor', vscode: false };
const MEMORY: ConsumerSwitches = { inspect: false, store: 'memory', vscode: false };

interface FakeRead {
  rows?: readonly Record<string, unknown>[];
  /** The reply's header names (Timed.columns); [] when not given. */
  columns?: readonly string[];
  wallMs?: number;
  error?: unknown;
}

/** A fake FalkorDB: records every open, read and close in `log`. */
function fakeFalkor(log: string[], read: FakeRead = {}, schemaVersion?: number) {
  const opens: { config: CpgStoreConfig; options: OpenCpgStoreOptions }[] = [];
  const reads: { cypher: string; timeoutMs: number | undefined; params: unknown }[] = [];
  const marks: { cypher: string; timeoutMs: number | undefined }[] = [];
  const openFalkor = (config: CpgStoreConfig, options: OpenCpgStoreOptions) => {
    opens.push({ config, options });
    log.push(`falkor.open readOnly=${String(options.readOnly)}`);
    // openCpgStore returns an open store, so the fake's backing store is opened before it returns.
    const backing = createMemoryStore({ id: 'falkor-store' });
    const store: FalkorStore = {
      ...backing,
      graphName: config.graph,
      // A generic method faked over fixed rows: the cast is the fake's, never the engine's.
      // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
      async read<T>(cypher: string, params?: unknown, timeoutMs?: number) {
        // The engine's own look at whether the graph is whole (sprint 15D) is no caller's read.
        const mark = cypher.includes('m.unfinished');
        if (mark) marks.push({ cypher, timeoutMs });
        else reads.push({ cypher, timeoutMs, params });
        if (!mark && read.error !== undefined) throw read.error;
        return {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          data: (mark ? [{ created_at: 't' }] : (read.rows ?? [])) as readonly T[],
          wallMs: read.wallMs ?? 1.5,
          serverMs: 1,
          meta: [],
          columns: read.columns ?? [],
        };
      },
      schemaVersion: () => Promise.resolve(schemaVersion),
    };
    const opened: OpenedCpgStore = {
      store,
      bootstrapReport: undefined,
      endpoint: { host: config.host, port: config.port },
      close: () => Promise.resolve(void log.push('falkor.close')),
    };
    return backing.open().then(() => opened);
  };
  return { openFalkor, opens, reads, marks };
}

/** A MemoryStore sink that records its writes, opens and closes as `<id>.<call>`. */
function recordingSink(
  id: string,
  log: string[],
  fail?: unknown,
): MemoryStore & { ops: WriteOp[] } {
  const memory = createMemoryStore({ id });
  const ops: WriteOp[] = [];
  return {
    ...memory,
    ops,
    open: () => Promise.resolve(void log.push(`${id}.open`)).then(() => memory.open()),
    close: () => Promise.resolve(void log.push(`${id}.close`)).then(() => memory.close()),
    async write(op) {
      log.push(`${id}.write ${op.kind}`);
      ops.push(op);
      if (fail !== undefined) throw fail;
      return memory.write(op);
    },
  };
}

function engineWith(
  config: Partial<EngineConfig>,
  deps: EngineDeps,
): ReturnType<typeof createEngine> {
  return createEngine({ version: '0', consumers: FALKOR, ...config }, deps);
}

const failureOf = async (p: Promise<unknown>): Promise<EngineFailure | undefined> =>
  p.then(
    () => undefined,
    (e: unknown) => engineFailureOf(e),
  );

describe('connect under consumers.store falkor', () => {
  it('a write session opens FalkorDB first with the target and store settings, then the sinks', async () => {
    const log: string[] = [];
    const falkor = fakeFalkor(log);
    const memory = recordingSink('memory', log);
    const sink = recordingSink('falkor', log);
    const engine = engineWith(
      { store: { mode: 'docker', queryTimeoutMs: 1234, maxRowsPerFile: 77 } },
      { openFalkor: falkor.openFalkor, falkorSink: () => sink, memoryStore: memory },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    expect(falkor.opens).toEqual([
      {
        config: {
          mode: 'docker',
          host: 'falkor.local',
          port: 7100,
          graph: 'g',
          queryTimeoutMs: 1234,
          maxRowsPerFile: 77,
        },
        // L2d (controller decision 256): a writer bootstraps, so it names the tiers the graph
        // holds; absent EngineConfig.tiers, the statement tier is on.
        options: { readOnly: false, bootstrapOptions: { tiers: ['cfg'] } },
      },
    ]);
    expect(session.target).toEqual(TARGET);
    await session.close();
    expect(log).toEqual([
      'falkor.open readOnly=false',
      'memory.open',
      'memory.close',
      'falkor.close',
    ]);
  });

  // L2d (controller decision 256): META_DATA records the optional tiers on, so the bootstrap of a
  // write session gets exactly EngineConfig.tiers as a tier list: ['cfg'] when on, [] when off. A
  // read session never bootstraps and is opened as before (the test below).
  it.each([
    [{ cfg: true }, ['cfg']],
    [{ cfg: false }, []],
  ])('a write session under tiers %j bootstraps with tiers %j', async (tiers, expected) => {
    const falkor = fakeFalkor([]);
    const engine = engineWith(
      { tiers },
      { openFalkor: falkor.openFalkor, falkorSink: () => recordingSink('falkor', []) },
    );
    await (await engine.connect(TARGET, { readOnly: false })).close();
    await (await engine.connect(TARGET, { readOnly: true })).close();
    expect(falkor.opens.map((open) => open.options)).toEqual([
      { readOnly: false, bootstrapOptions: { tiers: expected } },
      { readOnly: true },
    ]);
  });

  it('by default the write session writes through createFalkorSink over the opened store', async () => {
    const root = await workspace({ 'a.py': '' });
    const engine = engineWith({}, { openFalkor: fakeFalkor([]).openFalkor });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    await session.close();
    expect(report.consumers).toEqual(['memory', 'falkor']);
  });

  it('with no store settings: remote mode on a 30000 ms budget', async () => {
    const falkor = fakeFalkor([]);
    const engine = engineWith(
      {},
      { openFalkor: falkor.openFalkor, falkorSink: () => recordingSink('falkor', []) },
    );
    await (await engine.connect(TARGET, { readOnly: true })).close();
    expect(falkor.opens[0]?.config).toMatchObject({
      mode: 'remote',
      queryTimeoutMs: 30000,
      maxRowsPerFile: 400_000,
    });
    expect(falkor.opens[0]?.options).toEqual({ readOnly: true });
  });

  it('a read session composes no sink: nothing writes FalkorDB through it', async () => {
    let composed = 0;
    const engine = engineWith(
      {},
      {
        openFalkor: fakeFalkor([]).openFalkor,
        falkorSink: () => {
          composed++;
          return recordingSink('falkor', []);
        },
      },
    );
    await (await engine.connect(TARGET, { readOnly: true })).close();
    expect(composed).toBe(0);
  });

  it('the memory store switch never opens FalkorDB', async () => {
    const falkor = fakeFalkor([]);
    const engine = engineWith({ consumers: MEMORY }, { openFalkor: falkor.openFalkor });
    await (await engine.connect(TARGET, { readOnly: false })).close();
    expect(falkor.opens).toEqual([]);
  });

  it('an open that fails: engine-unavailable naming the endpoint, and no sink opened', async () => {
    const log: string[] = [];
    const memory = recordingSink('memory', log);
    const engine = engineWith(
      {},
      { openFalkor: () => Promise.reject(new Error('ECONNREFUSED')), memoryStore: memory },
    );
    const failure = await failureOf(engine.connect(TARGET, { readOnly: false }));
    expect(failure).toMatchObject({ kind: 'engine-unavailable', endpoint: 'falkor.local:7100/g' });
    expect(failure?.kind === 'engine-unavailable' && failure.message).toContain('ECONNREFUSED');
    expect(log).toEqual([]);
  });

  it("a ServerError's remedy reaches the failure and its message", async () => {
    const error = new ServerError('remote_unreachable', 'nothing on 7100', {
      remedy: 'start FalkorDB on falkor.local:7100',
    });
    const engine = engineWith({}, { openFalkor: () => Promise.reject(error) });
    const failure = await failureOf(engine.connect(TARGET, { readOnly: true }));
    expect(failure).toMatchObject({
      kind: 'engine-unavailable',
      remedy: 'start FalkorDB on falkor.local:7100',
    });
    expect(failure?.message).toContain('start FalkorDB on falkor.local:7100');
  });

  it('a sink that cannot be composed closes the store it opened', async () => {
    const log: string[] = [];
    const engine = engineWith(
      {},
      {
        openFalkor: fakeFalkor(log).openFalkor,
        falkorSink: () => {
          throw new Error('no sink half');
        },
      },
    );
    const failure = await failureOf(engine.connect(TARGET, { readOnly: false }));
    expect(failure?.kind).toBe('engine-unavailable');
    expect(log).toEqual(['falkor.open readOnly=false', 'falkor.close']);
  });

  it('one write session at a time per engine: a second is engine-rejected until the first closes', async () => {
    const engine = engineWith(
      {},
      { openFalkor: fakeFalkor([]).openFalkor, falkorSink: () => recordingSink('falkor', []) },
    );
    const first = await engine.connect(TARGET, { readOnly: false });
    expect((await failureOf(engine.connect(TARGET, { readOnly: false })))?.kind).toBe(
      'engine-rejected',
    );
    // readers are never refused (C-CLI I-26)
    await (await engine.connect(TARGET, { readOnly: true })).close();
    await first.close();
    await (await engine.connect(TARGET, { readOnly: false })).close();
  });
});

describe('index under consumers.store falkor', () => {
  it('writes memory, then FalkorDB, then each host sink, op by op; the report names all three and the target', async () => {
    const root = await workspace({ 'a.py': 'x = 1\n' });
    const log: string[] = [];
    const falkor = fakeFalkor(log);
    const sink = recordingSink('falkor', log);
    // openCpgStore returns an open store: the engine never opens its sink half again.
    await sink.open();
    const host = recordingSink('host', log);
    const memory = recordingSink('memory', log);
    const engine = engineWith(
      {},
      { openFalkor: falkor.openFalkor, falkorSink: () => sink, sinks: [host], memoryStore: memory },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    await session.close();
    expect(report.consumers).toEqual(['memory', 'falkor', 'host']);
    expect(report.target).toEqual(TARGET);
    const writes = log.filter((l) => l.includes('.write '));
    expect(writes).toEqual([
      'memory.write merge-filesystem',
      'falkor.write merge-filesystem',
      'host.write merge-filesystem',
      'memory.write replace-file',
      'falkor.write replace-file',
      'host.write replace-file',
    ]);
  });

  it('a FalkorDB write that fails: index rejects with the classified failure (StoreError TIMEOUT -> engine-timeout)', async () => {
    const root = await workspace({ 'a.py': '' });
    const engine = engineWith(
      { store: { mode: 'remote', queryTimeoutMs: 50, maxRowsPerFile: 400_000 } },
      {
        openFalkor: fakeFalkor([]).openFalkor,
        falkorSink: () => recordingSink('falkor', [], storeError('TIMEOUT', 'Query timed out')),
      },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const failure = await failureOf(
      engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      ),
    );
    await session.close();
    expect(failure).toMatchObject({ kind: 'engine-timeout', budgetMs: 50 });
  });

  // Sprint 89g (decision 290): index reads what FalkorDB holds before it writes; that read fails
  // like every FalkorDB read, classified, never as a raw StoreError.
  it('a FalkorDB read of what the store holds that fails: index rejects with the classified failure', async () => {
    const root = await workspace({ 'a.py': '' });
    const falkor = fakeFalkor([]);
    let reads = 0;
    const engine = engineWith(
      { store: { mode: 'remote', queryTimeoutMs: 50, maxRowsPerFile: 400_000 } },
      {
        async openFalkor(config, options) {
          const opened = await falkor.openFalkor(config, options);
          const states = opened.store.fileStates.bind(opened.store);
          return {
            ...opened,
            store: {
              ...opened.store,
              // connect reads it first (the write-seq floor); the index's read is the one lost.
              fileStates: () => {
                reads += 1;
                return reads === 1
                  ? states()
                  : Promise.reject(storeError('TIMEOUT', 'Query timed out'));
              },
            },
          };
        },
      },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const failure = await failureOf(
      engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      ),
    );
    await session.close();
    expect(reads).toBe(2);
    expect(failure).toMatchObject({ kind: 'engine-timeout', budgetMs: 50 });
  });

  it('a second process against a persistent graph writes it again: seqs continue above the stored ones (INV-13, review fix)', async () => {
    // One durable "graph" outlives two engines (two `cpg index --store falkor` processes); each
    // engine has its own fresh memory store, so its own seq allocator.
    const root = await workspace({ 'a.py': 'x = 1\n' });
    const durable = createMemoryStore({ id: 'falkor' });
    await durable.open();
    const writes: { kind: string; applied: boolean; reason?: string }[] = [];
    const persistentSink = (): MemoryStore => ({
      ...durable,
      close: () => Promise.resolve(),
      async write(op) {
        const receipt = await durable.write(op);
        writes.push({
          kind: op.kind,
          applied: receipt.applied,
          ...(receipt.notApplied !== undefined ? { reason: receipt.notApplied.reason } : {}),
        });
        return receipt;
      },
    });
    const openDurable = (config: CpgStoreConfig): Promise<OpenedCpgStore> =>
      Promise.resolve({
        store: {
          ...durable,
          graphName: config.graph,
          read: wholeRead,
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host: config.host, port: config.port },
        close: () => Promise.resolve(),
      });
    const run = async (): Promise<void> => {
      const engine = engineWith({}, { openFalkor: openDurable, falkorSink: persistentSink });
      const session = await engine.connect(TARGET, { readOnly: false });
      await engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      );
      await session.close();
    };
    await run();
    const [first] = await durable.fileStates();
    await writeFile(join(root, 'a.py'), 'x = 2\n');
    await run();
    const [second] = await durable.fileStates();
    expect(writes.filter((w) => w.kind === 'replace-file')).toEqual([
      { kind: 'replace-file', applied: true },
      { kind: 'replace-file', applied: true },
    ]);
    expect(second?.seq).toBeGreaterThan(first?.seq ?? Number.POSITIVE_INFINITY);
  });

  it('a FalkorDB stale-seq the memory store applied is engine-rejected, never a silent success (INV-13)', async () => {
    const root = await workspace({ 'a.py': 'x = 1\n' });
    const stale: MemoryStore = {
      ...createMemoryStore({ id: 'falkor' }),
      async write(op) {
        return op.kind === 'replace-file'
          ? {
              applied: false,
              notApplied: { reason: 'stale-seq', current: 99 },
              nodesWritten: 0,
              edgesWritten: 0,
              nodesDeleted: 0,
              statementCount: 1,
              durationMs: 0,
            }
          : {
              applied: true,
              nodesWritten: 0,
              edgesWritten: 0,
              nodesDeleted: 0,
              statementCount: 1,
              durationMs: 0,
            };
      },
    };
    const engine = engineWith(
      {},
      { openFalkor: fakeFalkor([]).openFalkor, falkorSink: () => stale },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const failure = await failureOf(
      engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      ),
    );
    await session.close();
    expect(failure?.kind).toBe('engine-rejected');
    expect(failure?.message).toContain('a.py');
    expect(failure?.message).toContain('99');
  });

  it('a memory session reports no target, and no falkor consumer', async () => {
    const root = await workspace({ 'a.py': '' });
    const engine = engineWith({ consumers: MEMORY }, {});
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    await session.close();
    expect([report.target, report.consumers]).toEqual([null, ['memory']]);
  });
});

describe('CpgEngine.read', () => {
  // Sprint 89e (controller decision 285): the columns are the reply's headers (Timed.columns), in
  // the server's order, never the row keys (JS puts an integer-like key first).
  it('runs the cypher on the read session with the timeout, columns as the reply names them', async () => {
    const falkor = fakeFalkor([], {
      rows: [
        { label: 'FILE', n: 3 },
        { label: 'DIRECTORY', n: 1 },
      ],
      columns: ['n', 'label'],
      wallMs: 4.25,
    });
    const engine = engineWith({}, { openFalkor: falkor.openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    const result = await engine.read(
      session,
      'MATCH (n) RETURN labels(n)[0] AS label, count(n) AS n',
      900,
    );
    await session.close();
    expect(falkor.reads).toEqual([
      { cypher: 'MATCH (n) RETURN labels(n)[0] AS label, count(n) AS n', timeoutMs: 900 },
    ]);
    expect(result).toEqual({
      columns: ['n', 'label'],
      rows: [
        { label: 'FILE', n: 3 },
        { label: 'DIRECTORY', n: 1 },
      ],
      rowCount: 2,
      elapsedMs: 4.25,
    });
  });

  // Sprint 90j (controller decision 280): params reach FalkorStore.read as given, never pasted in.
  it('hands params to FalkorStore.read unchanged, beside the cypher and the timeout', async () => {
    const falkor = fakeFalkor([], { rows: [{ n: 1 }] });
    const engine = engineWith({}, { openFalkor: falkor.openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    const params = { name: 'a"b', ids: [1, 2], flag: true, none: null };
    await engine.read(session, 'MATCH (m:METHOD {name: $name}) RETURN 1 AS n', 70, params);
    await session.close();
    expect(falkor.reads).toStrictEqual([
      { cypher: 'MATCH (m:METHOD {name: $name}) RETURN 1 AS n', timeoutMs: 70, params },
    ]);
    expect(falkor.reads[0]?.params).toBe(params);
  });

  it('without params (cpg query), FalkorStore.read gets undefined params', async () => {
    const falkor = fakeFalkor([], { rows: [] });
    const engine = engineWith({}, { openFalkor: falkor.openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    await engine.read(session, 'RETURN 1', 10);
    await session.close();
    expect(falkor.reads).toStrictEqual([{ cypher: 'RETURN 1', timeoutMs: 10, params: undefined }]);
  });

  it('no rows: the reply still names its columns, rowCount 0', async () => {
    const falkor = fakeFalkor([], { rows: [], columns: ['n', 'm'] });
    const engine = engineWith({}, { openFalkor: falkor.openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    expect(await engine.read(session, 'MATCH (n:NOPE) RETURN n, n.x AS m', 1)).toMatchObject({
      columns: ['n', 'm'],
      rows: [],
      rowCount: 0,
    });
  });

  it('an integer-like alias keeps its place: b, 1, a, not the row keys 1, b, a', async () => {
    const falkor = fakeFalkor([], { rows: [{ b: 1, '1': 2, a: 3 }], columns: ['b', '1', 'a'] });
    const engine = engineWith({}, { openFalkor: falkor.openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    const result = await engine.read(session, 'RETURN 1 AS b, 2 AS `1`, 3 AS a', 1);
    expect(Object.keys(result.rows[0] ?? {})).toEqual(['1', 'b', 'a']);
    expect(result.columns).toEqual(['b', '1', 'a']);
  });

  it('a session without FalkorDB (consumers.store memory): engine-rejected, and nothing is read', async () => {
    const engine = engineWith({ consumers: MEMORY }, {});
    const session = await engine.connect(TARGET, { readOnly: true });
    const failure = await failureOf(engine.read(session, 'RETURN 1', 10));
    expect(failure).toMatchObject({ kind: 'engine-rejected', query: 'RETURN 1' });
    expect(failure?.message).toContain('falkor');
  });

  it('a write clause the server refuses (StoreError BACKEND): engine-rejected carrying the query', async () => {
    const error = storeError(
      'BACKEND',
      'graph.RO_QUERY is to be executed only on read-only queries',
    );
    const engine = engineWith({}, { openFalkor: fakeFalkor([], { error }).openFalkor });
    const session = await engine.connect(TARGET, { readOnly: true });
    const failure = await failureOf(engine.read(session, 'CREATE (:X)', 10));
    expect(failure).toEqual({
      kind: 'engine-rejected',
      message: 'graph.RO_QUERY is to be executed only on read-only queries',
      query: 'CREATE (:X)',
    });
  });

  it('StoreError TIMEOUT: engine-timeout with the budget and the elapsed time on the engine clock', async () => {
    let t = 100;
    const engine = engineWith(
      {},
      {
        openFalkor: fakeFalkor([], { error: storeError('TIMEOUT', 'Query timed out') }).openFalkor,
        now: () => (t += 7),
      },
    );
    const session = await engine.connect(TARGET, { readOnly: true });
    const failure = await failureOf(engine.read(session, 'MATCH (n) RETURN n', 25));
    expect(failure).toMatchObject({ kind: 'engine-timeout', budgetMs: 25, elapsedMs: 7 });
  });
});

describe('the failure classification (C-CLI I-18: decided in the engine, once)', () => {
  const context = { target: TARGET, timeoutMs: 10, elapsedMs: 3 };

  it.each([
    ['TIMEOUT', 'engine-timeout'],
    ['CONNECTION_LOST', 'engine-unavailable'],
    ['BACKEND', 'engine-rejected'],
    ['CAPACITY', 'engine-rejected'],
    ['WRITE_SHAPE_VIOLATION', 'engine-rejected'],
  ] as const)('StoreError %s -> %s', (code, kind) => {
    expect(storeFailure(storeError(code, 'm'), context).failure.kind).toBe(kind);
  });

  it('a plain Error is engine-rejected, its message kept; an EngineError passes through unchanged', () => {
    expect(storeFailure(new Error('boom'), context).failure).toEqual({
      kind: 'engine-rejected',
      message: 'boom',
    });
    const already = new EngineError({ kind: 'engine-rejected', message: 'x' });
    expect(storeFailure(already, context)).toBe(already);
    expect(unavailable(TARGET, already)).toBe(already);
  });

  it('a string a store throws is still classified, never matched on', () => {
    expect(unavailable(TARGET, 'refused').failure).toMatchObject({
      kind: 'engine-unavailable',
      endpoint: 'falkor.local:7100/g',
      message: 'cannot open FalkorDB at falkor.local:7100/g: refused',
    });
  });

  it('engineFailureOf reads only an EngineError: an error that merely looks like one is undefined', () => {
    expect(engineFailureOf(new EngineError({ kind: 'engine-rejected', message: 'x' }))).toEqual({
      kind: 'engine-rejected',
      message: 'x',
    });
    expect(
      engineFailureOf(Object.assign(new Error('x'), { failure: { kind: 'engine-rejected' } })),
    ).toBe(undefined);
    expect(engineFailureOf('engine-rejected')).toBe(undefined);
  });

  it('falkorConfigOf takes host, port and graph from the target, mode, budget and row limit from the settings', () => {
    expect(
      falkorConfigOf(TARGET, { mode: 'remote', queryTimeoutMs: 9, maxRowsPerFile: 8 }),
    ).toEqual({
      mode: 'remote',
      host: 'falkor.local',
      port: 7100,
      graph: 'g',
      queryTimeoutMs: 9,
      maxRowsPerFile: 8,
    });
  });

  it('readQuery maps a store error with the cypher as its query', async () => {
    const opened = await fakeFalkor([], { error: storeError('BACKEND', 'nope') }).openFalkor(
      falkorConfigOf(TARGET, { mode: 'remote', queryTimeoutMs: 5, maxRowsPerFile: 8 }),
      { readOnly: true },
    );
    await expect(readQuery(opened.store, TARGET, 'RETURN 1', 5, () => 0)).rejects.toMatchObject({
      name: 'EngineError',
      failure: { kind: 'engine-rejected', query: 'RETURN 1' },
    });
  });
});
