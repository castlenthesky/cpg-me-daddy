// Sprint 93a (controller decisions 303, 305): a Python whole-module import writes its IMPORTS edge.
// python-path answers `import m`, `import a.b`, `import a.b as x` and `from pkg import m` (m a
// submodule pkg's __init__ does not bind) resolved, target the module's own SYMBOL `<file>`/, the
// SYMBOL its MODULE DEFINES; the module the statement names (303 (a): `import a.b` is a/b.py). At a
// re-export hop an unaliased dotted binding is its first part (305 B). A call or base never lands on
// a module. Expected values come from those rules, C-RESOLVE INV-28 (the IMPORT carrier), decision
// 278 (dotted calls through a module), decision 138 (the held-file probe) and import-cycle's
// message rule, written down by hand; nothing is captured from running the code under test.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { importsModuleEdges, indexGraph } from './analyze/graph';
import { importCycles } from './analyze/import-cycle';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { createEngine, type EngineDeps } from './engine';
import type { CheckResult, CpgEngine, IndexConfig, StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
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
  const root = await mkdtemp(join(tmpdir(), 'cpg-module-import-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

interface Built {
  readonly engine: CpgEngine;
  readonly memory: MemoryStore;
}

function build(deps: Partial<EngineDeps> = {}): Built {
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, ...deps },
  );
  return { engine, memory };
}

async function indexed(root: string, built: Built = build(), config: Partial<IndexConfig> = {}) {
  const session = await built.engine.connect(TARGET, { readOnly: false });
  const report = await built.engine.index(
    { config: { root, ...config }, session, resumeFrom: null },
    noop,
    never,
  );
  return { ...built, report };
}

async function health(built: { readonly engine: CpgEngine }, root: string): Promise<CheckResult> {
  const session = await built.engine.connect(TARGET, { readOnly: true });
  const report = await built.engine.verify(session, { root }, null);
  const row = report.checks.find((c) => c.id === 'resolution-health');
  if (row === undefined) throw new Error('no resolution-health row');
  return row;
}

const RESOLUTION = new Set(['CALLS', 'IMPORTS', 'INHERITS_FROM']);
/** `<type> <source> -> <target> <status>` for every resolve edge the store holds, sorted. */
async function resolveEdges(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => `${String(e.type)} ${e.source} -> ${e.target} ${String(e.data?.['status'])}`)
    .toSorted();
}

const CARRIER = [
  'target_symbol',
  'resolution_status',
  'resolution_reason',
  'target_module',
] as const;
/** An IMPORT's INV-28 lists, only those it holds. */
async function carrier(memory: MemoryStore, id: string): Promise<Record<string, unknown>> {
  const { nodes } = await memory.readAll();
  const node = nodes.find((n) => n.id === id);
  if (node === undefined) throw new Error(`no node ${id}`);
  return Object.fromEntries(
    CARRIER.filter((k) => node.data?.[k] !== undefined).map((k) => [k, node.data?.[k]]),
  );
}

const imp = (file: string, n: number) => `file:${file}:IMPORT:$root:${String(n)}`;
const call = (file: string, n: number) => `file:${file}:CALL:$root:${String(n)}`;
const M = '`pkg/m.py`/';
const SOLO = '`solo.py`/';
const CALLER = '`pkg/m.py`/caller().';

// main.py's IMPORTs are numbered in source order; its CALLs per scope in pre-order (one call each).
const WS = {
  'pkg/__init__.py': 'def init_f():\n    pass\n',
  'pkg/m.py': 'def caller():\n    pass\n',
  'solo.py': 'def solo():\n    pass\n',
  'main.py': [
    'import pkg.m',
    'import pkg.m as x',
    'import solo',
    'import os, solo',
    'from pkg import m',
    'pkg.m.caller()',
    'x.caller()',
    'solo.solo()',
    'm.caller()',
    'solo()',
    '',
  ].join('\n'),
};

// IMPORTs 0, 1 and 4 name pkg/m.py; 2 and site 1 of 3 name solo.py; site 0 of 3 (os) is not in the
// graph. Decision 278 links calls 0 to 3 through those modules; `solo()` (call 4) calls a module and
// writes nothing.
const WS_EDGES = [
  `CALLS ${call('main.py', 0)} -> ${CALLER} resolved`,
  `CALLS ${call('main.py', 1)} -> ${CALLER} resolved`,
  `CALLS ${call('main.py', 2)} -> \`solo.py\`/solo(). resolved`,
  `CALLS ${call('main.py', 3)} -> ${CALLER} resolved`,
  `IMPORTS ${imp('main.py', 0)} -> ${M} resolved`,
  `IMPORTS ${imp('main.py', 1)} -> ${M} resolved`,
  `IMPORTS ${imp('main.py', 2)} -> ${SOLO} resolved`,
  `IMPORTS ${imp('main.py', 3)} -> ${SOLO} resolved`,
  `IMPORTS ${imp('main.py', 4)} -> ${M} resolved`,
].toSorted();

describe('an index writes a whole-module import its IMPORTS edge (decision 303)', () => {
  it('each whole-module and submodule import: one resolved edge to the module it names', async () => {
    const root = await tree(WS);
    const built = await indexed(root);
    expect(await resolveEdges(built.memory)).toEqual(WS_EDGES);
  });

  it("the edge's target is the SYMBOL the module's MODULE DEFINES", async () => {
    const root = await tree(WS);
    const built = await indexed(root);
    const { edges } = await built.memory.readAll();
    const defines = edges
      .filter((e) => e.type === 'DEFINES' && (e.target === M || e.target === SOLO))
      .map((e) => `${e.source} -> ${e.target}`)
      .toSorted();
    expect(defines).toEqual([
      `file:pkg/m.py:MODULE:$root -> ${M}`,
      `file:solo.py:MODULE:$root -> ${SOLO}`,
    ]);
  });

  it('INV-28: an edge-writing site has its fqn in target_symbol and no other list', async () => {
    const root = await tree(WS);
    const built = await indexed(root);
    expect(await carrier(built.memory, imp('main.py', 0))).toEqual({ target_symbol: [M] });
    expect(await carrier(built.memory, imp('main.py', 1))).toEqual({ target_symbol: [M] });
    expect(await carrier(built.memory, imp('main.py', 4))).toEqual({ target_symbol: [M] });
  });

  it('INV-28: beside a site that is not found, the edge-writing site is the empty entries', async () => {
    const root = await tree(WS);
    const built = await indexed(root);
    expect(await carrier(built.memory, imp('main.py', 3))).toEqual({
      target_symbol: ['', SOLO],
      resolution_status: ['unresolved', ''],
      resolution_reason: ['module-not-found', ''],
      target_module: ['', ''],
    });
  });

  it('resolution-health passes: every module target has its DEFINES', async () => {
    const root = await tree(WS);
    const built = await indexed(root);
    expect((await health(built, root)).state).toBe('pass');
  });

  it('a package whose __init__ binds the name: the binding, not the submodule', async () => {
    const root = await tree({
      'pkg/__init__.py': 'def m():\n    pass\n',
      'pkg/m.py': 'def caller():\n    pass\n',
      'main.py': 'from pkg import m\n',
    });
    const built = await indexed(root);
    expect(await resolveEdges(built.memory)).toEqual([
      `IMPORTS ${imp('main.py', 0)} -> \`pkg/__init__.py\`/m(). resolved`,
    ]);
  });

  // Round two (review B7): an assignment and a class bind the name too (303 Q1).
  it.each([
    ['an assignment', 'm = 1\n', '`pkg/__init__.py`/m.'],
    ['a class', 'class m:\n    pass\n', '`pkg/__init__.py`/m#'],
  ])('a package whose __init__ binds the name by %s: the binding', async (_l, init, target) => {
    const root = await tree({
      'pkg/__init__.py': init,
      'pkg/m.py': 'def caller():\n    pass\n',
      'main.py': 'from pkg import m\n',
    });
    const built = await indexed(root);
    expect(await resolveEdges(built.memory)).toEqual([
      `IMPORTS ${imp('main.py', 0)} -> ${target} resolved`,
    ]);
  });

  it('a re-export hop through `import a.b`: package a, never a/b.py (decision 305 B)', async () => {
    const root = await tree({
      'a/__init__.py': 'def top():\n    pass\n',
      'a/b.py': 'def leaf():\n    pass\n',
      'hub/__init__.py': 'import a.b\nimport a.b as ab\n',
      'main.py': 'from hub import a\nfrom hub import ab\n',
    });
    const built = await indexed(root);
    expect((await resolveEdges(built.memory)).filter((e) => e.includes(':main.py:'))).toEqual([
      `IMPORTS ${imp('main.py', 0)} -> \`a/__init__.py\`/ resolved`,
      `IMPORTS ${imp('main.py', 1)} -> \`a/b.py\`/ resolved`,
    ]);
    // hub's own sites are the modules they name (303 (a)): both a/b.py.
    expect(
      (await resolveEdges(built.memory)).filter((e) => e.includes(':hub/__init__.py:')),
    ).toEqual([
      `IMPORTS ${imp('hub/__init__.py', 0)} -> \`a/b.py\`/ resolved`,
      `IMPORTS ${imp('hub/__init__.py', 1)} -> \`a/b.py\`/ resolved`,
    ]);
  });
});

describe('analyze reads the new edges (import-cycle, the module graph)', () => {
  const CYCLE = { 'a.py': 'import b\n', 'b.py': 'import a\n' };

  it('a whole-module import is a module edge from its IMPORTS edge alone, the carrier option off', async () => {
    const root = await tree(CYCLE);
    const built = await indexed(root);
    const index = indexGraph(await built.memory.readAll());
    const { edges, skipped } = importsModuleEdges(index, 'module-level');
    expect(edges.map((e) => `${e.from} -> ${e.to} via ${e.via}`).toSorted()).toEqual([
      `file:a.py:MODULE:$root -> file:b.py:MODULE:$root via ${imp('a.py', 0)}`,
      `file:b.py:MODULE:$root -> file:a.py:MODULE:$root via ${imp('b.py', 0)}`,
    ]);
    expect(skipped).toEqual({});
  });

  it("import-cycle: the same one finding as through the carrier, at a.py's IMPORT", async () => {
    const root = await tree(CYCLE);
    const built = await indexed(root);
    const outcome = importCycles(await built.memory.readAll(), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => `${f.file} ${f.message} ${f.nodeIds[0]}`)).toEqual([
      `a.py import cycle: a.py -> b.py -> a.py ${imp('a.py', 0)}`,
    ]);
    expect(outcome.skipped).toEqual({ IMPORTS: {} });
  });
});

// ── watch: the held-file probe (decision 138) re-resolves an importer when its module goes ──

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

async function watching(root: string) {
  const backend = fakeBackend();
  const built = build({ watchBackend: backend });
  const session = await built.engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    built.engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = () => events.filter((e): e is BatchEvent => e.kind === 'batch');
  const fire = async (kind: 'created' | 'deleted', path: string): Promise<void> => {
    const before = batches().length;
    backend.fire({ kind, path: join(root, path), entry: 'file', observedAt: Date.now() });
    await until(
      () =>
        batches()
          .slice(before)
          .some((e) => e.cause !== 'cascade'),
      'the batch',
    );
    // Let a cascade event that follows it land.
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  const remove = async (path: string): Promise<void> => {
    await rm(join(root, path));
    await fire('deleted', path);
  };
  const create = async (path: string, text: string): Promise<void> => {
    await put(root, { [path]: text });
    await fire('created', path);
  };
  return { ...built, remove, create };
}

describe('watch: an importer follows its module away and back', () => {
  const SMALL = {
    'pkg/__init__.py': '',
    'pkg/m.py': 'def caller():\n    pass\n',
    'main.py': 'import pkg.m\nfrom pkg import m\n',
  };
  const HELD = [
    `IMPORTS ${imp('main.py', 0)} -> ${M} resolved`,
    `IMPORTS ${imp('main.py', 1)} -> ${M} resolved`,
  ];

  it('pkg/m.py deleted: main.py loses both edges, its carrier says why; created again: they return', async () => {
    const root = await tree(SMALL);
    const w = await watching(root);
    expect(await resolveEdges(w.memory)).toEqual(HELD);

    await w.remove('pkg/m.py');
    expect(await resolveEdges(w.memory)).toEqual([]);
    // `import pkg.m`: no module pkg.m; `from pkg import m`: __init__ binds no m and has no submodule
    // m, so name-not-exported in pkg/__init__.py (its module, decision 148).
    expect(await carrier(w.memory, imp('main.py', 0))).toEqual({
      target_symbol: [''],
      resolution_status: ['unresolved'],
      resolution_reason: ['module-not-found'],
      target_module: [''],
    });
    expect(await carrier(w.memory, imp('main.py', 1))).toEqual({
      target_symbol: [''],
      resolution_status: ['unresolved'],
      resolution_reason: ['name-not-exported'],
      target_module: ['pkg/__init__.py'],
    });

    await w.create('pkg/m.py', 'def caller():\n    pass\n');
    expect(await resolveEdges(w.memory)).toEqual(HELD);
    expect(await carrier(w.memory, imp('main.py', 0))).toEqual({ target_symbol: [M] });
  });
});
