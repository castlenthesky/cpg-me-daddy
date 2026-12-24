// The graph a host folds is FalkorDB's when one write of a save got no answer (loop 14 decisions 662, 663),
// against a real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT picks). The engine writes through the real
// FalkorStore and falkor sink; only the open is injected, so that one write is refused, or its reply lost. The
// rows by hand and in full, on fakes: watch-refused.test.ts.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  bootstrapSchema,
  createFalkorStore,
  storeError,
  type FalkorStore,
  type WriteOp,
} from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { openHost, streamOf } from '../test/support/folding-host';
import { put, treeIn } from '../test/support/verify-cases';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws, so the suite fails
// rather than skips (tools/prove-gates.mjs).
const available = harnessAvailable();

const TARGET: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: 'cpg-test' };

const F = 'def f():\n    pass\n';
const G = 'def g():\n    pass\n';
const USE = 'from a import f\nf()\n';

type Fault = 'refuse' | 'lose the reply';

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fakeBackend() {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  const backend: WatchBackend = {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
  };
  return { backend, fire: (event: RawWatchEvent) => onEvents?.([event]) };
}

/** A new isolated graph on cpg-test, and a watch over it whose store gives c.py's next write `fault`, once. */
async function watching(roots: string[], label: string, cascadeBudgetMs: number) {
  const root = await treeIn(roots, { 'a.py': F, 'b.py': USE, 'c.py': USE });
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const faults: { next: Fault | undefined; met: number } = { next: undefined, met: 0 };
  const faulty = (store: FalkorStore): FalkorStore => ({
    ...store,
    async write(op: WriteOp) {
      const fault = op.kind === 'replace-file' && op.file === 'c.py' ? faults.next : undefined;
      if (fault === undefined) return store.write(op);
      faults.next = undefined;
      faults.met += 1;
      if (fault === 'lose the reply') await store.write(op);
      throw storeError('CONNECTION_LOST', fault);
    },
  });
  const { backend, fire } = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
    {
      watchBackend: backend,
      openFalkor: async ({ queryTimeoutMs }) => {
        const store = createFalkorStore({ client: graph.client, queryTimeoutMs });
        await store.open();
        return {
          store: faulty(store),
          bootstrapReport: undefined,
          endpoint: { host: TARGET.host, port: TARGET.port },
          // The graph closes its client once, when the test has finished.
          close: () => Promise.resolve(),
        };
      },
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  const config = { root, trailingMs: 2, ceilingMs: 50, cascadeBudgetMs };
  const done = engine.watch({ config, session }, (e) => events.push(e), controller.signal);
  onTestFinished(async () => {
    controller.abort();
    await done;
  });
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const host = await openHost(engine, session, config, events);
  const save = async (text: string): Promise<void> => {
    await put(root, { 'a.py': text });
    fire({ kind: 'changed', path: join(root, 'a.py'), entry: 'file', observedAt: Date.now() });
  };
  const batches = (cause: 'live' | 'cascade'): number =>
    events.filter((e) => e.kind === 'batch' && e.cause === cause).length;
  const warnings = (): string[] => events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []));
  return { events, faults, host, save, batches, warnings };
}

describe.skipIf(!available)('the graph a host folds is FalkorDB (loop 14 decision 662)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });

  // b.py, a.py's first reader, was rewritten by the attempt that c.py's write ended.
  it.each([
    { fault: 'refuse', skips: 0 },
    { fault: 'lose the reply', skips: 1 },
  ] as const)(
    'a save FalkorDB took at the retry: $fault, once',
    async ({ fault, skips }) => {
      const watch = await watching(roots, `views ${fault}`, 60_000);
      const { events, faults, host, save, batches, warnings } = watch;
      faults.next = fault;
      await save(G);
      await until(() => batches('live') === 1 && batches('cascade') === 1, 'the save');
      await expect(host.follow()).resolves.toEqual([]);
      expect(streamOf(events)).toEqual({ skips, problems: [] });
      expect([faults.met, warnings()]).toEqual([1, []]);
    },
    60_000,
  );

  it('a drain step that lost one reply, once the next save is written', async () => {
    const watch = await watching(roots, 'views drain', 0);
    const { events, faults, host, save, batches, warnings } = watch;
    faults.next = 'lose the reply';
    await save(G);
    await until(() => warnings().length > 0, 'the drain to halt');
    expect(warnings()).toEqual([expect.stringMatching(/^cascade drain failed: .*lose the reply/u)]);
    const drained = batches('cascade');
    await save(`${G}\n`);
    // The save's own marks or rewrites, and then c.py's, which the drain left.
    await until(() => batches('live') === 2 && batches('cascade') > drained, 'the next save');
    await until(() => streamOf(events).skips > 0, 'c.py to be told again');
    await expect(host.follow()).resolves.toEqual([]);
    expect(streamOf(events)).toEqual({ skips: 1, problems: [] });
    expect(faults.met).toBe(1);
  }, 60_000);
});
