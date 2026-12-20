// BMO-244 part 2b through createEngine's watch: a `self.m()` site's CALLS edge follows a subclass
// saved in another file. Expected values: python-self.ts's ANSWER and OVERRIDE CHECK applied by hand
// (Base's own m is the definer; a Sub(Base) that overrides m is a reason, so ambiguous, with one edge to
// Base's m and, BMO-266, one to each override; one that does not is none), C-WATCH's e1 (a batch whose pythonClasses channel changes
// re-resolves every reader of the reverse class queries) and decision 264 (that rewrite is the
// cascade event's, after the batch's own), and decision 139 (the CALLS edge carries the answer's
// status). The harness is engine-resolve.test.ts's. Nothing is captured from running cpg.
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
  const root = await mkdtemp(join(tmpdir(), 'cpg-py-self-'));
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

/** The store's CALLS edges, as engine-resolve.test.ts's resolution lines spell them. */
async function callsLines(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type === 'CALLS')
    .map((e) => `CALLS ${e.source} -> ${e.target} status=${String(e.data?.['status'])}`)
    .toSorted();
}

const A_PY = [
  'class Base:',
  '    def m(self):',
  '        return 1',
  '',
  '    def run(self):',
  '        self.m()',
  '',
].join('\n');

const SITE = 'CALLS file:a.py:CALL:Base.run:0 -> `a.py`/Base#m().';
/** BMO-266: the same call's edge to the override in `<file>.py`. */
const toSub = (file: string): string =>
  `CALLS file:a.py:CALL:Base.run:0 -> \`${file}.py\`/Sub#m(). status=ambiguous`;
const subOf = (name: string): string =>
  `from a import Base\n\n\nclass Sub(Base):\n    def ${name}(self):\n        return 2\n`;

/** b.py for the imports case: Base's m decorated `@final`, `final` imported from `module`. */
const definer = (module: string): string =>
  `from ${module} import final\n\n\nclass Base:\n    @final\n    def m(self):\n        return 1\n`;
/** a.py or c.py for the imports case: class `name`(Base) whose run calls self.m(). */
const user = (name: string): string =>
  `from b import Base\n\n\nclass ${name}(Base):\n    def run(self):\n        self.m()\n`;

/** pkg/__init__.py for the re-export case: Base re-exported from pkg/<module>.py. */
const reexport = (module: string): string => `from .${module} import Base\n`;

describe('watch: a subclass saved in another file flips a self.m() answer (BMO-244 part 2b)', () => {
  it("a.py's self.m() is resolved; b.py's overriding Sub(Base) makes it ambiguous, an edge to each def; removing the override makes it resolved again", async () => {
    const root = await tree({ 'a.py': A_PY, 'b.py': 'x = 1\n' });
    const w = await watching(root);
    // The index: Base is the definer and nothing derives from Base.
    expect(await callsLines(w.memory)).toEqual([`${SITE} status=resolved`]);

    await put(root, {
      'b.py': 'from a import Base\n\n\nclass Sub(Base):\n    def m(self):\n        return 2\n',
    });
    const override = await w.fire('changed', 'b.py');
    // b.py's channel changed (none before), so a.py, a reverse-query reader, is resolved again.
    expect(cascadeLines(w.events, override)).toEqual(['origins b.py', 'code a.py']);
    expect(await callsLines(w.memory)).toEqual([`${SITE} status=ambiguous`, toSub('b')]);

    await put(root, {
      'b.py': 'from a import Base\n\n\nclass Sub(Base):\n    def other(self):\n        return 2\n',
    });
    const plain = await w.fire('changed', 'b.py');
    expect(cascadeLines(w.events, plain)).toEqual(['origins b.py', 'code a.py']);
    expect(await callsLines(w.memory)).toEqual([`${SITE} status=resolved`]);
  });
  // BMO-266: from the first save on, the status and the target (Base's m) stay the same, and only the
  // set of candidates changes. The caller's whole edge set follows it each time, down to one edge.
  it('an override added beside another, then each removed: the edges are the overrides that are there', async () => {
    const root = await tree({ 'a.py': A_PY, 'b.py': subOf('m'), 'c.py': 'x = 1\n' });
    const w = await watching(root);
    const base = `${SITE} status=ambiguous`;
    expect(await callsLines(w.memory)).toEqual([base, toSub('b')]);

    await put(root, { 'c.py': subOf('m') });
    const added = await w.fire('changed', 'c.py');
    expect(cascadeLines(w.events, added)).toEqual(['origins c.py', 'code a.py']);
    expect(await callsLines(w.memory)).toEqual([base, toSub('b'), toSub('c')]);

    await put(root, { 'b.py': subOf('other') });
    const removed = await w.fire('changed', 'b.py');
    expect(cascadeLines(w.events, removed)).toEqual(['origins b.py', 'code a.py']);
    expect(await callsLines(w.memory)).toEqual([base, toSub('c')]);

    await rm(join(root, 'c.py'));
    const gone = await w.fire('deleted', 'c.py');
    expect(cascadeLines(w.events, gone)).toEqual(['origins c.py', 'code a.py']);
    expect(await callsLines(w.memory)).toEqual([`${SITE} status=resolved`]);
  });
  // Round two (test review 1, #13): a cross-file read that is not the class channel. The allowlist-A
  // check reads the definer's file b.py through its imports (NAMES THROUGH A FILE'S IMPORTS):
  // `from typing import final` makes `@final` the STDLIB typing.final (ALLOWED), `from mylib import
  // final` does not (REFUSED, so no CALLS edge, decision 188). The save changes b.py's imports but not
  // its pythonClasses channel (the decorator's parts stay ['final']), so only the reads a.py's and
  // c.py's answers recorded can re-resolve them (C-RESOLVE INV-27, INV-30).
  it("a save of the definer's imports, its class channel unchanged, re-resolves both readers", async () => {
    const root = await tree({ 'a.py': user('X'), 'b.py': definer('typing'), 'c.py': user('Y') });
    const w = await watching(root);
    const onM = async (): Promise<string[]> =>
      (await callsLines(w.memory)).filter((l) => l.includes('`b.py`/Base#m().'));
    const RESOLVED = [
      'CALLS file:a.py:CALL:X.run:0 -> `b.py`/Base#m(). status=resolved',
      'CALLS file:c.py:CALL:Y.run:0 -> `b.py`/Base#m(). status=resolved',
    ];
    expect(await onM()).toEqual(RESOLVED);
    await put(root, { 'b.py': definer('mylib') });
    const refusing = await w.fire('changed', 'b.py');
    const first = cascadeLines(w.events, refusing);
    expect([first[0], ...first.slice(1).toSorted()]).toEqual([
      'origins b.py',
      'code a.py',
      'code c.py',
    ]);
    expect(await onM()).toEqual([]);
    await put(root, { 'b.py': definer('typing') });
    const allowing = await w.fire('changed', 'b.py');
    const second = cascadeLines(w.events, allowing);
    expect([second[0], ...second.slice(1).toSorted()]).toEqual([
      'origins b.py',
      'code a.py',
      'code c.py',
    ]);
    expect(await onM()).toEqual(RESOLVED);
  });
  // Round two (test review 2, #2): a base answer that reads a third file. z.py's C derives from
  // b.py's Mid, whose base `Base` b.py imports from pkg, whose __init__.py re-exports it from
  // pkg/two.py (no m: C's LOOKUP finds no definer, REFUSED, no edge) or, after the save, from
  // pkg/one.py (m: RESOLVED, 0.8, nothing derives from C). Neither side of the save has a class
  // channel, so only the reads z.py's answer recorded through the host's baseAnswer re-resolve it.
  it('a save of a re-export that a base answer read re-resolves the reader two files away', async () => {
    const root = await tree({
      'pkg/__init__.py': reexport('two'),
      'pkg/one.py': 'class Base:\n    def m(self):\n        return 1\n',
      'pkg/two.py': 'class Base:\n    pass\n',
      'b.py': 'from pkg import Base\n\n\nclass Mid(Base):\n    pass\n',
      'z.py': 'from b import Mid\n\n\nclass C(Mid):\n    def run(self):\n        self.m()\n',
    });
    const w = await watching(root);
    const onM = async (): Promise<string[]> =>
      (await callsLines(w.memory)).filter((l) => l.includes('Base#m().'));
    expect(await onM()).toEqual([]);
    await put(root, { 'pkg/__init__.py': reexport('one') });
    const toOne = await w.fire('changed', 'pkg/__init__.py');
    const first = cascadeLines(w.events, toOne);
    expect(first[0]).toBe('origins pkg/__init__.py');
    expect(first).toContain('code z.py');
    expect(await onM()).toEqual([
      'CALLS file:z.py:CALL:C.run:0 -> `pkg/one.py`/Base#m(). status=resolved',
    ]);
    await put(root, { 'pkg/__init__.py': reexport('two') });
    const toTwo = await w.fire('changed', 'pkg/__init__.py');
    expect(cascadeLines(w.events, toTwo)).toContain('code z.py');
    expect(await onM()).toEqual([]);
  });
});

/** a.py for the own-package cases: class `name`, whose base comes from the package's own `base` module. */
const ownUser = (pkg: string, name: string): string =>
  `from ${pkg}.base import Base\n\n\nclass ${name}(Base):\n    def run(self):\n        self.m()\n`;
const BASE_PY = 'class Base:\n    def m(self):\n        return 1\n';

// BMO-256 (controller decision 482): python-path.ts's OWN PACKAGE reads the `__init__` files above the
// importing file. No search root holds `pkg` (or `proj`), so each import is found only while the
// package file is there: without it Base reads OPAQUE, C binds no m, and an unresolved call has no CALLS
// edge (decision 188). The importers' own text never changes, so only the reads their answers recorded
// (INV-27, INV-30) can re-resolve them.
describe('watch: the top package’s __init__.py decides what its own name means (decision 482)', () => {
  it('creating it re-resolves its importers, from its own directory and from a package inside it; deleting it re-resolves them back', async () => {
    const root = await tree({
      'libs/pkg/base.py': BASE_PY,
      'libs/pkg/a.py': ownUser('pkg', 'A'),
      'libs/pkg/sub/__init__.py': 'X = 1\n',
      'libs/pkg/sub/b.py': ownUser('pkg', 'B'),
    });
    const w = await watching(root);
    const onM = async (): Promise<string[]> =>
      (await callsLines(w.memory)).filter((l) => l.includes('Base#m().'));
    expect(await onM()).toEqual([]);

    await put(root, { 'libs/pkg/__init__.py': 'Y = 1\n' });
    const created = await w.fire('created', 'libs/pkg/__init__.py');
    const first = cascadeLines(w.events, created);
    expect(first[0]).toBe('origins libs/pkg/__init__.py');
    expect(first).toEqual(expect.arrayContaining(['code libs/pkg/a.py', 'code libs/pkg/sub/b.py']));
    expect(await onM()).toEqual([
      'CALLS file:libs/pkg/a.py:CALL:A.run:0 -> `libs/pkg/base.py`/Base#m(). status=resolved',
      'CALLS file:libs/pkg/sub/b.py:CALL:B.run:0 -> `libs/pkg/base.py`/Base#m(). status=resolved',
    ]);

    await rm(join(root, 'libs', 'pkg', '__init__.py'));
    const deleted = await w.fire('deleted', 'libs/pkg/__init__.py');
    const second = cascadeLines(w.events, deleted);
    expect(second).toEqual(
      expect.arrayContaining(['code libs/pkg/a.py', 'code libs/pkg/sub/b.py']),
    );
    expect(await onM()).toEqual([]);
  });

  // The workspace root's directory is `proj`, so with proj/__init__.py the package is named proj.
  it('the workspace root is itself the package', async () => {
    const parent = await tree({ 'proj/base.py': BASE_PY, 'proj/a.py': ownUser('proj', 'A') });
    const root = join(parent, 'proj');
    const w = await watching(root);
    const onM = async (): Promise<string[]> =>
      (await callsLines(w.memory)).filter((l) => l.includes('Base#m().'));
    expect(await onM()).toEqual([]);

    await put(root, { '__init__.py': 'Y = 1\n' });
    const created = await w.fire('created', '__init__.py');
    expect(cascadeLines(w.events, created)).toContain('code a.py');
    expect(await onM()).toEqual([
      'CALLS file:a.py:CALL:A.run:0 -> `base.py`/Base#m(). status=resolved',
    ]);

    await rm(join(root, '__init__.py'));
    const deleted = await w.fire('deleted', '__init__.py');
    expect(cascadeLines(w.events, deleted)).toContain('code a.py');
    expect(await onM()).toEqual([]);
  });
});

// main.py asks state.py for what `shared` holds, then models.py for that class's method.
const TYPED_FILES = {
  'models.py':
    'class A:\n    def go(self): pass\nclass B:\n    def go(self): pass\nclass C(A):\n    pass\n',
  'state.py': 'from models import A, B\nshared = A()\n',
  'main.py':
    'from models import A\nfrom state import shared\ndef f(a: A):\n    a.go()\nshared.go()\n',
};
const FROM_STATE = ['origins state.py', 'code main.py'];
const typedCall = (status: string, owner = 'A'): string =>
  `CALLS file:main.py:CALL:f:0 -> \`models.py\`/${owner}#go(). status=${status}`;
const sharedCall = (owner: string): string =>
  `CALLS file:main.py:CALL:$root:0 -> \`models.py\`/${owner}#go(). status=resolved`;
const DECORATED =
  'from deco import keep\n@keep\nclass A:\n    def go(self): pass\nclass B:\n    def go(self): pass\n';
const typedDeco = (gives: string): string =>
  `from typing import TypeVar\nT = TypeVar('T')\ndef keep(c: T) -> ${gives}: return c\n`;
const mainCalls = async (memory: MemoryStore): Promise<string[]> =>
  (await callsLines(memory)).filter((l) => l.startsWith('CALLS file:main.py:'));

describe('watch: an x.m() answer follows the files that name its class (BMO-265, decision 506)', () => {
  it('a module variable rebound to another class in its own file moves the call; to no class drops it', async () => {
    const root = await tree(TYPED_FILES);
    const { memory, events, fire } = await watching(root);
    expect(await mainCalls(memory)).toEqual([sharedCall('A'), typedCall('resolved')]);
    await put(root, { 'state.py': 'from models import A, B\nshared = B()\n' });
    expect(cascadeLines(events, await fire('changed', 'state.py'))).toEqual(FROM_STATE);
    expect(await mainCalls(memory)).toEqual([sharedCall('B'), typedCall('resolved')]);
    await put(root, { 'state.py': 'from models import A, B\nshared = make()\n' });
    expect(cascadeLines(events, await fire('changed', 'state.py'))).toEqual(FROM_STATE);
    expect(await mainCalls(memory)).toEqual([typedCall('resolved')]);
  });

  it('a subclass that overrides the method makes the annotated receiver ambiguous, the built one not', async () => {
    const root = await tree(TYPED_FILES);
    const { memory, events, fire } = await watching(root);
    await put(root, {
      'models.py': TYPED_FILES['models.py'].replace(
        'class C(A):\n    pass',
        'class C(A):\n    def go(self): pass',
      ),
    });
    const save = await fire('changed', 'models.py');
    expect(cascadeLines(events, save)).toContain('code main.py');
    expect(await mainCalls(memory)).toEqual([
      sharedCall('A'),
      typedCall('ambiguous'),
      typedCall('ambiguous', 'C'),
    ]);
  });

  // BMO-271 (decision 526): the same files read for `C.m()`, and the file of the class's decorator.
  it('C.m() follows the class, the file an alias is in, and what the class’s decorator is typed to give', async () => {
    const root = await tree({
      'deco.py': typedDeco('T'),
      'models.py': DECORATED,
      'state.py': 'from models import A, B\nAlias = A\n',
      'main.py':
        'from models import A\nfrom state import Alias\ndef f():\n    A.go(1)\nAlias.go(1)\n',
    });
    const { memory, events, fire } = await watching(root);
    const save = async (path: string, text: string): Promise<string[]> => {
      await put(root, { [path]: text });
      expect(cascadeLines(events, await fire('changed', path))).toContain('code main.py');
      return mainCalls(memory);
    };
    const both = [sharedCall('A'), typedCall('resolved')];
    expect(await mainCalls(memory)).toEqual(both);
    expect(await save('deco.py', typedDeco('int'))).toEqual([]);
    expect(await save('deco.py', typedDeco('T'))).toEqual(both);
    expect(await save('state.py', 'from models import A, B\nAlias = B\n')).toEqual([
      sharedCall('B'),
      typedCall('resolved'),
    ]);
    expect(await save('models.py', DECORATED.replace('def go(self): pass', 'go = 1'))).toEqual([
      sharedCall('B'),
    ]);
  });
});
