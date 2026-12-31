// What a filling Python checker adds to an index pass and what it leaves alone (owner decision 317, controller
// decisions 301, 323 and 323b; the checker is ty since loop 15 decision 676). ChainResolver asks it last, only for the
// sites the shipped links leave open (C-RESOLVE INV-9: rank <= 1). Every site the shipped links answer, and every
// site left open, is exactly what `off` writes (reason, resolvedBy, target_module); the checker only adds resolved,
// external or ambiguous answers (an adapter turns its answers of rank below 2 into no-resolver). A watch's per-save
// passes run without it, and resolution-health names the files they resolved. The checker is a fake link built
// through EngineDeps.createTy; when ty is looked for and what the host is asked is engine-ty.test.ts's.
// Expected values: those decisions, ChainResolver's rule, and python-path's rules applied by hand to each fixture
// (decision 166/315 for c.py's fallback, decision 132 for the builtin). Nothing is captured from running cpg.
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
import type { TyLinkOptions, CheckerLocation } from './checker';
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
const COMMAND = '/opt/ty';
const FOUND: CheckerLocation = { kind: 'found', command: COMMAND };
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
  /** The options of every createTy call, in order. */
  readonly made: TyLinkOptions[];
  /** `<file>` per resolve call the fake answered, in order. */
  readonly asked: string[];
  /** How often locateTy was called. */
  located: number;
  /** Every site the fake was asked about, in order (BMO-161). */
  readonly sent: RefSite[];
}

const spy = (): Spy => ({ made: [], asked: [], located: 0, sent: [] });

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
  kinds: ['call', 'import', 'base', 'reference', 'type'],
  host: 'headless',
  maxConcurrentFiles: 4,
} as const;

/** A link shaped as TyResolver: id ty, a checker, Python files only. */
function fakeChecker(s: Spy, o: FakeChecker = {}): (options: TyLinkOptions) => Resolver {
  return (options) => {
    s.made.push(options);
    return {
      id: 'ty',
      precision: 'checker',
      capabilities: CHECKER_CAPS,
      async open() {},
      async fileChanged() {},
      async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
        s.asked.push(filePath);
        s.sent.push(...refs);
        const python = filePath.endsWith('.py') || filePath.endsWith('.pyi');
        const timedOut = o.timedOut?.[filePath] ?? 0;
        return {
          resolutions: refs.map((r) => {
            if (!python) return unresolved(r, 'ty', 'unsupported-language');
            if (timedOut > 0) return unresolved(r, 'ty', 'timeout');
            return o.answer?.(r) ?? unresolved(r, 'ty', 'no-definition');
          }),
          diagnostics: {
            resolverId: 'ty',
            filePath,
            siteCount: refs.length,
            backend: 'ready',
            degraded: timedOut > 0 && o.degradedWhenTimedOut !== false,
            elapsedMs: 0,
            timedOutSites: timedOut,
          },
        };
      },
      status: () => ({ resolverId: 'ty', state: 'ready', restarts: 0 }),
      async close() {},
    };
  };
}

const toTarget = (ref: RefSite, fqn: string, file: string): Resolution => ({
  refId: ref.id,
  status: 'resolved',
  target: { fqn, filePath: wp(file) },
  resolvedBy: 'ty',
  confidence: 1,
});

function checkerDeps(s: Spy, o: FakeChecker = {}, location = FOUND): Partial<EngineDeps> {
  return {
    processHost: HOST,
    locateTy: () => {
      s.located += 1;
      return location;
    },
    createTy: fakeChecker(s, o),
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

const UNAVAILABLE_REASON = 'no ty on PATH';
/** What the user is told (loop 15 decision 677). */
const unavailable = (reason: string): string =>
  `ty unavailable: ${reason}; Python resolves with python-path. Install it with \`uv tool install ty==1.5.0\`, or set CPG_TY to its path`;

const FILL = { resolve: { python: { checker: 'fill' } } } as const;
const OFF = { resolve: { python: { checker: 'off' } } } as const;

/**
 * c.py beside WS: python-path answers `len([])` external (a builtin, decision 132) and `fast()`
 * ambiguous to the fallback def (decision 315: the try import `_c` is not in the workspace); it
 * leaves `k.go()` open (receiver-unknown, k a parameter) and the import of `_c` open
 * (module-not-found). CALLs per scope in pre-order: use:0 len, use:1 fast, use:2 k.go.
 */
const C_PY =
  'try:\n    from _c import fast\nexcept ImportError:\n    def fast():\n        return 1\n\n\ndef use(k):\n    len([])\n    fast()\n    k.go()\n';
const WS_FILL = { ...WS, 'c.py': C_PY };

/** `<kind> <nodeId>` of every call, import and base site the fake was sent, sorted. */
const sentSites = (s: Spy): string[] =>
  s.sent
    .filter((r) => r.kind === 'call' || r.kind === 'import' || r.kind === 'base')
    .map((r) => `${r.kind} ${r.nodeId}`)
    .toSorted();

/** The call, import and base sites the shipped links leave open in WS_FILL, by hand. */
const OPEN = [
  'call file:a.py:CALL:run:0',
  'call file:b.py:CALL:$root:0',
  'call file:c.py:CALL:use:2',
  'import file:c.py:IMPORT:$root:0',
];

/** A checker that answers every call it is sent with K.m: wherever it is asked, it says so. */
const greedy = (ref: RefSite): Resolution | undefined =>
  ref.kind === 'call' ? toTarget(ref, KM, 'a.py') : undefined;

describe('fill: the checker last, asked only for what the shipped links leave open (decision 323)', () => {
  it('the checker is sent exactly the open call, import and base sites; never a resolved, external or ambiguous one', async () => {
    const root = await tree(WS_FILL);
    const s = spy();
    await indexed(root, build(checkerDeps(s, { answer: greedy })), FILL);
    expect(s.made).toHaveLength(1);
    expect(sentSites(s)).toEqual(OPEN);
  });

  it("every answer the shipped links gave is the switch-off answer; the checker's edges only add", async () => {
    const off = await indexed(await tree(WS_FILL), build(checkerDeps(spy())), OFF);
    const offEdges = await resolveEdges(off.memory);
    const filled = await indexed(
      await tree(WS_FILL),
      build(checkerDeps(spy(), { answer: greedy })),
      FILL,
    );
    // The greedy checker answers each open call: those three calls gain an edge to K.m, nothing else moves.
    expect(await resolveEdges(filled.memory)).toEqual(
      [
        ...offEdges,
        `CALLS file:a.py:CALL:run:0 -> ${KM}`,
        `CALLS file:b.py:CALL:$root:0 -> ${KM}`,
        `CALLS file:c.py:CALL:use:2 -> ${KM}`,
      ].toSorted(),
    );
  });

  it('the server looked for once, one checker built, the checker budget from config, health says on', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(root, build(checkerDeps(s, { answer: answerKm })), {
      resolve: {
        perFileMs: 9,
        perSiteMs: 8,
        checker: { perFileMs: 1234, perSiteMs: 56 },
        python: { checker: 'fill' },
      },
    });
    expect([s.located, s.made.length]).toEqual([1, 1]);
    expect(s.made[0]?.command).toBe(COMMAND);
    expect(s.made[0]?.host).toBe(HOST);
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 56, perFileMs: 1234, warmupMs: 4000 });
    // Filling, an answer in the standard library or an installed library is external (2026-12-22).
    expect(s.made[0]?.outsideExternal).toBe(true);
    expect(await resolveEdges(built.memory)).toEqual(WITH_CHECKER);
    expect(built.report.warnings.filter((w) => w.includes('ty '))).toEqual([]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(/; backend ready, restarts 0; checker ty on$/);
  });

  it('the server not found, the shipped chain, the warning and the reason in resolution-health', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(
      root,
      build(
        checkerDeps(s, { answer: answerKm }, { kind: 'unavailable', reason: UNAVAILABLE_REASON }),
      ),
      FILL,
    );
    expect(s.made).toHaveLength(0);
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings).toContain(unavailable(UNAVAILABLE_REASON));
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(new RegExp(`; checker ty unavailable: ${UNAVAILABLE_REASON}$`));
  });

  // BMO-161 post (sabotage F11, F13): fill's adapter opens and closes the checker it wraps.
  it('fill opens the checker before its first resolve and closes it once, at the end of the pass', async () => {
    const root = await tree(WS);
    const s = spy();
    const order: string[] = [];
    const make = fakeChecker(s);
    const built = build({
      ...checkerDeps(s),
      createTy: (options) => {
        const link = make(options);
        return {
          ...link,
          async open(workspace) {
            order.push('open');
            await link.open(workspace);
          },
          async resolve(filePath, refs, ctx) {
            order.push('resolve');
            return link.resolve(filePath, refs, ctx);
          },
          async close() {
            order.push('close');
            await link.close();
          },
        };
      },
    });
    await indexed(root, built, FILL);
    expect(order.includes('resolve')).toBe(true);
    expect([order[0], order.at(-1)]).toEqual(['open', 'close']);
    expect(order.filter((o) => o !== 'resolve')).toEqual(['open', 'close']);
  });

  it('without budgets in config: the checker budget, 30 s a site and 10 min a file (2026-12-22)', async () => {
    const root = await tree(WS);
    const s = spy();
    await indexed(root, build(checkerDeps(s)), FILL);
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 30_000, perFileMs: 600_000, warmupMs: 4000 });
  });

  it('each index pass builds its own checker and looks for the server again', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = build(checkerDeps(s));
    await indexed(root, built, FILL);
    await indexed(root, built, FILL);
    expect([s.located, s.made.length]).toEqual([2, 2]);
  });
});

// Round two (decision 323b; reviews A3, A5, A7, B1): what fill writes where the checker has no answer.

/**
 * WS_FILL plus a name-not-exported import (python-path: unresolved name-not-exported, module a.py, so
 * the IMPORT carries target_module) and an open TypeScript call (ts-path: receiver-unknown).
 */
const WS_OPEN = {
  ...WS_FILL,
  'd.py': 'from a import missing\n',
  'u.ts': 'export function h(x: { y(): void }): void {\n  x.y();\n}\n',
};

/** Every node's carrier keys (resolution_*, target_*, base_*) and every resolve edge with its data, sorted. */
async function resolutionState(memory: MemoryStore): Promise<string[]> {
  const { nodes, edges } = await memory.readAll();
  const carriers = nodes.flatMap((n) =>
    Object.entries(n.data ?? {})
      .filter(([k]) => /^(base_)?(resolution_|target_)/.test(k))
      .map(([k, v]) => `node ${n.id} ${k} ${JSON.stringify(v)}`),
  );
  const resolved = edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => `${String(e.type)} ${e.source} -> ${e.target} ${JSON.stringify(e.data ?? {})}`);
  return [...carriers, ...resolved].toSorted();
}

/** BMO-161 post (F5): a checker that answers every site dynamic. */
const dynamic = (ref: RefSite): Resolution => ({
  refId: ref.id,
  status: 'dynamic',
  resolvedBy: 'ty',
  confidence: 0,
  reason: 'no-definition',
});

describe('fill where the checker has no answer: exactly what off writes (decision 323b)', () => {
  it('a checker that answers nothing (no-definition, unsupported-language) leaves every carrier and edge as off', async () => {
    const off = await indexed(await tree(WS_OPEN), build(checkerDeps(spy())), OFF);
    const s = spy();
    const filled = await indexed(await tree(WS_OPEN), build(checkerDeps(s)), FILL);
    // It was asked (so the adapter, not a skipped checker, keeps the answers): d.py's import is open.
    expect(sentSites(s)).toContain('import file:d.py:IMPORT:$root:0');
    expect(await resolutionState(filled.memory)).toEqual(await resolutionState(off.memory));
  });

  // BMO-161 post (sabotage F5): a dynamic answer is open (rank 1), so fill drops it like any other.
  it('a checker that answers dynamic everywhere leaves every carrier and edge as off', async () => {
    const off = await indexed(await tree(WS_OPEN), build(checkerDeps(spy())), OFF);
    const s = spy();
    const filled = await indexed(
      await tree(WS_OPEN),
      build(checkerDeps(s, { answer: dynamic })),
      FILL,
    );
    expect(sentSites(s)).toContain('call file:c.py:CALL:use:2');
    expect(await resolutionState(filled.memory)).toEqual(await resolutionState(off.memory));
  });

  // BMO-161 post (sabotage F2, F3): fill keeps the checker's external and ambiguous answers.
  it("the checker's external and ambiguous answers on open sites are kept, as they came", async () => {
    const off = await indexed(await tree(WS_FILL), build(checkerDeps(spy())), OFF);
    const lenEdge = (await resolveEdges(off.memory)).find((e) =>
      e.startsWith('CALLS file:c.py:CALL:use:0 -> '),
    );
    const lenFqn = lenEdge?.slice('CALLS file:c.py:CALL:use:0 -> '.length);
    if (lenFqn === undefined) throw new Error('no builtin edge for len([])');
    const answer = (ref: RefSite): Resolution | undefined => {
      if (ref.kind !== 'call') return undefined;
      if (ref.nodeId === 'file:c.py:CALL:use:2') {
        return {
          refId: ref.id,
          status: 'external',
          target: { fqn: lenFqn },
          resolvedBy: 'ty',
          confidence: 1,
        };
      }
      if (ref.nodeId === 'file:a.py:CALL:run:0') {
        return {
          refId: ref.id,
          status: 'ambiguous',
          target: { fqn: KM, filePath: wp('a.py') },
          resolvedBy: 'ty',
          confidence: 0.5,
        };
      }
      return undefined;
    };
    const filled = await indexed(await tree(WS_FILL), build(checkerDeps(spy(), { answer })), FILL);
    const state = await resolutionState(filled.memory);
    expect(state.filter((l) => l.startsWith('CALLS file:c.py:CALL:use:2 '))).toEqual([
      expect.stringContaining(`-> ${lenFqn} `),
    ]);
    expect(state.find((l) => l.startsWith('CALLS file:c.py:CALL:use:2 '))).toContain(
      '"status":"external"',
    );
    expect(state.find((l) => l.startsWith('CALLS file:a.py:CALL:run:0 '))).toContain(
      '"status":"ambiguous"',
    );
  });

  it("the open sites keep python-path's and ts-path's reasons, and the import keeps its target_module", async () => {
    const filled = await indexed(await tree(WS_OPEN), build(checkerDeps(spy())), FILL);
    const state = await resolutionState(filled.memory);
    expect(state).toContain(
      'node file:d.py:IMPORT:$root:0 resolution_reason ["name-not-exported"]',
    );
    expect(state).toContain('node file:d.py:IMPORT:$root:0 target_module ["a.py"]');
    expect(state).toContain('node file:c.py:CALL:use:2 resolution_reason "receiver-unknown"');
    expect(state).toContain('node file:u.ts:CALL:h:0 resolution_reason "receiver-unknown"');
    expect(state.filter((l) => l.includes('"ty"'))).toEqual([]);
  });

  it('a checker that times out: its sites keep the shipped answers; the batches warn and fail health', async () => {
    const root = await tree(WS);
    const built = await indexed(
      root,
      build(checkerDeps(spy(), { answer: answerKm, timedOut: { 'a.py': 1, 'b.py': 3 } })),
      FILL,
    );
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([
      'resolve: 2 degraded batch(es), 4 timed-out site(s); resolution-health fails until an index resolves them in budget',
    ]);
    const row = await health(built, root);
    expect(row).toMatchObject({ state: 'fail', observed: 2, localisedTo: ['a.py', 'b.py'] });
    expect(row.detail).toMatch(
      /; degradedBatches 2, timedOutSites 4; backend ready, restarts 0; checker ty on$/,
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
      FILL,
    );
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([
      'resolve: 0 degraded batch(es), 2 timed-out site(s)',
    ]);
    const row = await health(built, root);
    expect(row).toMatchObject({ state: 'pass', observed: 0, localisedTo: [] });
    expect(row.detail).toMatch(
      /; degradedBatches 0, timedOutSites 2; backend ready, restarts 0; checker ty on$/,
    );
  });

  it('a clean index says nothing of the kind', async () => {
    const root = await tree(WS);
    const built = await indexed(root, build(checkerDeps(spy(), { answer: answerKm })), FILL);
    expect(built.report.warnings.filter((w) => w.startsWith('resolve: '))).toEqual([]);
  });
});

// ── watch ──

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

const ON_PART = '; checker ty on';
const heldPart = (paths: readonly string[]) =>
  `${ON_PART}, ${String(paths.length)} file(s) hold python-path answers until the next index: ${paths.join(', ')}`;

describe('watch with fill: per-save passes keep the shipped chain (decisions 301 and 323)', () => {
  it("the initial batch runs the checker last; a save does not ask it, and the saved file's answers are named", async () => {
    const root = await tree(WS);
    const s = spy();
    const w = await watching(root, checkerDeps(s, { answer: answerKm }), FILL);
    expect(s.made).toHaveLength(1);
    expect(await resolveEdges(w.memory)).toEqual(WITH_CHECKER);
    const askedBefore = s.asked.length;
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect([s.made.length, s.asked.length - askedBefore, s.located]).toEqual([1, 0, 1]);
    // a.py's k.m() loses its checker edge until the next index; b.py keeps its held answers.
    expect(await resolveEdges(w.memory)).toEqual(
      WITH_CHECKER.filter((e) => e !== `CALLS file:a.py:CALL:run:0 -> ${KM}`),
    );
    const row = await health(w, root);
    expect(row.state).toBe('pass');
    expect(row.detail?.endsWith(heldPart(['a.py']))).toBe(true);
  });

  it('a cascade file the save resolved again without the checker is named too', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), FILL);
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
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), FILL);
    await w.save({ 't.ts': `${WS['t.ts']}g();\n` });
    expect((await health(w, root)).detail).toMatch(new RegExp(`${ON_PART}$`));
  });

  // Round two (reviews A3, B9): a set, never a repeated name.
  it('a file saved twice is named once', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), FILL);
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    await w.save({ 'a.py': `${WS['a.py']}\n# saved again\n` });
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py']))).toBe(true);
  });

  // Round two (review A11): a file a watch creates holds python-path's answers too.
  it('a Python file created during the watch is named', async () => {
    const root = await tree(WS);
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), FILL);
    await w.save({ 'd.py': 'def d():\n    pass\n' }, 'created');
    expect((await w.memory.readAll()).nodes.some((n) => n.id === '`d.py`/d().')).toBe(true);
    expect((await health(w, root)).detail?.endsWith(heldPart(['d.py']))).toBe(true);
  });

  it('names accumulate over saves; a deleted file leaves the list', async () => {
    const root = await tree({ ...WS, 'c.py': 'def h():\n    pass\n' });
    const w = await watching(root, checkerDeps(spy(), { answer: answerKm }), FILL);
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
      FILL,
    );
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect((await health(w, root)).detail).toMatch(
      new RegExp(`; checker ty unavailable: ${UNAVAILABLE_REASON}$`),
    );
  });

  it('the next index gives every file checker answers again: the list is empty', async () => {
    const root = await tree(WS);
    const s = spy();
    const deps = checkerDeps(s, { answer: answerKm });
    const w = await watching(root, deps, FILL);
    await w.save({ 'a.py': `${WS['a.py']}\n# saved\n` });
    expect((await health(w, root)).detail?.endsWith(heldPart(['a.py']))).toBe(true);
    w.controller.abort();
    await Promise.all(running.splice(0));
    const again = await indexed(root, w, FILL);
    expect(await resolveEdges(again.memory)).toEqual(WITH_CHECKER);
    expect((await health(again, root)).detail).toMatch(new RegExp(`${ON_PART}$`));
  });
});

describe('fill by default: a workspace with no Python never looks (owner decision 2026-12-22)', () => {
  it('no .py or .pyi file: the server is not looked for, no checker is built, nothing is said', async () => {
    const s = spy();
    const nowhere = { kind: 'unavailable', reason: 'nowhere' } as const;
    const built = await indexed(
      await tree({ 'a.ts': 'export function f() {}\nf();\n' }),
      build(checkerDeps(s, {}, nowhere)),
      FILL,
    );
    expect([s.located, s.made.length]).toEqual([0, 0]);
    expect(built.report.warnings.filter((w) => w.includes('ty '))).toEqual([]);
  });

  it('one .py file: looked for once, and its absence is said', async () => {
    const s = spy();
    const nowhere = { kind: 'unavailable', reason: 'nowhere' } as const;
    const built = await indexed(
      await tree({ 'a.ts': 'export function f() {}\n', 'b.py': 'def g():\n    pass\n' }),
      build(checkerDeps(s, {}, nowhere)),
      FILL,
    );
    expect([s.located, s.made.length]).toEqual([1, 0]);
    expect(built.report.warnings).toContain(unavailable('nowhere'));
  });
});
