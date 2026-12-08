// BMO-191 (sprint PV1a; owner decision 348, controller decisions 348a and 348d): the engine judges
// its Python files with CPython (EngineDeps.locatePython), in an index and in each watch batch. CPython
// here is a scripted fake behind EngineDeps.processHost, answering each file's text from a table, so
// every rule is pinned on any machine. Expected values come from EngineDeps.locatePython's doc comment,
// python-validity.ts's rules and decision 348d, never from running the code. The tree-damage texts are
// engine-python-versions.test.ts's R8 fixtures (PEP 696 default 1:6 error, lazy import 1:0 error).

import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import type { ProcessHost } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, TimerApi, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineDeps } from './engine';
import type { IndexConfig, IndexReport, StoreTarget, WatchEvent } from './port';
import {
  CHECK_BUDGET_MS,
  START_BUDGET_MS,
  WORKER_SOURCE,
  type LocatePython,
  type PythonLocation,
} from './python-validity';
import type { PythonRelease } from './python-versions';

const TARGET: StoreTarget = { host: 'localhost', port: 6390, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const ALL: readonly PythonRelease[] = ['3.11', '3.12', '3.13', '3.14', '3.15'];

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<unknown>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-py-validity-'));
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

const PROJ = (spec: string): string => `[project]\nname = "p"\nrequires-python = "${spec}"\n`;
const PEP_696 = 'def f[T = int](x):\n    return x\n';
const LAZY = 'lazy import json\n';
const CRASH = 'x = "this file crashes the checker"\n';

/** What the fake CPython answers for one file at one release. */
type Answer =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly type: string;
      readonly msg: string;
      readonly line: number;
      readonly col: number;
    }
  | 'crash';
const OK: Answer = { ok: true };
const bad = (line: number, col: number, msg: string): Answer => ({
  ok: false,
  type: 'SyntaxError',
  msg,
  line,
  col,
});

/**
 * The fake's table: a text it lists is answered per release (a release the entry lacks accepts it);
 * any other text is accepted. PEP 696 defaults arrive in 3.13, lazy imports in 3.15.
 */
const TYPE_ALIAS = 'type X = int\n';
const TABLE: ReadonlyMap<string, Readonly<Record<string, Answer>>> = new Map([
  [PEP_696, { '3.11': bad(1, 7, "expected ']'"), '3.12': bad(1, 7, "expected ']'") }],
  // round two: a PEP 695 alias the tree reads cleanly (BMO-160 1a: floor 3.12, type-alias at 1:0)
  [TYPE_ALIAS, { '3.11': bad(1, 5, 'invalid syntax') }],
  [
    LAZY,
    {
      '3.11': bad(1, 5, 'invalid syntax'),
      '3.12': bad(1, 5, 'invalid syntax'),
      '3.13': bad(1, 5, 'invalid syntax'),
      '3.14': bad(1, 5, 'invalid syntax'),
    },
  ],
  ['return 1\n', Object.fromEntries(ALL.map((r) => [r, bad(1, 0, "'return' outside function")]))],
  [CRASH, Object.fromEntries(ALL.map((r) => [r, 'crash' as const]))],
]);

/**
 * A fake CPython per release behind one ProcessHost: `cpython-3.Y` is release 3.Y. Each child writes
 * its ready line, then answers each request line by TABLE (a crash exits with code 1). `asked` holds
 * every request as `<release> <text>`; `spawns` every spawn.
 */
function fakeCpython() {
  const spawns: {
    command: string;
    args: readonly string[];
    cwd: string | undefined;
    ended: boolean;
    killed: boolean;
  }[] = [];
  const asked: string[] = [];
  const host: ProcessHost = {
    spawn(command, args, options) {
      const release = command.replace(/^cpython-/, '');
      const outs: ((chunk: Uint8Array) => void)[] = [];
      const exits: ((code: number | null) => void)[] = [];
      const record = { command, args, cwd: options?.cwd, ended: false, killed: false };
      spawns.push(record);
      const emit = (line: string): void => {
        if (record.ended) return;
        for (const l of outs) l(new TextEncoder().encode(`${line}\n`));
      };
      const exit = (code: number | null): void => {
        if (record.ended) return;
        record.ended = true;
        for (const l of exits) l(code);
      };
      setImmediate(() => emit(JSON.stringify({ ready: release, impl: 'cpython' })));
      let buffer = '';
      return {
        write(chunk) {
          buffer += new TextDecoder().decode(chunk);
          for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
            const line = buffer.slice(0, at);
            buffer = buffer.slice(at + 1);
            const request: unknown = JSON.parse(line);
            const id: unknown = Reflect.get(Object(request), 'id');
            const text = Buffer.from(
              String(Reflect.get(Object(request), 'src')),
              'base64',
            ).toString();
            asked.push(`${release} ${text}`);
            const answer = TABLE.get(text)?.[release] ?? OK;
            setImmediate(() =>
              answer === 'crash' ? exit(1) : emit(JSON.stringify({ id, ...answer })),
            );
          }
        },
        onStdout: (l) => void outs.push(l),
        onExit: (l) => void exits.push(l),
        kill: () => {
          record.killed = true;
          setImmediate(() => exit(null));
        },
      };
    },
  };
  return { host, spawns, asked };
}

/** Every release found as `cpython-3.Y`, but those `missing` names. */
function locator(missing: Partial<Record<PythonRelease, string>> = {}): LocatePython {
  return (release) => {
    const reason = missing[release];
    const location: PythonLocation =
      reason === undefined
        ? { kind: 'found', command: `cpython-${release}` }
        : { kind: 'unavailable', reason };
    return Promise.resolve(location);
  };
}

function engineWith(deps: EngineDeps) {
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { ...deps, memoryStore: memory },
  );
  return { engine, memory };
}

/** A written index of `root` (the memory store), or interrupted by `signal`. */
async function index(
  deps: EngineDeps,
  root: string,
  config: Partial<IndexConfig> = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<{ report: IndexReport; memory: MemoryStore }> {
  const { engine, memory } = engineWith(deps);
  const session = await engine.connect(TARGET, { readOnly: false });
  try {
    const report = await engine.index(
      { config: { root, ...config }, session, resumeFrom: null },
      () => {},
      signal,
    );
    return { report, memory };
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
const syntaxErrorOn = (g: GraphPayload, path: string): unknown =>
  g.nodes.find((n) => n.id === `file:${path}`)?.data?.['syntax_error'];
const errorsOf = (report: IndexReport): (readonly [string, string | undefined])[] =>
  report.files.map((f) => [f.path, f.syntaxError] as const);

describe('index without EngineDeps.locatePython: validity off', () => {
  it('nothing is judged or spawned; the tree is all syntax_error says', async () => {
    const cpython = fakeCpython();
    const root = await tree({
      'pyproject.toml': PROJ('>=3.11'),
      'r.py': 'return 1\n',
      'lazy.py': LAZY,
    });
    const { report } = await index({ processHost: cpython.host }, root);
    expect(report.python.validity).toEqual({ state: 'off', releases: [] });
    expect(errorsOf(report)).toEqual([
      ['lazy.py', '1:0 error'],
      ['r.py', undefined],
    ]);
    expect(cpython.spawns).toEqual([]);
  });
});

describe('index with EngineDeps.locatePython (decision 348d)', () => {
  it('a declared range: judged from its oldest release; the FILE and IndexedFile carry the text; .ts is never sent', async () => {
    const cpython = fakeCpython();
    const root = await tree({
      'pyproject.toml': PROJ('>=3.12'),
      'a.py': 'x = 1\n',
      'gen.py': PEP_696,
      'm.py': 'def f() -> int: ...\n',
      'web/d.ts': 'export const d = 1;\n',
    });
    const { report, memory } = await index(
      { processHost: cpython.host, locatePython: locator() },
      root,
    );
    const GEN = "1:7 rejected 3.12 SyntaxError: expected ']'; accepted by 3.13";
    expect(errorsOf(report)).toEqual([
      ['a.py', undefined],
      ['gen.py', GEN],
      ['m.py', undefined],
      ['web/d.ts', undefined],
    ]);
    const g = await payloadOf(memory);
    expect(['a.py', 'gen.py', 'm.py', 'web/d.ts'].map((p) => syntaxErrorOn(g, p))).toEqual([
      undefined,
      GEN,
      undefined,
      undefined,
    ]);
    // Only Python files, only releases of the range (3.11 is below it, and no rejection needs it).
    expect(cpython.asked.every((a) => !a.includes('export const d'))).toBe(true);
    expect(new Set(cpython.asked.map((a) => a.slice(0, 4)))).toEqual(
      new Set(['3.12', '3.13', '3.14', '3.15']),
    );
    expect(report.python.validity).toEqual({
      state: 'on',
      releases: ['3.12', '3.13', '3.14', '3.15'].map((release) => ({
        release,
        interpreter: `cpython-${release}`,
        reason: null,
        judged: 3,
        notJudged: 0,
        unchecked: 0,
      })),
    });
    // R8 reads the tree's damage only: gen.py's tree is damaged (1:6 error), so it is floor-unknown.
    expect(report.python.floorUnknown).toEqual([{ path: 'gen.py', damagedAt: '1:6' }]);
    expect(report.warnings).toEqual([]);
  });

  it('each worker is spawned isolated, in the temp directory, and is gone when the index ends', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'pyproject.toml': PROJ('>=3.14'), 'a.py': 'x = 1\n' });
    await index({ processHost: cpython.host, locatePython: locator() }, root);
    const byCommand = cpython.spawns.toSorted((a, b) => a.command.localeCompare(b.command));
    expect(byCommand.map((s) => [s.command, s.args, s.cwd])).toEqual([
      ['cpython-3.14', ['-I', '-S', '-c', WORKER_SOURCE], tmpdir()],
      ['cpython-3.15', ['-I', '-S', '-c', WORKER_SOURCE], tmpdir()],
    ]);
    // Disposed: every worker was killed, or had exited.
    expect(cpython.spawns.every((s) => s.ended || s.killed)).toBe(true);
  });

  it('CPython rejects a file the tree misread: the rejection replaces the tree damage; floor-unknown still reads the tree', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'pyproject.toml': PROJ('>=3.11'), 'b/lazy.py': LAZY });
    const { report } = await index({ processHost: cpython.host, locatePython: locator() }, root);
    expect(errorsOf(report)).toContainEqual([
      'b/lazy.py',
      '1:5 rejected 3.11 SyntaxError: invalid syntax; accepted by 3.15',
    ]);
    expect(report.python.floorUnknown).toEqual([{ path: 'b/lazy.py', damagedAt: '1:0' }]);
  });

  it('CPython accepts a file the tree misread: the tree damage stays (its graph is partial)', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'lazy.py': LAZY });
    const { report, memory } = await index(
      { processHost: cpython.host, locatePython: locator() },
      root,
      { pythonRequiresPython: '>=3.15' },
    );
    expect(errorsOf(report)).toEqual([['lazy.py', '1:0 error']]);
    expect(syntaxErrorOn(await payloadOf(memory), 'lazy.py')).toBe('1:0 error');
    expect(cpython.asked).toEqual([`3.15 ${LAZY}`]);
  });

  it('the oldest release of the range is missing: every file unchecked naming it, nothing newer asked, one warning', async () => {
    const cpython = fakeCpython();
    const root = await tree({
      'pyproject.toml': PROJ('>=3.12'),
      'a.py': 'x = 1\n',
      'r.py': 'return 1\n',
    });
    const { report, memory } = await index(
      { processHost: cpython.host, locatePython: locator({ '3.12': 'no CPython 3.12 found' }) },
      root,
    );
    const UNCHECKED = '1:0 unchecked 3.12: no CPython 3.12 found';
    expect(errorsOf(report)).toEqual([
      ['a.py', UNCHECKED],
      ['r.py', UNCHECKED],
    ]);
    expect(syntaxErrorOn(await payloadOf(memory), 'a.py')).toBe(UNCHECKED);
    expect(cpython.spawns).toEqual([]);
    expect(report.python.validity).toEqual({
      state: 'on',
      releases: [
        {
          release: '3.12',
          interpreter: null,
          reason: 'no CPython 3.12 found',
          judged: 0,
          notJudged: 2,
          unchecked: 2,
        },
      ],
    });
    expect(report.warnings).toEqual([
      'no CPython 3.12 found: 2 files unchecked; set CPG_PYTHON_3_12 or install it',
    ]);
  });

  it('a worker crash leaves the file it held unchecked; the run goes on and the next file is judged', async () => {
    const cpython = fakeCpython();
    const root = await tree({
      'pyproject.toml': PROJ('==3.12.*'),
      // first in walk order, so first to the 3.12 worker: the files after it need a new worker
      'a.py': CRASH,
      'b.py': 'x = 1\n',
      'c.py': 'return 1\n',
    });
    const { report } = await index({ processHost: cpython.host, locatePython: locator() }, root);
    const EXITED = 'the CPython 3.12 checker exited (code 1)';
    expect(errorsOf(report)).toEqual([
      ['a.py', `1:0 unchecked 3.12: ${EXITED}`],
      ['b.py', undefined],
      ['c.py', "1:0 rejected 3.12 SyntaxError: 'return' outside function"],
    ]);
    expect(report.python.validity.releases.find((r) => r.release === '3.12')).toEqual({
      release: '3.12',
      interpreter: 'cpython-3.12',
      reason: EXITED,
      judged: 2,
      notJudged: 1,
      unchecked: 1,
    });
    expect(report.warnings).toEqual([`CPython 3.12 at cpython-3.12: 1 file unchecked: ${EXITED}`]);
    expect(cpython.spawns.filter((s) => s.command === 'cpython-3.12').length).toBe(2);
  });

  it('no pyproject: valid when the newest release accepts; rejected by all is rejected at the newest', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'a.py': 'x = 1\n', 'r.py': 'return 1\n' });
    const { report } = await index({ processHost: cpython.host, locatePython: locator() }, root);
    expect(errorsOf(report)).toEqual([
      ['a.py', undefined],
      ['r.py', "1:0 rejected 3.15 SyntaxError: 'return' outside function"],
    ]);
    expect(cpython.asked.filter((a) => a.endsWith('x = 1\n'))).toEqual(['3.15 x = 1\n']);
    expect(cpython.asked.filter((a) => a.endsWith('return 1\n')).map((a) => a.slice(0, 4))).toEqual(
      ['3.15', '3.14', '3.13', '3.12', '3.11'],
    );
  });

  it('python.requires_python overrides the pyproject: judged on its range only', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'pyproject.toml': PROJ('>=3.11'), 'a.py': 'x = 1\n' });
    await index({ processHost: cpython.host, locatePython: locator() }, root, {
      pythonRequiresPython: '==3.13.*',
    });
    expect(cpython.asked).toEqual(['3.13 x = 1\n']);
  });

  it('an interrupted index judges nothing: on, with no rows', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'a.py': 'return 1\n' });
    const { report } = await index(
      { processHost: cpython.host, locatePython: locator() },
      root,
      {},
      AbortSignal.abort(),
    );
    expect(report.interrupted).toBe(true);
    expect(report.python.validity).toEqual({ state: 'on', releases: [] });
    expect(cpython.spawns).toEqual([]);
  });
});

// ── the watch ──

/** A watch starts with an index and judges each save: more than vitest's 5 s on a loaded machine. */
const WATCH_MS = 30_000;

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

async function watched(root: string, deps: EngineDeps) {
  const backend = fakeBackend();
  const { engine, memory } = engineWith({ ...deps, watchBackend: backend });
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  const done = engine.watch(
    { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
    (e) => void events.push(e),
    controller.signal,
  );
  running.push(done);
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = (): number => events.filter((e) => e.kind === 'batch').length;
  /** Fires one `kind` event at `path` (after the disk has it), and resolves on its batch. */
  async function fire(
    kind: 'created' | 'changed' | 'deleted' | 'moved',
    path: string,
    fromPath?: string,
  ): Promise<void> {
    const before = batches();
    backend.fire({
      kind,
      path: join(root, path),
      entry: 'file',
      observedAt: Date.now(),
      ...(fromPath !== undefined ? { fromPath: join(root, fromPath) } : {}),
    });
    await until(() => batches() > before, `a batch for ${path}`);
  }
  /** Writes `text` to `path`, fires one change, and resolves on its batch. */
  async function save(path: string, text: string): Promise<void> {
    await writeFile(join(root, path), text);
    await fire('changed', path);
  }
  /** Writes a new file at `path` (its directory exists) and fires its creation. */
  async function create(path: string, text: string): Promise<void> {
    await writeFile(join(root, path), text);
    await fire('created', path);
  }
  /** Deletes `path` and fires its deletion. */
  async function remove(path: string): Promise<void> {
    await rm(join(root, path));
    await fire('deleted', path);
  }
  /** Renames `from` to `to` and fires one native move. */
  async function move(from: string, to: string): Promise<void> {
    await rename(join(root, from), join(root, to));
    await fire('moved', to, from);
  }
  const warnings = (): string[] => events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []));
  const stop = async (): Promise<void> => {
    controller.abort();
    await done;
  };
  // The watch's session holds the store open: read it in place (closing it here would stop the watch's
  // writes), as parse-timeout.test.ts and parser-missing.test.ts do.
  const graph = async (): Promise<GraphPayload> => memory.readAll();
  return { events, save, create, remove, move, warnings, stop, graph };
}

describe('watch with EngineDeps.locatePython (decision 348d Q5)', () => {
  it(
    'each save is judged: a rejection is written, and a fix clears it; one validator for the watch',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({ 'pyproject.toml': PROJ('>=3.12'), 'a.py': 'x = 1\n' });
      const w = await watched(root, { processHost: cpython.host, locatePython: locator() });
      expect(syntaxErrorOn(await w.graph(), 'a.py')).toBeUndefined();

      await w.save('a.py', 'return 1\n');
      expect(syntaxErrorOn(await w.graph(), 'a.py')).toBe(
        "1:0 rejected 3.12 SyntaxError: 'return' outside function",
      );
      const spawnedAfterFirst = cpython.spawns.length;

      await w.save('a.py', 'x = 2\n');
      expect(syntaxErrorOn(await w.graph(), 'a.py')).toBeUndefined();
      // The watch's workers serve every save: none is spawned for the second.
      expect(cpython.spawns.length).toBe(spawnedAfterFirst);
      expect(w.warnings()).toEqual([]);

      await w.stop();
      expect(cpython.spawns.every((s) => s.ended || s.killed)).toBe(true);
    },
    WATCH_MS,
  );

  it(
    'a save judged while the oldest release is missing: unchecked, and the batch warns once',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({ 'pyproject.toml': PROJ('>=3.13'), 'a.py': 'x = 1\n' });
      const w = await watched(root, {
        processHost: cpython.host,
        locatePython: locator({ '3.13': 'no CPython 3.13 found' }),
      });
      const before = w.warnings().length;
      await w.save('a.py', 'x = 2\n');
      expect(syntaxErrorOn(await w.graph(), 'a.py')).toBe(
        '1:0 unchecked 3.13: no CPython 3.13 found',
      );
      expect(w.warnings().slice(before)).toEqual([
        'no CPython 3.13 found: 1 file unchecked; set CPG_PYTHON_3_13 or install it',
      ]);
    },
    WATCH_MS,
  );

  it(
    'a pyproject.toml changed during the watch: the batch warns, and saves keep the ranges read at the start',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({ 'pyproject.toml': PROJ('>=3.12'), 'a.py': 'x = 1\n' });
      const w = await watched(root, { processHost: cpython.host, locatePython: locator() });
      const before = w.warnings().length;
      await w.save('pyproject.toml', PROJ('>=3.13'));
      expect(w.warnings().slice(before)).toEqual([
        'pyproject.toml changed: the watch judges Python files against the ranges read when it started, until the next index',
      ]);
      // gen.py's PEP 696 default is 3.13 syntax: under the starting range (3.12) it is rejected at 3.12.
      await w.save('a.py', PEP_696);
      expect(syntaxErrorOn(await w.graph(), 'a.py')).toBe(
        "1:7 rejected 3.12 SyntaxError: expected ']'; accepted by 3.13",
      );
    },
    WATCH_MS,
  );
});

// ── round two (test review of c51dad4) ──

describe('index with EngineDeps.locatePython: R7 and R8 read the tree (round two)', () => {
  const NEWER = [
    { path: 'clean.py', floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
  ];

  it('a clean tree CPython rejects: newer-syntax still lists it, floor-unknown does not', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'pyproject.toml': PROJ('>=3.11'), 'clean.py': TYPE_ALIAS });
    const { report } = await index({ processHost: cpython.host, locatePython: locator() }, root);
    expect(errorsOf(report)).toEqual([
      ['clean.py', '1:5 rejected 3.11 SyntaxError: invalid syntax; accepted by 3.12'],
    ]);
    expect([report.python.newerSyntax, report.python.floorUnknown]).toEqual([NEWER, []]);
  });

  it('a clean tree CPython could not judge: newer-syntax still lists it, floor-unknown does not', async () => {
    const cpython = fakeCpython();
    const root = await tree({ 'pyproject.toml': PROJ('>=3.11'), 'clean.py': TYPE_ALIAS });
    const { report } = await index(
      { processHost: cpython.host, locatePython: locator({ '3.11': 'no CPython 3.11 found' }) },
      root,
    );
    expect(errorsOf(report)).toEqual([['clean.py', '1:0 unchecked 3.11: no CPython 3.11 found']]);
    expect([report.python.newerSyntax, report.python.floorUnknown]).toEqual([NEWER, []]);
  });
});

describe('index: EngineDeps.timers reach the validator (round two)', () => {
  it('the start and check budgets are armed on the timers the engine was given', async () => {
    const delays: number[] = [];
    const handles = new Map<number, ReturnType<typeof setTimeout>>();
    let next = 1;
    const timers: TimerApi = {
      setTimeout(fn, ms) {
        delays.push(ms);
        const id = next++;
        handles.set(id, setTimeout(fn, ms));
        return id;
      },
      clearTimeout(handle) {
        if (typeof handle !== 'number') return;
        clearTimeout(handles.get(handle));
        handles.delete(handle);
      },
    };
    const cpython = fakeCpython();
    const root = await tree({ 'a.py': 'x = 1\n' });
    await index({ processHost: cpython.host, locatePython: locator(), timers }, root);
    expect([delays.includes(START_BUDGET_MS), delays.includes(CHECK_BUDGET_MS)]).toEqual([
      true,
      true,
    ]);
  });
});

describe('watch: every pyproject.toml change warns (round two)', () => {
  it(
    'one created in a subdirectory, and the root one deleted: each batch warns with its path',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({ 'pyproject.toml': PROJ('>=3.12'), 'pkg/a.py': 'x = 1\n' });
      const w = await watched(root, { processHost: cpython.host, locatePython: locator() });
      const before = w.warnings().length;
      await w.create('pkg/pyproject.toml', PROJ('>=3.13'));
      await w.remove('pyproject.toml');
      const tail =
        'changed: the watch judges Python files against the ranges read when it started, until the next index';
      expect(w.warnings().slice(before)).toEqual([
        `pkg/pyproject.toml ${tail}`,
        `pyproject.toml ${tail}`,
      ]);
    },
    WATCH_MS,
  );
});

// ── after the implementation: sabotage gaps (PV1a mutants 28 and 29) ──

describe('watch: sabotage gaps', () => {
  it(
    'a saved TypeScript file is never judged by CPython, even when its text is one CPython rejects',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({
        'pyproject.toml': PROJ('>=3.11'),
        'a.py': 'x = 1\n',
        'm.ts': 'let y = 1;\n',
      });
      const w = await watched(root, { processHost: cpython.host, locatePython: locator() });
      // Valid TypeScript, and a text the fake CPython rejects at 3.11.
      await w.save('m.ts', TYPE_ALIAS);
      expect(cpython.asked.filter((a) => a.endsWith(TYPE_ALIAS))).toEqual([]);
      expect(syntaxErrorOn(await w.graph(), 'm.ts')).toBeUndefined();
    },
    WATCH_MS,
  );

  it(
    'a pyproject.toml moved away warns with the path it left',
    async () => {
      const cpython = fakeCpython();
      const root = await tree({ 'pyproject.toml': PROJ('>=3.12'), 'a.py': 'x = 1\n' });
      const w = await watched(root, { processHost: cpython.host, locatePython: locator() });
      const before = w.warnings().length;
      await w.move('pyproject.toml', 'pyproject.old');
      expect(w.warnings().slice(before)).toEqual([
        'pyproject.toml changed: the watch judges Python files against the ranges read when it started, until the next index',
      ]);
    },
    WATCH_MS,
  );
});
