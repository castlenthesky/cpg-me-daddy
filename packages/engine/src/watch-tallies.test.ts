// The watch holds what each file's answers counted, and a save applies only the files it reaches (loop 13
// decision 606). Seen from outside: every answer a link gives notes each time it is read, so a held file
// whose answers no one reads was not applied again. From the index run's pass on, across a drain step and
// across a write the store refused. That the graph and the counts stay right is watch-save-sequences'.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResolveBatch, Resolver } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, defaultResolvers } from './engine';
import type { StoreTarget, WatchEvent } from './port';
import type { ResolverOptions } from './resolve-pass';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** The default chain's links, each of whose answers calls `read(its file)` when it is read. */
const noting =
  (read: (path: string) => void) =>
  (o: ResolverOptions): readonly Resolver[] =>
    defaultResolvers(o).map((link) => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (ws) => link.open(ws),
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: async (path, refs, ctx): Promise<ResolveBatch> => {
        const batch = await link.resolve(path, refs, ctx);
        const resolutions = batch.resolutions.map(
          (answer) =>
            new Proxy(answer, {
              get(target, member) {
                read(path);
                return Reflect.get(target, member) as unknown;
              },
            }),
        );
        return { ...batch, resolutions };
      },
      ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
      status: () => link.status(),
      close: () => link.close(),
    }));

/** r.py reads u.py; x.py reads neither. */
const FILES = {
  'r.py': 'from u import f\nf()\n',
  'u.py': 'def f():\n    pass\n',
  'x.py': 'def g():\n    pass\n\n\ng()\n',
};
const WITHOUT_F = 'def h():\n    pass\n';

async function watching(cascadeBudgetMs: number) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-tallies-'));
  roots.push(root);
  for (const [path, text] of Object.entries(FILES)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, path), text);
  }
  let fire: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  const watchBackend: WatchBackend = {
    capabilities,
    subscribe: (_root, onEvents) => {
      fire = onEvents;
      return Promise.resolve({ capabilities, close: () => Promise.resolve() });
    },
  };
  const memory = createMemoryStore();
  /** `atRefusal` runs as the write is refused, before the batch is tried again. */
  const store = { refuseNext: false, refused: 0, atRefusal: () => Promise.resolve() };
  const memoryStore: MemoryStore = {
    ...memory,
    async write(op) {
      if (!store.refuseNext || op.kind !== 'replace-file') return memory.write(op);
      store.refuseNext = false;
      store.refused += 1;
      await store.atRefusal();
      throw new Error('the store is away');
    },
  };
  const read = new Set<string>();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore, watchBackend, createResolvers: noting((path) => read.add(path)) },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 2, ceilingMs: 50, cascadeBudgetMs }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  /** Saves u.py; the files whose answers were read by then: its batch written and no file left stale. */
  const saveU = async (text: string): Promise<string[]> => {
    read.clear();
    const since = events.length;
    await writeFile(join(root, 'u.py'), text);
    const path = join(root, 'u.py');
    fire?.([{ kind: 'changed', path, entry: 'file', observedAt: Date.now() }]);
    await until(
      () => events.slice(since).some((e) => e.kind === 'batch' && e.cause !== 'cascade'),
      'the batch',
    );
    await until(
      async () => !(await memory.readAll()).nodes.some((n) => n.data?.['status'] === 'stale'),
      'the drain',
    );
    return [...read].toSorted();
  };
  /** How many CALLS edges the store holds. */
  const calls = async (): Promise<number> =>
    (await memory.readAll()).edges.filter((e) => e.type === 'CALLS').length;
  /** What verify counts of the resolution: sites by kind and status, edges by type. */
  const counts = async (of = { engine, session }): Promise<string | undefined> =>
    (await of.engine.verify(of.session, { root }, null)).checks.find(
      (c) => c.id === 'resolution-health',
    )?.detail;
  /** The counts of a fresh index of the tree as it is. */
  const freshCounts = async (): Promise<string | undefined> => {
    const fresh = createEngine({ version: '0', consumers: HEADLESS }, {});
    const own = await fresh.connect(TARGET, { readOnly: false });
    await fresh.index(
      { config: { root }, session: own, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return counts({ engine: fresh, session: own });
  };
  return { root, read, saveU, calls, store, counts, freshCounts };
}

describe('a save reads the answers of the files it reaches, not of the others', () => {
  it.each([
    ['in the batch', 60_000],
    ['in the drain', 0],
  ])('from the first save after the index on, its readers resolved %s', async (_where, budget) => {
    const { read, saveU, calls } = await watching(budget);
    // Anti-vacuity: the index applied every file, so an application is seen.
    expect([...read].toSorted()).toEqual(['r.py', 'x.py']);
    expect(await calls()).toBe(2);
    expect(await saveU(WITHOUT_F)).toEqual(['r.py']);
    expect(await calls()).toBe(1);
    expect(await saveU(FILES['u.py'])).toEqual(['r.py']);
    expect(await calls()).toBe(2);
  });

  it('and still after a write the store refused', async () => {
    const { saveU, calls, store } = await watching(60_000);
    store.refuseNext = true;
    expect(await saveU(WITHOUT_F)).toEqual(['r.py']);
    expect([store.refused, await calls()]).toEqual([1, 1]);
    expect(await saveU(FILES['u.py'])).toEqual(['r.py']);
    expect(await calls()).toBe(2);
  });

  // Test review: held tallies advance after every write of the batch, not when its pass returns.
  it("what a refused attempt counted is not held: undone before the retry, the counts are a fresh index's", async () => {
    const { root, saveU, calls, store, counts, freshCounts } = await watching(60_000);
    store.refuseNext = true;
    store.atRefusal = () => writeFile(join(root, 'u.py'), FILES['u.py']);
    // The first attempt reads u.py without f; the second reads it whole, and no answer differs from the held.
    await saveU(WITHOUT_F);
    expect([store.refused, await calls()]).toEqual([1, 2]);
    expect(await counts()).toBe(await freshCounts());
  });
});
