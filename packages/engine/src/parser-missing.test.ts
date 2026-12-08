// Controller decisions 257, 258 and 259 (sprint 89p): a parser that cannot load, or a file the code
// tier cannot extract, never yields a silently code-free graph. Each covered file the code tier did
// not extract is an error replace-file: its FILE row alone, status 'error' and error_reason `<code>:
// <message>`, plus `; remedy: <cpg doctor's parser remedy>` for a load failure (C-PARSE and C-STORE
// INV-26 amendments). In the watch such a file is codeless, as a deleted file is, so its importers
// re-resolve, and the watched store equals a fresh index under the same parser (C-WATCH INV-29).
// The parse service is injected (no file moves); expected values come from the decisions and the
// amended contracts, never from a run.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createParseService, type ParseErrorCode } from '@cpg/parse';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineDeps } from './engine';
import { createEngine } from './engine';
import type { IndexReport, StoreTarget, VerifyReport, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
/** cpg doctor's parser remedy (decision 199c; doctor.test.ts writes it the same way). */
const REMEDY = 'reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only';
const LOAD = 'cpg native parser on linux-x64: planted load failure';
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
/**
 * The extraction build every engine here is given unless a test's deps say otherwise (BMO-186,
 * C-STORE INV-30): each replace-file carries it, each FILE written holds it as extract_build.
 */
const BUILD = 'b'.repeat(64);
const withBuild = { extractBuild: () => Promise.resolve(BUILD) } satisfies EngineDeps;

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-parser-missing-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop
    await writeFile(abs, text);
  }
  return root;
}

/** The real parse service, whose parse answers `code` for every key in `failing` (live set). */
const failingFor =
  (
    failing: ReadonlySet<string>,
    code: ParseErrorCode,
    message: string,
  ): NonNullable<EngineDeps['createParseService']> =>
  (options) => {
    const service = createParseService(options);
    return {
      ...service,
      parse: (request) =>
        failing.has(request.key)
          ? Promise.resolve({ ok: false, error: { code, message } })
          : service.parse(request),
    };
  };
/** A parser that cannot load: every parse is runtime-unavailable (as with no addon). */
const unloadable = (keys: readonly string[]): NonNullable<EngineDeps['createParseService']> =>
  failingFor(new Set(keys), 'runtime-unavailable', LOAD);

/** The memory store an engine writes, recording every op. */
function recorded(memory: MemoryStore = createMemoryStore()) {
  const ops: WriteOp[] = [];
  const sink: MemoryStore = {
    ...memory,
    async write(op) {
      ops.push(op);
      return memory.write(op);
    },
  };
  return { memory, sink, ops };
}

async function indexWith(memory: MemoryStore, root: string, deps: EngineDeps = {}) {
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { ...withBuild, ...deps, memoryStore: memory },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  try {
    return await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  } finally {
    await session.close();
  }
}

async function payloadOf(memory: MemoryStore): Promise<GraphPayload> {
  await memory.open();
  try {
    return await memory.readAll();
  } finally {
    await memory.close();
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
async function freshIndex(root: string, deps: EngineDeps = {}): Promise<string[]> {
  const memory = createMemoryStore();
  await indexWith(memory, root, deps);
  return shapeOf(await payloadOf(memory));
}
/** The lines one graph has and the other lacks: `-` the first's, `+` the second's. */
function differences(ours: readonly string[], fresh: readonly string[]): string[] {
  const inFresh = new Set(fresh);
  const inOurs = new Set(ours);
  return [
    ...ours.filter((l) => !inFresh.has(l)).map((l) => `- ${l}`),
    ...fresh.filter((l) => !inOurs.has(l)).map((l) => `+ ${l}`),
  ];
}

const fileData = (g: GraphPayload, path: string): Readonly<Record<string, unknown>> | undefined =>
  g.nodes.find((n) => n.id === `file:${path}`)?.data;
/** The statuses of the CALLS and IMPORTS edges whose source is a node of `file`. */
function resolveStatuses(g: GraphPayload, file: string): unknown[] {
  const ofFile = new Set(g.nodes.filter((n) => n.data?.['file'] === file).map((n) => n.id));
  return g.edges
    .filter((e) => (e.type === 'CALLS' || e.type === 'IMPORTS') && ofFile.has(e.source))
    .map((e) => e.data?.['status']);
}

/** A FILE's `[status, error_reason, stale_reason]` (decision 264). */
const statusOf = (g: GraphPayload, path: string): unknown[] => {
  const data = fileData(g, path) ?? {};
  return [data['status'], data['error_reason'], data['stale_reason']];
};

const A = 'def f():\n    return 1\n';
const B = 'from a import f\n\nf()\n';
const C = 'export const c = 1;\n';
/** a.py importing c.py's g, its body numbered so each save changes its bytes. */
const aText = (n: number): string =>
  `from c import g\n\n\ndef f():\n    return g() + ${String(n)}\n`;

describe('index with a parser that cannot load (decision 258.3)', () => {
  it('every covered FILE says error and why, no code is invented, and each language is warned once with the remedy', async () => {
    const root = await tree({ 'src/a.py': A, 'src/b.py': B, 'src/c.ts': C, 'notes.txt': 'x' });
    const r = recorded();
    const report: IndexReport = await indexWith(r.sink, root, {
      createParseService: unloadable(['src/a.py', 'src/b.py', 'src/c.ts']),
    });
    const reason = `runtime-unavailable: ${LOAD}; remedy: ${REMEDY}`;
    const errorRow = (path: string) => [
      { label: 'FILE', key: path, properties: { status: 'error', error_reason: reason } },
    ];
    expect(
      r.ops.map((op) =>
        op.kind === 'replace-file'
          ? [op.file, op.revision_id, op.build, op.nodes, op.edges]
          : op.kind,
      ),
    ).toEqual([
      'merge-filesystem',
      ['src/a.py', sha256(A), BUILD, errorRow('src/a.py'), []],
      ['src/b.py', sha256(B), BUILD, errorRow('src/b.py'), []],
      ['src/c.ts', sha256(C), BUILD, errorRow('src/c.ts'), []],
    ]);
    expect(report.warnings).toEqual([
      `code tier: 2 python files at the FILE tier only (runtime-unavailable): src/a.py: ${LOAD}; remedy: ${REMEDY}`,
      `code tier: 1 typescript file at the FILE tier only (runtime-unavailable): src/c.ts: ${LOAD}; remedy: ${REMEDY}`,
    ]);
    expect(report.files.map((f) => [f.path, f.nodes, f.edges])).toEqual([
      ['src/a.py', 0, 0],
      ['src/b.py', 0, 0],
      ['src/c.ts', 0, 0],
    ]);
    // Round two (reviews A, B): merge-filesystem's rows ('.', 'src', four FILEs; five HAS_ENTRY),
    // then one FILE row per error replace-file, each receipt counted.
    expect([report.nodesWritten, report.edgesWritten]).toEqual([9, 5]);
    const g = await payloadOf(r.memory);
    expect(g.nodes.filter((n) => n.type !== 'DIRECTORY' && n.type !== 'FILE')).toEqual([]);
    expect(fileData(g, 'src/a.py')).toEqual({
      path: 'src/a.py',
      name: 'a.py',
      language: 'python',
      content_hash: sha256(A),
      revision_id: sha256(A),
      status: 'error',
      error_reason: reason,
      version: 1,
      extract_build: BUILD,
    });
  });

  // Round two (reviews A, B): the dry run writes the same ops to the NullGraphStore and counts them.
  it('a dry run counts the same error replace-files and says the same', async () => {
    const root = await tree({ 'src/a.py': A, 'src/b.py': B, 'src/c.ts': C, 'notes.txt': 'x' });
    const engine = createEngine(
      { version: '0', consumers: HEADLESS },
      { createParseService: unloadable(['src/a.py', 'src/b.py', 'src/c.ts']) },
    );
    const report = await engine.index(
      { config: { root }, session: null, resumeFrom: null },
      noop,
      never,
    );
    expect([report.dryRun, report.nodesWritten, report.edgesWritten]).toEqual([true, 9, 5]);
    expect(report.warnings.map((w) => w.endsWith(`; remedy: ${REMEDY}`))).toEqual([true, true]);
  });

  // Round two (reviews A, B): a failed file before an extracted one, so the order is the walk's.
  it('each failed file is written in its place among the replace-files, in walk order, with the next write seq', async () => {
    const root = await tree({ 'a.py': A, 'b.py': B, 'c.py': 'c = 1\n' });
    const r = recorded();
    await indexWith(r.sink, root, {
      createParseService: failingFor(new Set(['a.py', 'c.py']), 'no-tree', 'planted'),
    });
    const replaces = r.ops.flatMap((op) => (op.kind === 'replace-file' ? [op] : []));
    const isError = (op: (typeof replaces)[number]): boolean =>
      op.nodes.length === 1 && op.nodes[0]?.label === 'FILE';
    expect(replaces.map((op) => [op.file, isError(op)])).toEqual([
      ['a.py', true],
      ['b.py', false],
      ['c.py', true],
    ]);
    const seqs = replaces.map((op) => op.seq);
    expect(seqs.slice(1).map((seq, i) => seq > (seqs[i] ?? seq))).toEqual([true, true]);
  });

  it('the parser comes back at the same bytes: every FILE is ready with no error_reason, and the graph equals a fresh index', async () => {
    const root = await tree({ 'src/a.py': A, 'src/b.py': B, 'src/c.ts': C });
    const memory = createMemoryStore();
    await indexWith(memory, root, {
      createParseService: unloadable(['src/a.py', 'src/b.py', 'src/c.ts']),
    });
    const report = await indexWith(memory, root);
    expect(report.warnings).toEqual([]);
    const g = await payloadOf(memory);
    expect(
      ['src/a.py', 'src/b.py', 'src/c.ts'].map((p) => [
        fileData(g, p)?.['status'],
        fileData(g, p)?.['error_reason'],
        fileData(g, p)?.['version'],
      ]),
    ).toEqual([
      ['ready', undefined, 2],
      ['ready', undefined, 2],
      ['ready', undefined, 2],
    ]);
    expect(g.nodes.some((n) => n.id === 'file:src/a.py:MODULE:$root')).toBe(true);
    expect(differences(shapeOf(g), await freshIndex(root))).toEqual([]);
  });
});

// ── the watch (C-WATCH amendment, decisions 258, 259) ──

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

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;

/**
 * `budget` is the request's cascadeBudgetMs (decision 264): by default one no save here reaches, so
 * a save resolves its whole cascade, as before the budget.
 */
async function watched(root: string, deps: EngineDeps, budget = 60_000) {
  const memory = createMemoryStore();
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { ...withBuild, ...deps, memoryStore: memory, watchBackend: backend },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  // MemoryStore's readAll copies the graph before its first await: the store as each batch emitted.
  const states = new Map<WatchEvent, Promise<GraphPayload>>();
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: budget }, session },
      (e) => {
        events.push(e);
        if (e.kind === 'batch') states.set(e, memory.readAll());
      },
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = (): BatchEvent[] => events.filter((e): e is BatchEvent => e.kind === 'batch');
  /**
   * Writes `text` to `path` and fires one event for it; resolves on the batch's own event (decision
   * 264: never the cascade event that may follow it).
   */
  async function save(
    path: string,
    text: string,
    kind: RawWatchEvent['kind'],
  ): Promise<BatchEvent> {
    await writeFile(join(root, path), text);
    const before = batches().length;
    backend.fire({ kind, path: join(root, path), entry: 'file', observedAt: Date.now() });
    const own = (): BatchEvent | undefined =>
      batches()
        .slice(before)
        .find((e) => e.cause !== 'cascade');
    await until(() => own() !== undefined, `a batch for ${path}`);
    const batch = own();
    if (batch === undefined) throw new Error('no batch');
    return batch;
  }
  const verify = async (): Promise<VerifyReport> => engine.verify(session, { root }, null);
  /** Until no FILE is stale: the drain is done. */
  async function drained(): Promise<void> {
    const deadline = Date.now() + 20_000;
    // oxlint-disable-next-line no-await-in-loop -- polling the watch
    while ((await memory.readAll()).nodes.some((n) => n.data?.['status'] === 'stale')) {
      if (Date.now() > deadline) throw new Error('the drain did not finish');
      // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  const stateAt = (e: WatchEvent): Promise<GraphPayload> =>
    states.get(e) ?? Promise.reject(new Error('no state for that event'));
  return { memory, events, save, verify, drained, stateAt, graph: async () => memory.readAll() };
}

describe('watch with a parser that cannot load, or a file it cannot parse (decision 258)', () => {
  it('a parser that cannot load: ready says so once with the remedy; a created file says error, with no code delta and no second warning', async () => {
    const root = await tree({ 'a.py': A });
    const w = await watched(root, { createParseService: unloadable(['a.py', 'b.py']) });
    const ready = w.events.find((e) => e.kind === 'ready');
    expect(ready?.kind === 'ready' ? ready.report.warnings : undefined).toEqual([
      `code tier: 1 python file at the FILE tier only (runtime-unavailable): a.py: ${LOAD}; remedy: ${REMEDY}`,
    ]);
    const batch = await w.save('b.py', B, 'created');
    expect(batch.deltas.map((d) => [d.file, d.producer])).toEqual([['b.py', 'filesystem']]);
    expect(fileData(await w.graph(), 'b.py')).toMatchObject({
      revision_id: sha256(B),
      status: 'error',
      error_reason: `runtime-unavailable: ${LOAD}; remedy: ${REMEDY}`,
    });
    expect(w.events.filter((e) => e.kind === 'warning')).toEqual([]);
    // Sabotage gap (sprint 89p): b.py's error replace-file is the batch's last code-tier write, so
    // the batch records its resolve pass through that seq (watch step 5) and nothing lags.
    const health = (await w.verify()).checks.find((c) => c.id === 'resolution-health');
    expect(health?.state).toBe('pass');
  });

  // Round two (reviews A, B): a.py itself imports c.py, so it holds reads; saving c.py while a.py is
  // codeless must neither cascade into a.py nor fail the pass (C-WATCH: forgotten from the held reads).
  it('a held file another imports fails to parse, its own import changes, then it parses again: the watch equals a fresh index under the same parser each time', async () => {
    const root = await tree({ 'c.py': 'def g():\n    return 0\n', 'a.py': aText(1), 'b.py': B });
    const failing = new Set<string>();
    const deps: EngineDeps = { createParseService: failingFor(failing, 'no-tree', 'planted') };
    const w = await watched(root, deps);
    // Anti-vacuity: b.py reaches a.py's f, and a.py reaches c.py's g, while a.py parses.
    const g0 = await w.graph();
    expect([resolveStatuses(g0, 'b.py'), resolveStatuses(g0, 'a.py')]).toEqual([
      expect.arrayContaining(['resolved']),
      expect.arrayContaining(['resolved']),
    ]);

    failing.add('a.py');
    const broken = await w.save('a.py', aText(2), 'changed');
    expect(broken.deltas.some((d) => d.file === 'a.py' && d.removedNodeIds.length > 0)).toBe(true);
    const g1 = await w.graph();
    expect(fileData(g1, 'a.py')).toMatchObject({
      status: 'error',
      error_reason: 'no-tree: planted',
    });
    expect(g1.nodes.filter((n) => n.data?.['file'] === 'a.py')).toEqual([]);
    expect(resolveStatuses(g1, 'b.py')).not.toContain('resolved');
    expect(differences(shapeOf(g1), await freshIndex(root, deps))).toEqual([]);

    // c.py renames g: the answer a.py read before it failed changes.
    await w.save('c.py', 'def h():\n    return 0\n', 'changed');
    expect(fileData(await w.graph(), 'a.py')?.['status']).toBe('error');
    expect(differences(shapeOf(await w.graph()), await freshIndex(root, deps))).toEqual([]);
    expect(w.events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []))).toEqual([
      'code tier: 1 python file at the FILE tier only (no-tree): a.py: planted',
    ]);

    failing.delete('a.py');
    await w.save('a.py', aText(3), 'changed');
    const g2 = await w.graph();
    expect(fileData(g2, 'a.py')?.['status']).toBe('ready');
    expect(fileData(g2, 'a.py')).not.toHaveProperty('error_reason');
    expect(resolveStatuses(g2, 'b.py')).toContain('resolved');
    expect(differences(shapeOf(g2), await freshIndex(root, deps))).toEqual([]);
  });

  // Controller decision 264 (C-WATCH INV-34): a budget of 0 marks every cascade file stale, and
  // error wins: a file the code tier failed is not held, so no cascade reaches it.
  it('error wins over stale: an error FILE is never marked while a reader beside it is, and the watch drains to a fresh index each time', async () => {
    const D = 'from c import g\n\ng()\n';
    const root = await tree({
      'c.py': 'def g():\n    return 0\n',
      'a.py': aText(1),
      'b.py': B,
      'd.py': D,
    });
    const failing = new Set<string>();
    const deps: EngineDeps = { createParseService: failingFor(failing, 'no-tree', 'planted') };
    const w = await watched(root, deps, 0);

    // a.py fails: it is CODELESS, an origin; b.py, which imports f from it, goes stale.
    failing.add('a.py');
    const g1 = await w.stateAt(await w.save('a.py', aText(2), 'changed'));
    expect(['a.py', 'b.py', 'c.py', 'd.py'].map((path) => statusOf(g1, path))).toEqual([
      ['error', 'no-tree: planted', undefined],
      ['stale', undefined, 'file:a.py'],
      ['ready', undefined, undefined],
      ['ready', undefined, undefined],
    ]);
    await w.drained();
    expect(differences(shapeOf(await w.graph()), await freshIndex(root, deps))).toEqual([]);

    // c.py renames g: a.py read it before it failed, d.py reads it now. Only d.py is marked.
    const g2 = await w.stateAt(await w.save('c.py', 'def h():\n    return 0\n', 'changed'));
    expect(['a.py', 'b.py', 'c.py', 'd.py'].map((path) => statusOf(g2, path))).toEqual([
      ['error', 'no-tree: planted', undefined],
      ['ready', undefined, undefined],
      ['ready', undefined, undefined],
      ['stale', undefined, 'file:c.py'],
    ]);
    await w.drained();
    expect(differences(shapeOf(await w.graph()), await freshIndex(root, deps))).toEqual([]);

    // a.py parses again: ready at once, and b.py stale until the drain re-resolves it.
    failing.delete('a.py');
    const g3 = await w.stateAt(await w.save('a.py', aText(3), 'changed'));
    expect(['a.py', 'b.py'].map((path) => statusOf(g3, path))).toEqual([
      ['ready', undefined, undefined],
      ['stale', undefined, 'file:a.py'],
    ]);
    await w.drained();
    const g4 = await w.graph();
    expect(statusOf(g4, 'b.py')).toEqual(['ready', undefined, undefined]);
    expect(resolveStatuses(g4, 'b.py')).toContain('resolved');
    expect(differences(shapeOf(g4), await freshIndex(root, deps))).toEqual([]);
  });
});
