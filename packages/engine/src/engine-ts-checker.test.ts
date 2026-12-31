// U9.1.3 (controller decision 542): resolve.typescript.checker. `fill` puts the TypeScript checker
// LAST in an index pass's chain, through the fill adapter, as resolve.python.checker: fill does for
// Python (decision 323): it is asked only for what the shipped links leave open, and only adds resolved,
// external or ambiguous answers. Its budget is config's resolve.checker.perSiteMs and .perFileMs (2026-12-22) with warmupMs 60000
// (ready() returns at the server's load end, so a large cap costs only what a load takes). A watch's
// per-save passes run the shipped chain; the TypeScript files they resolve anew are named in
// resolution-health. The checker here is a fake link built through EngineDeps.createTsChecker;
// locateTypescript and createTsChecker are tested on their own rules. Expected values: decision 542,
// ChainResolver's rule, and ts-path's rules (its class doc) applied by hand to each fixture. Nothing
// is captured from running cpg.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  unresolved,
  type DefinitionLookup,
  type ProcessHost,
  type RefSite,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type SubprocessHandle,
} from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTsChecker,
  locateTypescript,
  type CheckerLinkOptions,
  type CheckerLocation,
  type TyLinkOptions,
  type WarmResolver,
} from './checker';
import { createEngine, type EngineDeps } from './engine';
import type { CheckResult, CpgEngine, IndexConfig, StoreTarget, WatchEvent } from './port';
import { TS_CHECKER_SOURCE } from './ts-checker-server';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const TS_LIB = '/ws/node_modules/typescript/lib/typescript.js';
const FOUND: CheckerLocation = { kind: 'found', command: TS_LIB };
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
  const root = await mkdtemp(join(tmpdir(), 'cpg-ts-checker-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

// ── the fake checkers ──

interface Spy {
  readonly made: CheckerLinkOptions[];
  /** The root of every locateTypescript call, in order. */
  readonly located: string[];
  readonly sent: RefSite[];
  readonly asked: string[];
  /** `warm <root>`, `open` and `close` of every link, in order, and what a test adds. */
  readonly life: string[];
}

const spy = (): Spy => ({ made: [], located: [], sent: [], asked: [], life: [] });

const TS = /\.(?:ts|tsx|mts|cts)$/;

/** A link shaped as TsCheckerResolver: id ts-checker, TypeScript files only. */
function fakeTsChecker(
  s: Spy,
  answer: (ref: RefSite) => Resolution | undefined,
  timedOut: Readonly<Record<string, number>> = {},
): (options: CheckerLinkOptions) => WarmResolver {
  return (options) => {
    s.made.push(options);
    return {
      warm(root) {
        s.life.push(`warm ${root}`);
      },
      id: 'ts-checker',
      precision: 'checker',
      capabilities: {
        extensions: ['.ts', '.tsx', '.mts', '.cts'],
        kinds: ['call'],
        host: 'headless',
        maxConcurrentFiles: 1,
      },
      async open() {
        s.life.push('open');
      },
      async fileChanged() {},
      async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
        const mine = TS.test(filePath);
        if (mine) {
          s.asked.push(filePath);
          s.sent.push(...refs);
        }
        return {
          resolutions: refs.map((r) => {
            if (!mine) return unresolved(r, 'ts-checker', 'unsupported-language');
            if (r.kind !== 'call') return unresolved(r, 'ts-checker', 'no-resolver');
            return answer(r) ?? unresolved(r, 'ts-checker', 'no-definition');
          }),
          diagnostics: {
            resolverId: 'ts-checker',
            filePath,
            siteCount: refs.length,
            backend: 'ready',
            degraded: (timedOut[filePath] ?? 0) > 0,
            elapsedMs: 0,
            timedOutSites: timedOut[filePath] ?? 0,
          },
        };
      },
      status: () => ({ resolverId: 'ts-checker', state: 'ready', restarts: 0 }),
      async close() {
        s.life.push('close');
      },
    };
  };
}

/** A fake ty: it answers b.py's open call with a.py's f, nothing else. */
const answeringTy =
  (made: TyLinkOptions[]) =>
  (options: TyLinkOptions): Resolver => {
    made.push(options);
    return {
      id: 'ty',
      precision: 'checker',
      capabilities: {
        extensions: ['.py', '.pyi'],
        kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'],
        host: 'headless',
        maxConcurrentFiles: 4,
      },
      async open() {},
      async fileChanged() {},
      async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
        return {
          resolutions: refs.map((r) =>
            filePath === 'b.py' && r.kind === 'call'
              ? {
                  refId: r.id,
                  status: 'resolved',
                  target: { fqn: '`a.py`/f().', filePath: wp('a.py') },
                  resolvedBy: 'ty',
                  confidence: 1,
                }
              : unresolved(r, 'ty', 'no-definition'),
          ),
          diagnostics: {
            resolverId: 'ty',
            filePath,
            siteCount: refs.length,
            backend: 'ready',
            degraded: false,
            elapsedMs: 0,
            timedOutSites: 0,
          },
        };
      },
      status: () => ({ resolverId: 'ty', state: 'ready', restarts: 0 }),
      async close() {},
    };
  };

const G = '`t.ts`/g().';
/** Answers every call it is sent with g (wherever it is asked, it says so), but any `.n()`. */
const greedy = (ref: RefSite): Resolution | undefined =>
  ref.kind === 'call' && ref.nameParts.at(-1) !== 'n'
    ? {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: G, filePath: wp('t.ts') },
        resolvedBy: 'ts-checker',
        confidence: 1,
      }
    : undefined;

function tsDeps(
  s: Spy,
  location: CheckerLocation = FOUND,
  timedOut: Readonly<Record<string, number>> = {},
): Partial<EngineDeps> {
  return {
    processHost: HOST,
    locateTypescript: (root) => {
      s.located.push(root);
      return location;
    },
    createTsChecker: fakeTsChecker(s, greedy, timedOut),
  };
}

/** The `resolution_reason` of the CALL node `id`'s carrier. */
async function carrier(memory: MemoryStore, id: string): Promise<unknown> {
  const { nodes } = await memory.readAll();
  return nodes.find((n) => n.id === id)?.data?.['resolution_reason'];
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
async function resolveEdges(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => `${String(e.type)} ${e.source} -> ${e.target}`)
    .toSorted();
}

/** `resolvedBy` of the CALLS edge out of `source`. */
async function resolvedBy(memory: MemoryStore, source: string): Promise<unknown> {
  const { edges } = await memory.readAll();
  return edges.find((e) => e.type === 'CALLS' && e.source === source)?.data?.['resolvedBy'];
}

/**
 * ts-path by hand (its REFERENCE rules): t.ts's `g()` resolves through the file's own definer; u.ts
 * imports g relatively and its `g()` resolves through that binding; `k.m()` in t.ts's `run` (k a
 * parameter with no annotation: no receiverType) is a dotted name ts-path answers receiver-unknown,
 * the one call site it leaves open; a.py's `f()` is python-path's own definer call.
 */
const WS = {
  't.ts':
    'export function g(): number {\n  return 1;\n}\ng();\nexport function run(k): void {\n  k.m();\n  k.n();\n}\n',
  'u.ts': "import { g } from './t';\ng();\n",
  'a.py': 'def f():\n    return 1\n\n\nf()\n',
  // python-path leaves x.m() open (x a bare parameter, BMO-265): ty's, when it is on.
  'b.py': 'def run(x):\n    x.m()\n',
  // ts-path resolves h() through the file's own definer; the TypeScript checker never reads .js.
  'w.js': 'function h() {}\nh();\n',
};
const SHIPPED: readonly string[] = [
  'CALLS file:a.py:CALL:$root:0 -> `a.py`/f().',
  `CALLS file:t.ts:CALL:$root:0 -> ${G}`,
  `CALLS file:u.ts:CALL:$root:0 -> ${G}`,
  `IMPORTS file:u.ts:IMPORT:$root:0 -> ${G}`,
  'CALLS file:w.js:CALL:$root:0 -> `w.js`/h().',
].toSorted();
const FROM_CHECKER = `CALLS file:t.ts:CALL:run:0 -> ${G}`;
const WITH_CHECKER = [...SHIPPED, FROM_CHECKER].toSorted(byText);

/** Code-unit order, the order resolveEdges sorts in. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const FILL = { resolve: { typescript: { checker: 'fill' } } } as const;
const OFF = { resolve: { typescript: { checker: 'off' } } } as const;

describe('resolve.typescript.checker: off (the default)', () => {
  it('neither looks for typescript nor builds the checker; edges and health as the shipped chain', async () => {
    for (const config of [{}, OFF]) {
      const root = await tree(WS);
      const s = spy();
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const built = await indexed(root, build(tsDeps(s)), config);
      expect([s.located.length, s.made.length]).toEqual([0, 0]);
      expect(built.report.warnings.filter((w) => w.includes('typescript'))).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      expect((await health(built, root)).detail).not.toContain('ts-checker');
    }
  });
});

describe('resolve.typescript.checker: fill (decision 542)', () => {
  it('looks for typescript once under the root, builds one checker with the budget, and adds only open sites', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(root, build(tsDeps(s)), {
      resolve: {
        perFileMs: 9,
        perSiteMs: 8,
        checker: { perFileMs: 1234, perSiteMs: 56 },
        typescript: { checker: 'fill' },
      },
    });
    expect(s.located).toEqual([root]);
    expect(s.made).toHaveLength(1);
    expect(s.made[0]?.command).toBe(TS_LIB);
    expect(s.made[0]?.host).toBe(HOST);
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 56, perFileMs: 1234, warmupMs: 60_000 });
    expect(s.made[0]?.outsideExternal).toBe(true);
    // the greedy checker answers every call it is sent: only k.m() reached it
    expect(
      s.sent
        .filter((r) => r.kind === 'call')
        .map((r) => r.nodeId)
        .toSorted(),
    ).toEqual(['file:t.ts:CALL:run:0', 'file:t.ts:CALL:run:1']);
    // the checker declines k.n(): the fill adapter keeps ts-path's answer, reason and all
    expect(await carrier(built.memory, 'file:t.ts:CALL:run:1')).toBe('receiver-unknown');
    expect(await resolveEdges(built.memory)).toEqual(WITH_CHECKER);
    expect(await resolvedBy(built.memory, 'file:t.ts:CALL:run:0')).toBe('ts-checker');
    expect(await resolvedBy(built.memory, 'file:t.ts:CALL:$root:0')).toBe('ts-path');
    expect(built.report.warnings.filter((w) => w.includes('typescript'))).toEqual([]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(/; backend ready, restarts 0; checker ts-checker on$/);
  });

  it('warms the checker on the root before the walk ends, then opens and closes that one link (decision 544)', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = build(tsDeps(s));
    const session = await built.engine.connect(TARGET, { readOnly: false });
    await built.engine.index(
      { config: { root, ...FILL }, session, resumeFrom: null },
      (p) => {
        if (p.phase === 'walked') s.life.push('walked');
      },
      never,
    );
    expect(s.made).toHaveLength(1);
    expect(s.life.slice(0, 4)).toEqual([`warm ${root}`, 'walked', 'open', 'close']);
    expect(await resolveEdges(built.memory)).toEqual(WITH_CHECKER);
  });

  it('closes a warmed checker when the run ends before the resolve pass (decision 544)', async () => {
    const root = await tree(WS);
    const s = spy();
    const { engine } = build(tsDeps(s));
    const session = await engine.connect(TARGET, { readOnly: false });
    const run = engine.index(
      { config: { root, ...FILL }, session, resumeFrom: null },
      () => {
        throw new Error('stopped after the walk');
      },
      never,
    );
    await expect(run).rejects.toThrow('stopped after the walk');
    expect(s.life).toEqual([`warm ${root}`, 'close']);
  });

  it('takes a checker that has no warm', async () => {
    const root = await tree(WS);
    const s = spy();
    const make = fakeTsChecker(s, greedy);
    const { memory } = await indexed(
      root,
      build({
        ...tsDeps(s),
        createTsChecker: (o) => {
          const { warm: _warm, ...rest } = make(o);
          return rest;
        },
      }),
      FILL,
    );
    expect(await resolveEdges(memory)).toEqual(WITH_CHECKER);
  });

  it('each index pass decides again: fill, then off on the same engine, leaves no TypeScript part', async () => {
    const root = await tree(WS);
    const built = build(tsDeps(spy()));
    await indexed(root, built, FILL);
    expect((await health(built, root)).detail).toMatch(/; checker ts-checker on$/);
    await indexed(root, built, OFF);
    expect((await health(built, root)).detail).not.toContain('ts-checker');
  });

  it('the budget falls back to 30 s a site and 10 min a file when config gives none (2026-12-22)', async () => {
    const s = spy();
    await indexed(await tree(WS), build(tsDeps(s)), FILL);
    expect(s.made[0]?.budget).toEqual({ perSiteMs: 30_000, perFileMs: 600_000, warmupMs: 60_000 });
  });

  it("the checker's timed-out sites degrade their batch: fail, and the detail still ends with its part", async () => {
    const root = await tree(WS);
    const built = await indexed(root, build(tsDeps(spy(), FOUND, { 't.ts': 2 })), FILL);
    const row = await health(built, root);
    expect(row.state).toBe('fail');
    expect(row.detail).toMatch(/degradedBatches 1, timedOutSites 2; .*; checker ts-checker on$/);
  });

  it('ty on and typescript not found: both parts, ty first', async () => {
    const root = await tree(WS);
    const reason = 'no node_modules/typescript in the workspace; set CPG_TYPESCRIPT';
    const built = await indexed(
      root,
      build({
        ...tsDeps(spy(), { kind: 'unavailable', reason }),
        locateTy: () => ({ kind: 'found', command: '/opt/ty' }),
        createTy: answeringTy([]),
      }),
      { resolve: { python: { checker: 'fill' }, typescript: { checker: 'fill' } } },
    );
    expect(await resolveEdges(built.memory)).toEqual(
      [...SHIPPED, 'CALLS file:b.py:CALL:run:0 -> `a.py`/f().'].toSorted(byText),
    );
    expect(
      (await health(built, root)).detail?.endsWith(
        `; checker ty on; checker ts-checker unavailable: ${reason}`,
      ),
    ).toBe(true);
  });

  it('typescript not found: the shipped chain, one warning, and the reason in resolution-health', async () => {
    const root = await tree(WS);
    const s = spy();
    const reason = 'no node_modules/typescript in the workspace; set CPG_TYPESCRIPT';
    const built = await indexed(root, build(tsDeps(s, { kind: 'unavailable', reason })), FILL);
    expect(s.made).toHaveLength(0);
    expect(await resolveEdges(built.memory)).toEqual(SHIPPED);
    expect(built.report.warnings.filter((w) => w.includes('typescript'))).toEqual([
      `typescript unavailable: ${reason}; TypeScript resolves with ts-path`,
    ]);
    const row = await health(built, root);
    expect(row.state).toBe('pass');
    expect(row.detail?.endsWith(`; checker ts-checker unavailable: ${reason}`)).toBe(true);
  });

  // Loop 15, sprint 15E (decision 346: a silent failure is unacceptable): what the link says of its server is the
  // user's, as ty's is (decision 677), whenever it says it: before the walk, in the pass, or at the end.
  it('what the link says of its server is in the report, in order', async () => {
    const root = await tree(WS);
    const s = spy();
    const make = fakeTsChecker(s, greedy);
    const { report } = await indexed(
      root,
      build({
        ...tsDeps(s),
        createTsChecker: (options) => {
          const link = make(options);
          // The run closes it once more than the pass does; a link says a thing once.
          let isClosed = false;
          return {
            ...link,
            warm: () => options.onWarning('typescript: warming'),
            open: async () => options.onWarning('typescript: open'),
            close: async () => {
              if (!isClosed) options.onWarning('typescript: at close');
              isClosed = true;
            },
          };
        },
      }),
      FILL,
    );
    expect(report.warnings.filter((w) => w.startsWith('typescript: '))).toEqual([
      'typescript: warming',
      'typescript: open',
      'typescript: at close',
    ]);
  });

  it('a host that passes no locateTypescript: unavailable, this host does not look for typescript', async () => {
    const root = await tree(WS);
    const s = spy();
    const built = await indexed(
      root,
      build({ processHost: HOST, createTsChecker: fakeTsChecker(s, greedy) }),
      FILL,
    );
    expect(s.made).toHaveLength(0);
    expect((await health(built, root)).detail).toMatch(
      /; checker ts-checker unavailable: this host does not look for typescript$/,
    );
  });

  it('with ty on too: both last, ty first; both parts in health, in that order', async () => {
    const root = await tree(WS);
    const s = spy();
    const made: TyLinkOptions[] = [];
    const built = await indexed(
      root,
      build({
        ...tsDeps(s),
        locateTy: () => ({ kind: 'found', command: '/opt/ty' }),
        createTy: answeringTy(made),
      }),
      { resolve: { python: { checker: 'fill' }, typescript: { checker: 'fill' } } },
    );
    expect([made.length, s.made.length]).toEqual([1, 1]);
    expect(await resolveEdges(built.memory)).toEqual(
      [...WITH_CHECKER, 'CALLS file:b.py:CALL:run:0 -> `a.py`/f().'].toSorted(byText),
    );
    expect((await health(built, root)).detail).toMatch(/; checker ty on; checker ts-checker on$/);
  });
});

// ── the watch ──

interface FakeBackend extends WatchBackend {
  readonly fire: (...events: RawWatchEvent[]) => void;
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
  const save = async (spec: Readonly<Record<string, string>>): Promise<void> => {
    await put(root, spec);
    const before = batches().length;
    backend.fire(
      ...Object.keys(spec).map(
        (p) =>
          ({
            kind: 'changed',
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  return { ...built, save };
}

describe('watch with fill: per-save passes keep the shipped chain (decision 542)', () => {
  it("a saved TypeScript file loses the checker's answers until the next index, and is named", async () => {
    const root = await tree(WS);
    const s = spy();
    const w = await watching(root, tsDeps(s), FILL);
    expect(s.made).toHaveLength(1);
    expect(await resolveEdges(w.memory)).toEqual(WITH_CHECKER);
    const asked = s.asked.length;
    await w.save({ 't.ts': `${WS['t.ts']}// saved\n` });
    expect([s.made.length, s.asked.length - asked, s.located.length]).toEqual([1, 0, 1]);
    expect(await resolveEdges(w.memory)).toEqual(SHIPPED);
    const row = await health(w, root);
    expect(row.state).toBe('pass');
    expect(row.detail).toMatch(
      /^1 file\(s\) hold no answers of the checker ts-checker: t\.ts; .*; checker ts-checker on$/,
    );
  });

  it('every TypeScript file a save resolves anew is named, in code-unit order; held answers stay named', async () => {
    const root = await tree(WS);
    const w = await watching(root, tsDeps(spy()), FILL);
    await w.save({ 'u.ts': `${WS['u.ts']}// saved\n` });
    await w.save({ 't.ts': `${WS['t.ts']}// saved\n` });
    expect((await health(w, root)).detail).toMatch(
      /^2 file\(s\) hold no answers of the checker ts-checker: t\.ts, u\.ts; .*; checker ts-checker on$/,
    );
  });

  it('a saved Python or JavaScript file is not named in the TypeScript part', async () => {
    const root = await tree(WS);
    const w = await watching(root, tsDeps(spy()), FILL);
    await w.save({ 'a.py': `${WS['a.py']}# saved\n`, 'w.js': `${WS['w.js']}// saved\n` });
    expect((await health(w, root)).detail).toMatch(/; checker ts-checker on$/);
  });
});

// ── the composition pieces ──

const files = (...paths: string[]) => {
  const set = new Set(paths);
  return (path: string): boolean => set.has(path);
};

describe('locateTypescript (decision 542)', () => {
  const ROOT = '/ws';
  const OWN = '/ws/node_modules/typescript/lib/typescript.js';

  it("a non-empty CPG_TYPESCRIPT that is a file wins over the workspace's", () => {
    expect(
      locateTypescript({ CPG_TYPESCRIPT: '/opt/ts.js' }, ROOT, files('/opt/ts.js', OWN)),
    ).toEqual({ kind: 'found', command: '/opt/ts.js' });
  });

  it('a CPG_TYPESCRIPT that is a package directory: its lib/typescript.js', () => {
    expect(
      locateTypescript(
        { CPG_TYPESCRIPT: '/opt/typescript' },
        ROOT,
        files('/opt/typescript/lib/typescript.js', OWN),
      ),
    ).toEqual({ kind: 'found', command: '/opt/typescript/lib/typescript.js' });
  });

  it('a CPG_TYPESCRIPT that is neither: unavailable, the workspace never searched', () => {
    expect(locateTypescript({ CPG_TYPESCRIPT: '/nope' }, ROOT, files(OWN))).toEqual({
      kind: 'unavailable',
      reason: 'CPG_TYPESCRIPT is /nope, which is neither a file nor a typescript package',
    });
  });

  it("an empty CPG_TYPESCRIPT counts as unset: the workspace's own typescript", () => {
    expect(locateTypescript({ CPG_TYPESCRIPT: '' }, ROOT, files(OWN))).toEqual({
      kind: 'found',
      command: OWN,
    });
  });

  it('none in the workspace: unavailable', () => {
    expect(locateTypescript({}, ROOT, files())).toEqual({
      kind: 'unavailable',
      reason: 'no node_modules/typescript in the workspace; set CPG_TYPESCRIPT',
    });
  });
});

const NO_DEFINITIONS: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: () => undefined,
  hasSymbol: () => false,
  isIndexed: () => false,
  importBindings: () => [],
  dunderAll: () => undefined,
  exactDunderAll: () => undefined,
};

describe('createTsChecker (decision 542)', () => {
  it('a TsCheckerResolver that spawns the running Node.js on the server source and the typescript path', async () => {
    const spawned: { command: string; args: readonly string[] }[] = [];
    const host: ProcessHost = {
      spawn(command, args): SubprocessHandle {
        spawned.push({ command, args });
        return {
          write() {},
          onStdout() {},
          onExit(listener) {
            listener(1);
          },
          kill() {},
        };
      },
    };
    const link = createTsChecker({
      onWarning: () => {},
      command: TS_LIB,
      host,
      budget: { perSiteMs: 1, perFileMs: 1, warmupMs: 1 },
    });
    expect([link.id, link.precision]).toEqual(['ts-checker', 'checker']);
    await link.open({ rootPath: '/ws', definitions: NO_DEFINITIONS });
    await link.resolve(wp('x.ts'), []);
    await link.close();
    expect(spawned[0]).toEqual({
      command: process.execPath,
      args: ['-e', TS_CHECKER_SOURCE, TS_LIB],
    });
  });

  it('what the link has to say reaches the caller: a site its server never answered', async () => {
    const dead: SubprocessHandle = {
      write() {},
      onStdout() {},
      onExit(listener) {
        listener(1);
      },
      kill() {},
    };
    const warnings: string[] = [];
    const link = createTsChecker({
      onWarning: (message) => warnings.push(message),
      command: TS_LIB,
      host: { spawn: () => dead },
      budget: { perSiteMs: 1, perFileMs: 1, warmupMs: 1 },
    });
    await link.open({ rootPath: '/ws', definitions: NO_DEFINITIONS });
    const filePath = wp('x.ts');
    await link.resolve(filePath, [
      {
        id: 'x.ts@0:0',
        nodeId: 'x.ts@0:0',
        filePath,
        kind: 'call',
        scope: '$root',
        position: { row: 0, column: 0 },
        nameParts: ['f'],
      },
    ]);
    await link.close();
    expect(warnings).toEqual([expect.stringContaining('typescript did not answer 1 site(s)')]);
  });
});
