// Controller decision 197 (sprint 79 fix round, S79-G1), under the owner's rule (graph accuracy
// first): the watch never writes a mixed or stale form of a file. The degraded path: FalkorDB (a fake
// sink, written after the memory store, C-STORE) rejects a save past the watch session's retry
// window, so the memory store holds what it applied of that save while the watch's held form and the
// session's known state stay where they were (C-WATCH INV-22: nothing advances). When the file then
// becomes a dependent (its definer stops defining the name it imports), its store slice no longer
// matches its held form. The batch that finds that is written and emitted as any other (not
// degraded), writes no rebuilt op for the file, and warns; a rescan re-delivers the file as a changed
// file in the very next batch, so both stores end equal to a fresh index of the files' current bytes.
// Before decision 197 the watch wrote the held (stale) extraction back, refused the batch, or wrote a
// mix of the store's rows and the held CALLS and symbols, depending on where FalkorDB failed (sprint 79
// report, S79-G1). The three rows are those three places.

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type GraphPayload, type WorkspacePath } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type {
  CpgStoreConfig,
  FalkorStore,
  OpenCpgStoreOptions,
  OpenedCpgStore,
  WriteOp,
} from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Backend = WatchBackend & { fire(...events: RawWatchEvent[]): void };
function fakeBackend(): Backend {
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
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
    fire: (...events) => onEvents?.(events),
  };
}

/** openFalkor that dials nothing: its store is an open memory store, as openCpgStore's is open. */
async function openFake(config: CpgStoreConfig, _options: OpenCpgStoreOptions) {
  const backing = createMemoryStore({ id: 'falkor-store' });
  await backing.open();
  const store: FalkorStore = {
    ...backing,
    graphName: config.graph,
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- a fake with no rows
    read: async <T>() => ({
      data: [] as readonly T[],
      wallMs: 1,
      serverMs: 1,
      meta: [],
      columns: [],
    }),
    schemaVersion: () => Promise.resolve(undefined),
  };
  const opened: OpenedCpgStore = {
    store,
    bootstrapReport: undefined,
    endpoint: { host: config.host, port: config.port },
    close: () => Promise.resolve(),
  };
  return opened;
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const edgeLine = (e: GraphPayload['edges'][number]): string =>
  `${e.source} -${String(e.type)}-> ${e.target} ${JSON.stringify(Object.entries(e.data ?? {}).toSorted(([x], [y]) => byText(x, y)))}`;
const shapeOf = (g: GraphPayload): string =>
  JSON.stringify([
    g.nodes.map((n) => n.id).toSorted(byText),
    g.edges.map(edgeLine).toSorted(byText),
  ]);

async function freshIndex(root: string): Promise<GraphPayload> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return memory.readAll();
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const notWritten = (path: string) => (e: WatchEvent) =>
  e.kind === 'warning' && e.message.includes(`path(s) not written (${path})`);

const B_PATH: WorkspacePath = workspacePath('b.py');

function workspacePath(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const A1 = 'def f():\n    return 1\n';
const A2 = 'def other():\n    return 1\n';
const B1 = 'from a import f\n\n\ndef g():\n    return f()\n';
/** b.py's save adds a def: its file-owned rows and extractor edges outnumber the held form's. */
const B_MORE = `${B1}\n\ndef h():\n    return 2\n`;
/** b.py's save renames its def: the same counts as the held form, other rows and symbols. */
const B_RENAMED = 'from a import f\n\n\ndef k():\n    return f()\n';

/**
 * Indexes {a.py: A1, b.py: B1}, saves b.py as `b2` while the fake FalkorDB rejects `failing` writes
 * (the session retries, then reports the batch degraded), brings FalkorDB back, then saves a.py as A2
 * so b.py is a dependent. Asserts decision 197 on that batch and the next.
 */
interface Observed {
  readonly cascades: readonly number[];
  readonly mismatches: number;
  readonly statuses: readonly unknown[];
}
/** b.py ready, no stale_reason, in the memory store and the fake FalkorDB. */
const READY = [
  ['ready', undefined],
  ['ready', undefined],
];
/**
 * The default budget: a.py's batch rewrites nothing (b.py mismatches), so no cascade event; one
 * warning (step 7).
 */
const AT_DEFAULT: Observed = { cascades: [], mismatches: 1, statuses: READY };
/**
 * A budget of 0: a.py's batch marks b.py stale (a mark-only cascade event); the drain step finds
 * the mismatch, warns once, rewrites nothing (no drain event) and drops b.py from the stale files,
 * so no step runs again; the rescan makes it ready in both stores.
 */
const AT_ZERO: Observed = { cascades: [0], mismatches: 1, statuses: READY };

async function degradedThenDependent(
  b2: string,
  failing: 'every write' | 'the replace-file',
  budget?: number,
): Promise<Observed> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-degraded-'));
  roots.push(root);
  await writeFile(join(root, 'a.py'), A1);
  await writeFile(join(root, 'b.py'), B1);

  const writes: { readonly store: 'memory' | 'falkor'; readonly op: WriteOp }[] = [];
  const memory = createMemoryStore();
  const recording: MemoryStore = {
    ...memory,
    async write(op) {
      writes.push({ store: 'memory', op });
      return memory.write(op);
    },
  };
  let down = false;
  const falkor = createMemoryStore({ id: 'falkor' });
  await falkor.open();
  const falkorSink: MemoryStore = {
    ...falkor,
    async write(op) {
      if (down && (failing === 'every write' || op.kind === 'replace-file')) {
        throw new Error('ECONNREFUSED (fake FalkorDB down)');
      }
      writes.push({ store: 'falkor', op });
      return falkor.write(op);
    },
  };
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: FALKOR },
    {
      memoryStore: recording,
      watchBackend: backend,
      openFalkor: openFake,
      falkorSink: () => falkorSink,
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  /** Each event with the number of writes made before it was emitted. */
  const seen: { readonly event: WatchEvent; readonly writes: number }[] = [];
  const events = (): WatchEvent[] => seen.map((s) => s.event);
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      {
        config: {
          root,
          trailingMs: 5,
          ceilingMs: 50,
          ...(budget === undefined ? {} : { cascadeBudgetMs: budget }),
        },
        session,
      },
      (event) => seen.push({ event, writes: writes.length }),
      controller.signal,
    ),
  );
  await until(() => events().some((e) => e.kind === 'ready'), 'ready');
  const fire = (path: string): void =>
    backend.fire({
      kind: 'changed',
      path: join(root, path),
      entry: 'file',
      observedAt: Date.now(),
    });

  // 1. FalkorDB rejects b.py's save past the retry window: the batch is reported degraded.
  down = true;
  await writeFile(join(root, 'b.py'), b2);
  fire('b.py');
  await until(() => events().some(notWritten('b.py')), "b.py's degraded warning");
  down = false;

  // 2. a.py stops defining f, so b.py (which imports it) is a dependent of a.py's batch.
  const mark = seen.length;
  const writesAtMark = writes.length;
  await writeFile(join(root, 'a.py'), A2);
  fire('a.py');
  const since = (): typeof seen => seen.slice(mark);
  await until(
    () => since().some((s) => s.event.kind === 'batch' || notWritten('a.py')(s.event)),
    "a.py's batch",
  );
  // That batch is not degraded: it is written and emitted.
  expect(since().filter((s) => notWritten('a.py')(s.event))).toEqual([]);
  const live = since().find((s) => s.event.kind === 'batch');
  if (live?.event.kind !== 'batch') throw new Error("no batch event for a.py's save");
  expect(live.event.cause).toBe('live');
  expect(live.event.changes.map((c) => `${c.kind} ${c.path}`)).toEqual(['changed a.py']);
  // It writes no rebuilt op for b.py, to either store.
  expect(
    writes
      .slice(writesAtMark, live.writes)
      .filter(({ op }) => op.kind === 'replace-file' && op.file === 'b.py'),
  ).toEqual([]);
  // It says so, naming b.py.
  await until(
    () =>
      since().some(
        (s) =>
          s.event.kind === 'warning' &&
          s.event.message.includes('held file b.py does not match the store') &&
          s.event.message.includes('not rebuilt, a rescan re-delivers it'),
      ),
    "the warning naming b.py's mismatch",
  );

  // 3. The very next batch is a rescan that re-delivers b.py as a changed file, at its bytes' digest.
  // (Decision 264: a cascade event is not a batch of its own.)
  const own = (): typeof seen =>
    since().filter((s) => s.event.kind === 'batch' && s.event.cause !== 'cascade');
  await until(() => own().length >= 2, 'the batch after a.py');
  const next = own()[1]?.event;
  if (next?.kind !== 'batch') throw new Error('no batch after a.py');
  expect(next.cause).toBe('rescan');
  expect(next.changes).toContainEqual(
    expect.objectContaining({
      kind: 'changed',
      entry: 'file',
      path: 'b.py',
      revision_id: sha256(b2),
    }),
  );

  // Both stores now hold b.py at its current bytes and equal a fresh index of the tree.
  const fresh = shapeOf(await freshIndex(root));
  for (const store of [memory, falkor]) {
    // oxlint-disable-next-line no-await-in-loop -- one store after the other
    const slice = await store.readFile(B_PATH);
    expect(new Set(slice.nodes.map((n) => n.properties['revision_id']))).toEqual(
      new Set([sha256(b2)]),
    );
    // oxlint-disable-next-line no-await-in-loop -- one store after the other
    expect(shapeOf(await store.readAll())).toBe(fresh);
  }
  // Reviews A9, B6 (decision 264): the deltas of each cascade event after a.py's save, how often b.py's
  // mismatch was warned, and b.py's FILE status and stale_reason in each store at the end.
  const statuses: unknown[] = [];
  for (const store of [memory, falkor]) {
    // oxlint-disable-next-line no-await-in-loop -- one store after the other
    const file = (await store.readAll()).nodes.find((n) => n.id === 'file:b.py');
    statuses.push([file?.data?.['status'], file?.data?.['stale_reason']]);
  }
  return {
    cascades: since().flatMap((s) =>
      s.event.kind === 'batch' && s.event.cause === 'cascade' ? [s.event.deltas.length] : [],
    ),
    mismatches: since().filter(
      (s) =>
        s.event.kind === 'warning' && s.event.message.includes('held file b.py does not match'),
    ).length,
    statuses,
  };
}

describe('decision 197: a dependent the store holds at another revision is re-delivered, never rebuilt', () => {
  it("FalkorDB down for the whole save: only b.py's FILE row moved on in memory (before: the held, stale form written back)", async () => {
    await expect(degradedThenDependent(B_MORE, 'every write')).resolves.toEqual(AT_DEFAULT);
  }, 30_000);

  it("FalkorDB fails at b.py's replace-file, the counts differ (before: a.py's batch refused and reported degraded)", async () => {
    await expect(degradedThenDependent(B_MORE, 'the replace-file')).resolves.toEqual(AT_DEFAULT);
  }, 30_000);

  it("FalkorDB fails at b.py's replace-file, the counts agree (before: a mix of the store's rows and the held CALLS and symbols)", async () => {
    await expect(degradedThenDependent(B_RENAMED, 'the replace-file')).resolves.toEqual(AT_DEFAULT);
  }, 30_000);

  it('at a budget of 0 the drain step finds the mismatch: it warns once, rewrites nothing, and the rescan re-delivers b.py (decision 264)', async () => {
    await expect(degradedThenDependent(B_MORE, 'the replace-file', 0)).resolves.toEqual(AT_ZERO);
  }, 30_000);
});
