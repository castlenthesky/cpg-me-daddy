// BMO-257 (controller decision 491): a Python call by bare name to a def in an enclosing function links
// to it, end to end through createEngine, the memory store and python-path, on a planted workspace and
// through the watch. Every expected value is worked by hand from python-local-functions.ts's rules (the
// language reference's 4.2), python-path's `boundLocally` rule (resolved at 0.9 in the site's own file;
// a decorator must be one that calls through), and decision 193 (4)'s SYMBOL ids (`outer().f().`):
// - app.py: `early()` before its def links; `helper()` inside `early` links to `outer`'s own `helper`,
//   never the module-level one; `session()` links through `@contextmanager`; the two `flag()` calls stay
//   unresolved (two defs); `cb()` is a parameter;
// - `cached()` in cached.py links through `@functools.cache` while no workspace file is `functools`:
//   saving functools.py makes that import a workspace module (python-path's FIND), so the answer is
//   no-definition, and removing it links again. The resolve pass recorded the question (INV-27).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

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

async function put(root: string, spec: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
}

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-py-nested-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

interface FakeBackend extends WatchBackend {
  fire(...events: RawWatchEvent[]): void;
}

function fakeBackend(): FakeBackend {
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
      return {
        capabilities,
        close: async () => {
          onEvents = undefined;
        },
      };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;

/** A watch over `root` with the default links, its memory store, and `fire` (one batch's own event). */
async function watching(root: string) {
  const backend = fakeBackend();
  const memory: MemoryStore = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, watchBackend: backend },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      // Decision 264: a cascade budget no save here reaches, so a save resolves its whole cascade.
      {
        config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 },
        session,
      },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = () => events.filter((e): e is BatchEvent => e.kind === 'batch');
  const fire = async (kind: RawWatchEvent['kind'], ...paths: string[]): Promise<BatchEvent> => {
    const before = batches().length;
    backend.fire(
      ...paths.map(
        (p) => ({ kind, path: join(root, p), entry: 'file', observedAt: Date.now() }) as const,
      ),
    );
    const own = (): BatchEvent | undefined =>
      batches()
        .slice(before)
        .find((e) => e.cause !== 'cascade');
    await until(() => own() !== undefined, `a batch for ${paths.join(', ')}`);
    const batch = own();
    if (batch === undefined) throw new Error('no batch');
    return batch;
  };
  return { memory, events, fire };
}

/** `origins <paths>`, then `<producer> <file>` per delta, of the cascade event after `batch`; [] when none. */
const cascadeLines = (events: readonly WatchEvent[], batch: BatchEvent): string[] => {
  const next = events[events.indexOf(batch) + 1];
  return next?.kind === 'batch' && next.cause === 'cascade'
    ? [
        `origins ${(next.origins ?? []).join(' ')}`,
        ...next.deltas.map((d) => `${d.producer} ${d.file}`),
      ]
    : [];
};

const APP = [
  'from contextlib import contextmanager',
  'def helper(): pass',
  'def outer(cb, c):',
  '    early()',
  '    def early():',
  '        helper()',
  '    def helper(): pass',
  '    @contextmanager',
  '    def session(): yield',
  '    if c:',
  '        def flag(): pass',
  '    else:',
  '        def flag(): pass',
  '    def run():',
  '        with session(): flag()',
  '        cb()',
  '    flag()',
  '    return run',
  '',
].join('\n');

const CACHED = [
  'import functools',
  'def outer():',
  '    @functools.cache',
  '    def cached(): return 1',
  '    return cached()',
  '',
].join('\n');

/**
 * Each CALL but the decorators', as `<the METHOD it stands in> <callee> -> <target> <status>
 * <confidence>` when a CALLS edge leaves it, else `.. <resolution_status> <resolution_reason>`.
 */
async function calls(memory: MemoryStore): Promise<string[]> {
  const { nodes, edges } = await memory.readAll();
  return nodes
    .filter((n) => n.type === 'CALL' && n.data?.['kind'] !== 'decorator')
    .flatMap((n) => {
      const at = `${n.id.replace(/^file:/, '').replace(/:CALL:(.*):\d+$/, ' $1')} ${String(n.data?.['callee_name'])}`;
      const out = edges.filter((e) => e.type === 'CALLS' && e.source === n.id);
      return out.length === 0
        ? [
            `${at} ${String(n.data?.['resolution_status'])} ${String(n.data?.['resolution_reason'])}`,
          ]
        : out.map(
            (e) =>
              `${at} -> ${e.target} ${String(e.data?.['status'])} ${String(e.data?.['confidence'])}`,
          );
    })
    .toSorted();
}

/** app.py for the save case: `line` beside the def `f` and its call, none of which it moves. */
const app = (line: string): string => `def outer():\n    def f(): pass\n    ${line}\n    f()\n`;

const FLAG = 'unresolved no-definition';
const CACHED_LINK = 'cached.py outer cached -> `cached.py`/outer().cached(). resolved 0.9';

describe('a Python call to a nested def, through the engine (BMO-257, decision 491)', () => {
  it('links each call the source settles, and leaves the others unresolved with their reason', async () => {
    const w = await watching(await tree({ 'app.py': APP }));
    expect(await calls(w.memory)).toEqual([
      'app.py outer early -> `app.py`/outer().early(). resolved 0.9',
      `app.py outer flag ${FLAG}`,
      'app.py outer.early helper -> `app.py`/outer().helper(). resolved 0.9',
      `app.py outer.run cb ${FLAG}`,
      `app.py outer.run flag ${FLAG}`,
      'app.py outer.run session -> `app.py`/outer().session(). resolved 0.9',
    ]);
  });

  // Round two (test review, 16): the save moves no CALL and no METHOD; only the site's carrier differs.
  it('watch: a save that gives the name a second binding takes the link away', async () => {
    const root = await tree({ 'app.py': app('g = 1') });
    const w = await watching(root);
    const link = 'app.py outer f -> `app.py`/outer().f(). resolved 0.9';
    expect(await calls(w.memory)).toEqual([link]);
    await put(root, { 'app.py': app('f = 1') });
    await w.fire('changed', 'app.py');
    expect(await calls(w.memory)).toEqual([`app.py outer f ${FLAG}`]);
    await put(root, { 'app.py': app('g = 1') });
    await w.fire('changed', 'app.py');
    expect(await calls(w.memory)).toEqual([link]);
  });

  it('watch: a functools.py saved in the workspace takes the decorated link away; removing it brings it back', async () => {
    const root = await tree({ 'cached.py': CACHED });
    const w = await watching(root);
    expect(await calls(w.memory)).toEqual([CACHED_LINK]);

    await put(root, { 'functools.py': 'def cache(f): return print\n' });
    const added = await w.fire('created', 'functools.py');
    expect(cascadeLines(w.events, added)).toEqual(['origins functools.py', 'code cached.py']);
    expect((await calls(w.memory)).filter((l) => l.startsWith('cached.py'))).toEqual([
      `cached.py outer cached ${FLAG}`,
    ]);

    await rm(join(root, 'functools.py'));
    const removed = await w.fire('deleted', 'functools.py');
    expect(cascadeLines(w.events, removed)).toEqual(['origins functools.py', 'code cached.py']);
    expect(await calls(w.memory)).toEqual([CACHED_LINK]);
  });
});
