// verify and inspect on a falkor session (U5.1.2, BMO-67; controller decision 198b): with the falkor
// consumer on, both read the FalkorStore the session opened, never the built-in memory store; a
// memory-only session is unchanged. Store failures are classified as every other FalkorDB read is
// (C-CLI I-18). Order (decision 198a): neither verify nor what reads inspect's payload depends on
// the order a store returns rows in. FalkorDB is a durable fake: one MemoryStore outlives every
// engine, as a FalkorDB graph outlives `cpg` processes; nothing dials a port.
// Expected values come from C-CLI, BMO-80's verify acceptance and the fixtures' own derivations.

import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isWorkspacePath, type GraphPayload, type WorkspacePath } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import {
  storeError,
  type CpgStoreConfig,
  type FalkorStore,
  type OpenedCpgStore,
  type WriteOp,
} from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { wholeRead } from '../test/support/whole-read';
import { checkOf, indexWith, put, treeIn, verifyWith } from '../test/support/verify-cases';
import { analyze } from './analyze/analyze';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { createEngine, type EngineDeps } from './engine';
import { engineFailureOf } from './falkor-session';
import type { ConsumerSwitches, CpgEngine, EngineFailure, StoreTarget, VerifyReport } from './port';

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };
const FALKOR: ConsumerSwitches = { inspect: false, store: 'falkor', vscode: false };
const MEMORY: ConsumerSwitches = { inspect: false, store: 'memory', vscode: false };
const QUERY_TIMEOUT_MS = 77;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});
const tree = (spec: Readonly<Record<string, string>>): Promise<string> => treeIn(roots, spec);

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const reversed = (p: GraphPayload): GraphPayload => ({
  seq: p.seq,
  nodes: p.nodes.toReversed(),
  edges: p.edges.toReversed(),
});

const mergeFs = (over: Partial<Extract<WriteOp, { kind: 'merge-filesystem' }>>): WriteOp => ({
  kind: 'merge-filesystem',
  directories: [],
  files: [],
  links: [],
  moves: [],
  removals: [],
  ...over,
});

/**
 * One durable FalkorDB graph (`graph`, a MemoryStore), opened by every engine made with `engine()`.
 * `setReads` replaces the opened FalkorStore's fileStates, nodeKeys, staleNodes or readAll (a failing
 * or reordering read), for sessions open now and later.
 */
async function durableFalkor(sinkId = 'falkor') {
  const graph = createMemoryStore({ id: 'falkor-graph' });
  await graph.open();
  let reads: Partial<FalkorStore> = {};
  const openFalkor = (config: CpgStoreConfig): Promise<OpenedCpgStore> =>
    Promise.resolve({
      store: {
        ...graph,
        graphName: config.graph,
        read: wholeRead,
        schemaVersion: () => Promise.resolve(undefined),
        // Resolved at each call, so setReads reaches a session opened before it (round two).
        fileStates: () => reads.fileStates?.() ?? graph.fileStates(),
        nodeKeys: (label) => reads.nodeKeys?.(label) ?? graph.nodeKeys(label),
        staleNodes: () => reads.staleNodes?.() ?? graph.staleNodes(),
        readAll: () => reads.readAll?.() ?? graph.readAll(),
      },
      bootstrapReport: undefined,
      endpoint: { host: config.host, port: config.port },
      close: () => Promise.resolve(),
    });
  const falkorSink = (): MemoryStore => ({
    ...graph,
    id: sinkId,
    close: () => Promise.resolve(),
  });
  return {
    graph,
    /** A fresh engine (a fresh `cpg` process) over the durable graph; `memory` its built-in store. */
    engine(
      memory: MemoryStore = createMemoryStore({ id: 'memory' }),
      extra: EngineDeps = {},
    ): CpgEngine {
      const deps: EngineDeps = { ...extra, openFalkor, falkorSink, memoryStore: memory };
      return createEngine(
        {
          version: '0',
          consumers: FALKOR,
          store: { mode: 'remote', queryTimeoutMs: QUERY_TIMEOUT_MS, maxRowsPerFile: 400_000 },
        },
        deps,
      );
    },
    setReads(next: Partial<FalkorStore>): void {
      reads = next;
    },
  };
}

const withoutDuration = (report: VerifyReport) => ({ ...report, durationMs: 0 });
/** BMO-186: an engine dep whose extraction build is always `build`. */
const built = (build: string): EngineDeps => ({ extractBuild: () => Promise.resolve(build) });

const failureOf = async (p: Promise<unknown>): Promise<EngineFailure | undefined> =>
  p.then(
    () => undefined,
    (e: unknown) => engineFailureOf(e),
  );

// a.py: one DIRECTORY ('.'), one FILE, then its MODULE and module SYMBOL (U6a.3-2), and its MEMBER
// `x` and that SYMBOL (U6a.2-3): six keys for id-uniqueness. No ref site, so resolution is 0/0.
const ONE = { 'a.py': 'x = 1\n' };

describe('verify on a falkor session reads FalkorDB (decision 198b)', () => {
  it('a write session: the six checks over the FalkorStore it wrote, stamped -1, consumers its sink id', async () => {
    const falkor = await durableFalkor('falkor-sink');
    const root = await tree(ONE);
    const engine = falkor.engine();
    const session = await engine.connect(TARGET, { readOnly: false });
    try {
      await engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      );
      const report = await engine.verify(session, { root }, null);
      expect(report.checks).toMatchObject([
        { id: 'filesystem-reconciliation', state: 'pass', observed: 1, expected: 1 },
        { id: 'identity-invariants', state: 'pass', observed: 0, expected: 0 },
        { id: 'id-uniqueness', state: 'pass', observed: 6, expected: 6 },
        { id: 'render-reconciliation', state: 'unavailable' },
        { id: 'revision-reconciliation', state: 'pass', observed: 0, expected: 0 },
        { id: 'resolution-health', state: 'pass', observed: 0, expected: 0 },
      ]);
      for (const c of report.checks) expect(c.asOfSeq).toBe(-1);
      expect(report.consumers).toEqual(['falkor-sink']);
    } finally {
      await session.close();
    }
  });

  it("a read session in a fresh engine verifies FalkorDB, not that engine's empty memory store; consumers ['falkor']", async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    await indexWith(falkor.engine(), TARGET, root);
    const report = await verifyWith(falkor.engine(), TARGET, root);
    expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'pass',
      observed: 1,
      expected: 1,
    });
    expect(checkOf(report, 'id-uniqueness')).toMatchObject({ observed: 6, expected: 6 });
    // No resolve pass ran in this engine (C-CLI: the record is the engine's own).
    expect(checkOf(report, 'resolution-health').state).toBe('unavailable');
    expect(report.consumers).toEqual(['falkor']);
  });

  it('a FalkorDB-only divergence fails verify: a FILE removed behind the engine (planted)', async () => {
    const falkor = await durableFalkor();
    const root = await tree({ 'a.py': 'x = 1\n', 'src/b.py': 'b = 2\n' });
    const memory = createMemoryStore({ id: 'memory' });
    const engine = falkor.engine(memory);
    await indexWith(engine, TARGET, root);
    await falkor.graph.write(mergeFs({ removals: [wp('a.py')] }));
    const report = await verifyWith(engine, TARGET, root);
    expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 1,
      expected: 2,
      localisedTo: ['.'],
    });
    expect(report.state).toBe('fail');
    // The engine's own memory store still holds a.py: it is not what was read. (The session's
    // close closed it; open() only lets a test read it again.)
    await memory.open();
    expect((await memory.fileStates()).map((f) => f.file)).toContain('a.py');
  });

  it('a memory-only divergence does not reach a falkor verify', async () => {
    const falkor = await durableFalkor();
    const root = await tree({ 'a.py': 'x = 1\n', 'src/b.py': 'b = 2\n' });
    const memory = createMemoryStore({ id: 'memory' });
    const engine = falkor.engine(memory);
    await indexWith(engine, TARGET, root);
    // indexWith's session closed the memory store; open() lets the test write behind the engine.
    await memory.open();
    await memory.write(mergeFs({ removals: [wp('a.py'), wp('src')] }));
    const report = await verifyWith(engine, TARGET, root);
    expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'pass',
      observed: 2,
      expected: 2,
    });
  });

  it('a FalkorDB-only stale node fails revision-reconciliation; a file edited on disk too', async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    falkor.setReads({
      staleNodes: () =>
        Promise.resolve([
          {
            id: 'file:a.py:MODULE:$root',
            file: wp('a.py'),
            node_revision: 'r0',
            file_revision: 'r1',
          },
        ]),
    });
    expect(
      checkOf(await verifyWith(engine, TARGET, root), 'revision-reconciliation'),
    ).toMatchObject({ state: 'fail', observed: 1, localisedTo: ['a.py'] });
    falkor.setReads({});
    await writeFile(join(root, 'a.py'), 'x = 2\n');
    expect(
      checkOf(await verifyWith(engine, TARGET, root), 'revision-reconciliation'),
    ).toMatchObject({ state: 'fail', observed: 1, localisedTo: ['a.py'] });
  });

  // Round two (review A6, BMO-186): the build verify judges is FalkorDB's FILEs' against this
  // engine's own; a fresh engine of another build reads a graph an older build wrote.
  it("FalkorDB's FILEs written by another build fail revision-reconciliation, naming both builds; the same build passes", async () => {
    const falkor = await durableFalkor();
    const root = await tree({ 'a.py': 'x = 1\n', 'notes.md': '# n\n' });
    await indexWith(falkor.engine(undefined, built('a0'.repeat(32))), TARGET, root);
    const other = await verifyWith(falkor.engine(undefined, built('b0'.repeat(32))), TARGET, root);
    expect(checkOf(other, 'revision-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 1,
      localisedTo: ['a.py'],
      detail:
        "1 revision mismatch (1 FILE written by extraction build a0a0a0a0a0a0, not this engine's b0b0b0b0b0b0; cpg index rewrites them)",
    });
    const same = await verifyWith(falkor.engine(undefined, built('a0'.repeat(32))), TARGET, root);
    expect(checkOf(same, 'revision-reconciliation')).toMatchObject({ state: 'pass', observed: 0 });
  });

  it('id-uniqueness and identity-invariants read FalkorDB: a duplicate key and a dangling CALLS planted there fail', async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    const nodeKeys = falkor.graph.nodeKeys.bind(falkor.graph);
    const readAll = falkor.graph.readAll.bind(falkor.graph);
    falkor.setReads({
      nodeKeys: async (label) =>
        label === 'MODULE'
          ? [...(await nodeKeys(label)), 'file:a.py:MODULE:$root']
          : nodeKeys(label),
      readAll: async () => {
        const payload = await readAll();
        return {
          ...payload,
          edges: [
            ...payload.edges,
            { source: 'file:a.py:CALL:$root:0', target: 'nowhere', type: 'CALLS' },
          ],
        };
      },
    });
    const report = await verifyWith(engine, TARGET, root);
    expect(checkOf(report, 'id-uniqueness')).toMatchObject({
      state: 'fail',
      localisedTo: ['file:a.py:MODULE:$root'],
    });
    expect(checkOf(report, 'identity-invariants')).toMatchObject({
      state: 'fail',
      observed: 1,
      localisedTo: ['file:a.py:CALL:$root:0'],
    });
  });

  it('a memory-only session is unchanged: it reads the built-in memory store', async () => {
    const root = await tree(ONE);
    const memory = createMemoryStore({ id: 'mem-only' });
    const engine = createEngine({ version: '0', consumers: MEMORY }, { memoryStore: memory });
    await indexWith(engine, TARGET, root);
    const report = await verifyWith(engine, TARGET, root);
    expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({ state: 'pass' });
    expect(report.consumers).toEqual(['mem-only']);
  });
});

describe('inspect on a falkor session is FalkorStore.readAll (decision 198b)', () => {
  const PLANTED: GraphPayload = {
    seq: -1,
    nodes: [{ id: 'only-in-falkor', type: 'TAG', name: 'only-in-falkor', data: {} }],
    edges: [],
  };

  it('read and write sessions return what the FalkorStore reads, not the memory store', async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    falkor.setReads({ readAll: () => Promise.resolve(structuredClone(PLANTED)) });
    for (const readOnly of [true, false]) {
      const session = await engine.connect(TARGET, { readOnly });
      try {
        expect(await engine.inspect(session, { root })).toStrictEqual(PLANTED);
        expect(await engine.inspectShared?.(session, { root })).toStrictEqual(PLANTED);
      } finally {
        await session.close();
      }
    }
  });

  it('a fresh engine inspects the durable graph whole', async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    await indexWith(falkor.engine(), TARGET, root);
    const engine = falkor.engine();
    const session = await engine.connect(TARGET, { readOnly: true });
    try {
      expect(await engine.inspect(session, { root })).toStrictEqual(await falkor.graph.readAll());
    } finally {
      await session.close();
    }
  });

  it('a memory-only session still inspects the built-in memory store', async () => {
    const root = await tree(ONE);
    const memory = createMemoryStore({ id: 'mem-only' });
    const engine = createEngine({ version: '0', consumers: MEMORY }, { memoryStore: memory });
    await indexWith(engine, TARGET, root);
    const session = await engine.connect(TARGET, { readOnly: true });
    try {
      expect(await engine.inspect(session, { root })).toStrictEqual(await memory.readAll());
    } finally {
      await session.close();
    }
  });
});

describe('a FalkorDB read that fails is classified (C-CLI I-18)', () => {
  const CASES = [
    [
      'TIMEOUT',
      {
        kind: 'engine-timeout',
        budgetMs: QUERY_TIMEOUT_MS,
        message: expect.stringContaining('TIMEOUT'),
      },
    ],
    [
      'CONNECTION_LOST',
      {
        kind: 'engine-unavailable',
        endpoint: expect.stringContaining('7100'),
        message: expect.stringContaining('CONNECTION_LOST'),
      },
    ],
    [
      'SCHEMA_INVALID',
      { kind: 'engine-rejected', message: expect.stringContaining('SCHEMA_INVALID') },
    ],
  ] as const;

  it.each(CASES)('readAll %s: verify and inspect reject, classified', async (code, want) => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    falkor.setReads({ readAll: () => Promise.reject(storeError(code, `readAll: ${code}`)) });
    const session = await engine.connect(TARGET, { readOnly: true });
    try {
      expect(await failureOf(engine.verify(session, { root }, null))).toMatchObject(want);
      expect(await failureOf(engine.inspect(session, { root }))).toMatchObject(want);
    } finally {
      await session.close();
    }
  });

  // Round two (review 12): each of verify's other FalkorDB reads, under every failure kind.
  const READS = ['fileStates', 'nodeKeys', 'staleNodes'] as const;
  it.each(READS.flatMap((method) => CASES.map(([code, want]) => [method, code, want] as const)))(
    'a failing %s (%s) fails verify, classified',
    async (method, code, want) => {
      const falkor = await durableFalkor();
      const root = await tree(ONE);
      const engine = falkor.engine();
      await indexWith(engine, TARGET, root);
      falkor.setReads({ [method]: () => Promise.reject(storeError(code, `${method}: ${code}`)) });
      const session = await engine.connect(TARGET, { readOnly: true });
      try {
        expect(await failureOf(engine.verify(session, { root }, null))).toMatchObject(want);
      } finally {
        await session.close();
      }
    },
  );

  // Round two (review 13): a write session's reads are classified too.
  it('a write session: a readAll TIMEOUT is engine-timeout for verify and inspect', async () => {
    const falkor = await durableFalkor();
    const root = await tree(ONE);
    const engine = falkor.engine();
    const session = await engine.connect(TARGET, { readOnly: false });
    try {
      await engine.index(
        { config: { root }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      );
      falkor.setReads({ readAll: () => Promise.reject(storeError('TIMEOUT', 'Query timed out')) });
      const want = { kind: 'engine-timeout', budgetMs: QUERY_TIMEOUT_MS };
      expect(await failureOf(engine.verify(session, { root }, null))).toMatchObject(want);
      expect(await failureOf(engine.inspect(session, { root }))).toMatchObject(want);
    } finally {
      await session.close();
    }
  });
});

describe('neither verify nor a reader of inspect depends on row order (decision 198a)', () => {
  it('every FalkorStore read reversed: the same report', async () => {
    const falkor = await durableFalkor();
    // Failing in several directories and files, so localisedTo has an order to keep.
    const root = await tree({
      'a.py': 'x = 1\n',
      'b.py': 'y = 1\n',
      'src/c.py': 'z = 1\n',
      'src/d.py': 'w = 1\n',
    });
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    await put(root, { 'b.py': 'y = 2\n', 'src/d.py': 'w = 2\n', 'n.ts': 'n\n', 'src/m.ts': 'm\n' });
    const want = await verifyWith(engine, TARGET, root);
    const graph = falkor.graph;
    falkor.setReads({
      fileStates: async () => (await graph.fileStates()).toReversed(),
      nodeKeys: async (label) => (await graph.nodeKeys(label)).toReversed(),
      staleNodes: async () => (await graph.staleNodes()).toReversed(),
      readAll: async () => reversed(await graph.readAll()),
    });
    const got = await verifyWith(engine, TARGET, root);
    expect(checkOf(want, 'filesystem-reconciliation').localisedTo).toEqual(['.', 'src']);
    expect(checkOf(want, 'revision-reconciliation').localisedTo).toEqual(['b.py', 'src/d.py']);
    expect(withoutDuration(got)).toEqual(withoutDuration(want));
  });

  it('analyze over an inspect payload, rows reversed: the same findings', async () => {
    // app/a.py <-> app/b.py: an import cycle (analyze.test.ts's planted pair).
    const root = await tree({
      'app/__init__.py': '',
      'app/a.py': 'from app.b import g\n\n\ndef f():\n    return g()\n',
      'app/b.py': 'from .a import f\n\n\ndef g():\n    return f()\n',
    });
    const falkor = await durableFalkor();
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    const session = await engine.connect(TARGET, { readOnly: true });
    try {
      const payload = await engine.inspect(session, { root });
      const want = analyze(payload, ANALYZE_DEFAULTS);
      expect(want.findings.map((f) => f.ruleId)).toContain('import-cycle');
      expect(analyze(reversed(payload), ANALYZE_DEFAULTS)).toStrictEqual(want);
    } finally {
      await session.close();
    }
  });
});
