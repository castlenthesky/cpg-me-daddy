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
//
// The hosts (loop 14 decision 662). A host holds a snapshot of the session's own store (FalkorDB's graph in a
// session that writes to it) with the deltas folded in, and that is the store's graph each time the watch is
// quiet: after a batch taken at its retry, after a batch or a drain step lost for good, for a host there from
// the start and for one that came at the loss. Before, the deltas were the last attempt's, in the changes'
// order, so what an earlier attempt wrote or swept was never sent, with no warning; and an id one file's write
// swept and another's put back in the same batch could be sent the wrong way round.
//
// Each row says how many deltas skip a seq, which has every host read the store again. One does when a write
// got no answer and the store's next answer about the same file leaves open whether it had landed:
// - a replace-file, then another: the same rows unchanged, or other rows applied. The same rows applied prove
//   that it had not landed; so does "unchanged" (the store holds this revision with these resolver edges, C-STORE
//   INV-26) when the unanswered one had another of either;
// - a replace-file, then a delete-file that deletes something. Nothing to delete proves that it had not landed;
// - a delete-file: nothing left to delete, or a replace-file applied;
// - any two unanswered in a row that differ, or a mark-stale since, itself answered or not;
// - a filesystem op, once a later batch names its path. Its own batch sends it whole at the retry.
// A store that refuses and one whose reply is lost look the same to the watch: neither answers.

import { rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, TimerApi, WatchBackend, WatchError } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { between, linesOf, openHost, streamOf } from '../test/support/folding-host';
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
/** As outside a test: the drain's step ends well before the next attempt. */
const drainFirst = (ms: number): number => (RETRY_WAITS.has(ms) ? 150 : ms);
const handles = new Map<unknown, NodeJS.Timeout>();
const timersOf = (wait: (ms: number) => number): TimerApi => ({
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, wait(ms));
    handles.set(handle, handle);
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handles.get(handle)),
});

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than a save's budget. */
const LATE_MS = 100_000;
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
type Fired = readonly [
  kind: RawWatchEvent['kind'],
  path: string,
  entry?: 'file' | 'directory',
  fromPath?: string,
];
interface Step {
  readonly edits: readonly Edit[];
  /** The events; from the edits when absent, each a file's. */
  readonly events?: readonly Fired[];
  /** The writes the store does not take, or takes and does not say so. Absent: it takes every write. */
  readonly refuse?: Refusal;
  /** What ends the step: its loss (when absent and `refuse` is given), its batch, or the drain's halt. */
  readonly ends?: Ending;
  /** The save's resolve pass begins after its budget: its readers are left to one drain step. */
  readonly isLate?: boolean;
  /** The file and the text the disk has from the first write that gets no answer on. */
  readonly rewrites?: readonly [path: string, text: string];
  /** A file that is gone once the store has taken the filesystem op, before its text is read. */
  readonly vanishes?: string;
}
type Ending = 'lost' | 'taken' | 'halted';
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
      if (verdict === 'lose the reply') {
        // No delta carries a mark (stop-list 189), so no host can tell that one is unanswered.
        if (op.kind !== 'mark-stale') refusing.isBehind = true;
        throw new Error('the reply was lost');
      }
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
  /** Whether a write that landed got no answer, and only lost saves came since. */
  isBehind: boolean;
}
const liveCount = (events: readonly WatchEvent[]): number =>
  events.filter((e) => e.kind === 'batch' && e.cause === 'live').length;
const isRescan = (e: WatchEvent): boolean => e.kind === 'batch' && e.cause === 'rescan';
const ENDINGS: Readonly<Record<Ending, (events: readonly WatchEvent[]) => number>> = {
  lost: refusedCount,
  taken: liveCount,
  halted: (events) => messagesOf(events).filter((m) => m.startsWith('cascade drain failed')).length,
};

/**
 * An engine over `store` (over a fake FalkorDB too when `falkor` is given, and a host's sink when `sink` is), and
 * a watch of `root`. The last of the three written is the one that refuses.
 */
async function watching(
  root: string,
  store: MemoryStore,
  budget?: number,
  falkor?: MemoryStore,
  sink?: MemoryStore,
  wait: (ms: number) => number = waitOf,
) {
  const { backend, fire, overflow } = fakeBackend();
  const refusing: Refusing = { now: undefined, asked: 0, isBehind: false };
  /** How far the engine's clock is ahead. */
  let ahead = 0;
  /** The session's own store. */
  const own = falkor ?? store;
  const engine = createEngine(
    { version: '0', consumers: falkor === undefined ? HEADLESS : FALKOR },
    {
      memoryStore: (sink ?? falkor) === undefined ? through(store, refusing) : store,
      ...(sink === undefined ? {} : { sinks: [through(sink, refusing)] }),
      timers: timersOf(wait),
      now: () => Date.now() + ahead,
      watchBackend: backend,
      openFalkor: async ({ host, port, graph }) => ({
        store: {
          ...own,
          graphName: graph,
          read: async () => ({ data: [], wallMs: 1, serverMs: 1, meta: [], columns: [] }),
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host, port },
        close: () => Promise.resolve(),
      }),
      falkorSink: () => (sink === undefined ? through(own, refusing) : own),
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
  /** One host from the start, and one more from each loss. */
  const hosts = [await openHost(engine, session, config, events)];

  const make = async ({ edits, events: fired }: Step): Promise<void> => {
    await editDisk(root, edits);
    const raw =
      fired ?? edits.map(([path, to]): Fired => [to === null ? 'deleted' : 'changed', path]);
    fire(
      raw.map(([kind, path, entry, fromPath]) => ({
        kind,
        path: join(root, path),
        ...(fromPath === undefined ? {} : { fromPath: join(root, fromPath) }),
        entry: entry ?? 'file',
        observedAt: Date.now(),
      })),
    );
  };
  /** Makes one step, and waits for its end when it has one. */
  const take = async (step: Step): Promise<void> => {
    const { refuse, isLate, rewrites, vanishes } = step;
    const { ends = refuse === undefined ? undefined : 'lost' } = step;
    const before = ends === undefined ? 0 : ENDINGS[ends](events);
    refusing.now = (op) => {
      if (isLate === true && op.kind === 'merge-filesystem') ahead += LATE_MS;
      if (vanishes !== undefined && op.kind === 'merge-filesystem') {
        rmSync(join(root, vanishes), { force: true });
      }
      const verdict = refuse?.(op);
      if (verdict !== undefined && rewrites !== undefined) {
        writeFileSync(join(root, rewrites[0]), rewrites[1]);
      }
      return verdict;
    };
    if (ends !== 'lost') refusing.isBehind = false;
    await make(step);
    if (ends === undefined) return;
    const batches = (): number => ENDINGS[ends](events) - before;
    await until(() => batches() > 0, `the step to be ${ends}`);
    if (rewrites !== undefined || vanishes !== undefined) {
      // The file changed or went after it was delivered: the watch takes it up again by itself, in one batch more
      // (loop 15 decision 711).
      await until(() => batches() > 1, 'the watch to take the file up again by itself');
      // Many windows of 2 ms.
      await pause(50);
      if (batches() !== 2) throw new Error(`it took the file up ${String(batches() - 1)} times`);
    }
    refusing.now = undefined;
  };
  /** What each host has beside the store, and lacks, now that the watch is quiet. */
  const follow = async (when: string): Promise<string[]> => {
    // What was emitted last, and all of it, is there once the event loop has turned.
    await pause(3);
    const problems = await Promise.all(hosts.map((host) => host.follow()));
    return problems.flatMap((found, i) => found.map((p) => `${when}, host ${String(i)}: ${p}`));
  };
  const openAnother = async (): Promise<void> => {
    hosts.push(await openHost(engine, session, config, events));
  };
  /** The drain has left no file stale. */
  const drained = (): Promise<void> =>
    until(async () => !hasStale(await own.readAll()), 'the drain');
  /** The watch says it recovered, and the drain has left no file stale. */
  const settled = async (): Promise<void> => {
    await until(() => recoveriesOf(events).length > 0, 'the watch to say it recovered');
    await drained();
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
  /** The engine's clock is `ms` further ahead from now on. */
  const advance = (ms: number): void => {
    ahead += ms;
  };
  return {
    engine,
    session,
    events,
    advance,
    refusing,
    overflow,
    own,
    take,
    follow,
    openAnother,
    drained,
    settled,
    saveTwice,
    stop,
  };
}

/** The sink that refuses: the session's own store, or a host's sink after that store took the write. */
type Via = 'memory' | 'FalkorDB' | "a host's sink";
const falkorOf = async (via: Via): Promise<MemoryStore | undefined> => {
  if (via !== 'FalkorDB') return undefined;
  const falkor = createMemoryStore({ id: 'falkor' });
  await falkor.open();
  return falkor;
};

/**
 * A row: the files the rescan after the recovery finds undelivered (undefined: no save was lost, so there is
 * none), the deltas that skip a seq, the tree at first, the steps.
 */
type Row = readonly [
  name: string,
  redelivered: number | undefined,
  skips: number,
  tree: Tree,
  ...steps: Step[],
];

/** What is wrong at the end of a row, and after two saves more: nothing, when the watch is right. */
async function problemsOf(
  [, redelivered, skips, tree, ...steps]: Row,
  budget: number,
  via: Via = 'memory',
): Promise<string[]> {
  const root = await treeIn(tree);
  const sink = via === "a host's sink" ? createMemoryStore({ id: 'host' }) : undefined;
  await sink?.open();
  const watch = await watching(root, createMemoryStore(), budget, await falkorOf(via), sink);
  const { engine, session, events, refusing, own, follow } = watch;
  const seen: string[] = [];
  let wasLost = false;
  /* oxlint-disable no-await-in-loop -- one step after the other */
  for (const [at, step] of steps.entries()) {
    await watch.take(step);
    if (step.refuse === undefined && step.ends === undefined) continue;
    // The first save taken after a loss brings the rescan `redelivered` counts (loop 15 decision 707): were the
    // next step's save made while it runs, that rescan could deliver it too, and the count would be of both.
    if (wasLost && step.ends === 'taken') await watch.settled();
    const problems = await follow(`after step ${String(at + 1)}`);
    const isLost = step.refuse !== undefined && step.ends === undefined;
    // The one limit: when no later attempt came, the hosts lack what landed with no answer until the store
    // answers about its file again. A lost save made five attempts, a drain step that halted one.
    const isLimit = refusing.isBehind && (isLost || step.ends === 'halted');
    if (!isLimit) seen.push(...problems);
    wasLost ||= isLost;
    if (isLost) await watch.openAnother();
  }
  /* oxlint-enable no-await-in-loop */
  if (redelivered === undefined) await watch.drained();
  else await watch.settled();
  seen.push(...(await follow('at the end')));
  const rescans = events.filter(isRescan).length;
  await watch.saveTwice();
  seen.push(...(await follow('two saves later')));

  const store = await own.readAll();
  const stream = streamOf(events);
  const { checks } = await engine.verify(session, { root }, null);
  const recoveries = recoveriesOf(events);
  // A rescan that found nothing wrote nothing, so a drain after it was one it should have waited for.
  const said = events.findIndex((e) => e.kind === 'warning' && RECOVERED.test(e.message));
  const isEarly =
    redelivered === 0 &&
    events.slice(said).some((e) => e.kind === 'batch' && e.cause === 'cascade');
  return [
    ...between('the store', linesOf(store), linesOf(await freshIndex(root))),
    ...seen,
    ...stream.problems,
    ...(stream.skips === skips
      ? []
      : [`${String(stream.skips)} seqs skipped, not ${String(skips)}`]),
    ...checks.filter((c) => c.state === 'fail').map((c) => `verify fails ${c.id}: ${c.detail}`),
    ...(recoveries.join(' ') === String(redelivered ?? '')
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
/** The batch is written, at a retry when `refuse` says so. */
const taken = (step: Step, refuse?: Refusal): Step => ({
  ...step,
  ends: 'taken',
  ...(refuse === undefined ? {} : { refuse }),
});
/** The save is written and leaves its readers to the drain, which `refuse` halts. */
const halted = (refuse: Refusal, step: Step): Step => ({ ...step, ends: 'halted', refuse });
const late = (step: Step): Step => ({ ...step, isLate: true });
/** `refuse`, until it has refused one write. */
const once = (refuse: Refusal): Refusal => {
  let isSpent = false;
  return (op) => {
    const verdict = isSpent ? undefined : refuse(op);
    isSpent ||= verdict !== undefined;
    return verdict;
  };
};
/** `first`, until it has refused a write, and from the next one on `second`, until it has too. */
const oneAfterTheOther = (first: Refusal, second: Refusal): Refusal => {
  const left = [first, second];
  return (op) => {
    const verdict = left[0]?.(op);
    if (verdict !== undefined) left.shift();
    return verdict;
  };
};
const twice = (refuse: Refusal): Refusal => oneAfterTheOther(refuse, refuse);
const deletion: Refusal = (op) => (op.kind === 'delete-file' ? 'refuse' : undefined);
/** The `n`th write asked for, from 1. */
const nth = (n: number, verdict: Verdict): Refusal => {
  let asked = 0;
  return () => ((asked += 1) === n ? verdict : undefined);
};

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
const classWithGo = (name: string): string =>
  `class ${name}:\n    def go(self):\n        return 1\n\n\n`;
const childOf = (base: string): string => `from a import A, B\n\n\nclass C(${base}):\n    pass\n`;
const BASES: Tree = {
  'a.py': classWithGo('A') + classWithGo('B'),
  'c.py': childOf('A'),
  'r.py': 'from c import C\n\n\ndef use():\n    return C().go()\n',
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

const lostRows = (): readonly Row[] => [
  // The undo, or the save after, names every lost file: the rescan finds none.
  ['all its code refused, undone', 0, 0, PY, lost(allCode, save('a.py', G)), save('a.py', F)],
  [
    'all its code refused, saved otherwise',
    0,
    1,
    PY,
    lost(allCode, save('a.py', G)),
    save('a.py', H),
  ],
  [
    'the first reader refused, undone',
    0,
    0,
    PY,
    lost(the('b.py'), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the second reader refused, undone',
    0,
    0,
    PY,
    lost(the('c.py'), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the first reader written with no reply, undone',
    0,
    1,
    PY,
    lost(unansweredFor('b.py'), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the first attempt alone wrote a reader, undone',
    0,
    1,
    PY,
    lost(thenEvery(the('c.py')), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'a reader keeps the lost answers: saved with the answers it had, in another text',
    0,
    0,
    PY,
    lost(the('c.py'), save('a.py', G)),
    save('a.py', `${F}\n`),
  ],
  [
    'the same through a source .d.ts, undone',
    0,
    0,
    AMBIENT,
    lost(the('r2.ts'), save('aug.d.ts', LOGS_NOT)),
    save('aug.d.ts', LOGS),
  ],
  [
    'the same through a tsconfig alias, undone',
    0,
    0,
    ALIASED,
    lost(the('r2.ts'), save('tsconfig.json', alias('two'))),
    save('tsconfig.json', alias('one')),
  ],
  // r.py's import is the same both times, and its call is resolved: its edge alone says that the rewrite to
  // B.go never landed.
  [
    'a call moved to another class, undone',
    0,
    0,
    BASES,
    lost(the('r.py'), save('c.py', childOf('B'))),
    save('c.py', childOf('A')),
  ],
  [
    'undone in one batch with another file',
    0,
    0,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    saveBoth(['a.py', F], ['README.md', 'y\n']),
  ],
  [
    'refused twice, undone',
    0,
    1,
    PY,
    lost(the('c.py'), save('a.py', G)),
    lost(every, save('a.py', H)),
    save('a.py', F),
  ],
  [
    'a manifest, the next one refused, undone',
    0,
    1,
    MANIFESTS,
    lost(the('s/package.json'), save('package.json', manifest('y'))),
    save('package.json', manifest('x')),
  ],
  [
    'created, all its code refused, deleted',
    0,
    0,
    PY,
    lost(allCode, save('x.py', F)),
    remove('x.py'),
  ],
  [
    'created and written with no reply, deleted',
    0,
    1,
    PY,
    lost(unansweredFor('x.py'), save('x.py', F)),
    remove('x.py'),
  ],
  [
    'created and written, its reader refused, deleted',
    0,
    0,
    { ...PY, 'y.py': 'from x import f\nf()\n' },
    lost(the('y.py'), save('x.py', F)),
    remove('x.py'),
  ],
  [
    'deleted, its reader refused, restored',
    0,
    0,
    PY,
    lost(the('b.py'), remove('a.py')),
    save('a.py', F),
  ],
  [
    'moved, refused, moved back',
    0,
    0,
    PY,
    lost(the('z.py'), move('a.py', 'z.py')),
    move('z.py', 'a.py'),
  ],
  [
    'a new directory, its code refused, removed',
    0,
    0,
    PY,
    lost(allCode, makeDir('n', ['n/x.py', F])),
    removeDir('n'),
  ],
  [
    'a new directory, the reader of its file refused, removed',
    0,
    0,
    { ...PY, 'y.py': 'from n.x import f\nf()\n' },
    lost(the('y.py'), makeDir('n', ['n/x.py', F])),
    removeDir('n'),
  ],
  // n and n/x.py are created again for the session, but the hosts were told of both links at the loss. The save
  // leaves y.py's rows as they were, so nothing skips, and a link told twice would be seen.
  [
    'the reader of a new directory refused, its file saved',
    0,
    0,
    { ...PY, 'y.py': 'from n.x import f\nf()\n' },
    lost(the('y.py'), makeDir('n', ['n/x.py', F])),
    save('n/x.py', F.replace('1', '2')),
  ],
  // The filesystem op may have created x.py. Its deletion has no delta, as no host was told of it: the next has.
  [
    'created, every write refused, deleted',
    0,
    1,
    PY,
    lost(every, { ...save('x.py', F), events: [['created', 'x.py']] }),
    remove('x.py'),
  ],
  // One change names both paths. The save names x.py, and the rescan then y.py.
  [
    'moved with no reply, the old path saved',
    1,
    2,
    { 'x.py': F },
    lost((op) => (op.kind === 'merge-filesystem' ? 'lose the reply' : undefined), {
      edits: [['x.py', { moveTo: 'y.py' }]],
      events: [['moved', 'y.py', 'file', 'x.py']],
    }),
    save('x.py', H),
  ],
  // The delete may have landed, and swept f: the receipt of the replace-file after it does not say so.
  [
    'deleted with no reply, saved otherwise',
    0,
    1,
    { 'a.py': F },
    lost((op) => (op.kind === 'delete-file' ? 'lose the reply' : undefined), remove('a.py')),
    save('a.py', H),
  ],
  // The store took the delete-file alone, so it still holds the FILE, and so do the hosts.
  [
    'deleted, its FILE refused, restored',
    0,
    1,
    PY,
    lost((op) => (op.kind === 'merge-filesystem' ? 'refuse' : undefined), remove('a.py')),
    save('a.py', F),
  ],
  // The next save leaves both open, the filesystem op and a.py's code: one skip, and none at the save after it.
  [
    'its code refused, then every write, saved twice',
    0,
    1,
    { 'a.py': F },
    lost(thenEvery(the('a.py')), save('a.py', G)),
    taken(save('a.py', H)),
    taken(save('a.py', F)),
  ],
  // The unsure n comes with its file (decision 660), so one batch names both.
  [
    'a new directory, every write refused, a file saved in it',
    0,
    1,
    PY,
    lost(every, makeDir('n', ['n/x.py', F])),
    save('n/x.py', G),
  ],
  [
    'a directory deleted, a reader refused, restored',
    0,
    0,
    PACKAGE,
    lost(the('b.py'), removeDir('p')),
    makeDir('p', ['p/__init__.py', ''], ['p/a.py', F]),
  ],
  // No event names the lost file again: the rescan delivers it, and says so.
  [
    'all its code refused, another file saved',
    1,
    0,
    WITH_README,
    lost(allCode, save('a.py', G)),
    README,
  ],
  [
    'the second reader refused, another file saved',
    1,
    0,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    README,
  ],
  [
    'two files of one batch, undone with no event, and a third changed with none',
    3,
    0,
    WITH_README,
    lost(allCode, saveBoth(['a.py', G], ['b.py', 'b = 1\n'])),
    unseen(['a.py', F], ['b.py', USE], ['c.py', 'c = 1\n']),
  ],
  // README.md's batch reads no code, and is not to settle what the refused one left.
  [
    'the second reader refused, undone with no event, another file saved',
    1,
    0,
    WITH_README,
    lost(the('c.py'), save('a.py', G)),
    unseen(['a.py', F]),
  ],
  [
    'created and written, its reader refused, deleted with no event, another file saved',
    1,
    0,
    { ...WITH_README, 'y.py': 'from x import f\nf()\n' },
    lost(the('y.py'), save('x.py', F)),
    unseen(['x.py', null]),
  ],
  // n is delivered again as well, and is no file.
  [
    'a new directory, every write refused, another file saved',
    1,
    1,
    WITH_README,
    lost(every, makeDir('n', ['n/x.py', F])),
    README,
  ],
  // p/a.py comes with its own event; p/__init__.py is back too, and no event says so.
  [
    'a directory deleted, a reader refused, restored with the event of one file',
    1,
    0,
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
    0,
    WITH_README,
    lost(allCode, save('a.py', G)),
    lost(the('a.py'), README),
    save('README.md', 'z\n'),
  ],
];

/** With a cascade budget of 0 a save marks its readers stale, and the drain makes them ready. */
const lostRowsWithNoBudget = (): readonly Row[] => [
  ['all its code refused, undone', 0, 0, PY, lost(allCode, save('a.py', G)), save('a.py', F)],
  [
    'the marks land, no reply, undone',
    0,
    0,
    PY,
    lost(unanswered, save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the marks of the first attempt alone land, undone',
    0,
    1,
    PY,
    lost(thenEvery(unanswered), save('a.py', G)),
    save('a.py', F),
  ],
  [
    'the marks land, no reply, undone with no event, another file saved',
    1,
    0,
    WITH_README,
    lost(unanswered, save('a.py', G)),
    unseen(['a.py', F]),
  ],
  [
    'the marks land, no reply, another file saved',
    1,
    0,
    WITH_README,
    lost(unanswered, save('a.py', G)),
    README,
  ],
];

/** The writes a batch loses once, or whose reply it loses once: the retry is taken, and no warning is given. */
const DEF = 'def f():\n    pass\n';
const RETRIED: readonly (readonly [name: string, file: string, tree: Tree, step: Step])[] = [
  ['a reader was rewritten', 'c.py', PY, save('a.py', G)],
  [
    'a reader was rewritten, of a file that read another',
    'c.py',
    {
      ...PY,
      'a.py': 'from o import w\n\n\ndef f():\n    return w()\n',
      'o.py': 'def w():\n    pass\n',
    },
    save('a.py', G),
  ],
  [
    'a reader was moved from one.f to two.f',
    'c.py',
    { ...PY, 'a.py': 'from one import f\n', 'one.py': DEF, 'two.py': DEF },
    save('a.py', 'from two import f\n'),
  ],
  [
    'a SYMBOL nobody reads was swept',
    'z.py',
    { 'a.py': F, 'z.py': 'z = 1\n' },
    saveBoth(['a.py', G], ['z.py', 'z = 2\n']),
  ],
  // The twins: nothing the first attempt wrote changes a reader, or anything but the file itself.
  ['no reader', 'a.py', { 'a.py': F }, save('a.py', G)],
  ['readers whose answers stay', 'a.py', PY, save('a.py', `${F}\n`)],
];
/** In the order written: gone.py deleted, the filesystem op, a.py, new.py and z.py, then b.py and c.py. */
const MIXED: Tree = { ...PY, 'gone.py': 'from a import f\nf()\n', 'z.py': 'z = 1\n' };
const mixed = (): Step => ({
  edits: [
    ['a.py', G],
    ['gone.py', null],
    ['new.py', 'from a import g\ng()\n'],
    ['z.py', 'z = 2\n'],
  ],
  events: [
    ['changed', 'a.py'],
    ['deleted', 'gone.py'],
    ['created', 'new.py'],
    ['changed', 'z.py'],
  ],
});
const WRITES = [1, 2, 3, 4, 5, 6, 7] as const;
const refusedOnceRows = (): readonly Row[] => [
  ...RETRIED.map(([name, file, tree, step]): Row => [
    name,
    undefined,
    0,
    tree,
    taken(step, once(the(file))),
  ]),
  ...WRITES.map((n): Row => [
    `write ${String(n)} of 7`,
    undefined,
    0,
    MIXED,
    taken(mixed(), nth(n, 'refuse')),
  ]),
  [
    'the second write of a drain step, then a save',
    undefined,
    0,
    PY,
    halted(the('c.py'), late(save('a.py', G))),
    taken(save('a.py', `${G}\n`)),
  ],
  // The store answered G's write, then H's at the retry: each is told.
  [
    'a reader, the text saved anew before the retry',
    undefined,
    0,
    PY,
    { ...taken(save('a.py', G), once(the('b.py'))), rewrites: ['a.py', H] },
  ],
  // The same delete-file three times: that the third still finds nodes says that neither had landed.
  ['a deletion, refused twice', undefined, 0, PY, taken(remove('a.py'), twice(deletion))],
  [
    'lost, then saved again and refused once',
    0,
    0,
    PY,
    lost(the('c.py'), save('a.py', G)),
    taken(save('a.py', `${G}\n`), once(the('c.py'))),
  ],
];
const replyLostRows = (): readonly Row[] => [
  ...RETRIED.map(([name, file, tree, step]): Row => [
    name,
    undefined,
    1,
    tree,
    taken(step, once(unansweredFor(file))),
  ]),
  ...WRITES.map((n): Row => [
    `write ${String(n)} of 7`,
    undefined,
    // The second is the filesystem op.
    n === 2 ? 0 : 1,
    MIXED,
    taken(mixed(), nth(n, 'lose the reply')),
  ]),
  [
    'the second write of a drain step, then a save',
    undefined,
    1,
    PY,
    halted(unansweredFor('c.py'), late(save('a.py', G))),
    taken(save('a.py', `${G}\n`)),
  ],
  // H's rows are applied, and G, which got no answer, may have landed before them: it had, and swept f.
  [
    'the text saved anew before the retry',
    undefined,
    1,
    { 'a.py': F },
    { ...taken(save('a.py', G), once(unansweredFor('a.py'))), rewrites: ['a.py', H] },
  ],
  // G landed and was told; then H at the retry, and nobody heard. The third attempt, H again, is "unchanged".
  [
    'a reader refused, the text saved anew, then the reply lost',
    undefined,
    1,
    PY,
    {
      ...taken(save('a.py', G), oneAfterTheOther(the('b.py'), unansweredFor('a.py'))),
      rewrites: ['a.py', H],
    },
  ],
  // G and H got no answer, so the third's, H "unchanged", leaves open what landed: one skip. It leaves nothing else
  // open: the store has H's rows, for their revision is H's (C-WATCH INV-26), so no later save skips.
  [
    'the text saved anew, the reply lost again',
    undefined,
    1,
    { 'a.py': F },
    { ...taken(save('a.py', G), twice(unansweredFor('a.py'))), rewrites: ['a.py', H] },
    taken(save('a.py', F)),
  ],
  // No filesystem op, for no FILE changed: the reader's own delta is the one that skips.
  [
    'a reader through a source .d.ts',
    undefined,
    1,
    AMBIENT,
    taken(save('aug.d.ts', LOGS_NOT), once(unansweredFor('r2.ts'))),
  ],
  // The first of the two may have landed, and swept f: the second was refused, and says nothing of it.
  [
    'every reply about a save lost, another save refused, saved again',
    0,
    1,
    { 'a.py': F },
    lost(unansweredFor('a.py'), save('a.py', G)),
    lost(the('a.py'), save('a.py', H)),
    save('a.py', H),
  ],
  // README.md's event first: the rescan alone names what the lost filesystem op did.
  [
    'every reply about a save lost, another file saved',
    2,
    1,
    WITH_README,
    lost(() => 'lose the reply', saveBoth(['a.py', G], ['x.py', F])),
    README,
  ],
];
/** With a cascade budget of 0. */
const drainRows = (): readonly Row[] => [
  [
    'the drain loses its second reader, then a save',
    undefined,
    0,
    PY,
    halted(the('c.py'), save('a.py', G)),
    taken(save('a.py', `${G}\n`)),
  ],
  [
    'the drain loses the reply about its second reader, then a save',
    undefined,
    1,
    PY,
    halted(unansweredFor('c.py'), save('a.py', G)),
    taken(save('a.py', `${G}\n`)),
  ],
  [
    'the drain loses its second reader, then a save of another file is lost',
    1,
    0,
    { ...PY, 'z.py': 'z = 1\n', 'y.py': 'from z import z\n' },
    halted(the('c.py'), save('a.py', G)),
    lost(the('z.py'), save('z.py', 'z = 2\n')),
    save('a.py', `${G}\n`),
  ],
  // a.py landed with no reply and swept `old`; e.py's save marks it stale before it is delivered again, and a
  // store writes a stale file whatever it holds (C-STORE INV-26): "applied" proves nothing.
  [
    'the reply about a file lost, then the file marked stale',
    1,
    1,
    { 'e.py': F, 'a.py': `${USE.replace('from a', 'from e')}\n\ndef old():\n    pass\n` },
    lost(unansweredFor('a.py'), saveBoth(['a.py', USE.replace('from a', 'from e')], ['e.py', G])),
    save('e.py', G),
  ],
  // The same, and no reply about the mark either: both saves again give a.py the rows of the first.
  [
    'the reply about a file lost, then the one about its mark',
    0,
    1,
    { 'e.py': F, 'a.py': `${USE.replace('from a', 'from e')}\n\ndef old():\n    pass\n` },
    lost(unansweredFor('a.py'), saveBoth(['a.py', USE.replace('from a', 'from e')], ['e.py', G])),
    lost(unanswered, save('e.py', G)),
    saveBoth(['a.py', USE.replace('from a', 'from e')], ['e.py', G]),
  ],
];

const TWICE = "import { map } from 'lodash';\nmap([], String);\n";
const PROJECT: Tree = { 'package.json': '{"name":"p"}\n', 'tsconfig.json': '{}\n' };
/** No write is refused: the deltas come in the order the store took the writes. */
const plainRows = (): readonly Row[] => [
  [
    'one importer of a package moved, the other deleted',
    undefined,
    0,
    { ...PROJECT, 'x.ts': TWICE, 'd.ts': `${TWICE}\n` },
    taken({
      edits: [
        ['x.ts', { moveTo: 'y.ts' }],
        ['d.ts', null],
      ],
      events: [
        ['deleted', 'x.ts'],
        ['created', 'y.ts'],
        ['deleted', 'd.ts'],
      ],
    }),
  ],
  [
    'twin: the one importer of a package moved',
    undefined,
    0,
    { ...PROJECT, 'x.ts': TWICE },
    taken(move('x.ts', 'y.ts')),
  ],
  [
    'a file takes up a package as its last importer cannot be read',
    undefined,
    0,
    { ...PROJECT, 'a.ts': 'export const a = 1;\n', 'b.ts': TWICE },
    { ...taken(saveBoth(['a.ts', TWICE], ['b.ts', `${TWICE}\n`])), vanishes: 'b.ts' },
  ],
  [
    'twin: a file takes up a package as its last importer drops it',
    undefined,
    0,
    { ...PROJECT, 'a.ts': TWICE, 'z.ts': 'export const z = 1;\n' },
    taken(saveBoth(['a.ts', 'export const a = 1;\n'], ['z.ts', TWICE])),
  ],
  [
    'a file moved onto one that is there',
    undefined,
    0,
    { 'x.py': F, 'y.py': 'y = 1\n', 'r.py': 'from y import f\nf()\n' },
    taken(move('x.py', 'y.py')),
  ],
  [
    'twin: a file moved to a path of its own',
    undefined,
    0,
    { 'x.py': F, 'r.py': 'from y import f\nf()\n' },
    taken(move('x.py', 'y.py')),
  ],
];

const named = (rows: readonly Row[]): { name: string; row: Row }[] =>
  rows.map((row) => ({ name: row[0], row }));

describe('the graph a host folds is its store (loop 14 decision 662)', () => {
  describe.each(['memory', 'FalkorDB', "a host's sink"] as const)(
    '%s refuses a write once',
    (via) => {
      it.each(named(refusedOnceRows()))(
        '$name',
        async ({ row }) => {
          await expect(problemsOf(row, 60_000, via)).resolves.toEqual([]);
        },
        TEST_MS,
      );
    },
  );

  describe.each(['memory', 'FalkorDB'] as const)('%s', (via) => {
    it.each(named(replyLostRows()))(
      'takes a write and its reply is lost: $name',
      async ({ row }) => {
        await expect(problemsOf(row, 60_000, via)).resolves.toEqual([]);
      },
      TEST_MS,
    );

    it.each(named(drainRows()))(
      'no budget: $name',
      async ({ row }) => {
        await expect(problemsOf(row, 0, via)).resolves.toEqual([]);
      },
      TEST_MS,
    );

    it.each(named(plainRows()))(
      'takes every write: $name',
      async ({ row }) => {
        await expect(problemsOf(row, 60_000, via)).resolves.toEqual([]);
      },
      TEST_MS,
    );
  });

  it('what the store kept of a lost save is sent at once, before the warning, in a cascade event of its paths', async () => {
    const root = await treeIn(PY);
    const { events, take, advance } = await watching(root, createMemoryStore(), 60_000);
    const before = events.length;
    const last = events.findLast((e) => e.kind === 'ready')?.graphSeq ?? 0;
    const refuse: Refusal = (op) => {
      const verdict = the('c.py')(op);
      // Each attempt ends a second later.
      if (verdict !== undefined) advance(1000);
      return verdict;
    };
    await take(lost(refuse, save('a.py', G)));
    const [kept, warning, ...rest] = events.slice(before);
    expect(rest).toEqual([]);
    expect(warning?.kind === 'warning' && warning.message).toContain('path(s) not written (a.py)');
    if (kept?.kind !== 'batch') throw new Error('no event for what the store kept');
    expect(kept).toMatchObject({ cause: 'cascade', origins: ['a.py'], changes: [] });
    // One each, though the store was asked for a.py's filesystem op at all five attempts.
    expect(kept.deltas.map((d) => [d.seq, d.producer, d.file])).toEqual([
      [last + 1, 'filesystem', 'a.py'],
      [last + 2, 'code', 'a.py'],
      [last + 3, 'code', 'b.py'],
    ]);
    // The totals are those three writes' own, one statement each, and not those of five attempts.
    expect(kept.write.statementCount).toBe(3);
    expect(kept.write.nodesWritten).toBeGreaterThan(kept.deltas.length);
    const { t0_t1, t1_t2, t2_t3, total } = kept.latencyMs;
    expect([t0_t1, t1_t2, total]).toEqual([null, 0, t2_t3]);
    // From the first of the three, which the first of the five attempts wrote.
    expect(t2_t3).toBeGreaterThanOrEqual(5000);
  });

  it('twin: a lost save of which the store took nothing sends nothing but the warning', async () => {
    const root = await treeIn(PY);
    const { events, take } = await watching(root, createMemoryStore());
    const before = events.length;
    await take(lost(every, save('a.py', G)));
    expect(events.slice(before).map((e) => e.kind)).toEqual(['warning']);
  });

  it('a lost save of which the store took what no host can see sends nothing but the warning', async () => {
    const root = await treeIn(PY);
    const { events, take } = await watching(root, createMemoryStore());
    // The hosts are told of x.py's FILE. Its code never landed, so its delete-file then deletes nothing.
    await take(lost(allCode, { ...save('x.py', F), events: [['created', 'x.py']] }));
    const before = events.length;
    await take(
      lost((op) => (op.kind === 'merge-filesystem' ? 'refuse' : undefined), remove('x.py')),
    );
    expect(events.slice(before).map((e) => e.kind)).toEqual(['warning']);
  });

  // The drain has c.py left, for the f that a.py had. The lost save's first attempt takes f away; the drain, which
  // holds a.py as it was, then writes c.py with f again.
  it('what a drain step wrote between two attempts is sent after what the first of them wrote', async () => {
    const root = await treeIn({ 'a.py': G, 'c.py': USE, 'z.py': 'z = 1\n' });
    const { events, take, settled } = await watching(
      root,
      createMemoryStore(),
      0,
      undefined,
      undefined,
      drainFirst,
    );
    await take(halted(the('c.py'), save('a.py', F)));
    const before = events.length;
    await take(lost(the('z.py'), saveBoth(['a.py', G], ['z.py', 'z = 2\n'])));
    const since = events.slice(before);
    const loss = since.findIndex((e) => e.kind === 'warning' && e.message.includes('not written'));
    const told = since.slice(0, loss).flatMap((e) => (e.kind === 'batch' ? [e] : []));
    expect(told.map((e) => [e.cause, e.origins])).toEqual([['cascade', ['a.py', 'z.py']]]);
    expect(told.flatMap((e) => e.deltas).map((d) => [d.producer, d.file])).toEqual([
      ['filesystem', 'a.py'],
      ['filesystem', 'z.py'],
      ['code', 'a.py'],
      ['code', 'c.py'],
    ]);
    await settled();
  });

  it('what the store took of a drain step that then failed is sent before the warning, its origins the save', async () => {
    const root = await treeIn(PY);
    const { events, take } = await watching(root, createMemoryStore(), 60_000);
    const before = events.length;
    await take(halted(the('c.py'), late(save('a.py', G))));
    const since = events.slice(before);
    // The save, its marks, then the first of the step's two writes, and the warning of the second.
    expect(since.map((e) => (e.kind === 'batch' ? e.cause : e.kind))).toEqual([
      'live',
      'cascade',
      'cascade',
      'warning',
    ]);
    const drain = since[2];
    if (drain?.kind !== 'batch') throw new Error('no event for the drain step');
    expect([drain.origins, drain.deltas.map((d) => d.file)]).toEqual([['a.py'], ['b.py']]);
  });
});

describe('after a save the store refused, the watch is a fresh index again (loop 14 decision 660)', () => {
  describe.each(['memory', 'FalkorDB'] as const)('%s', (via) => {
    it.each(named(lostRows()))(
      '$name',
      async ({ row }) => {
        await expect(problemsOf(row, 60_000, via)).resolves.toEqual([]);
      },
      TEST_MS,
    );

    it.each(named(lostRowsWithNoBudget()))(
      'no budget: $name',
      async ({ row }) => {
        await expect(problemsOf(row, 0, via)).resolves.toEqual([]);
      },
      TEST_MS,
    );
  });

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
