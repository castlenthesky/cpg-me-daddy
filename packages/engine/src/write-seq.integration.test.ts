// META_DATA.write_seq through the engine (sprint 89e; C-STORE INV-28; controller decisions 284,
// 285), against a real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT picks). A cpg watch indexes
// a caller and a callee into FalkorDB, then a save renames the callee: the caller's file is
// unchanged, so its only write is the cascade's re-resolve (a same-revision replace-file whose
// resolve output changed). Every statement the engine's FalkorStore sends is audited against
// FalkorDB's own statistics (write-seq-audit.ts): none writes without advancing write_seq, none
// advances it without a write (bar the identical re-merge INV-28 allows), and the counter moved by
// exactly the advances the statements made. Expected values: INV-28 and the two files' own text.
// readQuery's columns are checked here too, through the engine's read session (decision 285).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  type CpgStoreConfig,
  type FalkorGraphClient,
  type OpenedCpgStore,
} from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { auditWriteSeq, inv28Breaches } from '../../store/test/support/write-seq-audit';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws, so the suite fails
// rather than skips (tools/prove-gates.mjs).
const available = harnessAvailable();

const TARGET: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: 'cpg-test' };
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const UTIL = 'def helper():\n    return 1\n';
const UTIL_RENAMED = 'def helper2():\n    return 1\n';
const MAIN = 'from util import helper\n\n\ndef run():\n    return helper()\n';

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Backend = WatchBackend & { fire(...events: RawWatchEvent[]): void };

function firingBackend(): Backend {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fired',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The graph's client, except close: sessions come and go, the test graph closes it once. */
function sharedClient(client: FalkorGraphClient): FalkorGraphClient {
  return {
    graphName: client.graphName,
    query: (cypher, params, opts) => client.query(cypher, params, opts),
    roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
    raw: (args) => client.raw(args),
    listGraphs: () => client.listGraphs(),
    dropGraph: () => client.dropGraph(),
    close: () => Promise.resolve(),
  };
}

/** One op the engine's FalkorStore wrote, and where its statements start in the audit log. */
interface Written {
  readonly kind: string;
  readonly file: string | undefined;
  readonly from: number;
  readonly to: number;
}

async function setUp() {
  const graph = await openTestGraph('write seq engine');
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const audit = auditWriteSeq(sharedClient(graph.client));
  const written: Written[] = [];
  const openFalkor = async (config: CpgStoreConfig): Promise<OpenedCpgStore> => {
    const store = createFalkorStore({
      client: audit.client,
      queryTimeoutMs: config.queryTimeoutMs,
    });
    await store.open();
    const tagged: typeof store = {
      ...store,
      async write(op) {
        audit.tag(op.kind);
        const from = audit.log.length;
        try {
          return await store.write(op);
        } finally {
          written.push({
            kind: op.kind,
            file: 'file' in op ? op.file : undefined,
            from,
            to: audit.log.length,
          });
        }
      },
    };
    return {
      store: tagged,
      bootstrapReport: undefined,
      endpoint: { host: TARGET.host, port: TARGET.port },
      close: () => store.close(),
    };
  };
  const root = await mkdtemp(join(tmpdir(), 'cpg-89e-write-seq-'));
  roots.push(root);
  await writeFile(join(root, 'util.py'), UTIL);
  await writeFile(join(root, 'main.py'), MAIN);
  const backend = firingBackend();
  const engine = createEngine(
    { version: '0', consumers: FALKOR },
    { openFalkor, memoryStore: createMemoryStore({ id: 'memory' }), watchBackend: backend },
  );
  return { graph, audit, written, root, backend, engine };
}

/** CALLS edges from main.py's nodes, as `<call id> -> <target fqn>`, sorted. */
async function mainCalls(client: FalkorGraphClient): Promise<string[]> {
  const rows = (
    await client.roQuery<{ from: string; to: string }>(
      "MATCH (c:CPG {file: 'main.py'})-[:CALLS]->(s:SYMBOL) RETURN c.id AS from, s.fqn AS to",
    )
  ).data;
  return rows.map((r) => `${r.from} -> ${r.to}`).toSorted();
}

describe.skipIf(!available)('write_seq through a cpg watch (C-STORE INV-28)', () => {
  it('the cascade re-resolve write of an unchanged caller advances it, and every statement keeps INV-28', async () => {
    const { graph, audit, written, root, backend, engine } = await setUp();
    const session = await engine.connect(TARGET, { readOnly: false });
    onTestFinished(() => session.close());
    const events: WatchEvent[] = [];
    const controller = new AbortController();
    controllers.push(controller);
    running.push(
      engine.watch(
        { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
        (e) => events.push(e),
        controller.signal,
      ),
    );
    await until(() => events.some((e) => e.kind === 'ready'), 'ready');
    const indexed = await audit.seq();
    expect(indexed).toBeGreaterThan(0);
    expect(await mainCalls(graph.client)).toHaveLength(1);

    const savedAt = written.length;
    await writeFile(join(root, 'util.py'), UTIL_RENAMED);
    backend.fire({
      kind: 'changed',
      path: join(root, 'util.py'),
      entry: 'file',
      observedAt: Date.now(),
    });
    await until(() => events.some((e) => e.kind === 'batch'), 'the save batch');
    // The batch event can precede the mirror's last write by a tick: wait for main.py's.
    await until(
      () => written.slice(savedAt).some((w) => w.kind === 'replace-file' && w.file === 'main.py'),
      "main.py's re-resolve write",
    );

    // The caller's resolve output changed: its CALLS edge to helper is gone.
    expect(await mainCalls(graph.client)).toEqual([]);
    const reResolve = written
      .slice(savedAt)
      .filter((w) => w.kind === 'replace-file' && w.file === 'main.py');
    expect(reResolve).toHaveLength(1);
    const [main] = reResolve;
    const statements = audit.log.slice(main?.from, main?.to);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({ delta: 1, wroteOther: true, failed: false });

    // Every statement of the whole run, index and save, keeps INV-28 by FalkorDB's own statistics,
    // and the counter moved by exactly the advances they made.
    expect(inv28Breaches(audit.log)).toEqual([]);
    const advances = audit.log.reduce((sum, s) => sum + s.delta, 0);
    expect((await audit.seq()) ?? Number.NaN).toBe(advances);
    expect(audit.log.filter((s) => s.wroteOther).every((s) => s.delta === 1)).toBe(true);
  });

  it("readQuery names the reply's columns in order through the engine's read session", async () => {
    const { engine, graph } = await setUp();
    // As the end of an index leaves it (sprint 15D): the engine reads no graph before that.
    await graph.client.query('MATCH (m:META_DATA) SET m.unfinished = false');
    const session = await engine.connect(TARGET, { readOnly: true });
    onTestFinished(() => session.close());
    const empty = await engine.read(
      session,
      'MATCH (f:FILE) RETURN f.path AS b, 1 AS `1`, f AS a',
      5000,
    );
    expect(empty).toMatchObject({ columns: ['b', '1', 'a'], rows: [], rowCount: 0 });
    const ints = await engine.read(session, 'RETURN 1 AS b, 2 AS `1`, 3 AS `0`', 5000);
    expect(ints.columns).toEqual(['b', '1', '0']);
    expect(ints.rows).toEqual([{ b: 1, '1': 2, '0': 3 }]);
  });
});
