// A save the store refuses, and what the disk becomes after it (loop 14 decision 660). A batch is many writes
// and is not atomic, so a refused one leaves any part of itself in the store, while neither the session nor
// the watch advances (C-WATCH INV-22). Whatever the next saves are, or none: once the store takes writes
// again, the watched store equals a fresh index of the tree (INV-29), `verify` fails nothing, the deltas a
// host folded give that same graph, and the watch said once that it re-delivered what it had lost, with the
// number of files. The oracle is the fresh index alone; the numbers follow from the rule beside each.
//
// Before, the session dropped a save that put back the text it last confirmed, and the engine left the
// readers a refused attempt had rewritten as they were. Two of these rows were wrong with no failing check:
// "a reader keeps the lost answers" and "the same through a source .d.ts".

import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyGraphDelta, type GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, TimerApi, WatchBackend, WatchError } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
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
/** The same, a FILE with what its filesystem op writes: no delta carries the rest (stop-list 189). */
const seenOf = (g: GraphPayload): string[] =>
  linesOf({
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.type !== 'FILE') return n;
      const { path, name, language, content_hash, revision_id } = n.data ?? {};
      return { ...n, data: { path, name, language, content_hash, revision_id } };
    }),
  });
/** What the lines of one graph have beside another's, each way. */
const between = (name: string, got: readonly string[], want: readonly string[]): string[] => [
  ...got.filter((l) => !want.includes(l)).map((l) => `${name} has ${l}`),
  ...want.filter((l) => !got.includes(l)).map((l) => `${name} lacks ${l}`),
];

async function freshIndex(root: string): Promise<GraphPayload> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return memory.readAll();
}

/**
 * The session's four waits between attempts take no time here, and the drain's (0 ms) takes 20: a rescan that
 * did not wait for the drain would end before it.
 */
const RETRY_WAITS = new Set([200, 400, 800, 1600]);
const waitOf = (ms: number): number => (RETRY_WAITS.has(ms) ? 0 : ms === 0 ? 20 : ms);
const handles = new Map<unknown, NodeJS.Timeout>();
const timers: TimerApi = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, waitOf(ms));
    handles.set(handle, handle);
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handles.get(handle)),
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than every wait of a test together. */
const TEST_MS = 60_000;
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await pause(3);
  }
}

type Tree = Readonly<Record<string, string>>;
/** One entry of a step: a text to write, null to remove, or the path a file moves to. */
type Edit = readonly [path: string, to: string | null | { readonly moveTo: string }];
type Fired = readonly [kind: RawWatchEvent['kind'], path: string, entry?: 'directory'];
interface Step {
  readonly edits: readonly Edit[];
  /** The events; from the edits when absent, each a file's. */
  readonly events?: readonly Fired[];
  /** The writes the store does not take, or takes and does not say so. Absent: it takes every write. */
  readonly refuse?: Refusal;
}
type Verdict = 'refuse' | 'lose the reply' | undefined;
type Refusal = (op: WriteOp) => Verdict;

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

async function treeIn(tree: Tree): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-refused-'));
  roots.push(root);
  for (const [path, text] of Object.entries(tree)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await put(root, path, text);
  }
  return root;
}

async function editDisk(root: string, edits: readonly Edit[]): Promise<void> {
  for (const [path, to] of edits) {
    /* oxlint-disable no-await-in-loop -- in the order given */
    if (to === null) await rm(join(root, path), { recursive: true });
    else if (typeof to === 'string') await put(root, path, to);
    else await rename(join(root, path), join(root, to.moveTo));
    /* oxlint-enable no-await-in-loop */
  }
}

function fakeBackend() {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  let onError: ((error: WatchError) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  const backend: WatchBackend = {
    capabilities,
    async subscribe(_root, events, options) {
      onEvents = events;
      onError = options?.onError;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
  };
  return {
    backend,
    fire: (events: readonly RawWatchEvent[]) => onEvents?.(events),
    /** The backend lost events: the session rescans. */
    overflow: () =>
      onError?.({ code: 'overflow', message: 'full', fatal: false, rescanRequired: true }),
  };
}

/** `memory` with the writes `refusing.now` names refused, or landed with their reply lost. */
function through(memory: MemoryStore, refusing: Refusing): MemoryStore {
  return {
    ...memory,
    async write(op) {
      refusing.asked += 1;
      const verdict = refusing.now?.(op);
      if (verdict === 'refuse') throw new Error('refused');
      const receipt = await memory.write(op);
      if (verdict === 'lose the reply') throw new Error('the reply was lost');
      return receipt;
    },
  };
}

const RECOVERED = /^the store takes writes again: a rescan re-delivered (\d+) file\(s\)$/u;
const messagesOf = (events: readonly WatchEvent[]): string[] =>
  events.flatMap((e) => (e.kind === 'warning' ? [e.message] : []));
const refusedCount = (events: readonly WatchEvent[]): number =>
  messagesOf(events).filter((m) => m.includes('path(s) not written')).length;
const recoveriesOf = (events: readonly WatchEvent[]): number[] =>
  messagesOf(events)
    .flatMap((m) => RECOVERED.exec(m)?.[1] ?? [])
    .map(Number);

const hasStale = ({ nodes }: GraphPayload): boolean =>
  nodes.some((n) => n.data?.['status'] === 'stale');

interface Refusing {
  now: Refusal | undefined;
  /** The writes asked for, whatever became of them. */
  asked: number;
}
const liveCount = (events: readonly WatchEvent[]): number =>
  events.filter((e) => e.kind === 'batch' && e.cause === 'live').length;
const isRescan = (e: WatchEvent): boolean => e.kind === 'batch' && e.cause === 'rescan';

/** An engine over `store` (over a fake FalkorDB too when `falkor` is given), and a watch of `root`. */
async function watching(root: string, store: MemoryStore, budget?: number, falkor?: MemoryStore) {
  const { backend, fire, overflow } = fakeBackend();
  const refusing: Refusing = { now: undefined, asked: 0 };
  const refusable = falkor ?? store;
  const engine = createEngine(
    { version: '0', consumers: falkor === undefined ? HEADLESS : FALKOR },
    {
      memoryStore: falkor === undefined ? through(store, refusing) : store,
      timers,
      watchBackend: backend,
      openFalkor: async ({ host, port, graph }) => ({
        store: {
          ...refusable,
          graphName: graph,
          read: async () => ({ data: [], wallMs: 1, serverMs: 1, meta: [], columns: [] }),
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host, port },
        close: () => Promise.resolve(),
      }),
      falkorSink: () => through(refusable, refusing),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  const cascade = budget === undefined ? {} : { cascadeBudgetMs: budget };
  const config = { root, trailingMs: 2, ceilingMs: 50, ...cascade };
  const done = engine.watch({ config, session }, (e) => events.push(e), controller.signal);
  running.push(done);
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');

  const make = async ({ edits, events: fired }: Step): Promise<void> => {
    await editDisk(root, edits);
    const raw =
      fired ?? edits.map(([path, to]): Fired => [to === null ? 'deleted' : 'changed', path]);
    fire(
      raw.map(([kind, path, entry]) => ({
        kind,
        path: join(root, path),
        entry: entry ?? 'file',
        observedAt: Date.now(),
      })),
    );
  };
  /** Makes one step; a refused one ends with the watch's warning. */
  const take = async (step: Step): Promise<void> => {
    const before = refusedCount(events);
    refusing.now = step.refuse;
    await make(step);
    if (step.refuse === undefined) return;
    await until(() => refusedCount(events) > before, 'the store to refuse a write');
    refusing.now = undefined;
  };
  /** The watch says it recovered, and the drain has left no file stale. */
  const settled = async (): Promise<void> => {
    await until(() => recoveriesOf(events).length > 0, 'the watch to say it recovered');
    await until(async () => !hasStale(await store.readAll()), 'the drain');
  };
  /** Two saves of a file nobody reads, each written: a rescan the first one brings has ended by the second. */
  const saveTwice = async (): Promise<void> => {
    for (const text of ['1\n', '2\n']) {
      const before = liveCount(events);
      /* oxlint-disable no-await-in-loop -- one save after the other */
      await make(save('after.md', text));
      await until(() => liveCount(events) > before, 'the save after');
      /* oxlint-enable no-await-in-loop */
    }
  };
  const stop = async (): Promise<void> => {
    controller.abort();
    await done;
  };
  return { engine, session, events, refusing, overflow, take, settled, saveTwice, stop };
}

/** A row: the files the rescan after the recovery finds undelivered, the tree at first, the steps. */
type Row = readonly [name: string, redelivered: number, tree: Tree, ...steps: Step[]];

/** What is wrong at the end of a row, and after two saves more: nothing, when the watch is right. */
async function problemsOf([, redelivered, tree, ...steps]: Row, budget: number): Promise<string[]> {
  const root = await treeIn(tree);
  const memory = createMemoryStore();
  const { engine, session, events, take, settled, saveTwice } = await watching(
    root,
    memory,
    budget,
  );
  let view = { ...(await memory.readAll()), seq: 0 };
  // oxlint-disable-next-line no-await-in-loop -- one step after the other
  for (const step of steps) await take(step);
  await settled();
  const rescans = events.filter(isRescan).length;
  await saveTwice();

  const store = await memory.readAll();
  const deltas: string[] = [];
  for (const delta of events.flatMap((e) => (e.kind === 'batch' ? e.deltas : []))) {
    const { addedNodes, addedEdges, removedNodeIds, removedSymbolIds, removedPackageIds } = delta;
    const parts = [addedNodes, addedEdges, removedNodeIds, removedSymbolIds, removedPackageIds];
    if (parts.every((part = []) => part.length === 0)) deltas.push(`an empty delta: ${delta.file}`);
    const folded = applyGraphDelta(view, delta);
    if (folded.outcome === 'applied') view = folded.payload;
    else deltas.push(`a delta ${folded.outcome}: ${delta.file}`);
  }
  const { checks } = await engine.verify(session, { root }, null);
  const recoveries = recoveriesOf(events);
  // A rescan that found nothing wrote nothing, so a drain after it was one it should have waited for.
  const said = events.findIndex((e) => e.kind === 'warning' && RECOVERED.test(e.message));
  const isEarly =
    redelivered === 0 &&
    events.slice(said).some((e) => e.kind === 'batch' && e.cause === 'cascade');
  return [
    ...between('the store', linesOf(store), linesOf(await freshIndex(root))),
    ...between('the view', seenOf(view), seenOf(store)),
    ...deltas,
    ...checks.filter((c) => c.state === 'fail').map((c) => `verify fails ${c.id}: ${c.detail}`),
    ...(recoveries.length === 1 && recoveries[0] === redelivered
      ? []
      : [`said it re-delivered [${recoveries.join(', ')}], not once ${String(redelivered)}`]),
    ...(isEarly ? ['the rescan did not wait for the drain'] : []),
    ...(events.filter(isRescan).length > rescans ? ['a later save brought a rescan too'] : []),
  ];
}

const F = 'def f():\n    return 1\n';
const G = 'def g():\n    return 1\n';
const USE = 'from a import f\n\n\ndef use():\n    return f()\n';
/** a.py, and two files that read its f; a cascade rewrites b.py, then c.py. */
const PY: Tree = { 'a.py': F, 'b.py': USE, 'c.py': USE.replace('use', 'other') };
const WITH_README: Tree = { ...PY, 'README.md': 'x\n' };
const PACKAGE = { 'p/__init__.py': '', 'p/a.py': F, 'b.py': 'from p.a import f\nf()\n' };

const allCode: Refusal = (op) => (op.kind === 'merge-filesystem' ? undefined : 'refuse');
const every: Refusal = () => 'refuse';
const the =
  (file: string): Refusal =>
  (op) =>
    op.kind === 'replace-file' && op.file === file ? 'refuse' : undefined;
const unanswered: Refusal = (op) => (op.kind === 'mark-stale' ? 'lose the reply' : undefined);
const unansweredFor =
  (file: string): Refusal =>
  (op) =>
    op.kind === 'replace-file' && op.file === file ? 'lose the reply' : undefined;
/** The first attempt goes as `first` says; once that has refused it, the store takes no write at all. */
const thenEvery = (first: Refusal): Refusal => {
  let isGone = false;
  return (op) => {
    if (isGone) return 'refuse';
    const verdict = first(op);
    isGone = verdict !== undefined;
    return verdict;
  };
};
const save = (path: string, text: string): Step => ({ edits: [[path, text]] });
const saveBoth = (...edits: readonly Edit[]): Step => ({ edits });
const remove = (path: string): Step => ({ edits: [[path, null]] });
const move = (from: string, to: string): Step => ({
  edits: [[from, { moveTo: to }]],
  events: [
    ['deleted', from],
    ['created', to],
  ],
});
const makeDir = (path: string, ...edits: readonly Edit[]): Step => ({
  edits,
  events: [['created', path, 'directory']],
});
const removeDir = (path: string): Step => ({
  edits: [[path, null]],
  events: [['deleted', path, 'directory']],
});
const lost = (refuse: Refusal, step: Step): Step => ({ ...step, refuse });

const alias = (file: string): string => `{"compilerOptions":{"paths":{"m":["./${file}.ts"]}}}\n`;
const ALIASED: Tree = {
  'tsconfig.json': alias('one'),
  'one.ts': 'export function q() {}\n',
  'two.ts': 'export const z = 1;\n',
  'r1.ts': 'import { q } from "m";\nq();\n',
  'r2.ts': 'import { q } from "m";\nq();\n',
};
const manifest = (dependency: string): string =>
  `{"name":"p","dependencies":{"${dependency}":"1"}}\n`;
const MANIFESTS: Tree = {
  'package.json': manifest('x'),
  's/package.json': '{"name":"s"}\n',
  'a.ts': 'import { q } from "x";\nq();\n',
};
const LOGS = 'export {};\ndeclare global { interface Console { log(x: number): void } }\n';
const LOGS_NOT = LOGS.replace('log', 'other');
const LOGGING = 'export function f() {\n  console.log();\n}\n';
const AMBIENT: Tree = { 'aug.d.ts': LOGS, 'r1.ts': LOGGING, 'r2.ts': LOGGING };
const H = 'def h():\n    return 1\n';
const README = save('README.md', 'y\n');
/** The edits, and README.md, whose event is the only one. */
const unseen = (...edits: readonly Edit[]): Step => ({
  edits: [...edits, ['README.md', 'y\n']],
  events: [['changed', 'README.md']],
});

const ROWS: readonly Row[] = [
  // The undo, or the save after, names every lost file: the rescan finds none.
  ['all its code refused, undone', 0, PY, lost(allCode, save('a.py', G)), save('a.py', F)],
  ['all its code refused, saved otherwise', 0, PY, lost(allCode, save('a.py', G)), save('a.py', H)],
  ['the first reader refused, undone', 0, PY, lost(the('b.py'), save('a.py', G)), save('a.py', F)],
  ['the second reader refused, undone', 0, PY, lost(the('c.py'), save('a.py', G)), save('a.py', F)],
  [
    'the first reader written with no reply, undone',
    0,
    PY,
    lost(unansweredFor('b.py'), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the first attempt alone wrote a reader, undone',
    0,
    PY,
    lost(thenEvery(the('c.py')), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'a reader keeps the lost answers: saved with the answers it had, in another text',
    0,
    PY,
    lost(the('c.py'), save('a.py', G)),
    save('a.py', `${F}\n`),
  ],
  [
    'the same through a source .d.ts, undone',
    0,
    AMBIENT,
    lost(the('r2.ts'), save('aug.d.ts', LOGS_NOT)),
    save('aug.d.ts', LOGS),
  ],
  [
    'the same through a tsconfig alias, undone',
    0,
    ALIASED,
    lost(the('r2.ts'), save('tsconfig.json', alias('two'))),
    save('tsconfig.json', alias('one')),
  ],
  [
    'undone in one batch with another file',
    0,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    saveBoth(['a.py', F], ['README.md', 'y\n']),
  ],
  [
    'refused twice, undone',
    0,
    PY,
    lost(the('c.py'), save('a.py', G)),
    lost(every, save('a.py', H)),
    save('a.py', F),
  ],
  [
    'a manifest, the next one refused, undone',
    0,
    MANIFESTS,
    lost(the('s/package.json'), save('package.json', manifest('y'))),
    save('package.json', manifest('x')),
  ],
  ['created, all its code refused, deleted', 0, PY, lost(allCode, save('x.py', F)), remove('x.py')],
  [
    'created and written with no reply, deleted',
    0,
    PY,
    lost(unansweredFor('x.py'), save('x.py', F)),
    remove('x.py'),
  ],
  [
    'created and written, its reader refused, deleted',
    0,
    { ...PY, 'y.py': 'from x import f\nf()\n' },
    lost(the('y.py'), save('x.py', F)),
    remove('x.py'),
  ],
  [
    'deleted, its reader refused, restored',
    0,
    PY,
    lost(the('b.py'), remove('a.py')),
    save('a.py', F),
  ],
  [
    'moved, refused, moved back',
    0,
    PY,
    lost(the('z.py'), move('a.py', 'z.py')),
    move('z.py', 'a.py'),
  ],
  [
    'a new directory, its code refused, removed',
    0,
    PY,
    lost(allCode, makeDir('n', ['n/x.py', F])),
    removeDir('n'),
  ],
  [
    'a new directory, the reader of its file refused, removed',
    0,
    { ...PY, 'y.py': 'from n.x import f\nf()\n' },
    lost(the('y.py'), makeDir('n', ['n/x.py', F])),
    removeDir('n'),
  ],
  [
    'a new directory, every write refused, a file saved in it',
    0,
    PY,
    lost(every, makeDir('n', ['n/x.py', F])),
    save('n/x.py', G),
  ],
  [
    'a directory deleted, a reader refused, restored',
    0,
    PACKAGE,
    lost(the('b.py'), removeDir('p')),
    makeDir('p', ['p/__init__.py', ''], ['p/a.py', F]),
  ],
  // No event names the lost file again: the rescan delivers it, and says so.
  [
    'all its code refused, another file saved',
    1,
    WITH_README,
    lost(allCode, save('a.py', G)),
    README,
  ],
  [
    'the second reader refused, another file saved',
    1,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    README,
  ],
  [
    'two files of one batch, undone with no event, and a third changed with none',
    3,
    WITH_README,
    lost(allCode, saveBoth(['a.py', G], ['b.py', 'b = 1\n'])),
    unseen(['a.py', F], ['b.py', USE], ['c.py', 'c = 1\n']),
  ],
  // README.md's batch reads no code, and is not to settle what the refused one left.
  [
    'the second reader refused, undone with no event, another file saved',
    1,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    unseen(['a.py', F]),
  ],
  [
    'created and written, its reader refused, deleted with no event, another file saved',
    1,
    { ...WITH_README, 'y.py': 'from x import f\nf()\n' },
    lost(the('y.py'), save('x.py', F)),
    unseen(['x.py', null]),
  ],
  // n is delivered again as well, and is no file.
  [
    'a new directory, every write refused, another file saved',
    1,
    WITH_README,
    lost(every, makeDir('n', ['n/x.py', F])),
    README,
  ],
  // p/a.py comes with its own event; p/__init__.py is back too, and no event says so.
  [
    'a directory deleted, a reader refused, restored with the event of one file',
    1,
    PACKAGE,
    lost(the('b.py'), removeDir('p')),
    {
      edits: [
        ['p/a.py', F],
        ['p/__init__.py', ''],
      ],
      events: [['created', 'p/a.py']],
    },
  ],
  // The first rescan is refused too, so it recovered nothing; the save after it brings the second.
  [
    'the rescan refused as well',
    1,
    WITH_README,
    lost(allCode, save('a.py', G)),
    lost(the('a.py'), README),
    save('README.md', 'z\n'),
  ],
];

/** With a cascade budget of 0 a save marks its readers stale, and the drain makes them ready. */
const ROWS_WITH_NO_BUDGET: readonly Row[] = [
  ['all its code refused, undone', 0, PY, lost(allCode, save('a.py', G)), save('a.py', F)],
  ['the marks land, no reply, undone', 0, PY, lost(unanswered, save('a.py', G)), save('a.py', F)],
  [
    'the marks of the first attempt alone land, undone',
    0,
    PY,
    lost(thenEvery(unanswered), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the marks land, no reply, undone with no event, another file saved',
    1,
    WITH_README,
    lost(unanswered, save('a.py', G)),
    unseen(['a.py', F]),
  ],
  [
    'the marks land, no reply, another file saved',
    1,
    WITH_README,
    lost(unanswered, save('a.py', G)),
    README,
  ],
];

describe('after a save the store refused, the watch is a fresh index again (loop 14 decision 660)', () => {
  it.each(ROWS.map((row) => ({ name: row[0], row })))(
    '$name',
    async ({ row }) => {
      await expect(problemsOf(row, 60_000)).resolves.toEqual([]);
    },
    TEST_MS,
  );

  it.each(ROWS_WITH_NO_BUDGET.map((row) => ({ name: row[0], row })))(
    'no budget: $name',
    async ({ row }) => {
      await expect(problemsOf(row, 0)).resolves.toEqual([]);
    },
    TEST_MS,
  );

  it("the undone file's FILE row is the one the store held before the save", async () => {
    const root = await treeIn(PY);
    const memory = createMemoryStore();
    const { take, settled } = await watching(root, memory);
    const rowOf = async (): Promise<string[]> => {
      const { nodes, seq } = await memory.readAll();
      return linesOf({ nodes: nodes.filter((n) => n.id === 'file:a.py'), edges: [], seq });
    };
    const before = await rowOf();
    expect(before).toHaveLength(1);
    await take(lost(allCode, save('a.py', G)));
    // The filesystem op comes before the code, so the row is the lost text's: what the undo is to mend.
    expect(await rowOf()).not.toEqual(before);
    await take(save('a.py', F));
    await settled();
    expect(await rowOf()).toEqual(before);
  });

  it('FalkorDB refuses what the memory store took: after the undo both are a fresh index', async () => {
    const root = await treeIn(PY);
    const stores = [createMemoryStore(), createMemoryStore({ id: 'falkor' })] as const;
    await stores[1].open();
    const { take, settled } = await watching(root, stores[0], undefined, stores[1]);
    await take(lost(allCode, save('a.py', G)));
    await take(save('a.py', F));
    await settled();
    const want = linesOf(await freshIndex(root));
    expect(between('memory', linesOf(await stores[0].readAll()), want)).toEqual([]);
    expect(between('FalkorDB', linesOf(await stores[1].readAll()), want)).toEqual([]);
  });

  it('a store that still refuses is asked for nothing until a save, after a rescan it refused too', async () => {
    const root = await treeIn(WITH_README);
    const { events, refusing, take, settled } = await watching(root, createMemoryStore());
    /** The writes asked for in 100 ms with no save, the store refusing a.py all the while. */
    const askedIdle = async (): Promise<number> => {
      refusing.now = the('a.py');
      const before = refusing.asked;
      await pause(100);
      return refusing.asked - before;
    };
    await take(lost(allCode, save('a.py', G)));
    expect(await askedIdle()).toBe(0);
    // README.md is written, and the rescan it brings is refused.
    await take(lost(the('a.py'), README));
    expect(await askedIdle()).toBe(0);
    expect(recoveriesOf(events)).toEqual([]);
    await take(save('README.md', 'z\n'));
    await settled();
    expect(recoveriesOf(events)).toEqual([1]);
  });

  it('a save the store takes at a retry was not lost: nothing is said, and no rescan runs', async () => {
    const root = await treeIn(PY);
    const { events, refusing, saveTwice } = await watching(root, createMemoryStore());
    // b.py changes on the disk and no event says so: only a rescan would find it.
    await editDisk(root, [['b.py', 'b = 1\n']]);
    let refused = 0;
    refusing.now = () => ((refused += 1) === 1 ? 'refuse' : undefined);
    await saveTwice();
    expect(refused).toBeGreaterThan(1);
    expect(messagesOf(events)).toEqual([]);
    expect(events.filter(isRescan)).toEqual([]);
  });

  it('a rescan the backend asked for is no recovery, before a refused save or after one', async () => {
    const root = await treeIn(PY);
    const { events, overflow, take, settled, saveTwice } = await watching(
      root,
      createMemoryStore(),
    );
    /** b.py changes with no event, the backend asks for a rescan, and it ends. */
    const rescanned = async (text: string): Promise<void> => {
      const before = events.filter(isRescan).length;
      await editDisk(root, [['b.py', text]]);
      overflow();
      await until(() => events.filter(isRescan).length > before, 'the rescan');
      await saveTwice();
    };
    await rescanned('b = 1\n');
    expect(messagesOf(events)).toEqual(['overflow: full']);
    await take(lost(allCode, save('a.py', G)));
    await take(save('a.py', F));
    await settled();
    await rescanned('b = 2\n');
    expect(recoveriesOf(events)).toEqual([0]);
  });
});

/**
 * A new process over the same FalkorDB (a memory store that outlives the engine): its index writes what the
 * disk holds, whatever a refused save left there. This held before loop 14 decision 660 too.
 */
describe('a refused save, then a new index over the same durable store', () => {
  it.each([
    ['all its code refused', allCode, G],
    ['all its code refused, undone while no watch ran', allCode, F],
    ['a reader written, the next refused', the('c.py'), G],
    ['a reader written, the next refused, undone while no watch ran', the('c.py'), F],
  ])('%s', async (_name, refuse, text) => {
    const root = await treeIn(PY);
    const durable = createMemoryStore({ id: 'falkor' });
    await durable.open();
    const { take, stop } = await watching(root, createMemoryStore(), undefined, durable);
    await take(lost(refuse, save('a.py', G)));
    await stop();
    await editDisk(root, [['a.py', text]]);
    // A watch starts with an index, and is ready once it is written.
    await watching(root, createMemoryStore(), undefined, durable);
    const want = linesOf(await freshIndex(root));
    expect(between('the store', linesOf(await durable.readAll()), want)).toEqual([]);
  });
});
