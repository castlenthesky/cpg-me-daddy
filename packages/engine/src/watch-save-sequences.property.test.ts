// A save resolves what it changed, not the workspace (loop 13 decision 606), and the graph must not show
// it: after every save of a random sequence the watched store equals a fresh index of the same tree, node
// for node and edge for edge, with every property (CALLS, REFERENCES, IMPORTS, statuses, reasons), and the
// resolution counts `verify` reports are the fresh index's too. The oracle is that index alone. The
// sequences edit, add and delete files, rename an export, move a function between files, change a source
// .d.ts alone, put two of these in one batch, have the store refuse a write once (the batch is
// retried from the state before it), and have it refuse a save for good, after none or up to three of its code
// writes (loop 14 decision 660), the file being saved next exactly as it was or with one more blank line
// (neither what the store kept of the lost save nor what its pass worked out may last), or name another module
// in the project file beside lib/k.py, over TypeScript, JavaScript and Python files that read each other;
// half of them leave the cascade no budget, so the drain resolves it. `seen` proves each of these happened
// and changed the edges of files nobody saved. After its batch a file is held compact, never its nodes, so a
// file saved once and rewritten by a later save it has no part in is rebuilt from that form: `rebuilt`.
//
// A watch keeps an index of its held files from pass to pass and compares them by identity (decision 611),
// so one changed in place would leave the index on what it was, with no error. `watchForEdits` compares every
// file object a pass takes with what it was at the pass that first took it, whole, Maps and Sets included.
//
// Some files hold a function no code of theirs names, and some Python files name it (loop 13 decision 625),
// so a save also makes `cpg analyze`'s unused-function finding appear, or go, in a file nobody saved.
//
// Two hosts fold the deltas (loop 14 decision 662), one from the start and one that came at the last lost save.
// After every save, a lost one and one whose drain halts too, each holds the graph of the session's store: the
// memory store's, or FalkorDB's, which every second seed writes to. Every second refused write, and the write
// that ends every second lost save, lands with its reply lost; the hosts lack what a lost save, or a
// drain step that halted, landed so until the store answers about that file again (the limit of C-WATCH INV-35). A delta may skip a seq, which has a host read again, no more often
// than a write went unanswered: a read again would hide a wrong delta.
//
// The watch asks for rescans by itself, and one may run while the next save is made (loop 15 decision 707). It
// then delivers a file as it found it, before the save or after, so a save has been delivered once a batch
// names each file at the text that save wrote, not once a batch names the file.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { serialize } from 'node:v8';
import type { GraphPayload, WorkspacePath } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, TimerApi, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openHost, streamOf } from '../test/support/folding-host';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { unusedFunctions } from './analyze/unused-function';
import { createEngine } from './engine';
import type { CpgEngine, EngineSession, StoreTarget, WatchEvent } from './port';
import { PassWorkspace } from './resolve-stages/workspace';
import type * as WatchProbeModule from './watch-probe';

/** By root, who is told of each digest its session takes: no batch event names an ambient .d.ts. */
const onDigest = vi.hoisted(
  () => new Map<string, (path: string, revision: string | undefined) => void>(),
);
vi.mock('./watch-probe', async (importOriginal) => {
  const original = await importOriginal<typeof WatchProbeModule>();
  return {
    ...original,
    createWatchProbe: (...args: Parameters<typeof original.createWatchProbe>) => {
      const probe = original.createWatchProbe(...args);
      return {
        ...probe,
        digest: async (path: WorkspacePath) => {
          const revision = await probe.digest(path);
          onDigest.get(args[0])?.(path, revision);
          return revision;
        },
      };
    },
  };
});

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const never = new AbortController().signal;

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

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const revisionOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const entries = (data: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify(Object.entries(data).toSorted(([x], [y]) => byText(x, y)));

/** Every node (but its write's `version` and `indexed_at`) and every edge, with their properties. */
const linesOf = (g: GraphPayload): string[] =>
  [
    ...g.nodes.map((n) => {
      const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
      return `${n.id} ${entries(rest)}`;
    }),
    ...g.edges.map((e) => `${e.source} -${String(e.type)}-> ${e.target} ${entries(e.data)}`),
  ].toSorted(byText);

/** resolution-health's detail: site counts by kind and status, edge counts, dropped, degraded. */
async function countsOf(engine: CpgEngine, session: EngineSession, root: string): Promise<string> {
  const { checks } = await engine.verify(session, { root }, null);
  return checks.find((c) => c.id === 'resolution-health')?.detail ?? 'none';
}

interface Picture {
  readonly graph: GraphPayload;
  readonly lines: readonly string[];
  readonly counts: string;
}

async function freshIndex(root: string): Promise<Picture> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
  const graph = await memory.readAll();
  return { graph, lines: linesOf(graph), counts: await countsOf(engine, session, root) };
}

/** Counts the files a pass takes that an earlier pass took, and names each that is not what it was then. */
function watchForEdits() {
  const seen = { again: 0, edited: [] as string[] };
  const digests = new WeakMap<object, string>();
  // oxlint-disable-next-line typescript/unbound-method -- called on the workspace it was called on
  const original = PassWorkspace.prototype.take;
  const take = vi.spyOn(PassWorkspace.prototype, 'take');
  take.mockImplementation(function takeAndCompare(this: PassWorkspace, files, ambient) {
    for (const file of files) {
      const digest = createHash('sha256').update(serialize(file)).digest('hex');
      const before = digests.get(file);
      digests.set(file, digest);
      if (before === undefined) continue;
      seen.again += 1;
      if (before !== digest) seen.edited.push(file.path);
    }
    return original.call(this, files, ambient);
  });
  return { seen, restore: () => take.mockRestore() };
}

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;
const isOwnBatch = (e: WatchEvent): e is BatchEvent => e.kind === 'batch' && e.cause !== 'cascade';

/** A file saved: its new text, undefined when it was deleted. */
interface Saved {
  readonly path: string;
  readonly text: string | undefined;
  readonly kind: 'created' | 'changed' | 'deleted';
}

/** The global timers, but the waits between a batch's attempts (200 ms doubled up to 1600) take 1 ms. */
const RETRY_MS = new Set([200, 400, 800, 1600]);
const handles = new Map<unknown, NodeJS.Timeout>();
const timers: TimerApi = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, RETRY_MS.has(ms) ? 1 : ms);
    handles.set(handle, handle);
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handles.get(handle)),
};

async function watching(root: string, cascadeBudgetMs: number, isFalkor: boolean) {
  const backend = fakeBackend();
  const memory = createMemoryStore();
  /** The session's own store: a fake FalkorDB, or the memory store. */
  const followed = isFalkor ? createMemoryStore({ id: 'falkor' }) : memory;
  if (isFalkor) await followed.open();
  const store = {
    refuseNext: false,
    landing: Infinity,
    refused: 0,
    lost: 0,
    /** The writes no answer came to, and of them those that landed. */
    unanswered: 0,
    repliesLost: 0,
    markedStale: 0,
    rebuilt: 0,
    /** Whether an attempt of the lost save at hand wrote a file it does not name. */
    wroteReader: false,
  };
  /** The events there were when a save was last lost: the watch is to say after them that it recovered. */
  let lostAt: number | undefined;
  /** The files of the saves before the one at hand, and that one's. */
  const earlier = new Set<string>();
  let current: ReadonlySet<string> = new Set();
  /** The files of the save the store is to lose, while it does. */
  let losing: ReadonlySet<string> | undefined;
  /** The code writes of the attempt at hand: each attempt of a lost save begins with its filesystem op. */
  let landed = 0;
  const refusing: MemoryStore = {
    ...followed,
    async write(op) {
      // The filesystem op comes before the resolve pass: refused too, the pass would never run.
      if (op.kind === 'merge-filesystem') landed = 0;
      else if (landed >= store.landing) {
        store.unanswered += 1;
        if (store.lost % 2 === 1) await landUnanswered(op);
        throw new Error('the store is gone');
      } else landed += 1;
      if (store.refuseNext && op.kind === 'replace-file') {
        store.refuseNext = false;
        store.refused += 1;
        store.unanswered += 1;
        if (store.refused % 2 === 0) await landUnanswered(op);
        throw new Error('the store is away');
      }
      if (op.kind === 'replace-file' && losing?.has(op.file) === false) store.wroteReader = true;
      if (op.kind === 'mark-stale') store.markedStale += 1;
      if (op.kind === 'replace-file' && earlier.has(op.file) && !current.has(op.file)) {
        store.rebuilt += 1;
      }
      return followed.write(op);
    },
  };
  const landUnanswered = async (op: WriteOp): Promise<void> => {
    await followed.write(op);
    store.repliesLost += 1;
  };
  const engine = createEngine(
    { version: '0', consumers: isFalkor ? FALKOR : HEADLESS },
    {
      memoryStore: isFalkor ? memory : refusing,
      watchBackend: backend,
      timers,
      openFalkor: async ({ host, port, graph }) => ({
        store: {
          ...followed,
          graphName: graph,
          read: async () => ({ data: [], wallMs: 1, serverMs: 1, meta: [], columns: [] }),
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host, port },
        close: () => Promise.resolve(),
      }),
      falkorSink: () => refusing,
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  /** The session's digests of the ambient .d.ts, each with how many events there were by then. */
  const ambientReads: { readonly revision: string | undefined; readonly at: number }[] = [];
  onDigest.set(root, (path, revision) => {
    if (path === AMBIENT) ambientReads.push({ revision, at: events.length });
  });
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 2, ceilingMs: 50, cascadeBudgetMs }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const open = () => openHost(engine, session, { root }, events);
  const first = await open();
  let latest = await open();
  /** What the hosts have beside the store, and lack, now that the watch is quiet. */
  const follow = async (): Promise<string[]> => {
    // What was emitted last, and all of it, is there once the event loop has turned.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [old, late] = [await first.follow(), await latest.follow()];
    return [...old, ...late.map((p) => `the late host: ${p}`)];
  };
  const isSettled = async (): Promise<boolean> =>
    !(await followed.readAll()).nodes.some((n) => n.data?.['status'] === 'stale');
  /** Whether the refused write was the drain's: it then stops, and the next save resolves every file. */
  const isHalted = (since: number): boolean =>
    events
      .slice(since)
      .some((e) => e.kind === 'warning' && e.message.startsWith('cascade drain failed'));
  /**
   * Waits for the drain of a save since `before` to leave no file stale and, after a lost save, for the watch to
   * say that it recovered, so that no rescan meets the next save; for neither when the drain halts.
   */
  const quiet = async (before: number): Promise<void> => {
    await until(async () => isHalted(before) || (await isSettled()), 'the drain');
    const hasRecovered = (): boolean =>
      events
        .slice(lostAt)
        .some((e) => e.kind === 'warning' && e.message.startsWith('the store takes writes again'));
    if (lostAt !== undefined) {
      await until(() => isHalted(before) || hasRecovered(), 'the recovery');
      if (hasRecovered()) lostAt = undefined;
      await until(async () => isHalted(before) || (await isSettled()), "the recovery's drain");
    }
  };
  const deliver = async (files: readonly Saved[]): Promise<void> => {
    for (const { path, text } of files) {
      // oxlint-disable-next-line no-await-in-loop -- in order: the .d.ts, which no batch names, is first
      await (text === undefined ? rm(join(root, path)) : writeFile(join(root, path), text));
    }
    backend.fire(
      ...files.map(({ path, kind }) => ({
        kind,
        path: join(root, path),
        entry: 'file' as const,
        observedAt: Date.now(),
      })),
    );
  };
  /**
   * A save of whose code writes the store takes the first `landing` and refuses the rest, at every attempt:
   * the watch holds nothing of it. False when it had no more than those, so that it was written. With it,
   * what the hosts then have wrong.
   */
  const lose = async (
    files: readonly Saved[],
    landing: number,
  ): Promise<readonly [isLost: boolean, views: readonly string[]]> => {
    const before = events.length;
    const unanswered = store.repliesLost;
    losing = new Set(files.map(({ path }) => path));
    store.wroteReader = false;
    const isLost = (): boolean =>
      events
        .slice(before)
        .some((e) => e.kind === 'warning' && e.message.includes('path(s) not written'));
    store.landing = landing;
    await deliver(files);
    await until(() => isLost() || events.slice(before).some(isOwnBatch), 'the lost batch');
    store.landing = Infinity;
    losing = undefined;
    const wasLost = isLost();
    if (wasLost) lostAt = events.length;
    // Written after all, it was a save as any other.
    else await quiet(before);
    const views = await follow();
    if (!wasLost) return [false, views];
    store.lost += 1;
    latest = await open();
    return [true, store.repliesLost > unanswered ? [] : views];
  };
  /**
   * Whether a batch since `before` brought the file as this save left it. One digested before the save was made
   * names the file too, at the text it had. The batch of an ambient .d.ts is the one after its digest.
   */
  const isDelivered = ({ path, text }: Saved, before: number): boolean => {
    const revision = text === undefined ? undefined : revisionOf(text);
    if (path === AMBIENT) {
      const read = ambientReads.find((r) => r.at >= before && r.revision === revision);
      return read !== undefined && events.slice(read.at).some(isOwnBatch);
    }
    return events
      .slice(before)
      .filter(isOwnBatch)
      .flatMap((e) => e.changes)
      .some((c) =>
        revision === undefined
          ? c.fromPath === path || (c.path === path && c.kind === 'deleted')
          : c.path === path && c.revision_id === revision,
      );
  };
  /**
   * Writes the files, fires their events, and waits for each to be delivered as written (a rescan the watch
   * asked for may deliver it before its event does), then for the watch to be quiet; no picture when the drain
   * halts. With it, what the hosts then have wrong.
   */
  const save = async (
    files: readonly Saved[],
  ): Promise<readonly [picture: Picture | undefined, views: readonly string[]]> => {
    const unanswered = store.repliesLost;
    const before = events.length;
    for (const path of current) earlier.add(path);
    current = new Set(files.map(({ path }) => path));
    await deliver(files);
    await until(() => files.every((file) => isDelivered(file, before)), 'the batch');
    await quiet(before);
    const views = await follow();
    if (isHalted(before)) return [undefined, store.repliesLost > unanswered ? [] : views];
    const graph = await followed.readAll();
    const counts = await countsOf(engine, session, root);
    return [{ graph, lines: linesOf(graph), counts }, views];
  };
  return { save, lose, store, events };
}

/** A test-local LCG: each draw is from the high bits (`>>> 16`), since the low bits alternate. */
type Draw = (n: number) => number;
function lcg(seed: number): Draw {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % n;
  };
}

const FUNCTIONS = ['f', 'g', 'h'];
const CLASSES = ['T', 'U'];
// app/src/s.py makes `app/src` a source root while it is there (`src` itself is one always, so its files
// would say nothing of a layout kept too long); lib/k.py is found while its project names it.
const MODULES = 'a.ts b.ts c.ts d.js e.js p.py q.py lib/k.py app/src/s.py r.py'.split(' ');
/** How a Python file names another: by its file's name, wherever that is. */
const moduleName = (path: string): string => basename(path, '.py');
const PROJECT = 'lib/pyproject.toml';
const PROJECT_TEXTS = ['k', 'gone'].map(
  (name) =>
    `[build-system]\nbuild-backend = "hatchling.build"\n[tool.hatch.build.targets.wheel]\npackages = ["${name}"]\n`,
);
const AMBIENT = 'types/aug.d.ts';
const AMBIENT_TEXTS = [
  'export {};\ndeclare global { interface Console { log(x: number): void } }\n',
  'export {};\ndeclare global { interface Console { other(x: number): void } }\n',
  "import type { T } from '../a';\ndeclare global { interface Console { log(x: T): void } }\n",
  "import type { T } from '../a';\ndeclare module 'lib' { interface Registry { m: T } }\n",
];

/** One source file: what it defines, what it takes from where, and the draws that shape the rest. */
interface Source {
  readonly functions: readonly string[];
  readonly classes: readonly string[];
  readonly imports: readonly { readonly name: string; readonly from: string }[];
  readonly shape: number;
  /** Blank lines at its end: another text that says the same. */
  readonly pad: number;
}
type Tree = Map<string, Source>;

const pick = <T>(draw: Draw, from: readonly T[]): T | undefined => from[draw(from.length)];
const some = (draw: Draw, from: readonly string[]): string[] => from.filter(() => draw(2) === 0);
const familyOf = (path: string): string[] =>
  MODULES.filter((m) => m.endsWith('.py') === path.endsWith('.py') && m !== path);

function drawSource(draw: Draw, path: string): Source {
  const functions = some(draw, FUNCTIONS);
  const classes = some(draw, CLASSES);
  const imports = [...FUNCTIONS, ...CLASSES]
    .filter((name) => !functions.includes(name) && !classes.includes(name) && draw(4) > 0)
    .map((name) => ({ name, from: pick(draw, familyOf(path)) ?? 'a.ts' }));
  return { functions, classes, imports, shape: draw(64), pad: 0 };
}

const uses = ({ functions, classes, imports }: Source) => {
  const names = [...functions, ...classes, ...imports.map((i) => i.name)];
  return {
    callable: FUNCTIONS.filter((n) => names.includes(n)),
    types: CLASSES.filter((n) => names.includes(n)),
  };
};

function python(path: string, source: Source): string {
  const { callable, types } = uses(source);
  const isRenamed = source.shape % 4 === 0;
  const lines = source.imports.map(({ name, from }) =>
    isRenamed && CLASSES.includes(name)
      ? `from ${moduleName(from)} import ${name} as ${name}x`
      : `from ${moduleName(from)} import ${name}`,
  );
  const bases = types.filter((t) => !source.classes.includes(t));
  for (const name of source.classes) {
    const base = bases.map((t) => (isRenamed ? `${t}x` : t))[0] ?? '';
    lines.push(`class ${name}(${base}):`, '    def m(self):', '        return self.n()', '');
    lines.push('    def n(self):', `        return ${callable[0] ?? 'len'}([])`, '');
  }
  for (const name of source.functions) {
    lines.push(`def ${name}(x):`, `    return ${callable.at(-1) ?? 'len'}`, '');
  }
  for (const name of callable) lines.push(`${name}([])`, `sorted([1], key=${name})`);
  for (const name of source.classes) lines.push(`${name}().m()`);
  if (source.shape % 3 === 0) lines.push(`__all__ = ${JSON.stringify(source.functions)}`);
  // Functions nothing calls, and a string that names the ones beside each function the file imports.
  for (const name of source.functions)
    lines.push(`def _${name}_${moduleName(path)}():`, '    pass', '');
  const named = source.imports.map(({ name, from }) => `_${name}_${moduleName(from)}`);
  lines.push(`NAMED = "${named.join(' ')}"`);
  return `${lines.join('\n')}\n`;
}

function typescript(source: Source): string {
  const { callable, types } = uses(source);
  const lines = source.imports.map(
    ({ name, from }) => `import { ${name} } from './${from.replace(/\.ts$/, '')}';`,
  );
  const bases = types.filter((t) => !source.classes.includes(t));
  for (const name of source.classes) {
    const base = bases[0] === undefined ? '' : ` extends ${bases[0]}`;
    lines.push(`export class ${name}${base} {`, '  m(): number { return this.n(); }');
    lines.push(`  n(): number { return ${callable[0] ?? 'Number'}(1); }`, '}');
  }
  for (const name of source.functions) {
    const type = types[0] ?? 'string';
    lines.push(`export function ${name}(x: ${type}): ${type} { return x; }`);
  }
  for (const name of callable) lines.push(`${name}(1);`, `[1].map(${name});`);
  for (const name of types) {
    lines.push(`export function use${name}(v: ${name}) { v.m(); return new ${name}().n(); }`);
  }
  if (callable[0] !== undefined && types[0] !== undefined) lines.push(`${callable[0]}(null).m();`);
  if (source.shape >= 32) lines.push('function spare(): number { return 1; }');
  lines.push('console.log(1);');
  return `${lines.join('\n')}\n`;
}

/** A module with imports, or (one draw in three) a classic script: its names are then globals. */
function javascript(source: Source): string {
  const isScript = source.shape % 3 === 0;
  const lines = isScript
    ? []
    : source.imports.map(
        ({ name, from }) => `import { ${name} } from './${from.replace(/\.ts$/, '')}';`,
      );
  const { callable } = isScript ? { callable: source.functions } : uses(source);
  const exported = isScript ? '' : 'export ';
  for (const name of source.classes) {
    lines.push(`${exported}class ${name} { m() { return this.n(); } n() { return 1; } }`);
    lines.push(`new ${name}().m();`);
  }
  for (const name of source.functions) lines.push(`${exported}function ${name}(x) { return x; }`);
  for (const name of callable) lines.push(`${name}(1);`, `[1].map(${name});`);
  lines.push('console.log(1);');
  return `${lines.join('\n')}\n`;
}

const render = (path: string, source: Source): string => {
  const text = path.endsWith('.py')
    ? python(path, source)
    : path.endsWith('.ts')
      ? typescript(source)
      : javascript(source);
  return text + '\n'.repeat(source.pad);
};

const STEPS = ['edit', 'add', 'delete', 'rename', 'move', 'ambient', 'project'] as const;
type Step = (typeof STEPS)[number];

/** Changes `tree` by one step; the paths it touched, `[]` when the tree has nothing for it. */
function change(draw: Draw, tree: Tree, step: Step): string[] {
  const present = [...tree.keys()];
  const absent = MODULES.filter((m) => !tree.has(m));
  if (step === 'add') {
    const path = pick(draw, absent);
    if (path === undefined) return [];
    tree.set(path, drawSource(draw, path));
    return [path];
  }
  const path = pick(
    draw,
    step === 'edit' || step === 'delete'
      ? present
      : present.filter((p) => (tree.get(p)?.functions.length ?? 0) > 0),
  );
  const source = path === undefined ? undefined : tree.get(path);
  if (path === undefined || source === undefined) return [];
  if (step === 'edit') tree.set(path, drawSource(draw, path));
  if (step === 'delete') tree.delete(path);
  const name = pick(draw, source.functions);
  if (name === undefined || step === 'edit' || step === 'delete') return [path];
  const functions = source.functions.filter((n) => n !== name);
  if (step === 'rename') {
    const next =
      pick(
        draw,
        FUNCTIONS.filter((n) => !source.functions.includes(n)),
      ) ?? 'k';
    const imports = source.imports.filter((i) => i.name !== next);
    tree.set(path, { ...source, functions: [...functions, next], imports });
    return [path];
  }
  // A move: the function goes to another file of its language, and its old file imports it from there.
  const to = pick(
    draw,
    familyOf(path).filter((p) => tree.has(p)),
  );
  const target = to === undefined ? undefined : tree.get(to);
  if (to === undefined || target === undefined) return [];
  tree.set(path, { ...source, functions, imports: [...source.imports, { name, from: to }] });
  tree.set(to, {
    ...target,
    functions: [...new Set([...target.functions, name])],
    imports: target.imports.filter((i) => i.name !== name),
  });
  return [path, to];
}

/** The edges of one type whose source is a node of a file `saved` does not name. */
const edgesElsewhere = (
  { graph }: Picture,
  type: string,
  saved: ReadonlySet<string>,
): ReadonlySet<string> => {
  const fileOf = new Map(graph.nodes.map((n) => [n.id, n.data?.['file']]));
  return new Set(
    graph.edges
      .filter((e) => e.type === type && !saved.has(String(fileOf.get(e.source))))
      .map((e) => `${e.source} ${e.target} ${entries(e.data)}`),
  );
};

/** What unused-function says of the graph: its findings, and each reason with its count. */
const unusedOf = ({ graph }: Picture): string => {
  const { findings, skipped } = unusedFunctions(graph, ANALYZE_DEFAULTS);
  return JSON.stringify([findings, entries(skipped.METHOD)]);
};

/** The functions it finds in the files `saved` does not name. */
const unusedElsewhere = ({ graph }: Picture, saved: ReadonlySet<string>): ReadonlySet<string> =>
  new Set(
    unusedFunctions(graph, ANALYZE_DEFAULTS).findings.flatMap(({ file, nodeIds }) =>
      saved.has(file) ? [] : nodeIds,
    ),
  );

/** 40 seeds, 7 apart: 80 sequences of 14 saves in the two tests. */
const seedsFrom = (first: number): number[] => Array.from({ length: 40 }, (_, i) => first + i * 7);

describe('the graph after a sequence of saves equals a fresh index (loop 13 decision 606)', () => {
  it.each([
    { budget: 60_000, seeds: seedsFrom(101) },
    { budget: 0, seeds: seedsFrom(503) },
  ])(
    'random saves with a cascade budget of $budget ms',
    async ({ budget, seeds }) => {
      const seen = {
        steps: { edit: 0, add: 0, delete: 0, rename: 0, move: 0, ambient: 0, project: 0 },
        batchesOfTwo: 0,
        refused: 0,
        repliesLost: 0,
        skips: 0,
        halted: 0,
        lost: 0,
        partlyLost: 0,
        undone: 0,
        readerWritten: 0,
        markedStale: 0,
        rebuilt: 0,
        movedByProject: 0,
        changedElsewhere: { CALLS: 0, REFERENCES: 0, IMPORTS: 0, INHERITS_FROM: 0 },
        unusedElsewhere: { appeared: 0, gone: 0 },
      };
      const problems: unknown[] = [];
      const edits = watchForEdits();

      /* oxlint-disable no-await-in-loop -- one save after the other */
      for (const [index, seed] of seeds.entries()) {
        const draw = lcg(seed);
        const root = await mkdtemp(join(tmpdir(), 'cpg-saves-'));
        roots.push(root);
        for (const path of [AMBIENT, PROJECT, 'app/src/s.py']) {
          await mkdir(dirname(join(root, path)), { recursive: true });
        }
        const tree: Tree = new Map();
        for (const path of MODULES.slice(0, 8)) tree.set(path, drawSource(draw, path));
        let ambient = 0;
        let project = 0;
        /** Every file's text now. */
        const textsOf = (): Map<string, string> =>
          new Map([
            [AMBIENT, AMBIENT_TEXTS[ambient] ?? ''],
            [PROJECT, PROJECT_TEXTS[project] ?? ''],
            ...[...tree].map(([path, source]) => [path, render(path, source)] as const),
          ]);
        let texts = textsOf();
        for (const [path, text] of texts) await writeFile(join(root, path), text);
        const w = await watching(root, budget, index % 2 === 1);
        let before = await freshIndex(root);

        for (let at = 0; at < 14; at += 1) {
          const steps = [pick(draw, STEPS), ...(draw(4) === 0 ? [pick(draw, STEPS)] : [])];
          const saved = new Set<string>();
          for (const step of steps) {
            if (step === undefined) continue;
            if (step === 'ambient') {
              ambient = (ambient + 1 + draw(AMBIENT_TEXTS.length - 1)) % AMBIENT_TEXTS.length;
              saved.add(AMBIENT);
              seen.steps.ambient += 1;
              continue;
            }
            if (step === 'project') {
              project = 1 - project;
              saved.add(PROJECT);
              seen.steps.project += 1;
              continue;
            }
            const touched = change(draw, tree, step);
            for (const path of touched) saved.add(path);
            if (touched.length > 0) seen.steps[step] += 1;
          }
          const was = texts;
          const undone = new Set<string>();
          let isLost = false;
          if (draw(3) === 0) {
            // First, one file is saved otherwise and the store refuses that save, after 0 to 3 code writes;
            // then it is saved as it was, or with one more blank line. So no answer of its readers changes
            // from what the watch holds.
            const other = new Map(tree);
            const [path] = change(draw, other, draw(2) === 0 ? 'edit' : 'rename');
            const source = path === undefined ? undefined : tree.get(path);
            const changed = path === undefined ? undefined : other.get(path);
            if (path !== undefined && source && changed && was.has(path)) {
              const text = render(path, changed);
              if (text !== was.get(path)) {
                const landing = draw(4);
                const [wasLost, views] = await w.lose([{ path, text, kind: 'changed' }], landing);
                isLost = wasLost;
                if (views.length > 0) {
                  const step = `seed ${String(seed)}, save ${String(at)}: ${path} lost`;
                  problems.push({ step, views });
                }
                if (isLost) seen.lost += 1;
                if (isLost && landing > 0) seen.partlyLost += 1;
                saved.add(path);
                if (draw(2) === 0) {
                  undone.add(path);
                } else tree.set(path, { ...source, pad: source.pad + 1 });
              }
            }
          }
          texts = textsOf();
          // Saved exactly as it was after a save that was lost; and one of whose readers that save wrote.
          if (isLost && [...undone].some((path) => texts.get(path) === was.get(path))) {
            seen.undone += 1;
            if (w.store.wroteReader) seen.readerWritten += 1;
          }
          // A file with the very text it had, or one that came and went, is no change: no event.
          const files = [...saved]
            .toSorted((x, y) => Number(y === AMBIENT) - Number(x === AMBIENT))
            .filter((path) => undone.has(path) || texts.get(path) !== was.get(path))
            .map((path): Saved => {
              const text = texts.get(path);
              const kind = text === undefined ? 'deleted' : was.has(path) ? 'changed' : 'created';
              return { path, text, kind };
            });
          if (files.length === 0) continue;
          if (files.length > 1) seen.batchesOfTwo += 1;
          w.store.refuseNext = draw(5) === 0;
          const [watched, views] = await w.save(files);
          w.store.refuseNext = false;
          const fresh = await freshIndex(root);
          const step = `seed ${String(seed)}, save ${String(at)}: ${steps.join('+')} ${[...saved].join(' ')}`;
          if (views.length > 0) problems.push({ step, views });
          if (watched === undefined) {
            // The next save's comparison covers this one too.
            seen.halted += 1;
            before = fresh;
            continue;
          }

          const kept = new Set(fresh.lines);
          const held = new Set(watched.lines);
          const extra = watched.lines.filter((l) => !kept.has(l));
          const missing = fresh.lines.filter((l) => !held.has(l));
          if (extra.length + missing.length > 0 || watched.lines.length !== fresh.lines.length) {
            problems.push({ step, extra, missing });
          }
          if (watched.counts !== fresh.counts) {
            problems.push({ step, counts: watched.counts, fresh: fresh.counts });
          }
          const said = { watched: unusedOf(watched), fresh: unusedOf(fresh) };
          if (said.watched !== said.fresh) problems.push({ step, said });
          const lone = { old: unusedElsewhere(before, saved), now: unusedElsewhere(fresh, saved) };
          if ([...lone.now].some((id) => !lone.old.has(id))) seen.unusedElsewhere.appeared += 1;
          if ([...lone.old].some((id) => !lone.now.has(id))) seen.unusedElsewhere.gone += 1;
          for (const type of ['CALLS', 'REFERENCES', 'IMPORTS', 'INHERITS_FROM'] as const) {
            const old = edgesElsewhere(before, type, saved);
            const now = edgesElsewhere(fresh, type, saved);
            if (now.size !== old.size || [...now].some((e) => !old.has(e))) {
              seen.changedElsewhere[type] += 1;
              if (type === 'IMPORTS' && files.every(({ path }) => path === PROJECT)) {
                seen.movedByProject += 1;
              }
            }
          }
          before = fresh;
        }
        const stream = streamOf(w.events);
        const { unanswered } = w.store;
        if (stream.problems.length > 0 || stream.skips > unanswered) {
          problems.push({ step: `seed ${String(seed)}`, unanswered, ...stream });
        }
        seen.skips += stream.skips;
        seen.repliesLost += w.store.repliesLost;
        seen.refused += w.store.refused;
        seen.markedStale += w.store.markedStale;
        seen.rebuilt += w.store.rebuilt;
      }
      /* oxlint-enable no-await-in-loop */

      edits.restore();
      expect(problems).toEqual([]);
      expect(edits.seen.edited).toEqual([]);
      // Anti-vacuity: each step, a refused write, a lost save, a file rebuilt from its compact form, and saves
      // that changed the edges, or the unused functions, of unsaved files.
      const counts: Record<string, readonly [count: number, atLeast: number]> = {
        batchesOfTwo: [seen.batchesOfTwo, 5],
        refused: [seen.refused, 3],
        repliesLost: [seen.repliesLost, 10],
        skips: [seen.skips, 10],
        unansweredWithNoSkip: [seen.refused + seen.lost - seen.skips, 40],
        rebuilt: [seen.rebuilt, 10],
        lost: [seen.lost, 40],
        partlyLost: [seen.partlyLost, 15],
        undone: [seen.undone, 20],
        movedByProject: [seen.movedByProject, 2],
        filesTakenAgain: [edits.seen.again, 500],
        unusedAppeared: [seen.unusedElsewhere.appeared, 3],
        unusedGone: [seen.unusedElsewhere.gone, 3],
        ...(budget === 0
          ? { markedStale: [seen.markedStale, 5], halted: [seen.halted, 1] }
          : { readerWritten: [seen.readerWritten, 5] }),
      };
      for (const [step, count] of Object.entries(seen.steps)) counts[step] = [count, 5];
      for (const [type, count] of Object.entries(seen.changedElsewhere)) counts[type] = [count, 3];
      const tooFew = Object.entries(counts).filter(([, [count, atLeast]]) => count < atLeast);
      expect(tooFew).toEqual([]);
    },
    300_000,
  );
});
