// Sprint 93b (controller decision 315): (a) a call of a name the try body's import leaves unbound
// (its module is not in the graph) and an `except ImportError:` def or class binds is ambiguous to
// that fallback, confidence 0.5, by python-path, replacing the extractor's I11 edge (decision 123's
// same-pair rule); a fallback assignment and a try import the workspace resolves keep today's answer.
// (b) several import sites binding H that all denote one module file are that module (decision 278
// step 2 widened). Expected values from decision 315, C-RESOLVE and decision 138 (the held-file
// probe), written down by hand; nothing is captured from running the code under test.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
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
  const root = await mkdtemp(join(tmpdir(), 'cpg-fallback-calls-'));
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
    .map(
      (e) =>
        `${String(e.type)} ${e.source} -> ${e.target} ${String(e.data?.['status'])} ${JSON.stringify(e.data?.['resolvedBy'] ?? 'extractor')} ${JSON.stringify(e.data?.['confidence'] ?? '-')}`,
    )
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

const call = (file: string, scope: string, n: number) => `file:${file}:CALL:${scope}:${String(n)}`;
const callsOnly = async (memory: MemoryStore) =>
  (await resolveEdges(memory)).filter((e) => e.startsWith('CALLS '));

// locale.py's shape (stop-list 234): the try body imports a C module the graph does not hold.
const LC = [
  'try:',
  '    from _locale import getencoding',
  'except ImportError:',
  '    def getencoding():',
  "        return 'utf-8'",
  '',
  '',
  'def preferred():',
  '    return getencoding()',
  '',
].join('\n');
const CL = [
  'try:',
  '    from _c import Box',
  'except ImportError:',
  '    class Box:',
  '        pass',
  '',
  '',
  'def make():',
  '    return Box()',
  '',
].join('\n');
// quopri.py's shape: the fallback is an assignment, and the call is guarded by it.
const QP = [
  'try:',
  '    from _c import a2b',
  'except ImportError:',
  '    a2b = None',
  '',
  '',
  'def dec(data):',
  '    if a2b:',
  '        return a2b(data)',
  '',
].join('\n');
const LC2 = LC.replace('from _locale import getencoding', 'from fast import getencoding');
const FAST = "def getencoding():\n    return 'x'\n";

describe('a call the try import leaves unbound and a fallback def binds (decision 315 a)', () => {
  it('the fallback def: one CALLS edge, ambiguous, by python-path, 0.5 (the I11 edge replaced)', async () => {
    const built = await indexed(await tree({ 'lc.py': LC }));
    expect(await callsOnly(built.memory)).toEqual([
      `CALLS ${call('lc.py', 'preferred', 0)} -> \`lc.py\`/getencoding(). ambiguous "python-path" 0.5`,
    ]);
  });

  it('a fallback class: the same, to the class', async () => {
    const built = await indexed(await tree({ 'cl.py': CL }));
    expect(await callsOnly(built.memory)).toEqual([
      `CALLS ${call('cl.py', 'make', 0)} -> \`cl.py\`/Box# ambiguous "python-path" 0.5`,
    ]);
  });

  it('a fallback assignment: no CALLS edge; the call carries unresolved no-definition, as today', async () => {
    const built = await indexed(await tree({ 'qp.py': QP }));
    expect(await callsOnly(built.memory)).toEqual([]);
    expect(await carrier(built.memory, call('qp.py', 'dec', 0))).toEqual({
      resolution_status: 'unresolved',
      resolution_reason: 'no-definition',
    });
  });

  it('the try import resolves in the workspace: the call is resolved to it, as today', async () => {
    const built = await indexed(await tree({ 'lc2.py': LC2, 'fast.py': FAST }));
    expect(await callsOnly(built.memory)).toEqual([
      `CALLS ${call('lc2.py', 'preferred', 0)} -> \`fast.py\`/getencoding(). resolved "python-path" 0.8`,
    ]);
  });

  it('the ambiguous call writes no carrier (its answer is its edge)', async () => {
    const built = await indexed(await tree({ 'lc.py': LC }));
    expect(await carrier(built.memory, call('lc.py', 'preferred', 0))).toEqual({});
  });

  it('resolution-health passes', async () => {
    const root = await tree({ 'lc.py': LC, 'cl.py': CL, 'qp.py': QP });
    const built = await indexed(root);
    expect((await health(built, root)).state).toBe('pass');
  });
});

describe('a dotted call after a rebinding to the same package (decision 315 b)', () => {
  it('import a.b, then from pkg import a (pkg imports a.b): a.b.f() links to a/b.py f', async () => {
    const built = await indexed(
      await tree({
        'a/__init__.py': 'def top():\n    pass\n',
        'a/b.py': 'def f():\n    pass\n',
        'pkg/__init__.py': 'import a.b\n',
        'main.py': 'import a.b\nfrom pkg import a\n\n\ndef run():\n    a.b.f()\n',
      }),
    );
    expect(await callsOnly(built.memory)).toEqual([
      `CALLS ${call('main.py', 'run', 0)} -> \`a/b.py\`/f(). resolved "python-path" 0.8`,
    ]);
  });

  it('from pkg import a alone (no import of a.b in this file): no edge, as today', async () => {
    const built = await indexed(
      await tree({
        'a/__init__.py': 'def top():\n    pass\n',
        'a/b.py': 'def f():\n    pass\n',
        'pkg/__init__.py': 'import a.b\n',
        'main.py': 'from pkg import a\n\n\ndef run():\n    a.b.f()\n',
      }),
    );
    expect(await callsOnly(built.memory)).toEqual([]);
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

describe('watch: the call follows its try target away and back (decision 315 a)', () => {
  it('fast.py deleted: the call is ambiguous to the fallback def; created again: resolved to fast.py', async () => {
    const root = await tree({ 'lc2.py': LC2, 'fast.py': FAST });
    const w = await watching(root);
    const RESOLVED = [
      `CALLS ${call('lc2.py', 'preferred', 0)} -> \`fast.py\`/getencoding(). resolved "python-path" 0.8`,
    ];
    expect(await callsOnly(w.memory)).toEqual(RESOLVED);

    await w.remove('fast.py');
    expect(await callsOnly(w.memory)).toEqual([
      `CALLS ${call('lc2.py', 'preferred', 0)} -> \`lc2.py\`/getencoding(). ambiguous "python-path" 0.5`,
    ]);

    await w.create('fast.py', FAST);
    expect(await callsOnly(w.memory)).toEqual(RESOLVED);
  });
});
