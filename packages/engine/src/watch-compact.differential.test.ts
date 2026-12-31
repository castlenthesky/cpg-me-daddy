// The watch holds a compact form of each file (BMO-157; owner decision 187, controller decisions 191
// and 192): identity is the bar. Every replace-file a watch writes equals, byte for byte, what
// master's watch wrote from its full held extractions. The oracle is master's resolve pass
// (../test/oracle/resolve-pass, a frozen copy of eae1b4c's src/resolve-pass.ts) over the latest
// extraction of every held file (each recorded from the engine's own extractor), turned into ops as
// master's index and watch.ts built them: `attachSourceFile(toWriteOp(r?.file ?? file, r?.resolved ??
// [], seq, build))` (build: the engine's extractBuild, BMO-186) for each extracted file in
// extraction order, then the same for each of the pass's dependents. After every step the watched
// store also equals a fresh index of the tree (the watch-orphans oracle). The named rows are the
// sprint 79 report's cases: a CALL whose resolver edge goes away gets the extractor's I11 edge
// back, a dependent's resolution carrier is set and then cleared, a re-resolved dependent carries
// its definer's SYMBOL. Each row asserts, on the oracle's ops (the expected values, never the
// watch's), that it exercises what it names. The seeded sequences use a test-local LCG; their
// anti-vacuity counts prove they hit every case too.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtractor, type ExtractedFile, type Extractor } from '@cpg/extract';
import { isWorkspacePath, type GraphPayload, type WorkspacePath } from '@cpg/model';
import type { ResolveBatch } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { toWriteOp, type WriteOp } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runResolvePass as masterPass } from '../test/oracle/resolve-pass';
import { attachSourceFile, type ReplaceFileOp } from './code-tier';
import { createEngine, defaultResolvers } from './engine';
import type * as HeldFiles from './held-files';
import type { StoreTarget, WatchEvent } from './port';

// BMO-204 (controller decision 354b point 3): a deliberately wrong watch for the row that shows the
// amended oracle bites. With the fault on, the watch's compact held form leaves out each side-effect
// import's sourceText (HeldLookupNode.sourceText, the one piece of the held form that exists only for
// LOADS). Off, as every other row runs, compactFile is the shipped one.
const compactFault = vi.hoisted(() => ({ dropSourceText: false }));
vi.mock('./held-files', async (importOriginal) => {
  const real = await importOriginal<typeof HeldFiles>();
  return {
    ...real,
    compactFile: (file: ExtractedFile): HeldFiles.HeldFile => {
      const held = real.compactFile(file);
      if (!compactFault.dropSourceText) return held;
      return { ...held, lookup: held.lookup.map(({ sourceText: _left, ...node }) => node) };
    },
  };
});

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
/** The extraction build the watched engine is given: every replace-file carries it (INV-30). */
const BUILD = 'b'.repeat(64);

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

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
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const edgeLine = (e: GraphPayload['edges'][number]): string =>
  `${e.source} -${String(e.type)}-> ${e.target} ${JSON.stringify(Object.entries(e.data ?? {}).toSorted(([x], [y]) => byText(x, y)))}`;
const shapeOf = (g: GraphPayload): string =>
  JSON.stringify([
    g.nodes.map((n) => n.id).toSorted(byText),
    g.edges.map(edgeLine).toSorted(byText),
  ]);

async function freshIndex(root: string): Promise<GraphPayload> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return memory.readAll();
}

/** What the rows and the seeded sequences must have exercised, counted on the oracle's ops. */
interface Seen {
  i11Restored: number;
  carrierSet: number;
  carrierCleared: number;
  carried: number;
  dependents: number;
}

const isI11 = (e: ReplaceFileOp['edges'][number]): boolean =>
  e.type === 'CALLS' && !('resolvedBy' in e.properties);
const carrierKeys = (op: ReplaceFileOp | undefined): Set<string> =>
  new Set(op?.nodes.filter((n) => 'resolution_status' in n.properties).map((n) => n.key) ?? []);

/** Master's held form: the latest full extraction per file, and the batches its last pass applied. */
class MasterWatch {
  readonly seen: Seen = {
    i11Restored: 0,
    carrierSet: 0,
    carrierCleared: 0,
    carried: 0,
    dependents: 0,
  };
  private readonly full = new Map<WorkspacePath, ExtractedFile>();
  private held: ReadonlyMap<WorkspacePath, ResolveBatch> = new Map();
  private readonly last = new Map<string, ReplaceFileOp>();

  constructor(private readonly root: string) {}

  /** The replace-files master wrote for one index or batch, seq aside, in write order. */
  async ops(
    extracted: readonly ExtractedFile[],
    deleted: readonly WorkspacePath[],
    index: boolean,
  ): Promise<ReplaceFileOp[]> {
    if (!index && extracted.length === 0 && deleted.length === 0) return [];
    const files = new Map(this.full);
    for (const path of deleted) files.delete(path);
    for (const file of extracted) files.set(file.path, file);
    const outcome = await masterPass([...files.values()], {
      rootPath: this.root,
      sourceRoots: 'auto',
      createLinks: defaultResolvers,
      ...(index ? {} : { held: this.held, resolve: new Set(extracted.map((f) => f.path)) }),
    });
    const r = outcome.kind === 'resolved' ? outcome : undefined;
    const out = extracted.map((file) => {
      const got = r?.files.get(file.path);
      return this.write(toWriteOp(got?.file ?? file, got?.resolved ?? [], 0, BUILD), false);
    });
    for (const path of r?.dependents ?? []) {
      const got = r?.files.get(path);
      const own = this.full.get(path);
      if (got === undefined || own === undefined) continue;
      if (got.file.symbols.length > own.symbols.length) this.seen.carried += 1;
      out.push(this.write(toWriteOp(got.file, got.resolved, 0, BUILD), true));
    }
    this.full.clear();
    for (const [path, file] of files) this.full.set(path, file);
    this.held = r?.batches ?? new Map();
    return out;
  }

  private write(op: ReplaceFileOp, dependent: boolean): ReplaceFileOp {
    const attached = attachSourceFile(op).op;
    const before = this.last.get(op.file);
    this.last.set(op.file, attached);
    if (!dependent) return attached;
    this.seen.dependents += 1;
    const had = new Set(before?.edges.filter(isI11).map((e) => `${e.fromKey} ${e.toKey}`));
    if (attached.edges.some((e) => isI11(e) && !had.has(`${e.fromKey} ${e.toKey}`))) {
      this.seen.i11Restored += 1;
    }
    const was = carrierKeys(before);
    const now = carrierKeys(attached);
    if ([...now].some((k) => !was.has(k))) this.seen.carrierSet += 1;
    if ([...was].some((k) => !now.has(k))) this.seen.carrierCleared += 1;
    return attached;
  }
}

/** Each written replace-file against master's, byte for byte (seq is the watch's own). */
function differences(
  step: string,
  written: readonly WriteOp[],
  expected: readonly ReplaceFileOp[],
) {
  const got = written.filter((op): op is ReplaceFileOp => op.kind === 'replace-file');
  const problems: unknown[] = [];
  if (got.length !== expected.length) {
    problems.push({
      step,
      written: got.map((op) => op.file),
      expected: expected.map((op) => op.file),
    });
  }
  for (const [i, op] of got.entries()) {
    const want = expected[i];
    if (want !== undefined && JSON.stringify(op) !== JSON.stringify({ ...want, seq: op.seq })) {
      problems.push({ step, file: op.file, differs: true });
    }
  }
  return problems;
}

type Files = Readonly<Record<string, string>>;
/** One step: files written (created or changed), then files removed. */
interface Step {
  readonly write?: Files;
  readonly remove?: readonly string[];
}

/** Watches `files`, applies `steps`, and returns every difference from master and a fresh index. */
async function differential(
  files: Files,
  steps: readonly Step[],
  master?: (root: string) => MasterWatch,
) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-compact-'));
  roots.push(root);
  const present = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    present.add(path);
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, path), text);
  }
  const memory = createMemoryStore();
  const writes: WriteOp[] = [];
  /** Round two (review A9): every write and every readFile, in the order the watch made them. */
  const log: string[] = [];
  const recording: MemoryStore = {
    ...memory,
    async write(op) {
      writes.push(op);
      log.push(`write ${op.kind} ${'file' in op ? op.file : ''}`);
      return memory.write(op);
    },
    async readFile(file) {
      log.push(`read ${file}`);
      return memory.readFile(file);
    },
  };
  const base = createExtractor();
  const extractions: ExtractedFile[] = [];
  const extractor: Extractor = {
    contractVersion: base.contractVersion,
    grammars: base.grammars,
    coverage: (grammar) => base.coverage(grammar),
    extract(request) {
      const out = base.extract(request);
      if (out.kind !== 'failed') extractions.push(out.file);
      return out;
    },
  };
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    {
      memoryStore: recording,
      watchBackend: backend,
      extractor,
      extractBuild: () => Promise.resolve(BUILD),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const oracle = master?.(root) ?? new MasterWatch(root);
  const problems = differences('index', writes, await oracle.ops(extractions, [], true));

  for (const [n, step] of steps.entries()) {
    const raws: RawWatchEvent[] = [];
    const at = (kind: RawWatchEvent['kind'], path: string): RawWatchEvent => ({
      kind,
      path: join(root, path),
      entry: 'file',
      observedAt: Date.now(),
    });
    for (const [path, text] of Object.entries(step.write ?? {})) {
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      await writeFile(join(root, path), text);
      raws.push(at(present.has(path) ? 'changed' : 'created', path));
      present.add(path);
    }
    for (const path of step.remove ?? []) {
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      await rm(join(root, path));
      raws.push(at('deleted', path));
      present.delete(path);
    }
    const mark = writes.length;
    const marked = extractions.length;
    const logged = log.length;
    const before = events.filter((e) => e.kind === 'batch').length;
    backend.fire(...raws);
    // oxlint-disable-next-line no-await-in-loop -- one step after the other
    await until(
      () => events.filter((e) => e.kind === 'batch').length > before,
      `batch ${String(n)}`,
    );
    const written = writes.slice(mark);
    const deleted = written.flatMap((op) => (op.kind === 'delete-file' ? [op.file] : []));
    // oxlint-disable-next-line no-await-in-loop -- one step after the other
    const expected = await oracle.ops(extractions.slice(marked), deleted, false);
    problems.push(...differences(`step ${String(n)}`, written, expected));
    // Round two (review A9): one readFile per dependent master wrote, each right before that
    // dependent's own replace-file, so after every earlier write of the batch (held-files.ts's
    // rebuildReplaceFile doc).
    const stepLog = log.slice(logged);
    const dependents = expected.length - (extractions.length - marked);
    const reads = stepLog.flatMap((line, i) => (line.startsWith('read ') ? [i] : []));
    if (reads.length !== dependents) {
      problems.push({ step: n, reads: reads.length, dependents });
    }
    for (const i of reads) {
      const file = stepLog[i]?.slice('read '.length);
      if (stepLog[i + 1] !== `write replace-file ${file ?? ''}`) {
        problems.push({ step: n, read: file, next: stepLog[i + 1] });
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one step after the other
    const [watched, fresh] = await Promise.all([memory.readAll(), freshIndex(root)]);
    if (shapeOf(watched) !== shapeOf(fresh))
      problems.push({ step: n, graph: 'differs from a fresh index' });
  }
  return { problems, seen: oracle.seen };
}

const B_LEN = 'from a import len\n\n\ndef g(x):\n    return len(x)\n';
const B_HELPER =
  'def helper():\n    return 1\n\n\ndef g():\n    from a import helper\n    return helper()\n';

describe('the compact held form writes what the full one wrote (BMO-157)', () => {
  // Decisions 347e and 347j: b.py's import binds len, so CPython never reaches the builtin there and
  // the extractor writes no builtin CALLS, before the save or after it (it was `i11Restored > 0`).
  it('I11, builtin: a definer stops defining the name its importer calls, and no builtin CALLS comes back (347e: the import binds len)', async () => {
    const steps = [{ write: { 'a.py': 'def other(x):\n    return 0\n' } }];
    const { problems, seen } = await differential(
      { 'a.py': 'def len(x):\n    return 0\n', 'b.py': B_LEN },
      steps,
    );
    expect(problems).toEqual([]);
    expect(seen.dependents).toBeGreaterThan(0);
    expect(seen.i11Restored).toBe(0);
  });

  // Loop 15 decision 699: g's own import binds helper there, so when a.py stops defining it Python raises
  // ImportError and never calls b.py's helper. The extractor writes no CALLS to it, before the save or
  // after it (it was `i11Restored > 0`).
  it('I11, same file: a method-level import stops resolving, and no CALLS to the module-level def comes back (699: the import binds helper)', async () => {
    const steps = [{ write: { 'a.py': 'def nothing():\n    return 2\n' } }];
    const { problems, seen } = await differential(
      { 'a.py': 'def helper():\n    return 2\n', 'b.py': B_HELPER },
      steps,
    );
    expect(problems).toEqual([]);
    expect(seen.dependents).toBeGreaterThan(0);
    expect(seen.i11Restored).toBe(0);
  });

  it('the carrier: an import stops resolving (carrier set), then resolves again (carrier cleared)', async () => {
    const steps = [{ write: { 'a.py': 'y = 1\n' } }, { write: { 'a.py': 'x = 2\n' } }];
    const { problems, seen } = await differential(
      { 'a.py': 'x = 1\n', 'b.py': 'from a import x\n' },
      steps,
    );
    expect(problems).toEqual([]);
    expect([seen.carrierSet, seen.carrierCleared].every((n) => n > 0)).toBe(true);
  });

  it('a definer deleted, then created again: its importer re-resolves and carries the SYMBOL', async () => {
    const files = {
      'a.py': 'def f():\n    return 1\n',
      'b.py': 'from a import f\n\n\ndef g():\n    return f()\n',
    };
    const steps = [{ remove: ['a.py'] }, { write: { 'a.py': 'def f():\n    return 2\n' } }];
    const { problems, seen } = await differential(files, steps);
    expect(problems).toEqual([]);
    expect([seen.dependents, seen.carried].every((n) => n > 0)).toBe(true);
  });

  it("seeded sequences of saves and deletes: every write is master's, every graph a fresh index", async () => {
    const total: Seen = {
      i11Restored: 0,
      carrierSet: 0,
      carrierCleared: 0,
      carried: 0,
      dependents: 0,
    };
    const problems: unknown[] = [];
    // Seed 73 (decision 347j) was added for a same-file CALLS that came back: a def's own import of a name
    // the module defines. Since loop 15 decision 699 that call is of the import, so none comes back.
    for (const seed of [5, 17, 29, 43, 73]) {
      const r = lcg(seed);
      const files = Object.fromEntries(MODULES.map((m) => [`${m}.py`, source(r, m, seed)]));
      const present = new Set(Object.keys(files));
      const steps: Step[] = [];
      for (let i = 0; i < 10; i += 1) {
        const path = `${MODULES[r(MODULES.length)] ?? 'a'}.py`;
        if (r(5) === 0 && present.size > 1 && present.has(path)) {
          present.delete(path);
          steps.push({ remove: [path] });
        } else {
          present.add(path);
          steps.push({ write: { [path]: source(r, path.slice(0, 1), seed * 100 + i) } });
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- one watch per seed
      const run = await differential(files, steps);
      problems.push(...run.problems.map((p) => ({ seed, p })));
      for (const key of SEEN_KEYS) total[key] += run.seen[key];
    }
    expect(problems).toEqual([]);
    expect(Object.entries(total).filter(([, n]) => n === 0)).toEqual([['i11Restored', 0]]);
  }, 120_000);

  it('round two (review A9), as decision 197 amends it: a dependent whose store slice does not match its held file is never written, and the batch is not degraded', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-compact-'));
    roots.push(root);
    await writeFile(join(root, 'a.py'), 'def f():\n    return 1\n');
    await writeFile(join(root, 'b.py'), 'from a import f\n\n\ndef g():\n    return f()\n');
    const memory = createMemoryStore();
    const writes: WriteOp[] = [];
    const recording: MemoryStore = {
      ...memory,
      async write(op) {
        writes.push(op);
        return memory.write(op);
      },
    };
    const backend = fakeBackend();
    const engine = createEngine(
      { version: '0', consumers: HEADLESS },
      { memoryStore: recording, watchBackend: backend },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const events: WatchEvent[] = [];
    const controller = new AbortController();
    controllers.push(controller);
    running.push(
      engine.watch(
        { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
        (e) => events.push(e),
        controller.signal,
      ),
    );
    await until(() => events.some((e) => e.kind === 'ready'), 'ready');
    // Behind the watch's back, b.py's file-owned subgraph leaves the store.
    const bPath = workspacePath('b.py');
    await memory.write({ kind: 'delete-file', file: bPath, seq: memory.nextWriteSeq() });
    const mark = writes.length;
    // a.py stops defining f, so b.py re-resolves (a dependent); its slice is now empty.
    await writeFile(join(root, 'a.py'), 'def other():\n    return 1\n');
    backend.fire({
      kind: 'changed',
      path: join(root, 'a.py'),
      entry: 'file',
      observedAt: Date.now(),
    });
    await until(() => events.some(mismatch), 'the warning naming b.py');
    // The batch is written and emitted as any other (a.py's save), never reported degraded.
    expect(events.filter((e) => e.kind === 'warning' && e.message.includes('not written'))).toEqual(
      [],
    );
    expect(
      events.flatMap((e) =>
        e.kind === 'batch' ? e.changes.map((c) => `${c.kind} ${c.path}`) : [],
      ),
    ).toEqual(['changed a.py']);
    expect(
      writes.slice(mark).filter((op) => op.kind === 'replace-file' && op.file === bPath),
    ).toEqual([]);
  }, 30_000);
});

// Decision 197: the watch says it did not rebuild the file, and that a rescan re-delivers it. (Here the
// store was changed behind the watch's back, so the session already knows b.py's bytes and that
// rescan finds nothing; watch-degraded.test.ts has the degraded path, where it re-delivers b.py.)
const mismatch = (e: WatchEvent): boolean =>
  e.kind === 'warning' &&
  e.message.includes('held file b.py does not match the store') &&
  e.message.includes('not rebuilt, a rescan re-delivers it');

function workspacePath(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const MODULES = ['a', 'b', 'c'];
const NAMES = ['f', 'len', 'helper'];
const SEEN_KEYS = ['i11Restored', 'carrierSet', 'carrierCleared', 'carried', 'dependents'] as const;

/** A test-local LCG: each draw from the high bits (`>>> 16`), since the low bits alternate. */
function lcg(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % n;
  };
}

/**
 * A module: definitions, a module-level and a method-level import of the others' names, calls of
 * every name (builtin `len` included). The trailing comment makes every save a new revision.
 */
function source(r: (n: number) => number, self: string, stamp: number): string {
  const others = MODULES.filter((m) => m !== self);
  const other = (): string => others[r(others.length)] ?? 'a';
  const name = (): string => NAMES[r(NAMES.length)] ?? 'f';
  const lines: string[] = [];
  for (const n of NAMES) if (r(3) === 0) lines.push(`def ${n}(x=None):\n    return 1\n`);
  if (r(2) === 0) lines.push(`from ${other()} import ${name()}\n`);
  if (r(2) === 0)
    lines.push(`def use():\n    return [${NAMES.map((n) => `${n}(1)`).join(', ')}]\n`);
  const local = name();
  if (r(2) === 0) {
    lines.push(`def local():\n    from ${other()} import ${local}\n    return ${local}(2)\n`);
  }
  return `${lines.join('\n\n')}\n# ${String(stamp)}\n`;
}

// BMO-204 (controller decision 354b point 3): main.ts's `import './polyfill'` has no site, so its
// one module question comes from the IMPORT's source_text. util.ts stops exporting x: main.ts read
// util.ts's exports, so the watch re-resolves it from its compact held form, and the oracle from
// main.ts's full extraction. Both must write its LOADS to polyfill.ts.
const SIDE_EFFECT = {
  'main.ts': "import './polyfill';\nimport { x } from './util';\nexport const y = x;\n",
  'polyfill.ts': 'export const p = 1;\n',
  'util.ts': 'export const x = 1;\n',
};
const UTIL_RENAMED = [{ write: { 'util.ts': 'export const z = 1;\n' } }];

describe('BMO-204: the amended oracle bites (decision 354b)', () => {
  it("a side-effect import in a dependent: the shipped watch writes the oracle's ops", async () => {
    const { problems, seen } = await differential(SIDE_EFFECT, UTIL_RENAMED);
    expect(problems).toEqual([]);
    expect(seen.dependents).toBeGreaterThan(0);
  });

  it('a watch whose held form drops the side-effect specifier: the oracle names the dependent it got wrong', async () => {
    compactFault.dropSourceText = true;
    try {
      const { problems } = await differential(SIDE_EFFECT, UTIL_RENAMED);
      expect(problems).toContainEqual({ step: 'step 0', file: 'main.ts', differs: true });
      // At index every file is resolved from its full extraction: the held form plays no part.
      expect(problems.filter((p) => JSON.stringify(p).includes('"step":"index"'))).toEqual([]);
    } finally {
      compactFault.dropSourceText = false;
    }
  });
});
