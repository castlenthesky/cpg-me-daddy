// The engine with resolve.python.checker fill and the REAL ty server, spawned through the production ProcessHost
// and the default createTy, over what is not ty's own: the ladder's hand-written [resolution] sections; owner decision
// 188 (a landing on a parameter, local or attribute is unresolved, never an edge to the enclosing function); decision
// 305 (a module is python-path's to answer); the budgets; and C-RESOLVE INV-23 (three lives spent: degraded for good,
// every later site backend-unavailable, resolution-health fails). What ty is not shown and what it alone answers are
// engine-ty-real.test.ts's. The binary is CPG_TY: CI fails without it, elsewhere the suite is skipped, the reason in its
// title. Nothing is captured from running cpg.
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProcessHost, ResolveBatch, Resolver, SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import { createTy, nodeProcessHost, type TyLinkOptions } from './checker';
import { createEngine, type EngineDeps } from './engine';
import type { CheckResult, CpgEngine, IndexConfig, IndexReport, StoreTarget } from './port';

const TY = process.env['CPG_TY'] ?? '';
const LADDER = join(__dirname, '../../../fixtures/ladder');
const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
/** Budgets a loaded machine meets, so no site times out (the default warmupMs, 4000, stays). */
const FILL: Partial<IndexConfig> = {
  resolve: { checker: { perFileMs: 60_000, perSiteMs: 20_000 }, python: { checker: 'fill' } },
};

const roots: string[] = [];
const handles: SubprocessHandle[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) h.kill();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-ty-ladder-'));
  roots.push(root);
  return root;
}

/** The production host, every handle it spawns recorded (and killed after the test). */
function recordingHost(onSpawn?: (handle: SubprocessHandle, n: number) => void): ProcessHost & {
  readonly spawned: SubprocessHandle[];
  /** How many spawned children have exited. */
  readonly exited: () => number;
} {
  const inner = nodeProcessHost();
  const spawned: SubprocessHandle[] = [];
  let exits = 0;
  return {
    spawned,
    exited: () => exits,
    spawn(command, args, options) {
      const handle = inner.spawn(command, args, options);
      spawned.push(handle);
      handles.push(handle);
      handle.onExit(() => {
        exits += 1;
      });
      onSpawn?.(handle, spawned.length - 1);
      return handle;
    },
  };
}

function realDeps(host: ProcessHost): Partial<EngineDeps> {
  return { processHost: host, locateTy: () => ({ kind: 'found', command: TY }) };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function indexed(
  root: string,
  deps: Partial<EngineDeps>,
  config: Partial<IndexConfig> = FILL,
): Promise<{ engine: CpgEngine; memory: MemoryStore; report: IndexReport }> {
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, ...deps },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root, ...config }, session, resumeFrom: null },
    noop,
    never,
  );
  return { engine, memory, report };
}

async function health(engine: CpgEngine, root: string): Promise<CheckResult> {
  const session = await engine.connect(TARGET, { readOnly: true });
  const report = await engine.verify(session, { root }, null);
  const row = report.checks.find((c) => c.id === 'resolution-health');
  if (row === undefined) throw new Error('no resolution-health row');
  return row;
}

const RESOLUTION = new Set(['CALLS', 'IMPORTS', 'LOADS', 'INHERITS_FROM']);
/**
 * A [resolution] line: CALLS and IMPORTS carry `status`, INHERITS_FROM `relation` (schema 04), LOADS
 * nothing (BMO-204).
 */
async function resolutionLines(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => {
      if (e.type === 'LOADS') return `LOADS ${e.source} -> ${e.target}`;
      const key = e.type === 'INHERITS_FROM' ? 'relation' : 'status';
      return `${String(e.type)} ${e.source} -> ${e.target} ${key}=${String(e.data?.[key])}`;
    })
    .toSorted();
}

function section(rung: string, name: string): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of readFileSync(join(LADDER, rung, 'expected.cpg'), 'utf8').split('\n')) {
    const text = raw.replace(/(^|\s)#.*$/, '').trim();
    if (text === '') continue;
    const header = /^\[(\w+)\]$/.exec(text)?.[1];
    if (header !== undefined) inSection = header === name;
    else if (inSection) out.push(text.split(/\s+/).join(' '));
  }
  return out.toSorted();
}

const hasPython = (dir: string): boolean =>
  readdirSync(dir, { withFileTypes: true }).some((e) =>
    e.isDirectory() ? hasPython(join(dir, e.name)) : e.name.endsWith('.py'),
  );

/**
 * Decision 188 by hand: `cb()` lands on run's parameter and `self.f()` on an attribute: neither is
 * a definition, so neither is an edge (never one to run() or Box#__init__()); `g.greet()` only the
 * checker answers (g is unpacked from a tuple, which python-path does not read: BMO-265).
 */
const LANDINGS = [
  'class Greeter:',
  '    def greet(self):',
  '        pass',
  '',
  '',
  'class Box:',
  '    def __init__(self, f):',
  '        self.f = f',
  '',
  '    def go(self):',
  '        self.f()',
  '',
  '',
  'def helper():',
  '    pass',
  '',
  '',
  'def run(cb):',
  '    cb()',
  '    helper()',
  '    (g,) = (Greeter(),)',
  '    g.greet()',
  '',
].join('\n');
const LANDING_EDGES = [
  'CALLS file:main.py:CALL:run:1 -> `main.py`/helper(). status=resolved',
  'CALLS file:main.py:CALL:run:2 -> `main.py`/Greeter# status=resolved',
  'CALLS file:main.py:CALL:run:3 -> `main.py`/Greeter#greet(). status=resolved',
];

describe.skipIf(TY === '' && process.env['CI'] === undefined)(
  'the engine with the real ty server, over the ladder (skipped when CPG_TY is not set: `uv tool install ty==1.5.0`, then CPG_TY=$(which ty))',
  () => {
    it(
      "every Python ladder rung: the store's resolve edges equal its whole [resolution], the checker's line included",
      { timeout: 300_000 },
      async () => {
        const rungs = readdirSync(LADDER, { withFileTypes: true })
          .filter((e) => e.isDirectory() && hasPython(join(LADDER, e.name, 'ws')))
          .map((e) => e.name);
        expect(rungs).toEqual(
          expect.arrayContaining(['06-import', '08-receiver-call', '13-inherits']),
        );
        const problems: string[] = [];
        for (const rung of rungs) {
          // oxlint-disable-next-line no-await-in-loop -- one rung, one server at a time
          const root = await scratch();
          cpSync(join(LADDER, rung, 'ws'), root, { recursive: true });
          // oxlint-disable-next-line no-await-in-loop -- one rung, one server at a time
          const { memory, engine } = await indexed(root, realDeps(recordingHost()));
          // oxlint-disable-next-line no-await-in-loop -- one rung, one server at a time
          const got = await resolutionLines(memory);
          const want = section(rung, 'resolution');
          if (JSON.stringify(got) !== JSON.stringify(want)) {
            problems.push(`${rung}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
          }
          // oxlint-disable-next-line no-await-in-loop -- one rung, one server at a time
          const row = await health(engine, root);
          if (row.state !== 'pass' || row.detail?.endsWith('; checker ty on') !== true) {
            problems.push(`${rung}: resolution-health ${row.state}: ${row.detail}`);
          }
        }
        expect(problems).toEqual([]);
      },
    );

    it(
      'decision 188: a landing on a parameter or an attribute is no edge; the checker still answers the rest',
      { timeout: 120_000 },
      async () => {
        const root = await scratch();
        await writeFile(join(root, 'main.py'), LANDINGS);
        const host = recordingHost();
        const { memory } = await indexed(root, realDeps(host));
        expect(host.spawned.length).toBeGreaterThan(0);
        expect(await resolutionLines(memory)).toEqual(LANDING_EDGES);
        const { nodes } = await memory.readAll();
        const cb = nodes.find((n) => n.id === 'file:main.py:CALL:run:0');
        expect(cb?.data).toMatchObject({
          resolution_status: 'unresolved',
          resolution_reason: 'no-definition',
        });
        // Round two (review B8): the pass closes its checker, so no server outlives the index.
        await until(() => host.exited() === host.spawned.length, 'every server to exit');
      },
    );

    // Sprint 93a (controller decisions 303 (a), 305 A): a whole-module import lands on the module the
    // statement names, its own SYMBOL, never on the package's __init__; and the `from .X import X`
    // shape (a module named as the name it defines) lands on the definition.
    it(
      'decision 305: whole-module imports land on the named module; from .clip import clip on the function',
      { timeout: 120_000 },
      async () => {
        const root = await scratch();
        const files: Readonly<Record<string, string>> = {
          'pkg/__init__.py': 'def init_f():\n    pass\n',
          'pkg/m.py': 'def caller():\n    pass\n',
          'motion/__init__.py': 'from .clip import clip\n',
          'motion/clip.py': 'def clip():\n    pass\n',
          // Round two (reviews A7, B1): x() calls a module, so no CALLS edge, whoever answers.
          'main.py': 'import pkg.m\nimport pkg.m as x\nx()\n',
        };
        for (const [path, text] of Object.entries(files)) {
          // oxlint-disable-next-line no-await-in-loop -- one file after the other
          await mkdir(dirname(join(root, path)), { recursive: true });
          // oxlint-disable-next-line no-await-in-loop -- one file after the other
          await writeFile(join(root, path), text);
        }
        const host = recordingHost();
        const { engine, memory } = await indexed(root, realDeps(host));
        expect(host.spawned.length).toBeGreaterThan(0);
        expect(await resolutionLines(memory)).toEqual(
          [
            'IMPORTS file:main.py:IMPORT:$root:0 -> `pkg/m.py`/ status=resolved',
            'IMPORTS file:main.py:IMPORT:$root:1 -> `pkg/m.py`/ status=resolved',
            'IMPORTS file:motion/__init__.py:IMPORT:$root:0 -> `motion/clip.py`/clip(). status=resolved',
            // BMO-204, python-path's loads whoever answers resolve: `import pkg.m` loads pkg's
            // __init__ then pkg/m.py; `.clip` loads motion/clip.py, never the importer itself.
            'LOADS file:main.py:IMPORT:$root:0 -> `pkg/__init__.py`/',
            'LOADS file:main.py:IMPORT:$root:0 -> `pkg/m.py`/',
            'LOADS file:main.py:IMPORT:$root:1 -> `pkg/__init__.py`/',
            'LOADS file:main.py:IMPORT:$root:1 -> `pkg/m.py`/',
            'LOADS file:motion/__init__.py:IMPORT:$root:0 -> `motion/clip.py`/',
          ].toSorted(),
        );
        const row = await health(engine, root);
        expect(row.state).toBe('pass');
        expect(row.detail?.endsWith('; checker ty on')).toBe(true);
      },
    );

    // Round two (reviews A6, B6): the default createTy hands the link config's budget.
    it(
      'budgets from config reach the real link: a 1 ms file budget times sites out and fails the check',
      { timeout: 120_000 },
      async () => {
        const root = await scratch();
        await writeFile(join(root, 'main.py'), LANDINGS);
        const { engine, report } = await indexed(root, realDeps(recordingHost()), {
          resolve: { checker: { perFileMs: 1, perSiteMs: 1 }, python: { checker: 'fill' } },
        });
        expect(report.warnings.some((w) => w.startsWith('resolve: '))).toBe(true);
        const row = await health(engine, root);
        expect(row.state).toBe('fail');
        expect(row.detail).toMatch(/timedOutSites [1-9][0-9]*; /);
      },
    );

    it(
      'INV-23: the server killed three times: degraded for good, python-path answers, resolution-health fails',
      { timeout: 120_000 },
      async () => {
        const root = await scratch();
        await writeFile(join(root, 'main.py'), LANDINGS);
        // Round two (reviews A7, B13): two more files, resolved after main.py (set order). Each has a g.greet(),
        // python-path's to leave open, so each takes a life with it at least, and z.py's is the third.
        const user =
          'from main import Greeter, helper\n\n\nhelper()\n(g,) = (Greeter(),)\ng.greet()\n';
        for (const name of ['y.py', 'z.py']) {
          // oxlint-disable-next-line no-await-in-loop -- one file after the other
          await writeFile(join(root, name), user);
        }
        // Each life is killed as soon as it first writes to stdout.
        const host = recordingHost((handle) => {
          let killed = false;
          handle.onStdout(() => {
            if (killed) return;
            killed = true;
            handle.kill();
          });
        });
        // The default link, its batches recorded.
        const batches: ResolveBatch[] = [];
        const recorded = (options: TyLinkOptions): Resolver => {
          const link = createTy(options);
          return {
            id: link.id,
            precision: link.precision,
            capabilities: link.capabilities,
            open: (ws) => link.open(ws),
            fileChanged: (path, text) => link.fileChanged(path, text),
            async resolve(path, refs, ctx) {
              const batch = await link.resolve(path, refs, ctx);
              batches.push(batch);
              return batch;
            },
            nextRound: async () => link.nextRound?.(),
            status: () => link.status(),
            close: () => link.close(),
          };
        };
        const { memory, engine, report } = await indexed(root, {
          ...realDeps(host),
          createTy: recorded,
        });
        // Decision 346: never silent.
        expect(report.warnings).toContainEqual(expect.stringContaining('ty did not answer'));
        // Three lives, never a fourth.
        expect(host.spawned).toHaveLength(3);
        // z.py, whose sites the third death took: every one backend-unavailable, the batch degraded.
        const z = batches.find((b) => b.diagnostics.filePath === 'z.py');
        // The server lived when z.py was begun, so a receiver, no question for ty, was declined (`no-resolver`).
        const asked = z?.resolutions.filter((r) => r.reason !== 'no-resolver');
        expect(asked?.length).toBeGreaterThan(0);
        expect(new Set(asked?.map((r) => r.reason))).toEqual(new Set(['backend-unavailable']));
        expect(z?.diagnostics).toMatchObject({ backend: 'degraded', degraded: true });
        // The checker's g.greet() edge is gone; python-path's answers remain, z.py's included.
        expect(await resolutionLines(memory)).toEqual(
          [
            ...LANDING_EDGES.slice(0, 2),
            // BMO-204: python-path's loads too, untouched by the checker's death.
            ...['y.py', 'z.py'].flatMap((file) => [
              `CALLS file:${file}:CALL:$root:0 -> \`main.py\`/helper(). status=resolved`,
              `CALLS file:${file}:CALL:$root:1 -> \`main.py\`/Greeter# status=resolved`,
              `IMPORTS file:${file}:IMPORT:$root:0 -> \`main.py\`/Greeter# status=resolved`,
              `IMPORTS file:${file}:IMPORT:$root:0 -> \`main.py\`/helper(). status=resolved`,
              `LOADS file:${file}:IMPORT:$root:0 -> \`main.py\`/`,
            ]),
          ].toSorted(),
        );
        const row = await health(engine, root);
        expect(row.state).toBe('fail');
        expect(row.localisedTo).toContain('z.py');
        expect(row.detail).toMatch(/; backend degraded, restarts 2; checker ty on$/);
      },
    );
  },
);
