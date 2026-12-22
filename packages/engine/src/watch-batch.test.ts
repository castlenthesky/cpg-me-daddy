// Post-implementation tests of the watch's batch phases (watch-batch/): each closes one survivor of
// sprint 13C's sabotage, named on its test. The expected values are runWatch's doc comment's (its
// step numbers are cited), and every test passes on the processBatch these phases were cut from.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExtractor, type Extractor } from '@cpg/extract';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent, WatchRequest } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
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

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const sortedEntries = (data: Readonly<Record<string, unknown>> | undefined): string =>
  JSON.stringify(Object.entries(data ?? {}).toSorted(([x], [y]) => byText(x, y)));
/** Every node with its properties (but the write's `version` and `indexed_at`) and every edge. */
function shapeOf(g: GraphPayload): string[] {
  const nodes = g.nodes.map((n) => {
    const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
    return `${n.id} ${sortedEntries(rest)}`;
  });
  const edges = g.edges.map(
    (e) => `${e.source} -${String(e.type)}-> ${e.target} ${sortedEntries(e.data)}`,
  );
  return [...nodes, ...edges].toSorted(byText);
}

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;
type Files = Readonly<Record<string, string>>;
interface Options {
  readonly config?: Partial<Omit<WatchRequest['config'], 'root'>>;
  readonly extractor?: Extractor;
  /** Called with each event and the watch's own stop. */
  readonly onEvent?: (event: WatchEvent, stop: () => void) => void;
}

/** A watch of a new tree of `files`, past its `ready`; its budget is one no save here reaches. */
async function watched(files: Files, options: Options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-watch-batch-'));
  roots.push(root);
  const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  // One at a time: two files may share a directory still to be made.
  // oxlint-disable-next-line no-await-in-loop -- as above
  for (const [path, text] of Object.entries(files)) await write(path, text);

  const memory: MemoryStore = createMemoryStore();
  const ops: WriteOp[] = [];
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    {
      memoryStore: {
        ...memory,
        write: (op) => {
          ops.push(op);
          return memory.write(op);
        },
      },
      watchBackend: backend,
      ...(options.extractor === undefined ? {} : { extractor: options.extractor }),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  const config = { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000, ...options.config };
  const done = engine.watch(
    { config, session },
    (event) => {
      events.push(event);
      options.onEvent?.(event, () => controller.abort());
    },
    controller.signal,
  );
  running.push(done);
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const live = (): BatchEvent[] =>
    events.filter((e): e is BatchEvent => e.kind === 'batch' && e.cause === 'live');

  return {
    root,
    events,
    ops,
    done,
    write,
    read: () => memory.readAll(),
    /** Fires one batch of `[kind, path]` changes already on disk; resolves with its own event. */
    async fire(...changes: readonly (readonly [RawWatchEvent['kind'], string])[]) {
      const before = live().length;
      backend.fire(
        ...changes.map(([kind, path]): RawWatchEvent => ({
          kind,
          path: join(root, path),
          entry: 'unknown',
          observedAt: Date.now(),
        })),
      );
      await until(() => live().length > before, `a batch for ${JSON.stringify(changes)}`);
      const event = live()[before];
      if (event === undefined) throw new Error('no batch event');
      return event;
    },
    warnings: () => events.flatMap((e) => (e.kind === 'warning' ? [e.message] : [])),
    /** The watched store's lines a fresh index of the tree lacks (`-`), and the reverse (`+`). */
    async drift(): Promise<string[]> {
      const store = createMemoryStore();
      const other = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: store });
      const at = await other.connect(TARGET, { readOnly: false });
      const { signal } = new AbortController();
      await other.index({ config, session: at, resumeFrom: null }, noop, signal);
      const ours = shapeOf(await memory.readAll());
      const fresh = shapeOf(await store.readAll());
      return [
        ...ours.filter((line) => !fresh.includes(line)).map((line) => `- ${line}`),
        ...fresh.filter((line) => !ours.includes(line)).map((line) => `+ ${line}`),
      ];
    },
    health: async () =>
      (await engine.verify(session, { root }, null)).checks.find(
        (check) => check.id === 'resolution-health',
      )?.state,
  };
}

const BROKEN = '{ "compilerOptions": ';
const BROKEN_WARNING = 'ts config: tsconfig.json: not valid JSON';

describe('the split of a batch into graph and ambient changes (decision 428)', () => {
  // Survivor code #3: "a side-only batch emits the batch event with no changes and writes nothing".
  it('a save of an ambient .d.ts alone writes nothing, and its event has no changes', async () => {
    const w = await watched({ 'src/a.ts': 'export const a = 1;\n', 'env.d.ts': '// one\n' });
    const before = w.ops.length;
    await w.write('env.d.ts', '// two\n');
    const event = await w.fire(['changed', 'env.d.ts']);
    expect(event.changes).toEqual([]);
    expect(event.write).toEqual({ nodesWritten: 0, edgesWritten: 0, statementCount: 0 });
    expect(w.ops.slice(before)).toEqual([]);
  });

  // Survivor context #5: only a FILE ending .d.ts is a side path. The exclude list is empty because
  // the default one prunes such a directory; the include refuses `gen.d.ts` as a file.
  it('a directory named like a .d.ts is a graph change', async () => {
    const w = await watched(
      { 'a.py': 'a = 1\n' },
      { config: { include: ['**/*.py'], exclude: [] } },
    );
    await w.write('gen.d.ts/b.py', 'b = 1\n');
    const event = await w.fire(['created', 'gen.d.ts'], ['created', 'gen.d.ts/b.py']);
    expect(event.changes.map((c) => `${c.kind} ${c.entry} ${c.path}`).toSorted(byText)).toEqual([
      'created directory gen.d.ts',
      'created file gen.d.ts/b.py',
    ]);
    expect(await w.drift()).toEqual([]);
  });
});

describe('what a batch records of its writes', () => {
  // Survivor context #10: `recordResolve(outcome, the seq of the batch's LAST delete-file or
  // replace-file)`; an earlier seq lags the store's, which verify reports as stale.
  it('the resolve record runs through the last of several code writes', async () => {
    const w = await watched({ 'a.py': 'a = 1\n', 'b.py': 'b = 1\n' });
    await w.write('a.py', 'a = 2\n');
    await w.write('b.py', 'b = 2\n');
    await w.fire(['changed', 'a.py'], ['changed', 'b.py']);
    expect(await w.health()).toBe('pass');
  });

  // Survivor context #13 (step 7b): the ORIGINS are in code-unit order, not deletes first.
  it("the cascade event's origins are sorted, a deleted file among them", async () => {
    const w = await watched({
      'a.py': 'def f():\n    return 1\n',
      'm.py': 'from a import f\nfrom z import g\n\nf()\ng()\n',
      'z.py': 'def g():\n    return 1\n',
    });
    await w.write('a.py', 'def other():\n    return 1\n');
    await rm(join(w.root, 'z.py'));
    await w.fire(['changed', 'a.py'], ['deleted', 'z.py']);
    const cascades = w.events.flatMap((e) =>
      e.kind === 'batch' && e.cause === 'cascade' ? [e.origins] : [],
    );
    expect(cascades).toEqual([['a.py', 'z.py']]);
  });
});

describe('the configuration a batch reads (steps 4b and 4c)', () => {
  // Survivor configuration #1 (step 4c by step 4b's rule): a deleted directory drops the project
  // files under it. The files come back without theirs, so nothing ships `acme`: two packages lie
  // side by side, and only the project file said which.
  it('a project file that went with its directory ships nothing when the rest comes back', async () => {
    const packages = {
      'libs/core/acme/__init__.py': '',
      'libs/core/acme/util.py': 'def helper():\n    return 1\n',
      'libs/core/zeta/__init__.py': '',
    };
    const w = await watched({
      ...packages,
      'libs/core/pyproject.toml':
        '[build-system]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build.targets.wheel]\npackages = ["acme"]\n',
      'apps/web/main.py': 'from acme.util import helper\n\nhelper()\n',
    });
    const calls = async (): Promise<string[]> =>
      (await w.read()).edges
        .filter((e) => e.type === 'CALLS' && e.source.startsWith('file:apps/web/main.py:'))
        .map((e) => e.target)
        .filter((target) => target.startsWith('`libs/core/'));
    expect(await calls()).toEqual(['`libs/core/acme/util.py`/helper().']);

    await rm(join(w.root, 'libs/core'), { recursive: true });
    await w.fire(['deleted', 'libs/core']);
    expect(await calls()).toEqual([]);

    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    for (const [path, text] of Object.entries(packages)) await w.write(path, text);
    await w.fire(
      ['created', 'libs/core'],
      ['created', 'libs/core/acme'],
      ['created', 'libs/core/zeta'],
      ...Object.keys(packages).map((path) => ['created', path] as const),
    );
    expect(await calls()).toEqual([]);
    expect(await w.drift()).toEqual([]);
  });

  // Survivor configuration #6 (step 4b): an `unread` entry that differs by its REASON alone is a
  // configuration change. The refused file brings no batch of its own: the next batch sees it.
  it('a linker file refused for another reason than before is said again', async () => {
    const w = await watched(
      { 'package.json': '{ "name": "r" }\n', 'pnpm-workspace.yaml': '#'.repeat(120), 'a.py': '' },
      { config: { maxFileSizeBytes: 100 } },
    );
    const before = w.warnings().length;
    await w.write('pnpm-workspace.yaml', '#'.repeat(130));
    await w.write('a.py', 'a = 1\n');
    await w.fire(['changed', 'a.py']);
    expect(w.warnings().slice(before)).toEqual([
      "ts config: pnpm-workspace.yaml: present but not read (130 bytes, over the walk's 100-byte limit)",
    ]);
  });

  // Survivor configuration #13: the root package.json's links are read under '' (TsProjectConfig's
  // `packageJsons`), so its registry dependency is `remote`, not `unread`.
  it("the root manifest's dependencies keep their links through a save", async () => {
    const w = await watched({ 'package.json': '{ "name": "r" }\n' });
    await w.write('package.json', '{ "name": "r", "dependencies": { "yaml": "^2" } }\n');
    await w.fire(['changed', 'package.json']);
    const requires = (await w.read()).edges.filter((e) => e.type === 'REQUIRES');
    expect(requires.map((e) => [e.target, e.data?.['link']])).toEqual([['pkg:npm/yaml', 'remote']]);
    expect(await w.drift()).toEqual([]);
  });
});

describe("the batch's warnings", () => {
  // Survivor finish #15: the no-MODULE warnings, then the config warnings.
  it('a file with no MODULE is said before a broken tsconfig', async () => {
    const real = createExtractor();
    const extractor: Extractor = {
      ...real,
      extract: (request) => {
        const got = real.extract(request);
        return got.kind === 'ok' && request.path === 'd.py'
          ? { kind: 'ok', file: { ...got.file, nodes: [], symbols: [], edges: [] } }
          : got;
      },
    };
    const w = await watched({ 'a.py': 'a = 1\n' }, { extractor });
    await w.write('d.py', 'd = 1\n');
    await w.write('tsconfig.json', BROKEN);
    await w.fire(['created', 'd.py'], ['created', 'tsconfig.json']);
    expect(w.warnings()).toEqual([
      'code tier: d.py: no MODULE, so no SOURCE_FILE edge',
      BROKEN_WARNING,
    ]);
  });

  // Survivor finish #14 (Stop): once a stop has begun only `closed` follows, a stop the consumer
  // begins inside the batch's own event included.
  it.each([
    ['none', false, ['ready', 'batch', `warning ${BROKEN_WARNING}`]],
    ['inside its batch event', true, ['ready', 'batch', 'closed']],
  ])('a batch with a warning, and a stop: %s', async (_when, stops, expected) => {
    const w = await watched(
      { 'a.py': 'a = 1\n' },
      {
        onEvent: (event, stop) => {
          if (stops && event.kind === 'batch') stop();
        },
      },
    );
    await w.write('tsconfig.json', BROKEN);
    await w.fire(['created', 'tsconfig.json']);
    if (stops) await w.done;
    expect(w.events.map((e) => (e.kind === 'warning' ? `${e.kind} ${e.message}` : e.kind))).toEqual(
      expected,
    );
  });
});
