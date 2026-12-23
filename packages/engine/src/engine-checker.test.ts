// Sprint 91a part 1 (controller decision 301, C2 (b), C4 points 1 and 2): the engine puts the
// basedpyright checker first in its index passes' chain when resolve.python.basedpyright is auto and
// the server is found, says honestly when it is not, keeps the shipped chain for a watch's per-save
// batches, and names the files those batches left with python-path's answers. The checker here is a
// fake link built through EngineDeps.createChecker (the real server: engine-checker-real.test.ts).
// Expected values: the switch, warning and detail texts decision 301 fixes in this unit's plan
// (reports/91a-checkpoint.md), python-path's rules applied by hand to each fixture, and ChainResolver's
// rank rule (C-RESOLVE INV-9, INV-10). Nothing is captured from running cpg.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  unresolved,
  type ProcessHost,
  type RefSite,
  type Resolution,
  type ResolveBatch,
  type Resolver,
} from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckerLinkOptions, CheckerLocation } from './checker';
import { createEngine, type EngineDeps } from './engine';
import type { CheckResult, CpgEngine, IndexConfig, StoreTarget, WatchEvent } from './port';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const COMMAND = '/opt/bp/basedpyright-langserver';
const FOUND: CheckerLocation = { kind: 'found', command: COMMAND };
const AUTO = { resolve: { python: { basedpyright: 'auto' } } } as const;
/** A host nothing may call: every checker here is a fake that never spawns. */
const HOST: ProcessHost = {
  spawn() {
    throw new Error('the fake checker spawned a process');
  },
};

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
  const root = await mkdtemp(join(tmpdir(), 'cpg-checker-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

// ── the fake checker ──

interface Spy {
  /** The options of every createChecker call, in order. */
  readonly made: CheckerLinkOptions[];
  /** `<file>` per resolve call the fake answered, in order. */
  readonly asked: string[];
  /** How often locateChecker was called. */
  located: number;
}

const spy = (): Spy => ({ made: [], asked: [], located: 0 });

interface FakeChecker {
  /** Each site's answer when the fake has one; else unresolved no-definition (it falls through). */
  readonly answer?: (ref: RefSite) => Resolution | undefined;
  /** Files whose batch is degraded with this many timed-out sites (their sites answer timeout). */
  readonly timedOut?: Readonly<Record<string, number>>;
  /** Round two (review B11): false reports the timed-out sites with `degraded: false`. Default true. */
  readonly degradedWhenTimedOut?: boolean;
}

const CHECKER_CAPS = {
  extensions: ['.py', '.pyi'],
  kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'],
  host: 'headless',
  maxConcurrentFiles: 4,
} as const;

/** A link shaped as BasedpyrightResolver: id basedpyright, a checker, Python files only. */
function fakeChecker(s: Spy, o: FakeChecker = {}): (options: CheckerLinkOptions) => Resolver {
  return (options) => {
    s.made.push(options);
    return {
      id: 'basedpyright',
      precision: 'checker',
      capabilities: CHECKER_CAPS,
      async open() {},
      async fileChanged() {},
      async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
        s.asked.push(filePath);
        const python = filePath.endsWith('.py') || filePath.endsWith('.pyi');
        const timedOut = o.timedOut?.[filePath] ?? 0;
        return {
          resolutions: refs.map((r) => {
            if (!python) return unresolved(r, 'basedpyright', 'unsupported-language');
            if (timedOut > 0) return unresolved(r, 'basedpyright', 'timeout');
            return o.answer?.(r) ?? unresolved(r, 'basedpyright', 'no-definition');
          }),
          diagnostics: {
            resolverId: 'basedpyright',
            filePath,
            siteCount: refs.length,
            backend: 'ready',
            degraded: timedOut > 0 && o.degradedWhenTimedOut !== false,
            elapsedMs: 0,
            timedOutSites: timedOut,
          },
        };
      },
      status: () => ({ resolverId: 'basedpyright', state: 'ready', restarts: 0 }),
      async close() {},
    };
  };
}

const toTarget = (ref: RefSite, fqn: string, file: string): Resolution => ({
  refId: ref.id,
  status: 'resolved',
  target: { fqn, filePath: wp(file) },
  resolvedBy: 'basedpyright',
  confidence: 1,
});

function checkerDeps(s: Spy, o: FakeChecker = {}, location = FOUND): Partial<EngineDeps> {
  return {
    processHost: HOST,
    locateChecker: () => {
      s.located += 1;
      return location;
    },
    createChecker: fakeChecker(s, o),
  };
}

// ── the engine ──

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

async function indexed(root: string, built: Built, config: Partial<IndexConfig> = {}) {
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
/** `<type> <source> -> <target>` for every resolve edge the store holds, sorted. */
async function resolveEdges(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => `${String(e.type)} ${e.source} -> ${e.target}`)
    .toSorted();
}

/**
 * python-path answers `k.m()` receiver-unknown (k is a bare parameter) and `[K()][0].m()` too (an
 * element of a list, which names no class; BMO-265); the fake checker answers both with K.m. b.py reads a.py's K through its import.
 */
const WS = {
  'a.py': 'class K:\n    def m(self):\n        return 1\n\n\ndef run(k):\n    k.m()\n',
  'b.py': 'from a import K, run\n\n\n[K()][0].m()\nrun(K())\n',
  't.ts': 'export function g(): number {\n  return 1;\n}\ng();\n',
};
const KM = '`a.py`/K#m().';
const answerKm = (ref: RefSite): Resolution | undefined =>
  ref.kind === 'call' && ref.nameParts.at(-1) === 'm' ? toTarget(ref, KM, 'a.py') : undefined;

// The edges python-path and ts-path give WS on their own (python-path.ts's and ts-path.ts's rules
// by hand): b.py's two imports and its calls of K and run; t.ts's call of g. CALLs are numbered per
// scope in pre-order, so in `[K()][0].m()` the outer call is 0 and `K()` 1.
const SHIPPED = [
  'CALLS file:b.py:CALL:$root:1 -> `a.py`/K#',
  'CALLS file:b.py:CALL:$root:2 -> `a.py`/run().',
  'CALLS file:b.py:CALL:$root:3 -> `a.py`/K#',
  'CALLS file:t.ts:CALL:$root:0 -> `t.ts`/g().',
  'IMPORTS file:b.py:IMPORT:$root:0 -> `a.py`/K#',
  'IMPORTS file:b.py:IMPORT:$root:0 -> `a.py`/run().',
];
// What the checker adds: a.py's k.m() and b.py's [K()][0].m().
const FROM_CHECKER = [
  `CALLS file:a.py:CALL:run:0 -> ${KM}`,
  `CALLS file:b.py:CALL:$root:0 -> ${KM}`,
];
const WITH_CHECKER = [...SHIPPED, ...FROM_CHECKER].toSorted();

const UNAVAILABLE_REASON = 'no basedpyright-langserver on PATH';

describe('the switch off (the default): the shipped chain, nothing said', () => {
  it.each([
    ['absent', {}],
    ['off', { resolve: { python: { basedpyright: 'off' } } }],
  ] as const)('%s: the checker is neither looked for nor built', async (_name, config) => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(root, build(checkerDeps(s, { answer: answerKm })), config);
    expect([s.located, s.made.length, s.asked]).toEqual([0, 0, []]);
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.includes('basedpyright'))).toEqual([]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(/; backend ready, restarts 0$/);
  });
});

describe('the switch auto, the server found: the checker first in an index pass', () => {
  it('its answers become edges where python-path has none; its misses fall through', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(root, build(checkerDeps(s, { answer: answerKm })), AUTO);
    expect(s.made).toHaveLength(1);
    // Every file is offered to it; it answers TypeScript unsupported-language, ts-path answers.
    expect(s.asked.toSorted()).toEqual(['a.py', 'b.py', 't.ts']);
    expect(await resolveEdges(built.memory)).toEqual(WITH_CHECKER);
    expect(built.report.warnings.filter((w) => w.includes('basedpyright'))).toEqual([]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(/; backend ready, restarts 0; checker basedpyright on$/);
  });

  it("a resolved checker answer is final: python-path's other answer never replaces it", async () => {
    const root = await tree(WS);
    // The checker answers b.py's run(K()) with K.m, which python-path would answer run().
    const answer = (ref: RefSite): Resolution | undefined =>
      ref.filePath === 'b.py' && ref.kind === 'call' && ref.nameParts.join('.') === 'run'
        ? toTarget(ref, KM, 'a.py')
        : undefined;
    const built = await indexed(root, build(checkerDeps(spy(), { answer })), AUTO);
    const edges = await resolveEdges(built.memory);
    expect(edges).toContain(`CALLS file:b.py:CALL:$root:2 -> ${KM}`);
    expect(edges).not.toContain('CALLS file:b.py:CALL:$root:2 -> `a.py`/run().');
  });

  it('the command found, the host given and the budget from config reach createChecker', async () => {
    const root = await tree(WS);
    const s = spy();
    await indexed(root, build(checkerDeps(s)), {
      resolve: {
        perFileMs: 9,
        perSiteMs: 8,
        checker: { perFileMs: 1234, perSiteMs: 56 },
        python: { basedpyright: 'auto' },
      },
    });
    expect(s.made).toHaveLength(1);
    expect(s.made[0]?.command).toBe(COMMAND);
    expect(s.made[0]?.host).toBe(HOST);
    // 2026-12-22: the checker's own budget (resolve.checker.*), never the per-save one.
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 56, perFileMs: 1234, warmupMs: 4000 });
    // Asked first, an external answer would stop the chain: auto never answers outside external.
    expect(s.made[0]?.outsideExternal).toBe(false);
  });

  it('without budgets in config: the checker budget, 30 s a site and 10 min a file (2026-12-22)', async () => {
    const root = await tree(WS);
    const s = spy();
    await indexed(root, build(checkerDeps(s)), AUTO);
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 30_000, perFileMs: 600_000, warmupMs: 4000 });
  });

  it('each index pass builds its own checker and looks for the server again', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = build(checkerDeps(s));
    await indexed(root, built, AUTO);
    await indexed(root, built, AUTO);
    expect([s.located, s.made.length]).toEqual([2, 2]);
  });
});

describe('the switch auto, the server not found: the shipped chain, said honestly', () => {
  it('a warning, the shipped edges, and the reason in resolution-health, which still passes', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(
      root,
      build(
        checkerDeps(s, { answer: answerKm }, { kind: 'unavailable', reason: UNAVAILABLE_REASON }),
      ),
      AUTO,
    );
    expect(s.located).toBe(1);
    expect(s.made).toEqual([]);
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.includes('basedpyright'))).toEqual([
      `basedpyright unavailable: ${UNAVAILABLE_REASON}; Python resolves with python-path`,
    ]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(
      new RegExp(
        `; backend ready, restarts 0; checker basedpyright unavailable: ${UNAVAILABLE_REASON}$`,
      ),
    );
  });
});

describe('a host that does not say where the server is (the engine reads no environment)', () => {
  it('the default locateChecker: unavailable, said so, and no checker built', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(
      root,
      build({ processHost: HOST, createChecker: fakeChecker(s, { answer: answerKm }) }),
      AUTO,
    );
    const reason = 'this host does not look for basedpyright-langserver';
    expect(s.made).toEqual([]);
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.includes('basedpyright'))).toEqual([
      `basedpyright unavailable: ${reason}; Python resolves with python-path`,
    ]);
    expect(
      (await health(built, root)).detail?.endsWith(`; checker basedpyright unavailable: ${reason}`),
    ).toBe(true);
  });
});

describe('timed-out and degraded checker batches are never a silent partial (C4 point 2)', () => {
  it('index warns with both counts; resolution-health fails, localised, naming both', async () => {
    const root = await tree(WS);
    const built = await indexed(
      root,
      build(checkerDeps(spy(), { answer: answerKm, timedOut: { 'a.py': 1, 'b.py': 3 } })),
      AUTO,
    );
    // Their sites answered timeout and fell through: python-path's edges, none of the checker's.
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([
      'resolve: 2 degraded batch(es), 4 timed-out site(s); resolution-health fails until an index resolves them in budget',
    ]);
    const row = await health(built, root);
    expect(row).toMatchObject({ state: 'fail', observed: 2, localisedTo: ['a.py', 'b.py'] });
    expect(row.detail).toMatch(
      /; degradedBatches 2, timedOutSites 4; backend ready, restarts 0; checker basedpyright on$/,
    );
  });

  // Round two (review B11): timed-out sites alone, no batch flagged degraded: warned with both
  // counts, and the warning claims no failure the check does not report (its rule is unchanged).
  it('timed-out sites in batches not flagged degraded: warned and named, the check unchanged', async () => {
    const root = await tree(WS);
    const built = await indexed(
      root,
      build(
        checkerDeps(spy(), {
          answer: answerKm,
          timedOut: { 'a.py': 2 },
          degradedWhenTimedOut: false,
        }),
      ),
      AUTO,
    );
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([
      'resolve: 0 degraded batch(es), 2 timed-out site(s)',
    ]);
    const row = await health(built, root);
    expect(row).toMatchObject({ state: 'pass', observed: 0, localisedTo: [] });
    expect(row.detail).toMatch(
      /; degradedBatches 0, timedOutSites 2; backend ready, restarts 0; checker basedpyright on$/,
    );
  });

  it('a clean index says nothing of the kind', async () => {
    const root = await tree(WS);
    const built = await indexed(root, build(checkerDeps(spy(), { answer: answerKm })), AUTO);
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([]);
  });
});

// ── watch: per-save batches keep the shipped chain (decision 301), and say which files ──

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

async function watching(root: string, deps: Partial<EngineDeps>, config: Partial<IndexConfig>) {
  const backend = fakeBackend();
  const built = build({ watchBackend: backend, ...deps });
  const session = await built.engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    built.engine.watch(
      {
        config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000, ...config },
        session,
      },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = () => events.filter((e): e is BatchEvent => e.kind === 'batch');
  /** Writes each file's new text, fires one change event for them, and waits for its batch and cascade. */
  const save = async (
    spec: Readonly<Record<string, string>>,
    kind: 'changed' | 'created' = 'changed',
  ): Promise<void> => {
    await put(root, spec);
    const before = batches().length;
    backend.fire(
      ...Object.keys(spec).map(
        (p) =>
          ({
            kind,
            path: join(root, p),
            entry: 'file',
            observedAt: Date.now(),
          }) as const,
      ),
    );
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
  /** Deletes the file, fires one delete event for it, and waits for its batch. */
  const remove = async (path: string): Promise<void> => {
    await rm(join(root, path));
    const before = batches().length;
    backend.fire({
      kind: 'deleted',
      path: join(root, path),
      entry: 'file',
      observedAt: Date.now(),
    });
    await until(
      () =>
        batches()
          .slice(before)
          .some((e) => e.cause !== 'cascade'),
      'the batch',
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  return { ...built, save, remove, controller };
}

const ON_PART = '; checker basedpyright on';
const heldPart = (paths: readonly string[]) =>
  `${ON_PART}, ${String(paths.length)} file(s) hold python-path answers until the next index: ${paths.join(', ')}`;

describe('watch with the switch auto (decision 301 part 1; C4 point 1)', () => {
  it("the initial batch runs the checker; a save does not, and the saved file's answers are named", async () => {
    const root = await tree(WS);
    const s = spy();
    const w = await watching(root, checkerDeps(s, { answer: answerKm }), AUTO);
    expect(s.made).toHaveLength(1);
    expect(await resolveEdges(w.memory)).toEqual(WITH_CHECKER);
    expect((await health(w, root)).detail).toMatch(new RegExp(`${ON_PART}$`));

    const askedBefore = s.asked.length;
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    // No checker built or asked for the save.
    expect([s.made.length, s.asked.length - askedBefore]).toEqual([1, 0]);
    // Round two (review A12): the server is looked for once per index pass, never per save.
    expect(s.located).toBe(1);
    // a.py's k.m() lost its checker edge. b.py's recorded lookups answer as before (a comment
    // changes no definition), so it is outside the cascade and keeps its held checker answers.
    expect(await resolveEdges(w.memory)).toEqual(
      WITH_CHECKER.filter((e) => e !== `CALLS file:a.py:CALL:run:0 -> ${KM}`),
    );
    const row = await health(w, root);
    expect(row.state).toBe('pass');
    expect(row.detail?.endsWith(heldPart(['a.py']))).toBe(true);
  });

  it('a cascade file the save resolved again without the checker is named too', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), AUTO);
    // a.py drops run: b.py's lookup of run answers otherwise, so the cascade resolves b.py whole
    // with the shipped chain, and its [K()][0].m() loses the checker's edge.
    await w.save({ 'a.py': 'class K:\n    def m(self):\n        return 1\n' });
    expect(await resolveEdges(w.memory)).toEqual([
      'CALLS file:b.py:CALL:$root:1 -> `a.py`/K#',
      'CALLS file:b.py:CALL:$root:3 -> `a.py`/K#',
      'CALLS file:t.ts:CALL:$root:0 -> `t.ts`/g().',
      'IMPORTS file:b.py:IMPORT:$root:0 -> `a.py`/K#',
    ]);
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py', 'b.py']))).toBe(true);
  });

  it('a TypeScript save is never named: the checker never answers TypeScript', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), AUTO);
    await w.save({ 't.ts': `${WS['t.ts']}g();\n` });
    expect((await health(w, root)).detail).toMatch(new RegExp(`${ON_PART}$`));
  });

  // Round two (reviews A3, B9): a set, never a repeated name.
  it('a file saved twice is named once', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), AUTO);
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    await w.save({ 'a.py': `${WS['a.py']}\n# saved again\n` });
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py']))).toBe(true);
  });

  // Round two (review A11): a file a watch creates holds python-path's answers too.
  it('a Python file created during the watch is named', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), AUTO);
    await w.save({ 'd.py': 'def d():\n    pass\n' }, 'created');
    expect((await w.memory.readAll()).nodes.some((n) => n.id === '`d.py`/d().')).toBe(true);
    expect((await health(w, root)).detail?.endsWith(heldPart(['d.py']))).toBe(true);
  });

  it('names accumulate over saves; a deleted file leaves the list', async () => {
    const root = await tree({ ...WS, 'c.py': 'def h():\n    pass\n' });
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), AUTO);
    await w.save({ 'c.py': 'def h():\n    return 2\n' });
    expect((await health(w, root)).detail?.endsWith(heldPart(['c.py']))).toBe(true);
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py', 'c.py']))).toBe(true);
    await w.remove('c.py');
    expect((await w.memory.readAll()).nodes.some((n) => n.data?.['path'] === 'c.py')).toBe(false);
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py']))).toBe(true);
  });

  it('with the switch off a save says nothing of the checker', async () => {
    const root = await tree(WS);
    const s = spy();
    const w = await watching(root, checkerDeps(s, { answer: answerKm }), {});
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect(s.made).toEqual([]);
    expect((await health(w, root)).detail).toMatch(/; backend ready, restarts 0$/);
  });

  it('with the server unavailable a save keeps the unavailable reason and names no file', async () => {
    const root = await tree(WS);
    const w = await watching(
      root,
      checkerDeps(spy(), { answer: answerKm }, { kind: 'unavailable', reason: UNAVAILABLE_REASON }),
      AUTO,
    );
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect((await health(w, root)).detail).toMatch(
      new RegExp(`; checker basedpyright unavailable: ${UNAVAILABLE_REASON}$`),
    );
  });

  it('the next index gives every file checker answers again: the list is empty', async () => {
    const root = await tree(WS);
    const s = spy();
    const deps = checkerDeps(s, { answer: answerKm });
    const w = await watching(root, deps, AUTO);
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py']))).toBe(true);
    w.controller.abort();
    await Promise.all(running.splice(0));
    const again = await indexed(root, w, AUTO);
    expect(await resolveEdges(again.memory)).toEqual(WITH_CHECKER);
    expect((await health(again, root)).detail).toMatch(new RegExp(`${ON_PART}$`));
  });
});
