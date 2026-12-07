// BMO-176 (controller decision 340, C2 Q1 and Q3): a file whose parse passes its budget is an error
// FILE, as every per-file parse failure is (decision 258): status 'error', error_reason `timeout: the
// <language> parse passed its 1000 ms budget`, no code and no syntax_error (C-STORE INV-26). The index
// goes on, the next file parses fresh and is ready, and IndexedFile.errorReason names it. In the watch
// a timeout is not sticky: the next save parses the file again. Watch meets its 2 s per save (C-WATCH
// budget_boundary T2_T3; BMO-176's done-when). Expected values come from the C-PARSE and C-CLI
// amendments and C2, never from a run. HANG is tree-sitter#5997's input (95.5 s on the addon unbounded).
//
// A native parse is synchronous: vitest cannot stop it. So the addon's budget is proved first in a
// child process killed at CHILD_MS (the canary); the cases that parse HANG here run only when it holds.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { GraphPayload } from '@cpg/model';
import { createExtractor } from '@cpg/extract';
import { createParseService, NATIVE_ADDONS } from '@cpg/parse';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineDeps } from './engine';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** tree-sitter#5997's TSX line, `<a {{b:>c:d(e f)`, as the fixture holds it (no newline). */
const HANG = readFileSync(
  join(__dirname, '../../parse/test/fixtures/tree-sitter-5997.tsx.txt'),
  'utf8',
);
const TIMEOUT = 'the tsx parse passed its 1000 ms budget';
const B_TSX =
  'export function f(): number {\n  return 1;\n}\nexport const v = <div a="1">{f()}</div>;\n';
const B_TSX_2 = 'export function f(): number {\n  return 2;\n}\nexport const w = <p>{f()}</p>;\n';
const C_PY = 'def g():\n    return 1\n';
const D_PY = 'def h(:\n    return 1\n';
const CHILD_MS = 20_000;
const SLOW = 30_000;

// The canary: the raw addon in a child process (as parse-budget.test.ts): HANG under 50 ms answers 0.
// Round two (review B): the canary runs the ParseService this engine runs (@cpg/parse's built entry,
// the one vitest resolves here), at the default budget, not the raw addon alone: a service that drops
// the budget fails the canary instead of hanging the cases below.
const PARSE_PACKAGE = dirname(require.resolve('@cpg/parse/package.json'));
const ADDON = join(
  PARSE_PACKAGE,
  'native/dist',
  NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '',
);
const CANARY = `
const { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } = require(${JSON.stringify(join(PARSE_PACKAGE, 'dist/index.js'))});
const registry = createLanguageRegistry();
for (const l of BUILTIN_LANGUAGES) registry.register(l);
registry.freeze();
const service = createParseService({ registry });
service.parse({ key: 'a.tsx', text: ${JSON.stringify(HANG)} }).then((o) => {
  service.dispose();
  process.stdout.write(o.ok ? 'ok' : o.error.code);
});
`;
const canaryRun = spawnSync(process.execPath, ['-e', CANARY], {
  timeout: CHILD_MS,
  killSignal: 'SIGKILL',
  encoding: 'utf8',
});
const BUDGET_HOLDS = canaryRun.status === 0 && canaryRun.stdout === 'timeout';

describe('the canary (a child process)', () => {
  it("@cpg/parse's ParseService times HANG out at its default budget, and the built addon is there", () => {
    expect([ADDON.endsWith('.node'), canaryRun.status, canaryRun.stdout]).toEqual([
      true,
      0,
      'timeout',
    ]);
  });
});

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-parse-timeout-'));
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

async function indexWith(memory: MemoryStore, root: string, deps: EngineDeps = {}) {
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { ...deps, memoryStore: memory },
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
async function freshIndex(root: string): Promise<string[]> {
  const memory = createMemoryStore();
  await indexWith(memory, root);
  return shapeOf(await payloadOf(memory));
}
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
/** A FILE's [status, error_reason, syntax_error]. */
const statusOf = (g: GraphPayload, path: string): unknown[] => {
  const data = fileData(g, path) ?? {};
  return [data['status'], data['error_reason'], data['syntax_error']];
};
const ownedBy = (g: GraphPayload, path: string) => g.nodes.filter((n) => n.data?.['file'] === path);
/** The shape lines that name `path` (its FILE, its code, their edges). */
const linesOf = (shape: readonly string[], path: string): string[] =>
  shape.filter((l) => l.includes(`file:${path}`) || l.includes(`"${path}"`));

describe.runIf(BUDGET_HOLDS)('index: a file over its parse budget (BMO-176)', () => {
  it(
    'is an error FILE naming the timeout, with no code; every other file is ready and unchanged by it',
    async () => {
      const spec = { 'src/a.tsx': HANG, 'src/b.tsx': B_TSX, 'src/c.py': C_PY, 'src/d.py': D_PY };
      const root = await tree(spec);
      const memory = createMemoryStore();
      const t0 = performance.now();
      const report = await indexWith(memory, root);
      const ms = performance.now() - t0;
      const g = await payloadOf(memory);

      expect(statusOf(g, 'src/a.tsx')).toEqual(['error', `timeout: ${TIMEOUT}`, undefined]);
      expect(fileData(g, 'src/a.tsx')?.['revision_id']).toBe(sha256(HANG));
      expect(ownedBy(g, 'src/a.tsx')).toEqual([]);
      expect([statusOf(g, 'src/b.tsx'), statusOf(g, 'src/c.py')]).toEqual([
        ['ready', undefined, undefined],
        ['ready', undefined, undefined],
      ]);
      expect(statusOf(g, 'src/d.py')).toEqual(['ready', undefined, expect.any(String)]);
      // Anti-vacuity: the files after the timeout were extracted, not just named.
      expect([ownedBy(g, 'src/b.tsx').length > 0, ownedBy(g, 'src/c.py').length > 0]).toEqual([
        true,
        true,
      ]);
      expect(report.warnings).toContain(
        `code tier: 1 tsx file at the FILE tier only (timeout): src/a.tsx: ${TIMEOUT}`,
      );
      expect(ms < 10_000).toBe(true);

      // The other files' graph is what an index without a.tsx writes.
      const without = await tree({ 'src/b.tsx': B_TSX, 'src/c.py': C_PY, 'src/d.py': D_PY });
      const ours = shapeOf(g);
      const fresh = await freshIndex(without);
      for (const path of ['src/b.tsx', 'src/c.py', 'src/d.py']) {
        expect(linesOf(fresh, path).length > 0).toBe(true);
        expect(differences(linesOf(ours, path), linesOf(fresh, path))).toEqual([]);
      }
    },
    SLOW,
  );

  it(
    "IndexedFile.errorReason is the FILE's error_reason, on the failed file only; a damaged file keeps syntaxError alone",
    async () => {
      const root = await tree({ 'src/a.tsx': HANG, 'src/b.tsx': B_TSX, 'src/d.py': D_PY });
      const report = await indexWith(createMemoryStore(), root);
      expect(report.files.map((f) => [f.path, f.errorReason, f.syntaxError === undefined])).toEqual(
        [
          ['src/a.tsx', `timeout: ${TIMEOUT}`, true],
          ['src/b.tsx', undefined, true],
          ['src/d.py', undefined, false],
        ],
      );
      expect(report.files.map((f) => Object.hasOwn(f, 'errorReason'))).toEqual([
        true,
        false,
        false,
      ]);
    },
    SLOW,
  );
});

describe('IndexedFile.errorReason for any per-file failure (decision 258)', () => {
  it('carries the code and message the FILE carries, here a planted no-tree', async () => {
    const root = await tree({ 'src/b.py': C_PY, 'src/c.py': C_PY });
    const deps: EngineDeps = {
      createParseService: (options) => {
        const service = createParseService(options);
        return {
          ...service,
          parse: (request) =>
            request.key === 'src/c.py'
              ? Promise.resolve({ ok: false, error: { code: 'no-tree', message: 'planted' } })
              : service.parse(request),
        };
      },
    };
    const memory = createMemoryStore();
    const report = await indexWith(memory, root, deps);
    const g = await payloadOf(memory);
    expect(report.files.map((f) => [f.path, f.errorReason])).toEqual([
      ['src/b.py', undefined],
      ['src/c.py', 'no-tree: planted'],
    ]);
    expect(statusOf(g, 'src/c.py')).toEqual(['error', 'no-tree: planted', undefined]);
  });

  // Round two (reviews A and B): a load failure's error_reason ends with the remedy, and errorReason
  // is that same string; an extractor's failure is named the same way (every file the code tier did
  // not extract).
  it("is the FILE's error_reason for a load failure (with its remedy) and for an extractor's failure", async () => {
    const root = await tree({ 'src/a.py': C_PY, 'src/b.py': C_PY, 'src/c.py': C_PY });
    const real = createExtractor();
    const deps: EngineDeps = {
      createParseService: (options) => {
        const service = createParseService(options);
        return {
          ...service,
          parse: (request) =>
            request.key === 'src/a.py'
              ? Promise.resolve({
                  ok: false,
                  error: { code: 'runtime-unavailable', message: 'planted load failure' },
                })
              : service.parse(request),
        };
      },
      extractor: {
        contractVersion: real.contractVersion,
        grammars: real.grammars,
        coverage: (id) => real.coverage(id),
        extract: (request) =>
          request.path === 'src/b.py'
            ? {
                kind: 'failed',
                error: { code: 'tier-disabled', message: 'planted extractor', path: request.path },
              }
            : real.extract(request),
      },
    };
    const memory = createMemoryStore();
    const report = await indexWith(memory, root, deps);
    const g = await payloadOf(memory);
    const remedy = 'reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only';
    expect(report.files.map((f) => [f.path, f.errorReason])).toEqual([
      ['src/a.py', `runtime-unavailable: planted load failure; remedy: ${remedy}`],
      ['src/b.py', 'tier-disabled: planted extractor'],
      ['src/c.py', undefined],
    ]);
    expect(report.files.map((f) => statusOf(g, f.path)[1])).toEqual(
      report.files.map((f) => f.errorReason),
    );
  });
});

// ── the watch ──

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

async function watched(root: string) {
  const memory = createMemoryStore();
  const backend = fakeBackend();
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
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
      (e) => void events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = (): BatchEvent[] => events.filter((e): e is BatchEvent => e.kind === 'batch');
  /** Writes `text` to `path`, fires one change, and resolves on the batch's own event and its ms. */
  async function save(path: string, text: string): Promise<number> {
    await writeFile(join(root, path), text);
    const before = batches().length;
    const t0 = performance.now();
    backend.fire({
      kind: 'changed',
      path: join(root, path),
      entry: 'file',
      observedAt: Date.now(),
    });
    await until(
      () =>
        batches()
          .slice(before)
          .some((e) => e.cause !== 'cascade'),
      `a batch for ${path}`,
    );
    return performance.now() - t0;
  }
  return { events, save, graph: async () => memory.readAll() };
}

describe.runIf(BUDGET_HOLDS)('watch: a timeout is not sticky (BMO-176, C2)', () => {
  it(
    'a save over budget makes an error FILE within 2 s; the next save parses it again and it is ready; over budget again, error again',
    async () => {
      const root = await tree({ 'a.tsx': B_TSX, 'c.py': C_PY });
      const w = await watched(root);
      expect(statusOf(await w.graph(), 'a.tsx')).toEqual(['ready', undefined, undefined]);

      const hungMs = await w.save('a.tsx', HANG);
      const g1 = await w.graph();
      expect(statusOf(g1, 'a.tsx')).toEqual(['error', `timeout: ${TIMEOUT}`, undefined]);
      expect(ownedBy(g1, 'a.tsx')).toEqual([]);
      expect(statusOf(g1, 'c.py')).toEqual(['ready', undefined, undefined]);
      // Round two (review A): the parse's own cost is in it, so a slow batch reads as such. The 2 s is
      // C-WATCH's promise (budget_boundary T2_T3): about 1 s of headroom on a loaded machine.
      expect([hungMs >= 999, hungMs < 2000]).toEqual([true, true]);
      expect(w.events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []))).toEqual([
        `code tier: 1 tsx file at the FILE tier only (timeout): a.tsx: ${TIMEOUT}`,
      ]);

      await w.save('a.tsx', B_TSX_2);
      const g2 = await w.graph();
      expect(statusOf(g2, 'a.tsx')).toEqual(['ready', undefined, undefined]);
      expect(fileData(g2, 'a.tsx')?.['revision_id']).toBe(sha256(B_TSX_2));
      expect(ownedBy(g2, 'a.tsx').length > 0).toBe(true);
      expect(differences(shapeOf(g2), await freshIndex(root))).toEqual([]);

      await w.save('a.tsx', HANG);
      expect(statusOf(await w.graph(), 'a.tsx')).toEqual([
        'error',
        `timeout: ${TIMEOUT}`,
        undefined,
      ]);
    },
    SLOW,
  );
});
