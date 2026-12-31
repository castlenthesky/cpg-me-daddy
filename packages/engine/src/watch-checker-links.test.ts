// Loop 15 decision 773 (sprint 15K-1), C-WATCH INV-36: after a batch no held file keeps a type checker's answer
// when it leads to a path the batch changed. It is resolved with the shipped links, and resolution-health names it;
// no checker is asked. The checkers are fakes built through EngineDeps.createTy and createTsChecker. They answer
// the one open `.go()` of a fixture with X#go, whatever its files say, so a link that is gone was taken back.
// Expected values: INV-36 and the case list of the accepted design, by hand. None is captured from running cpg.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  unresolved,
  type ProcessHost,
  type RefSite,
  type Resolution,
  type Resolver,
} from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { CpgEngine, StoreTarget, WatchEvent, WatchRequest } from './port';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

type Spec = Readonly<Record<string, string>>;
/** What a save does to each path: its new text, or null for a file that is deleted. */
type Save = Readonly<Record<string, string | null>>;

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const never = new AbortController().signal;
const HOST: ProcessHost = {
  spawn() {
    throw new Error('the fake checker spawned a process');
  },
};
const FILL = { python: { checker: 'fill' }, typescript: { checker: 'fill' } } as const;
const OFF = { python: { checker: 'off' }, typescript: { checker: 'off' } } as const;

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
async function stop(): Promise<void> {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
}
afterEach(async () => {
  await stop();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function put(root: string, spec: Save): Promise<void> {
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    /* oxlint-disable no-await-in-loop -- one file after the other */
    if (text === null) {
      await rm(abs);
      continue;
    }
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, text);
    /* oxlint-enable no-await-in-loop */
  }
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ── the fake checkers ──

/** The answer to the call site `ref` of `file`, or undefined: it stays open. */
type Answer = (ref: RefSite, file: string, by: string) => Resolution | undefined;

const isGo = (ref: RefSite): boolean => ref.kind === 'call' && ref.nameParts.at(-1) === 'go';
/** Answers every open `.go()` with the method `fqn` of `file`. */
const goesTo =
  (fqn: string, file: string): Answer =>
  (ref, _file, by) =>
    isGo(ref)
      ? {
          refId: ref.id,
          status: 'resolved',
          target: { fqn, filePath: wp(file) },
          resolvedBy: by,
          confidence: 1,
        }
      : undefined;

const X_PY = goesTo('`t.py`/X#go().', 't.py');
const X_TS = goesTo('`t.ts`/X#go().', 't.ts');

function fake(id: string, extensions: readonly string[], asked: string[], answer: () => Answer) {
  return (): Resolver => ({
    id,
    precision: 'checker',
    capabilities: { extensions, kinds: ['call'], host: 'headless', maxConcurrentFiles: 4 },
    async open() {},
    async fileChanged() {},
    async resolve(filePath, refs) {
      const mine = extensions.some((ext) => filePath.endsWith(ext));
      if (mine) asked.push(filePath);
      return {
        resolutions: refs.map(
          (ref) =>
            (mine ? answer()(ref, filePath, id) : undefined) ??
            unresolved(ref, id, mine ? 'no-definition' : 'unsupported-language'),
        ),
        diagnostics: {
          resolverId: id,
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded: false,
          elapsedMs: 0,
          timedOutSites: 0,
        },
      };
    },
    status: () => ({ resolverId: id, state: 'ready', restarts: 0 }),
    async close() {},
  });
}

// ── a watch ──

type Written = Parameters<MemoryStore['write']>[0];

interface Watching {
  readonly engine: CpgEngine;
  readonly root: string;
  readonly memory: MemoryStore;
  readonly events: readonly WatchEvent[];
  /** Every op the store was given since the watch was ready. */
  readonly ops: readonly Written[];
  /** The files a checker was asked about since the watch was ready. */
  readonly asked: readonly string[];
  readonly save: (change: Save) => Promise<void>;
  readonly answerWith: (answer: Answer) => void;
}

async function watching(
  spec: Spec,
  answer: Answer,
  config: Partial<WatchRequest['config']> = {},
): Promise<Watching> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-checker-links-'));
  roots.push(root);
  await put(root, spec);
  const memory = createMemoryStore();
  const ops: Written[] = [];
  const write = memory.write.bind(memory);
  memory.write = async (...args) => {
    ops.push(args[0]);
    return write(...args);
  };
  const asked: string[] = [];
  let current = answer;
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
    async subscribe(_root, onEvents) {
      fire = onEvents;
      return { capabilities, close: async () => {} };
    },
  };
  const found = { kind: 'found', command: '/opt/checker' } as const;
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    {
      memoryStore: memory,
      watchBackend,
      processHost: HOST,
      locateTy: () => found,
      locateTypescript: () => found,
      createTy: fake('ty', ['.py', '.pyi'], asked, () => current),
      createTsChecker: fake('ts-checker', ['.ts', '.tsx'], asked, () => current),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      {
        config: {
          root,
          trailingMs: 5,
          ceilingMs: 50,
          cascadeBudgetMs: 60_000,
          resolve: FILL,
          ...config,
        },
        session,
      },
      (event) => events.push(event),
      controller.signal,
    ),
  );
  await until(() => events.some(({ kind }) => kind === 'ready'), 'ready');
  ops.length = 0;
  asked.length = 0;
  const known = new Set(Object.keys(spec));
  const save = async (change: Save): Promise<void> => {
    await put(root, change);
    const from = events.length;
    fire?.(
      Object.entries(change).map(([path, text]) => {
        const kind = text === null ? 'deleted' : known.has(path) ? 'changed' : 'created';
        if (text === null) known.delete(path);
        else known.add(path);
        return { kind, path: join(root, path), entry: 'file', observedAt: Date.now() };
      }),
    );
    await until(
      () => events.slice(from).some((e) => e.kind === 'batch' && e.cause !== 'cascade'),
      'the batch',
    );
    // Let the cascade's event and the drain end.
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  return {
    engine,
    root,
    memory,
    events,
    ops,
    asked,
    save,
    answerWith: (next) => {
      current = next;
    },
  };
}

/** `<caller's file> -> <target>` for every CALLS edge to a method `go`, sorted. */
async function goLinks({ memory }: Watching): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type === 'CALLS' && e.target.endsWith('#go().'))
    .map((e) => `${/^file:([^:]+):/.exec(e.source)?.[1] ?? e.source} -> ${e.target}`)
    .toSorted();
}

async function health({ engine, root }: Watching): Promise<{ state: string; detail: string }> {
  const session = await engine.connect(TARGET, { readOnly: true });
  const { checks } = await engine.verify(session, { root }, null);
  const row = checks.find(({ id }) => id === 'resolution-health');
  return { state: String(row?.state), detail: String(row?.detail) };
}

const NAMED = /(?:^|; )(\d+) file\(s\) hold no answers of the checker (ty|ts-checker): ([^;]*)/g;
/** The files resolution-health names, per checker; it throws when a count is not that of its list. */
async function named(w: Watching): Promise<Record<string, string[]>> {
  const { detail } = await health(w);
  const lists: Record<string, string[]> = {};
  for (const [, count, checker = '', paths = ''] of detail.matchAll(NAMED)) {
    lists[checker] = paths.split(', ');
    if (lists[checker].length !== Number(count)) throw new Error(`a wrong count: ${detail}`);
  }
  return lists;
}

const warnings = ({ events }: Watching): string[] =>
  events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []));

const tookBack = (count: number, path: string): string =>
  `${String(count)} file(s) lost the answers of a type checker because ${path} changed; the next index brings them back`;

// ── fixtures ──

const T_PY =
  'class X:\n    def go(self):\n        return 1\n\n\nclass Y:\n    def go(self):\n        return 2\n';
const T_TS = 'export class X {\n  go(): void {}\n}\nexport class Y {\n  go(): void {}\n}\n';
const APP_PY = 'from lib import make\n\n\n[make()][0].go()\n';
const APP_TS = "import { make } from './lib';\n[make()][0]!.go();\n";
/** A module whose `make` is written to return `type`. */
const makes = (type: string): string =>
  `from t import X, Y\n\n\ndef make() -> ${type}:\n    return ${type}()\n`;
const makesTs = (type: string): string =>
  `import { X, Y } from './t';\nexport const make = (): ${type} => new ${type}();\n`;
const TSCONFIG = '{"compilerOptions":{"strict":true},"include":["**/*.ts"]}\n';

const PY: Spec = { 't.py': T_PY, 'lib.py': makes('X'), 'app.py': APP_PY };
const TS: Spec = {
  'tsconfig.json': TSCONFIG,
  't.ts': T_TS,
  'lib.ts': makesTs('X'),
  'app.ts': APP_TS,
};
const APP_LINK = 'app.py -> `t.py`/X#go().';
const APP_LINK_TS = 'app.ts -> `t.ts`/X#go().';

interface Case {
  readonly what: string;
  readonly files: Spec;
  readonly save: Save;
  /** The links to a `go` after the index, all gone after the save. */
  readonly links?: readonly string[];
  readonly answer?: Answer;
  /** Whom resolution-health names after the save: those whose links are gone, and the saved files. */
  readonly names: readonly string[];
}

const PYTHON: readonly Case[] = [
  {
    what: '1: the written return type of the imported function',
    files: PY,
    save: { 'lib.py': makes('Y') },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '3: only the body of a function with no written type',
    files: { ...PY, 'lib.py': 'from t import X, Y\n\n\ndef make():\n    return X()\n' },
    save: { 'lib.py': 'from t import X, Y\n\n\ndef make():\n    return Y()\n' },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '4: a file it reaches through another',
    files: { ...PY, 'low.py': makes('X'), 'lib.py': 'from low import make\n' },
    save: { 'low.py': makes('Y') },
    names: ['app.py', 'low.py'],
  },
  {
    what: '5: the target is in the file of the link itself',
    files: {
      'lib.py':
        "from typing import TypeVar\n\nA = TypeVar('A')\nB = TypeVar('B')\n\n\ndef pick(a: A, b: B) -> A:\n    return a\n",
      'app.py': `from lib import pick\n\n\n${T_PY}\n\n[pick(X(), Y())][0].go()\n`,
    },
    save: {
      'lib.py':
        "from typing import TypeVar\n\nA = TypeVar('A')\nB = TypeVar('B')\n\n\ndef pick(a: A, b: B) -> B:\n    return b\n",
    },
    answer: goesTo('`app.py`/X#go().', 'app.py'),
    links: ['app.py -> `app.py`/X#go().'],
    names: ['app.py', 'lib.py'],
  },
  {
    what: '6a: the type of an attribute',
    files: {
      ...PY,
      'lib.py': 'from t import X, Y\n\n\nclass Box:\n    x: X\n',
      'app.py': 'from lib import Box\n\n\n[Box()][0].x.go()\n',
    },
    save: { 'lib.py': 'from t import X, Y\n\n\nclass Box:\n    x: Y\n' },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '6b: the base of a class',
    files: {
      ...PY,
      'lib.py': 'from t import X, Y\n\n\nclass Box(X):\n    pass\n',
      'app.py': 'from lib import Box\n\n\n[Box()][0].go()\n',
    },
    save: { 'lib.py': 'from t import X, Y\n\n\nclass Box(Y):\n    pass\n' },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '6c: what __init__ gives an attribute',
    files: {
      ...PY,
      'lib.py':
        'from t import X, Y\n\n\nclass Box:\n    def __init__(self):\n        self.x = X()\n',
      'app.py': 'from lib import Box\n\n\n[Box()][0].x.go()\n',
    },
    save: {
      'lib.py':
        'from t import X, Y\n\n\nclass Box:\n    def __init__(self):\n        self.x = Y()\n',
    },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '7: a stub placed beside the module',
    files: PY,
    save: { 'lib.pyi': 'from t import Y\n\n\ndef make() -> Y: ...\n' },
    names: ['app.py', 'lib.pyi'],
  },
  {
    what: '7b: a stub that was there beside the module',
    files: { ...PY, 'lib.pyi': 'from t import X\n\n\ndef make() -> X: ...\n' },
    save: { 'lib.pyi': 'from t import Y\n\n\ndef make() -> Y: ...\n' },
    names: ['app.py', 'lib.pyi'],
  },
  {
    what: '7c: a file that only the stub imports',
    files: {
      ...PY,
      'lib.pyi': 'from low import Z\n\n\ndef make() -> Z: ...\n',
      'low.py': 'from t import X, Y\n\n\nclass Z(X):\n    pass\n',
    },
    save: { 'low.py': 'from t import X, Y\n\n\nclass Z(Y):\n    pass\n' },
    names: ['app.py', 'low.py'],
  },
  {
    what: '7d: the package of a module it imports',
    files: {
      't.py': T_PY,
      'pkg/__init__.py': makes('X'),
      'pkg/b.py': 'B = 1\n',
      'pkg/a.py': 'import pkg.b\n\n\n[pkg.make()][0].go()\n',
    },
    save: { 'pkg/__init__.py': makes('Y') },
    links: ['pkg/a.py -> `t.py`/X#go().'],
    names: ['pkg/__init__.py', 'pkg/a.py'],
  },
  {
    what: '9: a file it reaches through another is deleted',
    files: {
      ...PY,
      'low.py': makes('X'),
      'lib.py': 'import low\n\n\ndef make():\n    return low.make()\n',
    },
    save: { 'low.py': null },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '11: a module whose name is given to import_module',
    files: {
      ...PY,
      'app.py': 'from importlib import import_module\n\n\n[import_module("lib").make()][0].go()\n',
    },
    save: { 'lib.py': makes('Y') },
    names: ['app.py', 'lib.py'],
  },
  {
    what: '14a: the Python version of the project',
    files: { ...PY, 'pyproject.toml': '[project]\nname = "p"\nrequires-python = ">=3.10"\n' },
    save: { 'pyproject.toml': '[project]\nname = "p"\nrequires-python = ">=3.12"\n' },
    names: ['app.py'],
  },
  {
    what: "14b: ty's own configuration is created",
    files: PY,
    save: { 'ty.toml': '[environment]\npython-version = "3.12"\n' },
    names: ['app.py'],
  },
  {
    what: '14c: a __builtins__.pyi in the root is created',
    files: PY,
    save: { '__builtins__.pyi': 'def reveal() -> int: ...\n' },
    names: ['__builtins__.pyi', 'app.py'],
  },
];

const TYPESCRIPT: readonly Case[] = [
  {
    what: '2: the written return type of the imported function',
    files: TS,
    save: { 'lib.ts': makesTs('Y') },
    names: ['app.ts', 'lib.ts'],
  },
  {
    what: '8: a file placed over a folder it reaches through another',
    files: {
      ...TS,
      'low/index.ts': makesTs('X').replace('./t', '../t'),
      'lib.ts': "import { make as low } from './low';\nexport const make = () => low();\n",
    },
    save: { 'low.ts': makesTs('Y') },
    names: ['app.ts', 'lib.ts', 'low.ts'],
  },
  {
    what: '12: a file between them that does not parse whole',
    files: {
      ...TS,
      'low.ts': makesTs('X'),
      'lib.ts': "export { make } from './low';\nexport const broken = = ;\n",
    },
    save: { 'low.ts': makesTs('Y') },
    names: ['app.ts', 'low.ts'],
  },
  {
    what: '13a: a global declaration of a file nothing imports',
    files: {
      ...TS,
      'g.ts': "import type { X } from './t';\ndeclare global {\n  function make(): X;\n}\n",
      'app.ts': 'export {};\n[make()][0]!.go();\n',
    },
    save: { 'g.ts': "import type { Y } from './t';\ndeclare global {\n  function make(): Y;\n}\n" },
    names: ['app.ts', 'g.ts'],
  },
  {
    what: '13b: a declaration file',
    files: {
      ...TS,
      'types.d.ts': "import type { X } from './t';\nexport declare function make(): X;\n",
      'app.ts': "import { make } from './types';\n[make()][0]!.go();\n",
    },
    save: { 'types.d.ts': "import type { Y } from './t';\nexport declare function make(): Y;\n" },
    names: ['app.ts'],
  },
];

/** What a case shows: the links to a `go`, the files named, health's state, and whom a checker was asked about. */
async function outcomeOf(c: Case, answer: Answer) {
  const w = await watching(c.files, c.answer ?? answer);
  const before = { links: await goLinks(w), names: await named(w) };
  await w.save(c.save);
  const { state } = await health(w);
  return {
    before,
    after: { links: await goLinks(w), names: await named(w) },
    state,
    asked: w.asked,
  };
}

describe('a save takes back the answers of a checker that may rest on it (C-WATCH INV-36)', () => {
  it.each(PYTHON)('ty, $what', async (c) => {
    expect(await outcomeOf(c, X_PY)).toEqual({
      before: { links: c.links ?? [APP_LINK], names: {} },
      after: { links: [], names: { ty: c.names } },
      state: 'pass',
      // No checker is asked at a save.
      asked: [],
    });
  });

  it.each(TYPESCRIPT)('TypeScript, $what', async (c) => {
    expect(await outcomeOf(c, X_TS)).toEqual({
      before: { links: c.links ?? [APP_LINK_TS], names: {} },
      after: { links: [], names: { 'ts-checker': c.names } },
      state: 'pass',
      asked: [],
    });
  });

  it('21: an external answer of the checker is taken back too', async () => {
    const w = await watching(PY, (ref, _file, by) =>
      isGo(ref) ? { refId: ref.id, status: 'external', resolvedBy: by, confidence: 1 } : undefined,
    );
    const reasonOf = async (): Promise<unknown> => {
      const { nodes } = await w.memory.readAll();
      return nodes.find(({ id }) => id === 'file:app.py:CALL:$root:0')?.data?.['resolution_status'];
    };
    expect(await reasonOf()).toBe('external');
    await w.save({ 'lib.py': makes('Y') });
    expect(await reasonOf()).toBe('unresolved');
    expect(await named(w)).toEqual({ ty: ['app.py', 'lib.py'] });
  });

  it('10: a file that leads there and holds no answer of the checker is named, and not written', async () => {
    const w = await watching(PY, () => undefined);
    await w.save({ 'lib.py': makes('Y') });
    expect(await goLinks(w)).toEqual([]);
    expect(await named(w)).toEqual({ ty: ['app.py', 'lib.py'] });
    expect(JSON.stringify(w.ops)).not.toContain('file:app.py');
    expect(warnings(w)).toEqual([]);
  });
});

/** X#go of the caller's own language. */
const both: Answer = (ref, file, by) => (file.endsWith('.py') ? X_PY : X_TS)(ref, file, by);

describe('what a save leaves alone', () => {
  it('15: a file that does not lead to the saved one keeps its link, is not written and not named', async () => {
    const other = 'import t\n\n\n[t.X()][0].go()\n';
    const w = await watching({ ...PY, 'other.py': other }, X_PY);
    const link = 'other.py -> `t.py`/X#go().';
    expect(await goLinks(w)).toEqual([APP_LINK, link]);
    await w.save({ 'lib.py': makes('Y') });
    expect(await goLinks(w)).toEqual([link]);
    expect(await named(w)).toEqual({ ty: ['app.py', 'lib.py'] });
    expect(JSON.stringify(w.ops)).not.toContain('other.py');
  });

  it("14: a changed pyproject.toml leaves TypeScript's answers alone, a changed .d.ts Python's", async () => {
    const files = {
      ...PY,
      ...TS,
      'pyproject.toml': '[project]\nname = "p"\n',
      'd.d.ts': 'export {};\n',
    };
    const w = await watching(files, both);
    expect(await goLinks(w)).toEqual([APP_LINK, APP_LINK_TS]);
    await w.save({ 'pyproject.toml': '[project]\nname = "p"\nrequires-python = ">=3.12"\n' });
    expect(await goLinks(w)).toEqual([APP_LINK_TS]);
    expect(await named(w)).toEqual({ ty: ['app.py'] });
    await stop();

    const again = await watching(files, both);
    await again.save({ 'd.d.ts': 'export type D = string;\n' });
    expect(await goLinks(again)).toEqual([APP_LINK]);
    expect(await named(again)).toEqual({ 'ts-checker': ['app.ts'] });
  });

  it('20: with the checkers off a save that only changes a body writes its own file and says nothing', async () => {
    const files = { ...PY, 'lib.py': 'from t import X, Y\n\n\ndef make():\n    return 1\n' };
    const w = await watching(files, X_PY, { resolve: OFF });
    await w.save({ 'lib.py': 'from t import X, Y\n\n\ndef make():\n    return 2\n' });
    expect(JSON.stringify(w.ops)).not.toContain('app.py');
    expect(w.events.filter((e) => e.kind === 'batch' && e.cause === 'cascade')).toEqual([]);
    expect(warnings(w)).toEqual([]);
    expect((await health(w)).detail).not.toContain('checker');
  });
});

describe('after answers were taken back', () => {
  it('18: a save that puts the old text back does not bring the link back, and the file stays named', async () => {
    const w = await watching(PY, X_PY);
    await w.save({ 'lib.py': makes('Y') });
    await w.save({ 'lib.py': makes('X') });
    expect(await goLinks(w)).toEqual([]);
    expect(await named(w)).toEqual({ ty: ['app.py', 'lib.py'] });
  });

  it('19: the next index brings the answers back, and no file is named', async () => {
    const w = await watching(PY, X_PY);
    await w.save({ 'lib.py': makes('Y') });
    await stop();
    w.answerWith(goesTo('`t.py`/Y#go().', 't.py'));
    const session = await w.engine.connect(TARGET, { readOnly: false });
    const config = { root: w.root, resolve: FILL };
    await w.engine.index({ config, session, resumeFrom: null }, () => {}, never);
    expect(await goLinks(w)).toEqual(['app.py -> `t.py`/Y#go().']);
    expect(await named(w)).toEqual({});
  });

  it('16: with no time left the files are marked stale at once, and the drain takes their answers back', async () => {
    const three = ['a1.py', 'a2.py', 'a3.py'];
    const files = {
      't.py': T_PY,
      'lib.py': makes('X'),
      ...Object.fromEntries(three.map((p) => [p, APP_PY])),
    };
    const w = await watching(files, X_PY, { cascadeBudgetMs: 0 });
    expect(await goLinks(w)).toEqual(three.map((p) => `${p} -> \`t.py\`/X#go().`));
    await w.save({ 'lib.py': makes('Y') });
    const marks = w.ops.flatMap((op) => (op.kind === 'mark-stale' ? op.files : []));
    expect(marks).toEqual(three.map((file) => ({ file, stale_reason: 'file:lib.py' })));
    await until(
      () => w.ops.filter((op) => op.kind === 'replace-file').length >= 4,
      'the drain to write the three',
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await goLinks(w)).toEqual([]);
    expect(await named(w)).toEqual({ ty: [...three, 'lib.py'] });
    const { nodes } = await w.memory.readAll();
    const states = nodes
      .filter(({ id }) => /^file:[^:]+\.py$/.test(id))
      .map((n) => n.data?.['status']);
    expect(new Set(states)).toEqual(new Set(['ready']));
  });
});

/** What ready and each batch say of the files without a checker's answers. */
const counts = ({ events }: Watching): unknown[] =>
  events.flatMap((e) =>
    e.kind === 'ready' || (e.kind === 'batch' && e.cause !== 'cascade')
      ? [e.filesWithoutChecker]
      : [],
  );

describe('what the user is told', () => {
  it('21b: one warning in a watch, at the first save that takes answers back, with its number', async () => {
    const other = 'from low import make\n\n\n[make()][0].go()\n';
    const files = {
      ...PY,
      'low.py': makes('X'),
      'b1.py': other,
      'b2.py': other,
      'n.py': 'N = 1\n',
    };
    const w = await watching(files, X_PY);
    await w.save({ 'n.py': 'N = 2\n' });
    expect(warnings(w)).toEqual([]);
    await w.save({ 'lib.py': makes('Y') });
    expect(warnings(w)).toEqual([tookBack(1, 'lib.py')]);
    await w.save({ 'low.py': makes('Y') });
    expect(await goLinks(w)).toEqual([]);
    expect(warnings(w)).toEqual([tookBack(1, 'lib.py')]);
  });

  it('21b: the files whose own save cost them their answers are in the number', async () => {
    const w = await watching(PY, X_PY);
    await w.save({ 'app.py': `${APP_PY}# saved\n`, 'lib.py': makes('Y') });
    expect(warnings(w)).toEqual([tookBack(1, 'app.py')]);
  });

  it('21c: ready and every batch carry how many files are named; without a checker they carry none', async () => {
    const w = await watching({ ...PY, 'n.txt': 'n\n' }, X_PY);
    await w.save({ 'lib.py': makes('Y') });
    await w.save({ 'n.txt': 'm\n' });
    expect(counts(w)).toEqual([0, 2, 2]);
    await stop();
    const off = await watching(PY, X_PY, { resolve: OFF });
    await off.save({ 'lib.py': makes('Y') });
    expect(counts(off)).toEqual([undefined, undefined]);
  });

  it('21d: the text starts with the count and lists the first 20 paths; the state stays pass', async () => {
    const users = Array.from({ length: 24 }, (_, i) => `u${String(i).padStart(2, '0')}.py`);
    const files = {
      't.py': T_PY,
      'lib.py': makes('X'),
      ...Object.fromEntries(users.map((p) => [p, APP_PY])),
    };
    const w = await watching(files, X_PY);
    await w.save({ 'lib.py': makes('Y') });
    const { state, detail } = await health(w);
    expect(state).toBe('pass');
    // lib.py comes first: `l` is before `u`.
    const first = ['lib.py', ...users.slice(0, 19)].join(', ');
    expect(detail.startsWith(`25 file(s) hold no answers of the checker ty: ${first}, ...; `)).toBe(
      true,
    );
  });
});
