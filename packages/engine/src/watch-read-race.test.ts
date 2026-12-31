// A file that changes between the digest the session takes of it and the engine's read (loop 15 decision 711).
// The facts then come of another text than the one delivered. C-WATCH INV-26: they carry the revision of the
// bytes they came from. INV-22: such a file is UNSURE and the watch takes it up again by itself, so once it is
// quiet the watched store equals a fresh index of the tree, whatever events came and without a rescan.
//
// Each race is forced: the disk has `read` while the engine reads the file, and `left` from then on. No event
// tells of either change, as when the last one was already used by a window that found the delivered text. The
// oracle is the fresh index alone.
//
// Before, the engine wrote the facts of `read` under the hash of the delivered text. With that text back on the
// disk every later event and rescan found "no change", `verify` passed, and for a code file a new index kept
// those facts too: the store had them at the right revision.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { WorkspacePath } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, TimerApi, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { between, linesOf, openHost, streamOf } from '../test/support/folding-host';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';
import type * as WatchProbeModule from './watch-probe';

type Around = (path: string, read: () => Promise<Uint8Array>) => Promise<Uint8Array>;
/** By root, what happens around each read of the engine's probe. */
const races = vi.hoisted(() => new Map<string, Around>());
vi.mock('./watch-probe', async (importOriginal) => {
  const original = await importOriginal<typeof WatchProbeModule>();
  return {
    ...original,
    createWatchProbe: (...args: Parameters<typeof original.createWatchProbe>) => {
      const probe = original.createWatchProbe(...args);
      return {
        ...probe,
        read: (path: WorkspacePath) => {
          const read = (): Promise<Uint8Array> => probe.read(path);
          return races.get(args[0])?.(path, read) ?? read();
        },
      };
    },
  };
});

const TARGET: StoreTarget = { host: 'localhost', port: 6399, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const CAPABILITIES = {
  id: 'fake',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: true,
  honoursIgnore: 'none',
  pathCase: 'sensitive',
} as const;

/** The real timers, the waits between two attempts of a batch cut to 5 ms. */
const handles = new Map<unknown, NodeJS.Timeout>();
const timers: TimerApi = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, Math.min(ms, 5));
    handles.set(handle, handle);
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handles.get(handle)),
};

const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** A file's text; null: no such file. */
type Text = string | null;
type Tree = Readonly<Record<string, string>>;
const put = async (root: string, path: string, text: Text): Promise<void> => {
  const file = join(root, path);
  if (text === null) return rm(file, { force: true });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};
async function treeIn(tree: Tree): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-read-race-'));
  roots.push(root);
  for (const [path, text] of Object.entries(tree)) {
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await put(root, path, text);
  }
  return root;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than every wait of a test together. */
vi.setConfig({ testTimeout: 60_000 });
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await pause(2);
  }
}

async function freshIndex(root: string): Promise<string[]> {
  const memory = createMemoryStore();
  await indexInto(root, memory);
  return linesOf(await memory.readAll());
}

/** The first `texts.length` reads of `path` find those texts, each with what the disk then has. */
function raceOn(
  root: string,
  path: string,
  texts: readonly { readonly read: Text; readonly left: Text }[],
) {
  const left = [...texts];
  races.set(root, async (asked, read) => {
    const now = asked === path ? left.shift() : undefined;
    if (now === undefined) return read();
    await put(root, path, now.read);
    try {
      return await read();
    } finally {
      await put(root, path, now.left);
    }
  });
  return { isOver: () => left.length === 0 };
}

/** An engine over `store`: its own memory store, or, when `store` is a durable one, the FalkorDB it opens. */
function engineOver(store: MemoryStore, watchBackend?: WatchBackend) {
  const isDurable = store.id === 'falkor';
  return createEngine(
    { version: '0', consumers: { ...HEADLESS, store: isDurable ? 'falkor' : 'memory' } },
    {
      memoryStore: isDurable ? createMemoryStore() : store,
      timers,
      ...(watchBackend === undefined ? {} : { watchBackend }),
      openFalkor: async ({ host, port, graph }) => ({
        store: {
          ...store,
          graphName: graph,
          read: async () => ({ data: [], wallMs: 1, serverMs: 1, meta: [], columns: [] }),
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host, port },
        close: () => Promise.resolve(),
      }),
      falkorSink: () => store,
    },
  );
}
async function indexInto(root: string, store: MemoryStore): Promise<void> {
  const engine = engineOver(store);
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
}
const durableStore = async (): Promise<MemoryStore> => {
  const store = createMemoryStore({ id: 'falkor' });
  await store.open();
  return store;
};

interface WatchingOptions {
  readonly refuses?: (file: string) => boolean;
  /** The store, when it outlives the watch. */
  readonly durable?: MemoryStore;
  /** The watch is ended as its first batch is told, before it can take a file up again. */
  readonly endsAtBatch?: boolean;
}
async function watching(
  root: string,
  { refuses, durable, endsAtBatch = false }: WatchingOptions = {},
) {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const backend: WatchBackend = {
    capabilities: CAPABILITIES,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities: CAPABILITIES, close: async () => {} };
    },
  };
  const memory = durable ?? createMemoryStore();
  const store: MemoryStore = {
    ...memory,
    async write(op) {
      if (op.kind === 'replace-file' && refuses?.(op.file) === true) throw new Error('away');
      return memory.write(op);
    },
  };
  const engine = engineOver(store, backend);
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const rescans: (() => void)[] = [];
  const controller = new AbortController();
  const done = engine.watch(
    {
      config: { root, trailingMs: 5, ceilingMs: 50 },
      session,
      rescan: {
        subscribe: (listener) => {
          rescans.push(listener);
          return () => {};
        },
      },
    },
    (e) => {
      events.push(e);
      if (endsAtBatch && e.kind === 'batch') controller.abort();
    },
    controller.signal,
  );
  stops.push(async () => {
    controller.abort();
    await done;
  });
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const host = await openHost(engine, session, { root }, events);
  const from = events.length;
  const batches = () =>
    events.flatMap((e) => (e.kind === 'batch' && e.cause !== 'cascade' ? [e] : []));
  return {
    /** Resolves to the number of batches there were as its event came. */
    save: async (path: string, text: Text): Promise<number> => {
      await put(root, path, text);
      const kind = text === null ? 'deleted' : 'changed';
      onEvents?.([{ kind, path: join(root, path), entry: 'file', observedAt: Date.now() }]);
      return batches().length;
    },
    rescan: (): void => rescans[0]?.(),
    /** The batches delivered, a cascade's apart. */
    batches: (): number => batches().length,
    /** The batch, and the one the watch brings by itself. */
    takesUp: (): Promise<void> =>
      until(() => batches().length >= 2, 'the watch to take the file up again by itself'),
    /** Whether a batch names `path` at the revision of `text`. */
    hasBrought: (path: string, text: string): boolean =>
      batches().some((b) =>
        b.changes.some((c) => c.path === path && c.revision_id === sha256(text)),
      ),
    /** The place of the first batch that names `path`; -1: none does. */
    placeOf: (path: string): number =>
      batches().findIndex((b) => b.changes.some((c) => c.path === path)),
    /** The watch has ended, by itself. */
    ended: (): Promise<void> => done.then(() => {}),
    /** What is wrong now that the watch is quiet; nothing, when it is right. */
    problems: async (): Promise<string[]> => {
      const isStale = async (): Promise<boolean> =>
        (await memory.readAll()).nodes.some((n) => n.data?.['status'] === 'stale');
      await until(async () => !(await isStale()), 'the drain');
      await pause(3);
      const { checks } = await engine.verify(session, { root }, null);
      return [
        ...between('the store', linesOf(await memory.readAll()), await freshIndex(root)),
        ...(await host.follow()),
        ...streamOf(events).problems,
        ...checks.filter((c) => c.state === 'fail').map((c) => `verify fails ${c.id}: ${c.detail}`),
      ];
    },
    warnings: (): string[] =>
      events.slice(from).flatMap((e) => (e.kind === 'warning' ? [e.message] : [])),
  };
}

const ONE = 'export function one() { return 1; }\n';
const TWO = 'export function two() { return 2; }\n';
const CODE: Tree = {
  'x.ts': 'export function none() { return 0; }\n',
  'y.ts': "import { one } from './x';\none();\n",
};
const alias = (file: string): string => `{"compilerOptions":{"paths":{"m":["./${file}.ts"]}}}\n`;
const F = 'export function f() {}\n';
const ALIASED: Tree = {
  'a.ts': "import { f } from 'm';\nf();\n",
  'p.ts': F,
  'q.ts': F,
  'tsconfig.json': alias('none'),
};
const packageNamed = (name: string): string => `{"name":"${name}","main":"./i.ts"}\n`;
const PACKAGES: Tree = {
  'package.json': '{"name":"root","workspaces":["pk"]}\n',
  'pk/package.json': packageNamed('none'),
  'pk/i.ts': F,
  'a.ts': "import { f } from 'pk';\nf();\n",
};
const projectOf = (name: string): string =>
  `[build-system]\nbuild-backend = "hatchling.build"\n[tool.hatch.build.targets.wheel]\npackages = ["${name}"]\n`;
const PROJECT: Tree = {
  'lib/pyproject.toml': projectOf('none'),
  'lib/k.py': 'def f():\n    pass\n',
  'u.py': 'from k import f\nf()\n',
};
const LOGS = 'export {};\ndeclare global { interface Console { log(x: number): void } }\n';
const LOGS_NOT = LOGS.replace('log', 'other');
const AMBIENT: Tree = {
  'aug.d.ts': 'export {};\n',
  'r.ts': 'export function f() {\n  console.log();\n}\n',
};
/** A configuration by its text, and a TypeScript file by its name. */
const asCode = (file: string): string => `${alias(file).trim()};\n`;
const CODE_BASED: Tree = {
  ...ALIASED,
  'base.ts': alias('none'),
  'tsconfig.json': '{"extends":"./base.ts"}\n',
};
const BASED: Tree = { ...ALIASED, 'base.json': alias('p'), 'tsconfig.json': '{}\n' };

/**
 * The tree, the file, the text saved and delivered, the text the engine reads, and the one on the disk from then
 * on: the saved one when it is not given.
 */
type Row = readonly [
  name: string,
  tree: Tree,
  path: string,
  saved: string,
  read: Text,
  left?: Text,
];
const ROWS: readonly Row[] = [
  ['a code file', CODE, 'x.ts', ONE, TWO],
  // The text read stays: its facts are right, and the FILE row, written before the read, is the delivered one's.
  ['a code file, the text read stays', CODE, 'x.ts', TWO, ONE, ONE],
  ['a code file, then a third text', CODE, 'x.ts', `${ONE}\n`, TWO, ONE],
  ['a code file, gone and back', CODE, 'x.ts', ONE, null],
  ['a code file, gone for good', CODE, 'x.ts', ONE, null, null],
  ['a code file, read and then gone', CODE, 'x.ts', ONE, TWO, null],
  ['a tsconfig.json', ALIASED, 'tsconfig.json', alias('p'), alias('q')],
  ['a tsconfig.json, gone and back', ALIASED, 'tsconfig.json', alias('p'), null],
  ['a package.json', PACKAGES, 'pk/package.json', packageNamed('pk'), packageNamed('other')],
  ['a package.json, gone and back', PACKAGES, 'pk/package.json', packageNamed('pk'), null],
  // Its manifest has no edge at either text, and those are what the store compares at one revision.
  [
    'a package.json that names nothing, gone and back',
    CODE,
    'package.json',
    '{"main":"x.ts"}\n',
    null,
  ],
  ['a pyproject.toml', PROJECT, 'lib/pyproject.toml', projectOf('k'), projectOf('gone')],
  ['a pyproject.toml, gone and back', PROJECT, 'lib/pyproject.toml', projectOf('k'), null],
  ['a source .d.ts', AMBIENT, 'aug.d.ts', LOGS_NOT, LOGS],
  ['a source .d.ts, gone and back', AMBIENT, 'aug.d.ts', LOGS_NOT, null],
];
const named = ROWS.map((row) => ({ name: row[0], row }));

describe('a file that changes as the engine reads it (loop 15 decision 711)', () => {
  it.each(named)('$name', async ({ row: [, tree, path, saved, read, left = saved] }) => {
    const root = await treeIn(tree);
    const watch = await watching(root);
    const race = raceOn(root, path, [{ read, left }]);
    await watch.save(path, saved);
    // The save's, and the one the watch brings by itself.
    await watch.takesUp();
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  it('a code file read at the retry of a batch', async () => {
    const root = await treeIn(CODE);
    let refusals = 0;
    const watch = await watching(root, { refuses: () => (refusals -= 1) >= 0 });
    refusals = 1;
    const race = raceOn(root, 'x.ts', [
      { read: ONE, left: ONE },
      { read: TWO, left: ONE },
    ]);
    await watch.save('x.ts', ONE);
    await watch.takesUp();
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  it('a code file found by a rescan', async () => {
    const root = await treeIn(CODE);
    const watch = await watching(root);
    await put(root, 'x.ts', ONE);
    const race = raceOn(root, 'x.ts', [{ read: TWO, left: ONE }]);
    watch.rescan();
    await watch.takesUp();
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  it('an extends target read for the save of another file', async () => {
    const root = await treeIn(BASED);
    const watch = await watching(root);
    const race = raceOn(root, 'base.json', [{ read: alias('q'), left: alias('p') }]);
    await watch.save('tsconfig.json', '{"extends":"./base.json"}\n');
    await watch.takesUp();
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  // As code first, then as an extends target.
  it.each([
    ['the second time', [alias('p'), asCode('q')]],
    ['the first time', [asCode('q'), alias('p')]],
  ])('one read twice for one batch, %s as another text', async (_, texts) => {
    const root = await treeIn(CODE_BASED);
    const watch = await watching(root);
    const race = raceOn(
      root,
      'base.ts',
      texts.map((read) => ({ read, left: alias('p') })),
    );
    await watch.save('base.ts', alias('p'));
    await watch.takesUp();
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  it('a file it depends on, saved before the watch takes it up: no batch is written over the other text', async () => {
    const root = await treeIn(CODE);
    const watch = await watching(root);
    const saved = `${CODE['y.ts'] ?? ''}\n`;
    let isOver = false;
    races.set(root, async (path, read) => {
      if (path !== 'y.ts' || isOver) return read();
      isOver = true;
      // It reads x.ts as well, so the batch of that save reaches it.
      await put(root, 'y.ts', `${saved}one();\n`);
      const bytes = await read();
      await put(root, 'y.ts', saved);
      // y.ts reads x.ts. The window of 5 ms this save opens closes while the batch is at work.
      await watch.save('x.ts', ONE);
      await pause(20);
      return bytes;
    });
    await watch.save('y.ts', saved);
    await until(() => watch.placeOf('x.ts') >= 0, "the other file's batch");
    await watch.takesUp();
    await expect(watch.problems()).resolves.toEqual([]);
    expect(watch.warnings()).toEqual([]);
  });

  it('a file read as it was delivered is not taken up again, though an attempt before read another text', async () => {
    const root = await treeIn(CODE);
    let refusals = 0;
    const watch = await watching(root, { refuses: () => (refusals -= 1) >= 0 });
    refusals = 1;
    const race = raceOn(root, 'x.ts', [
      { read: TWO, left: ONE },
      { read: ONE, left: ONE },
    ]);
    await watch.save('x.ts', ONE);
    await until(() => watch.batches() >= 1, 'the batch');
    // Many windows of 5 ms.
    await pause(100);
    expect(race.isOver()).toBe(true);
    expect(watch.batches()).toBe(1);
    await expect(watch.problems()).resolves.toEqual([]);
    expect(watch.warnings()).toEqual([]);
  });

  it('one that changes at every read: other saves are written meanwhile, and its last text in the end', async () => {
    const root = await treeIn({ ...CODE, 'z.ts': F });
    const watch = await watching(root);
    let reads = 0;
    let last = ONE;
    races.set(root, async (path, read) => {
      if (path !== 'x.ts') return read();
      reads += 1;
      await put(root, 'x.ts', `${ONE}// ${String(reads)}\n`);
      const bytes = await read();
      last = `${ONE}// after ${String(reads)}\n`;
      await put(root, 'x.ts', last);
      return bytes;
    });
    await watch.save('x.ts', ONE);
    await until(() => reads >= 5, 'five reads');
    const at = await watch.save('z.ts', ONE);
    await until(() => watch.placeOf('z.ts') >= 0, "the other file's batch");
    races.delete(root);
    // It waits for the batch at work, no longer: the next one has it.
    expect(watch.placeOf('z.ts')).toBeGreaterThanOrEqual(at);
    expect(watch.placeOf('z.ts')).toBeLessThanOrEqual(at + 1);
    // A read that was still raced leaves another last text, so this one's was not.
    await until(() => watch.hasBrought('x.ts', last), 'the last text');
    await expect(watch.problems()).resolves.toEqual([]);
  });
});

describe('an extends target that changes between the walk and its read (loop 15 decision 711)', () => {
  const tree: Tree = { ...BASED, 'tsconfig.json': '{"extends":"./base.json"}\n' };

  it.each([
    ['as another text', alias('q')],
    ['not at all', null],
  ])(
    'a watch that starts then has it %s in its index, and is right once ready',
    async (_, read) => {
      const root = await treeIn(tree);
      const race = raceOn(root, 'base.json', [{ read, left: alias('p') }]);
      const watch = await watching(root);
      expect(race.isOver()).toBe(true);
      await expect(watch.problems()).resolves.toEqual([]);
    },
  );

  it('one that is a code file too, another text from then on: the watch brings its facts up to it', async () => {
    const root = await treeIn({ ...CODE_BASED, 'base.ts': alias('p') });
    const race = raceOn(root, 'base.ts', [{ read: asCode('q'), left: asCode('q') }]);
    const watch = await watching(root);
    expect(race.isOver()).toBe(true);
    await expect(watch.problems()).resolves.toEqual([]);
  });

  it('an index gives its FILE the revision of the text its links come from', async () => {
    const root = await treeIn(tree);
    const race = raceOn(root, 'base.json', [{ read: alias('q'), left: alias('p') }]);
    const memory = createMemoryStore();
    await indexInto(root, memory);
    expect(race.isOver()).toBe(true);
    // Its links are that text's, so the graph is that of a tree that has it.
    await put(root, 'base.json', alias('q'));
    const want = await freshIndex(root);
    expect(between('the store', linesOf(await memory.readAll()), want)).toEqual([]);
  });
});

/** The tree and the store of a watch that ended as its first batch was told. */
const endedAtOnce = async ([, tree, path, saved, read, left = saved]: Row): Promise<
  readonly [root: string, store: MemoryStore]
> => {
  const root = await treeIn(tree);
  const store = await durableStore();
  const watch = await watching(root, { durable: store, endsAtBatch: true });
  const race = raceOn(root, path, [{ read, left }]);
  await watch.save(path, saved);
  await watch.ended();
  expect([race.isOver(), watch.batches()]).toEqual([true, 1]);
  return [root, store];
};

// The FILE row is written before the read, at the revision delivered; the facts are written after it, at theirs.
// A watch that ends between that and the second delivery leaves the FILE of the text that is back on the disk
// over the facts of the one that is not. What a store calls unchanged is judged by the facts' own revision
// (C-STORE INV-14, `reads back the revision each tier wrote` in the store contract), so both starts rebuild it.
describe('a watch that ends before it takes the file up again (loop 15 decision 711)', () => {
  it('its FILE has the revision delivered, and its facts that of the text they came from', async () => {
    const [, store] = await endedAtOnce(['', CODE, 'x.ts', ONE, TWO]);
    const { nodes } = await store.readAll();
    const revisionsOf = (key: 'path' | 'file'): unknown[] => [
      ...new Set(
        nodes.flatMap(({ data }) => (data?.[key] === 'x.ts' ? [data['revision_id']] : [])),
      ),
    ];
    // A FILE names itself by its path, a code node its file.
    expect([revisionsOf('path'), revisionsOf('file')]).toEqual([[sha256(ONE)], [sha256(TWO)]]);
  });

  it.each(named)('$name, then an index', async ({ row }) => {
    const [root, store] = await endedAtOnce(row);
    await indexInto(root, store);
    const want = await freshIndex(root);
    expect(between('the store', linesOf(await store.readAll()), want)).toEqual([]);
  });

  it.each(named)('$name, then a new watch', async ({ row }) => {
    const [root, store] = await endedAtOnce(row);
    const watch = await watching(root, { durable: store });
    await expect(watch.problems()).resolves.toEqual([]);
  });
});
