// U7.1.1 (controller decisions 237, 239; ND-9, F-4, VD-21): a save re-resolves exactly the held
// files whose recorded reads it changes, and after every save the watched store equals a fresh
// index of the same tree. The expected sets are derived by hand from the layered fixtures' imports
// and the links' documented reads, never captured from a run:
// - python-path (python-path.ts): a from-import of N from module M asks M for N (`symbolNamed`), and
//   M's import bindings only when M defines no N; a wildcard's `__all__` (`dunderAll`) is read only
//   when a name is looked up through it; a module is found by asking whether candidate paths are
//   indexed; a call or base of one name follows its own file's binding; a receiver call reads nothing.
// - ts-path (ts-path.ts): a name from module M reads M's whole export table and import bindings, so
//   any change to either reaches every file importing from M.
// - each answer's target is asked `hasSymbol` (applyResolutions), so a removed definer reaches it.
// A file with no ref site is never asked (ChainResolver asks no link about it): such a file is in
// no expected set even when the batch saved it.

import { chmod, cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  isWorkspacePath,
  readNodeLocation,
  type GraphPayload,
  type WorkspacePath,
} from '@cpg/model';
import type { Resolver } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, TimerApi, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEngine, defaultResolvers } from './engine';
import type { StoreTarget, VerifyReport, WatchEvent } from './port';
import type { ResolverOptions } from './resolve-pass';
import type * as BatchContextModule from './watch-batch/context';

// Decision 545b: no batch shape is known to have no origin, so the guard's tests lose them here.
const lost = vi.hoisted(() => ({ origins: false }));
vi.mock('./watch-batch/context', async (importOriginal) => {
  const original = await importOriginal<typeof BatchContextModule>();
  return {
    ...original,
    batchOrigins: (...args: Parameters<typeof original.batchOrigins>) =>
      lost.origins ? [] : original.batchOrigins(...args),
  };
});

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const PY = join(__dirname, '../../../fixtures/resolver/python-layered/ws');
const TS = join(__dirname, '../../../fixtures/resolver/ts-layered/ws');

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  lost.origins = false;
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
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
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

/** `memory` after an index of `root` (a new store when none is given). */
async function indexed(root: string, memory: MemoryStore = createMemoryStore()) {
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return memory.readAll();
}
async function freshIndex(root: string): Promise<string[]> {
  return shapeOf(await indexed(root));
}

/** The lines one graph has and the other lacks: `-` the watch's, `+` the fresh index's. */
function differences(ours: readonly string[], fresh: readonly string[]): string[] {
  const inFresh = new Set(fresh);
  const inWatched = new Set(ours);
  return [
    ...ours.filter((l) => !inFresh.has(l)).map((l) => `- ${l}`),
    ...fresh.filter((l) => !inWatched.has(l)).map((l) => `+ ${l}`),
  ];
}

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;

/**
 * One edit: replace `[from, to]` in `file` (toggled back when `to` is there), write (each missing
 * directory made first, and fired as a `created` event of entry `directory`), or delete; with `dir`, `file` is a directory, removed recursively and fired as one
 * `deleted` event of entry `directory`.
 */
interface Edit {
  readonly file: string;
  readonly swap?: readonly [string, string];
  readonly text?: string;
  readonly deleted?: true;
  readonly dir?: true;
}

/** A point a link waits at: `engaged` settles when a link reaches it, `release()` lets it go on. */
interface Hold {
  readonly engaged: Promise<void>;
  release(): void;
}
function holdPoint(): Hold & { reach(): Promise<void> } {
  let engage = noop;
  let release = noop;
  const engaged = new Promise<void>((done) => {
    engage = done;
  });
  const released = new Promise<void>((done) => {
    release = done;
  });
  return {
    engaged,
    release: () => release(),
    reach: async () => {
      engage();
      await released;
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
/** `p`, or a rejection after `ms`: a reader that waits on the drain fails here. */
const within = <T>(ms: number, p: Promise<T>): Promise<T> =>
  Promise.race([
    p,
    sleep(ms).then(() => Promise.reject(new Error(`still waiting after ${String(ms)} ms`))),
  ]);

/** A budget no save here reaches: part 1's cascade, whole, inside the save. */
const WIDE = 60_000;

/** Decision 264: each stale FILE's path to its stale_reason. */
function staleOf(g: GraphPayload): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of g.nodes) {
    if (n.type === 'FILE' && n.data?.['status'] === 'stale') {
      out[String(n.data['path'])] = String(n.data['stale_reason']);
    }
  }
  return out;
}

/** One batch event, the asks since the event before it (sorted), and the store as it emitted. */
interface Snap {
  readonly event: BatchEvent;
  readonly asked: readonly string[];
  readonly state: Promise<GraphPayload>;
}
/** `[cause, asked, origins (null: none), the stale files with their reasons]`. */
type Row = readonly [string, readonly string[], readonly string[] | null, Record<string, string>];

interface WatchedOptions {
  /** Asked once per pass: when true, each link reads the lookup in open(), outside resolve(). */
  readonly peek?: () => boolean;
  /** `cascadeBudgetMs` for the request; absent, the request names none (the default, 1000). */
  readonly budget?: number;
  /**
   * Decision 264's budget without wall time: the engine's clock is frozen, and the first ask of a
   * file in a pass moves it on by `jump(path)` ms.
   */
  readonly jump?: (path: string) => number;
  /** With `jump`: the write of an op of this kind moves the frozen clock on by the ms it gives. */
  readonly jumpAtWrite?: (kind: string) => number;
  /** BMO-186: the engine's extractBuild; absent, the engine's default. */
  readonly extractBuild?: () => Promise<string>;
  /** How many of the first passes fail as their links open: the index's, then the drain's after it. */
  readonly failFirst?: number;
  /** Loop 13 decision 562: the files whose own resolution throws, each to the message, as it is now. */
  readonly throwing?: ReadonlyMap<string, string>;
  /** With `throwing`: they throw before they read anything; else once their link has answered. */
  readonly throwsFirst?: true;
  /** A link asked after the default ones. */
  readonly last?: Resolver;
}

async function watched(fixture: string, options: WatchedOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cascade-'));
  roots.push(root);
  await cp(fixture, root, { recursive: true });
  const asked = new Set<string>();
  const sinceEvent = new Set<string>();
  /** Every file asked, once per pass, in order, since the watch began. */
  const asks: string[] = [];
  /** The 0 ms timers the engine set: the drain's steps, whether or not a step had anything to do. */
  const drainTimers: number[] = [];
  const handles = new Map<unknown, NodeJS.Timeout>();
  const timers: TimerApi = {
    setTimeout: (fn, ms) => {
      if (ms === 0) drainTimers.push(Date.now());
      const handle = setTimeout(fn, ms);
      handles.set(handle, handle);
      return handle;
    },
    clearTimeout: (handle) => clearTimeout(handles.get(handle)),
  };
  const clock = { now: Date.now() };
  const askHolds = new Map<string, ReturnType<typeof holdPoint>>();
  /** Between a save's first write and its own event: a pass that opens then is never a drain hold's. */
  let inFlight = false;
  let drainHold: ReturnType<typeof holdPoint> | undefined;
  /** The next pass, or the next replace-file, while no save is in flight (a drain step's) fails. */
  let breakDrainPass = false;
  let failFirst = options.failFirst ?? 0;
  let breakDrainWrite = false;
  /** The next extractBuild asked while no save is in flight (a drain step's) rejects. */
  let breakDrainBuild = false;
  /** The next pass that opens while a save is in flight (that save's) fails there. */
  let breakSavePass = false;
  /** The default chain, each link noting the files it is asked about (once per pass). */
  const createResolvers = (o: ResolverOptions): readonly Resolver[] => {
    const peeking = options.peek?.() ?? false;
    const seen = new Set<string>();
    const links = [...defaultResolvers(o), ...(options.last === undefined ? [] : [options.last])];
    return links.map((link, i): Resolver => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: async (ws) => {
        // Whose pass this is, read as it opens: a drain step held here resumes after a save began.
        const saving = inFlight;
        const held = drainHold;
        if (i === 0 && held !== undefined && !saving) {
          drainHold = undefined;
          await held.reach();
        }
        if (i === 0 && failFirst > 0) {
          failFirst -= 1;
          throw new Error('open broke');
        }
        if (i === 0 && breakDrainPass && !saving) {
          breakDrainPass = false;
          throw new Error('open broke');
        }
        if (i === 0 && breakSavePass && saving) {
          breakSavePass = false;
          throw new Error('open broke');
        }
        if (peeking) ws.definitions.isIndexed(wp('src/main.py'));
        await link.open(ws);
      },
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: async (path, refs, ctx) => {
        asked.add(path);
        sinceEvent.add(path);
        if (!seen.has(path)) {
          seen.add(path);
          asks.push(path);
          clock.now += options.jump?.(path) ?? 0;
          const hold = askHolds.get(path);
          askHolds.delete(path);
          if (hold !== undefined) await hold.reach();
        }
        const thrown = options.throwing?.get(path);
        if (thrown !== undefined && options.throwsFirst === true) throw new Error(thrown);
        const batch = await link.resolve(path, refs, ctx);
        if (thrown !== undefined) throw new Error(thrown);
        return batch;
      },
      // BMO-204: the link's loads, when it has one, so the chain asks it as it asks the default chain.
      ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
      status: () => link.status(),
      close: () => link.close(),
    }));
  };
  const memory: MemoryStore = createMemoryStore();
  /** The next store read of each path (a cascade rewrite's slice) answers at another revision. */
  const diverged = new Set<string>();
  const sink: MemoryStore = {
    ...memory,
    async readFile(file) {
      const slice = await memory.readFile(file);
      if (!diverged.delete(file)) return slice;
      return {
        ...slice,
        nodes: slice.nodes.map((row) =>
          row.properties['revision_id'] === undefined
            ? row
            : { ...row, properties: { ...row.properties, revision_id: 'another writer' } },
        ),
      };
    },
    async write(op) {
      clock.now += options.jumpAtWrite?.(op.kind) ?? 0;
      if (breakDrainWrite && !inFlight && op.kind === 'replace-file') {
        breakDrainWrite = false;
        throw new Error('the write broke');
      }
      return memory.write(op);
    },
  };
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    {
      memoryStore: sink,
      watchBackend: backend,
      createResolvers,
      timers,
      ...(options.jump === undefined ? {} : { now: () => clock.now }),
      ...(options.extractBuild === undefined
        ? {}
        : {
            extractBuild: (): Promise<string> => {
              if (breakDrainBuild && !inFlight) {
                breakDrainBuild = false;
                return Promise.reject(new Error('the build broke'));
              }
              return options.extractBuild?.() ?? Promise.reject(new Error('no build'));
            },
          }),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const snaps: Snap[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  const done = engine.watch(
    {
      config: {
        root,
        trailingMs: 5,
        ceilingMs: 50,
        ...(options.budget === undefined ? {} : { cascadeBudgetMs: options.budget }),
      },
      session,
    },
    (e) => {
      events.push(e);
      if (e.kind === 'ready') sinceEvent.clear();
      if (e.kind !== 'batch') return;
      if (e.cause !== 'cascade') inFlight = false;
      // MemoryStore's readAll copies the graph before its first await: the store as it emitted.
      snaps.push({ event: e, asked: [...sinceEvent].toSorted(byText), state: memory.readAll() });
      sinceEvent.clear();
    },
    controller.signal,
  );
  running.push(done);
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  /** A live or rescan batch's own event: never a cascade event (decision 264). */
  const own = () =>
    events.filter((e): e is BatchEvent => e.kind === 'batch' && e.cause !== 'cascade');

  /** Applies `edits` as one batch; resolves at its own event with the files asked in it, sorted. */
  async function save(...edits: readonly Edit[]): Promise<string[]> {
    inFlight = true;
    const fired: RawWatchEvent[] = [];
    for (const edit of edits) {
      const abs = join(root, edit.file);
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      const was = await readFile(abs, 'utf8').catch(() => undefined);
      let kind: RawWatchEvent['kind'] = was === undefined ? 'created' : 'changed';
      if (edit.deleted === true) {
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await (edit.dir === true ? rm(abs, { recursive: true }) : unlink(abs));
        kind = 'deleted';
      } else if (edit.text !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        const made = await mkdir(dirname(abs), { recursive: true });
        // Each directory made, outermost first, fires its own `created` event.
        const dirs: string[] = [];
        const outermost = made ?? abs;
        for (let d = dirname(abs); d.length >= outermost.length; d = dirname(d)) dirs.unshift(d);
        for (const d of dirs) {
          fired.push({ kind: 'created', path: d, entry: 'directory', observedAt: Date.now() });
        }
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await writeFile(abs, edit.text);
      } else if (edit.swap !== undefined && was !== undefined) {
        const [from, to] = edit.swap;
        const next = was.includes(to) ? was.replace(to, from) : was.replace(from, to);
        if (next === was) throw new Error(`${edit.file}: neither side of the swap is there`);
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await writeFile(abs, next);
      }
      const entry = edit.dir === true ? 'directory' : 'file';
      fired.push({ kind, path: abs, entry, observedAt: Date.now() });
    }
    asked.clear();
    const before = own().length;
    const mark = events.length;
    /** The warning of a batch the store refused: it never brings an event of its own. */
    const refused = (): string | undefined =>
      events
        .slice(mark)
        .flatMap((e) => (e.kind === 'warning' ? [e.message] : []))
        .find((message) => message.includes('not written'));
    backend.fire(...fired);
    await until(
      () => own().length > before || refused() !== undefined,
      `a batch for ${edits.map((e) => e.file).join(', ')}`,
    );
    const refusal = refused();
    if (refusal !== undefined) throw new Error(refusal);
    return [...asked].toSorted(byText);
  }

  /** The watched store against a fresh index of the tree as it is now. */
  const drift = async (): Promise<string[]> =>
    differences(shapeOf(await memory.readAll()), await freshIndex(root));

  /** The FILE node's interface_hash. */
  const hashOf = async (path: string): Promise<unknown> =>
    (await memory.readAll()).nodes.find((n) => n.id === `file:${path}`)?.data?.['interface_hash'];

  const exists = (path: string): Promise<boolean> =>
    readFile(join(root, path)).then(
      () => true,
      () => false,
    );

  /** `path <- stale_reason` per stale FILE, sorted. */
  const staleNow = async (): Promise<string[]> =>
    Object.entries(staleOf(await memory.readAll()))
      .map(([path, reason]) => `${path} <- ${reason}`)
      .toSorted(byText);

  /** Until the drain is done: no stale FILE, and the last event emitted shows none. */
  async function settle(): Promise<void> {
    const deadline = Date.now() + 20_000;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- polling the watch
      const last = await snaps.at(-1)?.state;
      // oxlint-disable-next-line no-await-in-loop -- polling the watch
      const now = await staleNow();
      if (now.length === 0 && (last === undefined || Object.keys(staleOf(last)).length === 0)) {
        return;
      }
      if (Date.now() > deadline) throw new Error(`the drain did not finish: ${now.join(' | ')}`);
      // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
      await sleep(5);
    }
  }

  /** Until the watch has asked and emitted nothing for 150 ms, stale files or not. */
  async function quiet(): Promise<void> {
    let last = -1;
    while (last !== asks.length + events.length) {
      last = asks.length + events.length;
      // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
      await sleep(150);
    }
  }

  /** Each event from snapshot `mark` on, as a Row. */
  const rowsFrom = (mark: number): Promise<Row[]> =>
    Promise.all(
      snaps
        .slice(mark)
        .map(async (s): Promise<Row> => [
          s.event.cause,
          s.asked,
          s.event.origins ?? null,
          staleOf(await s.state),
        ]),
    );

  return {
    root,
    memory,
    events,
    snaps,
    asks,
    drainTimers,
    quiet,
    save,
    drift,
    hashOf,
    exists,
    staleNow,
    settle,
    rowsFrom,
    /** The first ask of `path` from now on waits at the hold. */
    holdAsk: (path: string): Hold => {
      const hold = holdPoint();
      askHolds.set(path, hold);
      return hold;
    },
    /**
     * The next pass that opens while no save is in flight (a drain step's) waits at the hold;
     * `disarm()` drops it while no pass has taken it. Arm it just before `save()`: the save's own
     * pass passes, and the first drain step after the save's event is held.
     */
    holdDrain: (): Hold & { disarm(): boolean } => {
      const hold = holdPoint();
      drainHold = hold;
      return {
        ...hold,
        disarm: () => {
          const armed = drainHold === hold;
          if (armed) drainHold = undefined;
          return armed;
        },
      };
    },
    /**
     * Arm just before `save()`: the first drain step after it fails, in its pass, its write, or
     * (with the `extractBuild` option) the build it asks before a rewrite.
     */
    breakDrain: (where: 'pass' | 'write' | 'build'): void => {
      if (where === 'pass') breakDrainPass = true;
      else if (where === 'write') breakDrainWrite = true;
      else breakDrainBuild = true;
    },
    /** Arm just before `save()`: that save's resolve pass fails, as its links open. */
    breakSave: (): void => {
      breakSavePass = true;
    },
    /**
     * The store's next slice of `path` is at another revision than the watch holds, as when a
     * degraded save moved the store on (decision 197): a cascade rewrite of it mismatches.
     */
    diverge: (path: string): void => {
      diverged.add(path);
    },
    warnings: (): string[] => events.flatMap((e) => (e.kind === 'warning' ? [e.message] : [])),
    verify: (): Promise<VerifyReport> => engine.verify(session, { root }, null),
    stop: async (): Promise<void> => {
      controller.abort();
      await done;
    },
    original: (path: string) => readFile(join(fixture, path), 'utf8'),
  };
}

interface Step {
  readonly label: string;
  readonly edit: Edit;
  /** The files the batch asks the links about. */
  readonly asked: readonly string[];
  /** interface_hash of the edited file across the step, when the step is about it. */
  readonly hash?: 'same' | 'changed';
}

/** Runs `steps` in order; per step, `[label, asked, hash verdict?, drift lines]`. */
async function run(fixture: string, steps: readonly Step[]) {
  const w = await watched(fixture, { budget: WIDE });
  const got: unknown[] = [];
  const want: unknown[] = [];
  for (const step of steps) {
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const hashBefore = await w.hashOf(step.edit.file);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const asked = await w.save(step.edit);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const hashAfter = await w.hashOf(step.edit.file);
    const hash = step.hash === undefined ? [] : [hashBefore === hashAfter ? 'same' : 'changed'];
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    got.push([step.label, asked, ...hash, await w.drift()]);
    want.push([step.label, step.asked, ...(step.hash === undefined ? [] : [step.hash]), []]);
  }
  return { got, want };
}

// ── Python: fixtures/resolver/python-layered/ws ──

const DB = 'src/database/db.py';
const MAIN = 'src/main.py';
const SERVICE = 'src/services/item_service.py';
const ROUTES = 'src/api/routes.py';
const GREETING = 'src/services/greeting.py';
const GREET = 'def greet_user(user_name: str):\n    return f"Hello, {user_name}"\n';

const PY_STEPS: readonly Step[] = [
  {
    label: 'a body-only edit',
    edit: { file: DB, swap: ['"Database not connected"', '"DB not connected"'] },
    asked: [DB],
    hash: 'same',
  },
  {
    // main.py and item_service.py import Database from database.db; routes.py imports only
    // item_service's own classes.
    label: 'an export rename',
    edit: { file: DB, swap: ['class Database:', 'class Database2:'] },
    asked: [DB, MAIN, SERVICE],
    hash: 'changed',
  },
  {
    label: 'the rename undone',
    edit: { file: DB, swap: ['class Database:', 'class Database2:'] },
    asked: [DB, MAIN, SERVICE],
    hash: 'changed',
  },
  {
    // A METHOD's signature: no default-chain answer reads a signature (receiver calls read nothing).
    label: 'a parameter-signature edit',
    edit: {
      file: DB,
      swap: ['def connect(self) -> None:', 'def connect(self, retries: int = 0) -> None:'],
    },
    asked: [DB],
    hash: 'changed',
  },
  {
    // Nobody asks item_service for `helper`.
    label: 'a new export',
    edit: {
      file: SERVICE,
      swap: ['class ItemService:', 'def helper():\n    pass\n\n\nclass ItemService:'],
    },
    asked: [SERVICE],
    hash: 'changed',
  },
  {
    label: 'main imports a private name greeting lacks',
    edit: {
      file: MAIN,
      swap: ['import sys\n', 'import sys\nfrom services.greeting import _hidden\n'],
    },
    asked: [MAIN],
  },
  {
    // Decision 239: an underscore name never enters interface_hash, yet main asked for it.
    label: 'greeting defines the private name',
    edit: { file: GREETING, text: `${GREET}\n\ndef _hidden():\n    return greet_user("x")\n` },
    asked: [MAIN, GREETING],
    hash: 'same',
  },
  {
    // BMO-265: main calls `api.m()` on `api = ItemAPI(...)`, so it read routes' imports for what
    // ItemAPI's bases and decorators name, and a wildcard there may name any of them.
    label: 'routes star-imports greeting',
    edit: {
      file: ROUTES,
      swap: [
        'from typing import Dict, Any, List, Optional\n',
        'from typing import Dict, Any, List, Optional\nfrom services.greeting import *\n',
      ],
    },
    asked: [ROUTES, MAIN],
  },
  {
    // routes defines no greet_user, so main asks routes' bindings, then greeting through the star.
    label: 'main imports greet_user from routes',
    edit: { file: MAIN, swap: ['import sys\n', 'import sys\nfrom api.routes import greet_user\n'] },
    asked: [MAIN],
  },
  {
    // Decision 239: __all__ never enters interface_hash, yet main read greeting's through the star.
    // Decision 347f: the literal is greeting's only `__all__`, so it is exact and does not list len,
    // str or isinstance; routes' calls of them behind its star import read exactDunderAll(greeting),
    // which now answers, so routes is asked too (they become builtin).
    label: 'greeting gains __all__',
    edit: {
      file: GREETING,
      text: `__all__ = ['_hidden']\n${GREET}\n\ndef _hidden():\n    return greet_user("x")\n`,
    },
    asked: [ROUTES, MAIN, GREETING],
    hash: 'same',
  },
  {
    label: 'db.py deleted',
    edit: { file: DB, deleted: true },
    asked: [MAIN, SERVICE],
  },
];

// ── TypeScript: fixtures/resolver/ts-layered/ws ──

const T_DB = 'src/database/db.ts';
const T_MAIN = 'src/main.ts';
const T_SERVICE = 'src/services/item_service.ts';
const T_LIMITS = 'src/services/limits.ts';
const T_ROUTES = 'src/api/routes.ts';
const T_CONFIG = 'src/config.ts';
const ROUTES_DB = "import { Database } from '../database/db';";

const TS_STEPS: readonly Step[] = [
  {
    // A configuration change resolves every held file whole (each file with a ref site).
    label: 'tsconfig.json changes',
    edit: {
      file: 'tsconfig.json',
      swap: ['{ "compilerOptions": {', '{ "compilerOptions": { "baseUrl": ".",'],
    },
    asked: [T_ROUTES, T_CONFIG, T_DB, T_MAIN, T_SERVICE, T_LIMITS],
  },
  {
    label: 'a body-only edit',
    edit: { file: T_DB, swap: ['return [...this.rows];', 'return this.rows.slice();'] },
    asked: [T_DB],
    hash: 'same',
  },
  {
    label: 'a helper that is not exported',
    edit: {
      file: T_DB,
      swap: [
        'const MAX_ROWS = 1000;',
        'const MAX_ROWS = 1000;\nfunction helper(): number {\n  return MAX_ROWS;\n}\nvoid helper;',
      ],
    },
    asked: [T_DB],
    hash: 'same',
  },
  {
    // db.ts's export table changes: main (#db), item_service and limits import from it.
    label: 'an export rename',
    edit: { file: T_DB, swap: ['export class Database {', 'export class Database2 {'] },
    asked: [T_DB, T_MAIN, T_SERVICE, T_LIMITS],
    hash: 'changed',
  },
  {
    label: 'the rename undone',
    edit: { file: T_DB, swap: ['export class Database {', 'export class Database2 {'] },
    asked: [T_DB, T_MAIN, T_SERVICE, T_LIMITS],
    hash: 'changed',
  },
  {
    // main (@/api/routes) and limits import from routes.
    label: 'a new export',
    edit: {
      file: T_ROUTES,
      swap: ['export type Handler', 'export const VERSION = 1;\nexport type Handler'],
    },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
    hash: 'changed',
  },
  {
    // route's parameters: the export table names it, never its signature.
    label: 'a parameter-signature edit',
    edit: {
      file: T_ROUTES,
      swap: ['path: string): Handler', 'path: string, strict = false): Handler'],
    },
    asked: [T_ROUTES],
    hash: 'changed',
  },
  {
    // Nobody asked whether alt.ts is indexed, and it has no ref site of its own.
    label: 'alt.ts created',
    edit: { file: 'src/database/alt.ts', text: 'export class Database {}\n' },
    asked: [],
  },
  {
    label: 'routes re-exports Database from db',
    edit: {
      file: T_ROUTES,
      swap: [
        "import { ItemService } from '../services/item_service';",
        `import { ItemService } from '../services/item_service';\n${ROUTES_DB}\nexport { Database };`,
      ],
    },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
    hash: 'changed',
  },
  {
    label: 'limits imports Database through routes',
    edit: {
      file: T_LIMITS,
      swap: [
        "import type { Handler } from '../api/routes';",
        "import type { Handler } from '../api/routes';\nimport { Database } from '../api/routes';\nvoid Database;",
      ],
    },
    asked: [T_LIMITS],
  },
  {
    // routes' export table is unchanged; its import bindings, which main and limits read, are not.
    label: 'routes re-points the re-export to alt',
    edit: { file: T_ROUTES, swap: [ROUTES_DB, "import { Database } from '../database/alt';"] },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
  },
  {
    // routes no longer imports db.
    label: 'db.ts deleted',
    edit: { file: T_DB, deleted: true },
    asked: [T_MAIN, T_SERVICE, T_LIMITS],
  },
  {
    // The importers asked whether db.ts is indexed.
    label: 'db.ts created again',
    edit: { file: T_DB, text: 'export class Database {}\n' },
    asked: [T_MAIN, T_SERVICE, T_LIMITS],
  },
];

const sortedSteps = (steps: readonly Step[]): Step[] =>
  steps.map((s) => ({ ...s, asked: s.asked.toSorted(byText) }));

describe('the cascade on the layered fixtures (U7.1.1, decision 237 (b))', () => {
  it('Python: each save asks exactly its readers, and the store equals a fresh index after each', async () => {
    const { got, want } = await run(PY, sortedSteps(PY_STEPS));
    expect(got).toEqual(want);
  }, 120_000);

  it('TypeScript: each save asks exactly its readers, and the store equals a fresh index after each', async () => {
    const { got, want } = await run(TS, sortedSteps(TS_STEPS));
    expect(got).toEqual(want);
  }, 120_000);
});

// Decision 278 (sprint 89d): a dotted base through a whole-module import reads, through the lookup,
// whether the module file is indexed and the name it defines there, so a save that creates,
// renames or deletes it reaches the importer: base.py has no ref site, so it is never asked (see the
// header). src/main.py's `import base` finds src/base.py (the importing directory and the src root
// both name it). Every step also changes a class channel (main.py gains C; base.py's B is created,
// renamed, restored, deleted), so C-WATCH e1 (BMO-244 part 2a) asks every reader of the reverse class
// queries too: item_service.py, whose self.m() sites (BMO-244 part 2b) read them (decision 462).
const BASE = 'src/base.py';
const C_DECL = 'file:src/main.py:TYPE_DECL:C';
const BASE_STEPS: readonly (Step & { readonly bases: readonly string[] })[] = [
  {
    label: 'main imports base and subclasses base.B; base.py does not exist',
    edit: {
      file: MAIN,
      swap: ['import sys\n', 'import sys\nimport base\n\n\nclass C(base.B):\n    pass\n'],
    },
    asked: [MAIN, SERVICE],
    bases: [],
  },
  {
    label: 'base.py is created with B',
    edit: { file: BASE, text: 'class B:\n    pass\n' },
    asked: [MAIN, SERVICE],
    bases: ['`src/base.py`/B#'],
  },
  {
    label: 'B renamed',
    edit: { file: BASE, swap: ['class B:', 'class B2:'] },
    asked: [MAIN, SERVICE],
    bases: [],
  },
  {
    label: 'the rename undone',
    edit: { file: BASE, swap: ['class B:', 'class B2:'] },
    asked: [MAIN, SERVICE],
    bases: ['`src/base.py`/B#'],
  },
  {
    label: 'base.py deleted',
    edit: { file: BASE, deleted: true },
    asked: [MAIN, SERVICE],
    bases: [],
  },
];

describe('a dotted base through a whole-module import follows its module (decision 278)', () => {
  it('each save asks main.py and the reverse-query reader item_service.py (C-WATCH e1); the INHERITS_FROM edge comes, goes and comes back; the store equals a fresh index', async () => {
    const w = await watched(PY, { budget: WIDE });
    const got: unknown[] = [];
    const want: unknown[] = [];
    for (const step of BASE_STEPS) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(step.edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const graph = await w.memory.readAll();
      const bases = graph.edges
        .filter((e) => e.type === 'INHERITS_FROM' && e.source === C_DECL)
        .map((e) => e.target)
        .toSorted(byText);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([step.label, asked, bases, await w.drift()]);
      want.push([step.label, step.asked, step.bases, []]);
    }
    expect(got).toEqual(want);
  }, 120_000);
});

// Loop 15 decision 736. `run` of Kit is the import's, or the handler's def when that fails; nothing else that
// use.py reads of kit.py says which, so only the read of the fallbacks can bring use.py back.
describe('a link to what stands in for an import follows it (decision 736)', () => {
  const RUN = '`kit.py`/Kit#run().';
  /** A checker that names the def whether or not the import may succeed. */
  const checker: Resolver = {
    id: 'checker',
    precision: 'checker',
    capabilities: {
      extensions: ['.py'],
      kinds: ['call'],
      host: 'headless',
      maxConcurrentFiles: 1,
    },
    open: async () => {},
    fileChanged: async () => {},
    close: async () => {},
    status: () => ({ resolverId: 'checker', state: 'ready', restarts: 0 }),
    resolve: async (filePath, refs) => ({
      resolutions: refs.map((ref) =>
        ref.nameParts.at(-1) === 'run'
          ? {
              refId: ref.id,
              status: 'resolved',
              target: { fqn: RUN, filePath: wp('kit.py') },
              resolvedBy: 'checker',
              confidence: 1,
            }
          : { refId: ref.id, status: 'unresolved', resolvedBy: 'checker', confidence: 0 },
      ),
      diagnostics: {
        resolverId: 'checker',
        filePath,
        siteCount: refs.length,
        degraded: false,
        elapsedMs: 0,
        timedOutSites: 0,
        backend: 'ready',
      },
    }),
  };

  it('certain once no ImportError leads to it, open again when one does; an edit beside it asks nobody', async () => {
    const files = await mkdtemp(join(tmpdir(), 'cpg-fallback-'));
    roots.push(files);
    const kit = [
      'class Kit:',
      '    try:',
      '        from fastlib import run',
      '    except ImportError:',
      '        def run(self):',
      '            return 1',
    ];
    await writeFile(join(files, 'kit.py'), `${kit.join('\n')}\n`);
    await writeFile(join(files, 'use.py'), 'from kit import Kit\nKit().run()\n');
    const w = await watched(files, { budget: WIDE, last: checker });
    const status = async () =>
      (await w.memory.readAll()).edges
        .filter(({ type, target }) => type === 'CALLS' && target === RUN)
        .map(({ data }) => `${String(data?.['status'])} by ${String(data?.['resolvedBy'])}`);
    const other = { file: 'kit.py', swap: ['except ImportError:', 'except OSError:'] } as const;

    expect(await status()).toEqual(['ambiguous by checker']);
    expect(await w.save(other)).toEqual(['kit.py', 'use.py']);
    expect(await status()).toEqual(['resolved by checker']);
    expect(await w.save(other)).toEqual(['kit.py', 'use.py']);
    expect(await status()).toEqual(['ambiguous by checker']);
    expect(await w.save({ file: 'kit.py', swap: ['return 1', 'return 2'] })).toEqual(['kit.py']);
    expect(await status()).toEqual(['ambiguous by checker']);
  }, 60_000);
});

describe('reads the watch cannot trust (U7.1.1)', () => {
  it('a link that reads the lookup outside a resolve call: every save resolves every held file, until a pass records its reads', async () => {
    let passes = 0;
    // The index's pass and the first save's pass peek; the passes after do not.
    const w = await watched(PY, {
      peek: () => {
        passes += 1;
        return passes <= 2;
      },
      budget: WIDE,
    });
    // Every Python file with a ref site (greeting.py and the __init__.py files have none).
    const everyFile = [ROUTES, DB, MAIN, SERVICE];
    const body = { file: DB, swap: ['"Database not connected"', '"DB not connected"'] } as const;
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(body)).toEqual([DB]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

describe('reads the watch trusts again (U7.1.1, post-implementation: sabotage watch #16)', () => {
  it('after an index pass with untrusted reads, the first pass that records them all is held: an export rename then reaches every importer', async () => {
    let passes = 0;
    // Only the index's pass peeks.
    const w = await watched(PY, {
      peek: () => {
        passes += 1;
        return passes <= 1;
      },
      budget: WIDE,
    });
    const everyFile = [ROUTES, DB, MAIN, SERVICE];
    const body = { file: DB, swap: ['"Database not connected"', '"DB not connected"'] } as const;
    const rename = { file: DB, swap: ['class Database:', 'class Database2:'] } as const;
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(rename)).toEqual([DB, MAIN, SERVICE]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

// ── decision 237 (d): seeded save sequences keep the watch equal to a fresh index ──

/** A test-local LCG (Numerical Recipes constants): the same seed, the same sequence. */
function lcg(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
}

/** Each pool entry toggles one edit; a delete entry deletes the file, or writes it back. */
const PY_POOL: readonly Edit[] = [
  PY_STEPS[0]?.edit,
  PY_STEPS[1]?.edit,
  PY_STEPS[3]?.edit,
  PY_STEPS[4]?.edit,
  PY_STEPS[5]?.edit,
  PY_STEPS[7]?.edit,
  {
    file: GREETING,
    swap: [
      'return f"Hello, {user_name}"\n',
      'return f"Hello, {user_name}"\n\n\ndef _hidden():\n    return greet_user("x")\n',
    ],
  },
  { file: GREETING, swap: ['def greet_user(', "__all__ = ['_hidden']\ndef greet_user("] },
  { file: MAIN, swap: ['import os\n', 'import os\nfrom api.routes import greet_user\n'] },
  { file: DB, deleted: true },
].filter((e): e is Edit => e !== undefined);

const TS_POOL: readonly Edit[] = [
  ...TS_STEPS.slice(0, 11)
    .map((s) => s.edit)
    .filter((e) => e.text === undefined),
  { file: 'src/database/alt.ts', deleted: true },
  { file: T_DB, deleted: true },
];

/** Decision 545c: TS_POOL with saves of an ambient .d.ts, each of which changes what it declares. */
const AMBIENT = 'src/ambient.d.ts';
const AMBIENT_POOL: readonly Edit[] = [
  ...TS_POOL,
  { file: AMBIENT, deleted: true },
  { file: AMBIENT, swap: ['log(x', 'log2(x'] },
];

/** A file the fixture lacks, written back by a delete entry. */
const TS_ORIGINALS: Readonly<Record<string, string>> = {
  'src/database/alt.ts': 'export class Database {}\n',
  [AMBIENT]: 'export {};\ndeclare global { interface Console { log(x: number): void } }\n',
};

async function seeded(fixture: string, pool: readonly Edit[], seed: number, saves: number) {
  const w = await watched(fixture, { budget: WIDE });
  const next = lcg(seed);
  const tally = { cascaded: 0, alone: 0, drift: [] as string[] };
  for (let i = 0; i < saves; i += 1) {
    const edits: Edit[] = [];
    // One or two edits in a batch, never two on one file.
    for (const _ of next(3) === 0 ? [0, 1] : [0]) {
      const pick = pool[next(pool.length)];
      if (pick === undefined || edits.some((e) => e.file === pick.file)) continue;
      // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
      const present = await w.exists(pick.file);
      if (pick.deleted === true) {
        const original = TS_ORIGINALS[pick.file] ?? (await w.original(pick.file));
        edits.push(present ? pick : { file: pick.file, text: original });
      } else if (present) {
        // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
        const text = await readFile(join(w.root, pick.file), 'utf8');
        const [from, to] = pick.swap ?? ['', ''];
        if (text.includes(from) || text.includes(to)) edits.push(pick);
      }
    }
    if (edits.length === 0) continue;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const asked = await w.save(...edits);
    const saved = new Set(edits.map((e) => e.file));
    if (asked.some((path) => !saved.has(path))) tally.cascaded += 1;
    else tally.alone += 1;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const lines = await w.drift();
    if (lines.length > 0)
      tally.drift.push(
        `save ${String(i)} (${[...saved].join(', ')}): ${lines.slice(0, 5).join(' | ')}`,
      );
  }
  return tally;
}

describe('decision 237 (d): the watch equals a fresh index after every seeded save', () => {
  const FIXTURES = { Python: [PY, PY_POOL], TypeScript: [TS, TS_POOL] } as const;
  it.each([
    ['Python', 89],
    ['Python', 237],
    ['TypeScript', 89],
    ['TypeScript', 239],
  ] as const)(
    '%s, seed %i',
    async (name, seed) => {
      const [fixture, pool] = FIXTURES[name];
      const tally = await seeded(fixture, pool, seed, 10);
      expect(tally.drift).toEqual([]);
      // Anti-vacuity: some saves reached other files, and some reached none.
      expect(tally.cascaded).toBeGreaterThan(0);
      expect(tally.alone).toBeGreaterThan(0);
    },
    120_000,
  );
});

// ── U7.1.1 part 2 (controller decision 264): the per-save budget, stale marking and the drain.
// Expected values by hand from runWatch's doc (steps 5, 7, 7b, "Stale files and the drain") and the
// steps tables above: a step's cascade is its asked set less the files it saved. ──

const ID = (path: string): string => `file:${path}`;
/** A stale_reason: the origins' FILE ids, code-unit order, joined by `, `. */
const reasonOf = (origins: readonly string[]): string =>
  origins.toSorted(byText).map(ID).join(', ');
const staleMap = (paths: readonly string[], reason: string): Record<string, string> =>
  Object.fromEntries(paths.map((path) => [path, reason]));
/** Loop 13 decision 560: the warning of a failed pass, and the stale_reason of what it left. */
const failure = (message: string): string => `resolve pass failed: ${message}`;

/** resolution-health's state. */
const healthOf = async (w: Watched): Promise<string | undefined> =>
  (await w.verify()).checks.find((check) => check.id === 'resolution-health')?.state;
/** Loop 13 decision 560: the warning of a drain whose retry failed too. */
const halted = (files: number, message = 'open broke'): string =>
  `cascade drain failed: ${message}; ${String(files)} file(s) stay stale until a save resolves them`;

/**
 * The events of one step at a budget of 0, from its live event on. The save resolves only what it
 * saved and marks every cascade file stale, reason the saved file; its cascade event follows; then
 * one drain step per stale file, path order, each resolving that file whole.
 */
function zeroRows(step: Step): Row[] {
  const saved = [step.edit.file];
  const asked = step.asked.toSorted(byText);
  const left = asked.filter((path) => !saved.includes(path));
  const reason = reasonOf(saved);
  const rows: Row[] = [
    ['live', asked.filter((path) => saved.includes(path)), null, staleMap(left, reason)],
  ];
  if (left.length > 0) rows.push(['cascade', [], saved, staleMap(left, reason)]);
  left.forEach((path, i) => {
    rows.push(['cascade', [path], saved, staleMap(left.slice(i + 1), reason)]);
  });
  return rows;
}

async function runAtZero(fixture: string, steps: readonly Step[]) {
  const w = await watched(fixture, { budget: 0 });
  const got: unknown[] = [];
  const want: unknown[] = [];
  for (const step of steps) {
    const mark = w.snaps.length;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    await w.save(step.edit);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    await w.settle();
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    got.push([step.label, await w.rowsFrom(mark), await w.drift()]);
    want.push([step.label, zeroRows(step), []]);
  }
  return { got, want };
}

const RENAME: Edit = { file: DB, swap: ['class Database:', 'class Database2:'] };
const TSCONFIG = TS_STEPS[0]?.edit;
const ROUTES_SIGNATURE = TS_STEPS[6]?.edit;
const SERVICE_EXPORT = PY_STEPS[4]?.edit;
const DB_BODY = PY_STEPS[0]?.edit;
const ROUTES_STAR = PY_STEPS[7]?.edit;
/** db.py binds the name Database by an import (python-path reads that binding when no def has it). */
const DB_BINDING: Edit = {
  file: DB,
  swap: ['class Database2:', 'from os import path as Database\n\n\nclass Database2:'],
};
const ROUTES_BODY: Edit = { file: ROUTES, swap: ['"Item deleted successfully"', '"Item removed"'] };

describe('a budget of 0 marks every cascade file stale and the drain resolves them one per step (decision 264, INV-31, INV-32)', () => {
  it('Python: each step of the table', async () => {
    const { got, want } = await runAtZero(PY, PY_STEPS);
    expect(got).toEqual(want);
  }, 120_000);

  it('TypeScript: each step of the table, the configuration change marking every held file with a ref site', async () => {
    const { got, want } = await runAtZero(TS, TS_STEPS);
    expect(got).toEqual(want);
  }, 120_000);
});

// Schema version 15 (ND-17, U5b): a drain step's rewrite takes the held pyproject texts. The
// fixture gains a root pyproject (app) and one under src/database (database), so main.py's
// `from database.db import ...` is a first-party IMPORTS_PACKAGE that the drain must keep.
describe('a drain step keeps Python IMPORTS_PACKAGE (schema version 15)', () => {
  it('at a budget of 0, a drained main.py keeps its first-party edge, and the graph equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-cascade-fixture-'));
    roots.push(fixture);
    await cp(PY, fixture, { recursive: true });
    await writeFile(join(fixture, 'pyproject.toml'), '[project]\nname = "app"\n');
    await writeFile(join(fixture, 'src/database/pyproject.toml'), '[project]\nname = "database"\n');
    const w = await watched(fixture, { budget: 0 });
    const edgesOf = async (): Promise<string[]> =>
      (await w.memory.readAll()).edges
        .filter((e) => e.type === 'IMPORTS_PACKAGE')
        .map((e) => `${e.source.split(':')[1] ?? ''} -> ${e.target}`)
        .toSorted();
    const before = await edgesOf();
    expect(before).toContain(`${MAIN} -> pkg:pypi/database`);
    await w.save(RENAME);
    await w.settle();
    expect(await edgesOf()).toEqual(before);
    expect(await w.drift()).toEqual([]);
  }, 120_000);
});

describe('the cascade event (decision 264, INV-33)', () => {
  it("a save's own event carries its own deltas; the cascade event follows at once with its origins, no change, the rewrites' deltas and graph seqs, and its own totals", async () => {
    const w = await watched(PY, { budget: WIDE });
    const mark = w.snaps.length;
    await w.save(RENAME);
    await w.settle();
    expect(w.snaps).toHaveLength(mark + 2);
    const live = w.snaps[mark]?.event;
    const cascade = w.snaps[mark + 1]?.event;
    if (live === undefined || cascade === undefined) throw new Error('no events');
    // At once: no event of any kind between the two.
    expect(w.events.indexOf(cascade)).toBe(w.events.indexOf(live) + 1);
    expect(live.cause).toBe('live');
    expect(live.origins).toBeUndefined();
    expect([...new Set(live.deltas.map((d) => d.file))]).toEqual([DB]);
    expect(live.graphSeq).toBe(live.deltas.at(-1)?.seq);
    expect(cascade).toMatchObject({
      kind: 'batch',
      cause: 'cascade',
      origins: [DB],
      changes: [],
      at: live.at,
      latencyMs: {
        t0_t1: null,
        t1_t2: 0,
        t2_t3: live.latencyMs.t2_t3,
        total: live.latencyMs.t2_t3,
      },
    });
    expect(cascade.deltas.map((d) => [d.file, d.producer, d.seq])).toEqual([
      [MAIN, 'code', live.graphSeq + 1],
      [SERVICE, 'code', live.graphSeq + 2],
    ]);
    expect(cascade.graphSeq).toBe(live.graphSeq + 2);
    expect(cascade.write.nodesWritten).toBeGreaterThan(0);
    expect(cascade.write.edgesWritten).toBeGreaterThan(0);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a save whose cascade the budget wholly leaves: the cascade event carries the mark only, no delta', async () => {
    const w = await watched(PY, { budget: 0 });
    const mark = w.snaps.length;
    await w.save(RENAME);
    const cascade = w.snaps[mark + 1]?.event;
    expect(cascade?.cause).toBe('cascade');
    expect(cascade?.deltas).toEqual([]);
    expect(cascade?.write.nodesWritten).toBe(2);
    expect(cascade?.write.statementCount).toBe(1);
    await w.settle();
  }, 60_000);
});

describe('the budget on a clock only the links move (decision 264, INV-31)', () => {
  it('the default is 1000 ms from the batch settling: a dependent started at 999 ms is resolved in the save, one at 1000 ms is marked stale', async () => {
    const cases: [number, Record<string, string>][] = [
      [999, {}],
      [1000, staleMap([MAIN, SERVICE], ID(DB))],
    ];
    for (const [jump, stale] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      const w = await watched(PY, { jump: (path) => (path === DB ? jump : 0) });
      const mark = w.snaps.length;
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      await w.save(RENAME);
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      const [live] = await w.rowsFrom(mark);
      expect([jump, live?.[1], live?.[3]]).toEqual([
        jump,
        jump < 1000 ? [DB, MAIN, SERVICE] : [DB],
        stale,
      ]);
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      await w.settle();
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      expect(await w.drift()).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- one watch after the other
      await w.stop();
    }
  }, 60_000);

  it('15 ms at 10 ms a file: the save resolves the dependent it starts in time and marks the next; a drain step resolves at least one, and reports its own time', async () => {
    const w = await watched(PY, { budget: 15, jump: () => 10 });
    const mark = w.snaps.length;
    await w.save(RENAME);
    await w.settle();
    // db.py at 0 (+10), main.py at 10 (+10), item_service.py at 20: past 15.
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB, MAIN], null, staleMap([SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([SERVICE], ID(DB))],
      ['cascade', [SERVICE], [DB], {}],
    ]);
    const [live, cascade, drain] = w.snaps.slice(mark).map((s) => s.event);
    expect(live?.latencyMs.t2_t3).toBe(20);
    expect(cascade?.latencyMs).toEqual({ t0_t1: null, t1_t2: 0, t2_t3: 20, total: 20 });
    expect(cascade?.deltas.map((d) => d.file)).toEqual([MAIN]);
    expect(drain?.latencyMs).toEqual({ t0_t1: null, t1_t2: 0, t2_t3: 10, total: 10 });
    expect(drain?.deltas.map((d) => d.file)).toEqual([SERVICE]);
    // Review A8: one graph seq counter per watch; the drain's delta takes the next one.
    expect(drain?.deltas.map((d) => d.seq)).toEqual([(cascade?.graphSeq ?? Number.NaN) + 1]);
    expect(drain?.graphSeq).toBe((cascade?.graphSeq ?? Number.NaN) + 1);
    expect(drain?.changes).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('the budget counts from the batch settling, not from the pass: time spent before the pass counts against it', async () => {
    const w = await watched(PY, {
      budget: 15,
      jump: () => 0,
      jumpAtWrite: (kind) => (kind === 'merge-filesystem' ? 15 : 0),
    });
    const mark = w.snaps.length;
    await w.save(RENAME);
    await w.settle();
    // Settled at 0; the batch's merge-filesystem write (step 3) moves the clock to 15 before the
    // pass opens, so the pass starts no cascade file. The drain step's budget is its own, from its
    // start: it resolves both.
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [MAIN, SERVICE], [DB], {}],
    ]);
    expect(w.snaps[mark]?.event.latencyMs.t2_t3).toBe(15);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

describe('the drain and a save (decision 264, INV-32)', () => {
  it('a save during a drain step cuts the step at its next file and is answered; readers never wait; resolution-health says stale until the drain is done', async () => {
    if (TSCONFIG === undefined || ROUTES_SIGNATURE === undefined) throw new Error('no step');
    const w = await watched(TS, { budget: 15, jump: () => 10 });
    const health = async (): Promise<unknown> =>
      (await w.verify()).checks.find((c) => c.id === 'resolution-health')?.state;
    expect(await health()).toBe('pass');
    const mark = w.snaps.length;
    const hold = w.holdAsk(T_DB);
    // routes.ts at 0 (+10), config.ts at 10 (+10), db.ts at 20: past 15.
    await w.save(TSCONFIG);
    await hold.engaged;
    const routes = w.save(ROUTES_SIGNATURE);
    await sleep(300);
    const during = await within(2000, w.memory.readAll());
    expect(Object.keys(staleOf(during)).toSorted(byText)).toEqual([
      T_DB,
      T_MAIN,
      T_SERVICE,
      T_LIMITS,
    ]);
    expect(await within(5000, health())).toBe('stale');
    const main = w.holdAsk(T_MAIN);
    hold.release();
    await routes;
    await main.engaged;
    // Review B5: the cut step and routes.ts's save both wrote after the mark, yet three files are
    // still stale: resolution-health says so, localised to them.
    const check = (await within(5000, w.verify())).checks.find((c) => c.id === 'resolution-health');
    expect([check?.state, check?.localisedTo]).toEqual(['stale', [T_MAIN, T_SERVICE, T_LIMITS]]);
    main.release();
    await w.settle();
    const config = reasonOf(['tsconfig.json']);
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [T_ROUTES, T_CONFIG], null, staleMap([T_DB, T_MAIN, T_SERVICE, T_LIMITS], config)],
      ['cascade', [], ['tsconfig.json'], staleMap([T_DB, T_MAIN, T_SERVICE, T_LIMITS], config)],
      // The cut: the step had started db.ts; the waiting save stops it there.
      ['cascade', [T_DB], ['tsconfig.json'], staleMap([T_MAIN, T_SERVICE, T_LIMITS], config)],
      ['live', [T_ROUTES], null, staleMap([T_MAIN, T_SERVICE, T_LIMITS], config)],
      // The drain resumes: main.ts at 0 (+10), item_service.ts at 10 (+10), limits.ts at 20.
      ['cascade', [T_MAIN, T_SERVICE], ['tsconfig.json'], staleMap([T_LIMITS], config)],
      ['cascade', [T_LIMITS], ['tsconfig.json'], {}],
    ]);
    expect(await health()).toBe('pass');
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a file stale for two saves names both origins; a drain cut by a save; a save of a stale file makes it ready', async () => {
    if (SERVICE_EXPORT === undefined || ROUTES_STAR === undefined) throw new Error('no step');
    const w = await watched(PY, { budget: 0 });
    const mark = w.snaps.length;
    const both = reasonOf([DB, GREETING]);
    const routesDb = reasonOf([ROUTES, DB]);
    const all = reasonOf([ROUTES, DB, GREETING]);
    // Save 1: the rename beside a body edit of greeting.py, which nobody reads.
    const first = w.holdAsk(MAIN);
    await w.save(RENAME, { file: GREETING, swap: ['f"Hello, ', 'f"Hi, '] });
    await first.engaged;
    // Save 2 lands while the drain resolves main.py: the rename undone, and routes.py star-imports
    // greeting.py (nobody reads routes.py's bindings, so the cascade is the same). Review A5:
    // item_service.py, still stale, is marked again with the union, in code-unit order.
    const second = w.holdAsk(MAIN);
    const undo = w.save(RENAME, ROUTES_STAR);
    await sleep(300);
    first.release();
    await undo;
    await second.engaged;
    // Save 3 lands while the drain resolves main.py again: item_service.py, still stale, saved.
    const service = w.save(SERVICE_EXPORT);
    await sleep(300);
    second.release();
    await service;
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], both)],
      ['cascade', [], [DB, GREETING], staleMap([MAIN, SERVICE], both)],
      ['cascade', [MAIN], [DB, GREETING], staleMap([SERVICE], both)],
      ['live', [ROUTES, DB], null, { [MAIN]: routesDb, [SERVICE]: all }],
      ['cascade', [], [ROUTES, DB], { [MAIN]: routesDb, [SERVICE]: all }],
      ['cascade', [MAIN], [ROUTES, DB], staleMap([SERVICE], all)],
      ['live', [SERVICE], null, {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a drain step adopts the batches it resolved: undoing a drained rename reaches both readers and rewrites them (review A2)', async () => {
    let slow = true;
    // The default budget: db.py's ask moves the clock 1000 ms on while `slow`.
    const w = await watched(PY, { jump: (path) => (slow && path === DB ? 1000 : 0) });
    const mark = w.snaps.length;
    await w.save(RENAME);
    await w.settle();
    slow = false;
    expect(await w.save(RENAME)).toEqual([DB, MAIN, SERVICE]);
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [MAIN, SERVICE], [DB], {}],
      // Their answers differ from the drained batches (Database2 unresolved), not from the ones
      // held before the rename: both are dependents and rewritten.
      ['live', [DB, MAIN, SERVICE], null, {}],
      ['cascade', [], [DB], {}],
    ]);
    expect(w.snaps.at(-1)?.event.deltas.map((d) => d.file)).toEqual([MAIN, SERVICE]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a drain step adopts the reads it recorded: a binding db.py gains reaches the readers the drain resolved (review A2)', async () => {
    let slow = true;
    const w = await watched(PY, { jump: (path) => (slow && path === DB ? 1000 : 0) });
    await w.save(RENAME);
    await w.settle();
    slow = false;
    // Only the drain, resolving main.py and item_service.py after the rename, recorded their reads
    // of db.py's import bindings; the index's reads found the class and read no binding.
    expect(await w.save(DB_BINDING)).toEqual([DB, MAIN, SERVICE]);
    await w.settle();
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a drain step whose pass reads the lookup outside a resolve call leaves the reads untrusted: the next save resolves every held file (post-implementation: sabotage watch #15)', async () => {
    let slow = true;
    let passes = 0;
    const w = await watched(PY, {
      jump: (path) => (slow && path === DB ? 1000 : 0),
      // The index's pass (1) and the rename's (2) record their reads; the drain step's (3) peeks.
      peek: () => {
        passes += 1;
        return passes === 3;
      },
    });
    await w.save(RENAME);
    await w.settle();
    slow = false;
    // The drain recorded no reads it can trust, so the index's reads (the class found, no binding
    // read) are all the watch holds for main.py and item_service.py: only a whole pass reaches them.
    expect(await w.save(DB_BINDING)).toEqual([ROUTES, DB, MAIN, SERVICE]);
    await w.settle();
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it("a drain step that rewrites one stale file and finds the store moved another on: its event names the rewritten file's origins alone, and the rescan makes the other ready (post-implementation: sabotage watch #17)", async () => {
    if (ROUTES_STAR === undefined) throw new Error('no step');
    const w = await watched(PY, { budget: 15, jump: (path) => (path === DB ? 15 : 0) });
    const mark = w.snaps.length;
    const both = reasonOf([DB, GREETING]);
    const routesDb = reasonOf([ROUTES, DB]);
    const all = reasonOf([ROUTES, DB, GREETING]);
    // Save 1: db.py's ask moves the clock to 15, so main.py and item_service.py are marked with
    // both saved files. Save 2 lands while the drain resolves main.py: main.py, drained, is marked
    // again with save 2's origins alone; item_service.py, still stale, with the union.
    const first = w.holdAsk(MAIN);
    await w.save(RENAME, { file: GREETING, swap: ['f"Hello, ', 'f"Hi, '] });
    await first.engaged;
    const second = w.holdAsk(MAIN);
    const undo = w.save(RENAME, ROUTES_STAR);
    await sleep(300);
    first.release();
    await undo;
    await second.engaged;
    // While the next step resolves main.py, the store moves item_service.py on (decision 197): it
    // changed on disk with no event, and the store's slice of it is at another revision.
    const servicePath = join(w.root, SERVICE);
    const service = await readFile(servicePath, 'utf8');
    await writeFile(servicePath, `# changed while the drain resolved main.py\n${service}`);
    w.diverge(SERVICE);
    second.release();
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], both)],
      ['cascade', [], [DB, GREETING], staleMap([MAIN, SERVICE], both)],
      ['cascade', [MAIN], [DB, GREETING], staleMap([SERVICE], both)],
      ['live', [ROUTES, DB], null, { [MAIN]: routesDb, [SERVICE]: all }],
      ['cascade', [], [ROUTES, DB], { [MAIN]: routesDb, [SERVICE]: all }],
      // The step resolves both and rewrites main.py; item_service.py's slice mismatches, so it is
      // not rewritten and adds no origins (greeting.py is its alone). The rescan re-delivers it.
      ['cascade', [MAIN, SERVICE], [ROUTES, DB], staleMap([SERVICE], all)],
      ['rescan', [SERVICE], null, {}],
    ]);
    expect(w.snaps[mark + 5]?.event.deltas.map((d) => d.file)).toEqual([MAIN]);
    expect(w.warnings().filter((m) => m.includes(SERVICE))).toHaveLength(1);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it("a save's pass that resolves a stale file whose answers did not change still rewrites it, so it is ready (step 7)", async () => {
    let slow = true;
    const w = await watched(PY, { budget: 15, jump: (path) => (slow && path === DB ? 15 : 0) });
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    // db.py's ask moves the clock to 15: the rename leaves main.py and item_service.py stale.
    await w.save(RENAME);
    await hold.engaged;
    slow = false;
    const undo = w.save(RENAME);
    await sleep(300);
    hold.release();
    await undo;
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      // The waiting undo cuts the step after main.py.
      ['cascade', [MAIN], [DB], staleMap([SERVICE], ID(DB))],
      // The undo reaches both. item_service.py's answers equal its held batch again (it is no
      // dependent), yet it was stale, so it is rewritten and ready.
      ['live', [DB, MAIN, SERVICE], null, {}],
      ['cascade', [], [DB], {}],
    ]);
    expect(w.snaps.at(-1)?.event.deltas.map((d) => d.file)).toEqual([MAIN, SERVICE]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a stale file a save rewrites is no longer stale: no drain step rewrites it again (post-implementation: sabotage watch #30, #31)', async () => {
    let slow = true;
    const w = await watched(PY, { budget: 15, jump: (path) => (slow && path === DB ? 15 : 0) });
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    await w.save(RENAME);
    await hold.engaged;
    slow = false;
    const undo = w.save(RENAME);
    await sleep(300);
    hold.release();
    await undo;
    await w.settle();
    // The drain's timer fires after the undo's events: give it the time to show itself.
    await sleep(300);
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [MAIN], [DB], staleMap([SERVICE], ID(DB))],
      ['live', [DB, MAIN, SERVICE], null, {}],
      ['cascade', [], [DB], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a re-mark keeps code-unit order whichever save named an origin first: the stale_reason and the drain event both (post-implementation: sabotage watch #21, #28)', async () => {
    const w = await watched(PY, { budget: 0 });
    const mark = w.snaps.length;
    const routesDb = reasonOf([ROUTES, DB]);
    const hold = w.holdDrain();
    // Save 1 names routes.py and db.py; main.py and item_service.py are stale with both.
    await w.save(RENAME, ROUTES_BODY);
    await hold.engaged;
    // Save 2 names db.py alone and waits for the held step, which resolves main.py alone. It marks
    // main.py with db.py, and item_service.py with the union: db.py first by arrival, routes.py
    // first in code-unit order.
    const undo = w.save(RENAME);
    await sleep(300);
    hold.release();
    await undo;
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [ROUTES, DB], null, staleMap([MAIN, SERVICE], routesDb)],
      ['cascade', [], [ROUTES, DB], staleMap([MAIN, SERVICE], routesDb)],
      ['cascade', [MAIN], [ROUTES, DB], staleMap([SERVICE], routesDb)],
      ['live', [DB], null, { [MAIN]: ID(DB), [SERVICE]: routesDb }],
      ['cascade', [], [DB], { [MAIN]: ID(DB), [SERVICE]: routesDb }],
      ['cascade', [MAIN], [DB], staleMap([SERVICE], routesDb)],
      ['cascade', [SERVICE], [ROUTES, DB], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a save whose pass fails while files are stale: the next drain step rewrites every file the failure left unresolved, so the watch equals a fresh index (INV-28, INV-29)', async () => {
    if (DB_BODY === undefined) throw new Error('no step');
    const w = await watched(PY, { budget: 0 });
    const hold = w.holdDrain();
    // main.py and item_service.py stale; the drain step is held as it opens.
    const mark = w.snaps.length;
    await w.save(RENAME);
    await hold.engaged;
    // routes.py's save waits for that step, which resolves main.py alone; then its pass fails, so
    // routes.py is written with no resolve edge and the held batches are emptied.
    w.breakSave();
    const routes = w.save(ROUTES_BODY);
    await sleep(300);
    hold.release();
    await routes;
    await w.settle();
    expect(w.warnings()).toEqual(['resolve pass failed: open broke']);
    // The drain step that resolves item_service.py resolves every held file whole (no held batch)
    // and rewrites each dependent with it: routes.py gets its edges back. Loop 13 decision 560:
    // until then routes.py is stale with the failure, item_service.py still with db.py.
    const both = { [SERVICE]: ID(DB), [ROUTES]: failure('open broke') };
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [MAIN], [DB], { [SERVICE]: ID(DB) }],
      ['live', [], null, both],
      ['cascade', [], [ROUTES], both],
      ['cascade', [ROUTES, DB, MAIN, SERVICE], [ROUTES, DB], {}],
    ]);
    expect(await w.drift()).toEqual([]);
    await w.save(DB_BODY);
    await w.settle();
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it.each([
    ['its resolve pass fails', 'pass', 'open broke'],
    ['its rewrite is rejected', 'write', 'the write broke'],
  ] as const)(
    'a drain step whose %s warns, leaves the files stale and stops; the next save resolves every held file whole',
    async (_what, where, message) => {
      const w = await watched(PY, { budget: 0 });
      const mark = w.snaps.length;
      w.breakDrain(where);
      await w.save(RENAME);
      await until(() => w.warnings().length > 0, 'the drain warning');
      await sleep(300);
      expect(w.warnings()).toEqual([
        `cascade drain failed: ${message}; 2 file(s) stay stale until a save resolves them`,
      ]);
      // No further step: the two files stay stale, and no drain event was emitted.
      expect(w.snaps).toHaveLength(mark + 2);
      expect(await w.staleNow()).toEqual([`${MAIN} <- ${ID(DB)}`, `${SERVICE} <- ${ID(DB)}`]);
      // The held batches are gone and the reads incomplete: a body-only save of db.py resolves every
      // held file with a ref site, none of them deferred, and rewrites the two stale ones.
      const next = w.snaps.length;
      expect(await w.save(PY_STEPS[0]?.edit ?? RENAME)).toEqual([ROUTES, DB, MAIN, SERVICE]);
      await w.settle();
      expect(await w.rowsFrom(next)).toEqual([
        ['live', [ROUTES, DB, MAIN, SERVICE], null, {}],
        ['cascade', [], [DB], {}],
      ]);
      expect(w.snaps[next + 1]?.event.deltas.map((d) => d.file)).toEqual([MAIN, SERVICE]);
      expect(await w.drift()).toEqual([]);
    },
    60_000,
  );

  // Round two (review A5, BMO-186): WatchDeps.extractBuild is asked right before each replace-file,
  // a drain step's rewrite included, and a rejection fails the step as a rejected write does.
  it('each rewrite asks the build right before it is written and carries that answer, a drain step rewrite too (BMO-186)', async () => {
    const answers: string[] = [];
    const w = await watched(PY, {
      budget: 15,
      jump: () => 10,
      extractBuild: () => {
        answers.push((answers.length + 1).toString(16).padStart(64, '0'));
        return Promise.resolve(answers.at(-1) ?? '');
      },
    });
    const atReady = answers.length;
    await w.save(RENAME);
    await w.settle();
    // db.py saved, main.py rewritten in the save (in time), item_service.py by the drain step.
    expect(answers.slice(atReady)).toHaveLength(3);
    const builds = new Map(
      (await w.memory.readAll()).nodes
        .filter((n) => n.type === 'FILE')
        .map((n) => [n.data?.['path'], n.data?.['extract_build']]),
    );
    expect([DB, MAIN, SERVICE].map((path) => builds.get(path))).toEqual(answers.slice(atReady));
  }, 60_000);

  it('a drain step whose build is rejected warns, leaves the files stale and stops, as a rejected write does (BMO-186)', async () => {
    const w = await watched(PY, {
      budget: 0,
      extractBuild: () => Promise.resolve('b'.repeat(64)),
    });
    const mark = w.snaps.length;
    w.breakDrain('build');
    await w.save(RENAME);
    await until(() => w.warnings().length > 0, 'the drain warning');
    await sleep(300);
    expect(w.warnings()).toEqual([
      'cascade drain failed: the build broke; 2 file(s) stay stale until a save resolves them',
    ]);
    expect(w.snaps).toHaveLength(mark + 2);
    expect(await w.staleNow()).toEqual([`${MAIN} <- ${ID(DB)}`, `${SERVICE} <- ${ID(DB)}`]);
  }, 60_000);

  /** The held Python files with a ref site: what a pass with no held batch asks the links about. */
  const EVERY = [ROUTES, DB, MAIN, SERVICE];
  /** Nobody reads greeting.py, and it has no ref site: nothing to resolve. */
  const PLAIN: Edit = { file: GREETING, swap: ['f"Hello, ', 'f"Hi, '] };

  // Loop 13 decisions 559, 560: every FILE a failed pass should have resolved says so.
  it('a save whose pass fails: the saved file and its cascade are stale with the failure, no other file, and the drain makes them ready', async () => {
    const w = await watched(PY, { budget: WIDE });
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    w.breakSave();
    await w.save(RENAME);
    await hold.engaged;
    const left = staleMap([DB, MAIN, SERVICE], failure('open broke'));
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [DB], left],
    ]);
    const marked = w.snaps[mark + 1]?.event;
    expect(marked?.deltas).toEqual([]);
    expect(marked?.write).toEqual({ nodesWritten: 3, edgesWritten: 0, statementCount: 1 });
    expect(await healthOf(w)).toBe('fail');
    hold.release();
    await w.settle();
    expect((await w.rowsFrom(mark)).slice(2)).toEqual([['cascade', EVERY, [DB], {}]]);
    expect(w.warnings()).toEqual([failure('open broke')]);
    expect(await healthOf(w)).toBe('pass');
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a configuration change whose pass fails: every held file with something to resolve is stale until the drain', async () => {
    const [step] = TS_STEPS;
    if (step === undefined) throw new Error('no step');
    const w = await watched(TS, { budget: WIDE });
    const mark = w.snaps.length;
    w.breakSave();
    await w.save(step.edit);
    await w.settle();
    const left = staleMap(step.asked, failure('open broke'));
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [step.edit.file], left],
      ['cascade', step.asked, [step.edit.file], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a save with nothing to resolve whose pass fails marks nothing: its graph is a fresh one', async () => {
    const w = await watched(PY, { budget: WIDE });
    const mark = w.snaps.length;
    w.breakSave();
    await w.save(PLAIN);
    await sleep(200);
    expect(w.warnings()).toEqual([failure('open broke')]);
    expect(await w.rowsFrom(mark)).toEqual([['live', [], null, {}]]);
    expect(await w.drift()).toEqual([]);
    expect(await healthOf(w)).toBe('fail');
  }, 60_000);

  it('a retry that fails too warns once and stops, the files still stale with the first failure; the next save makes them ready', async () => {
    const w = await watched(PY, { budget: WIDE });
    w.breakSave();
    w.breakDrain('pass');
    await w.save(RENAME);
    await until(() => w.warnings().length > 1, 'the drain warning');
    await sleep(300);
    expect(w.warnings()).toEqual([failure('open broke'), halted(3)]);
    expect(await w.staleNow()).toEqual(
      [DB, MAIN, SERVICE].map((path) => `${path} <- ${failure('open broke')}`),
    );
    expect(await healthOf(w)).toBe('fail');
    expect(await w.save(PLAIN)).toEqual(EVERY);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
    expect(await healthOf(w)).toBe('pass');
  }, 60_000);

  it('a second failure, with no batch held, marks every held file it had to resolve', async () => {
    const w = await watched(PY, { budget: WIDE });
    w.breakSave();
    w.breakDrain('pass');
    await w.save(RENAME);
    await until(() => w.warnings().length > 1, 'the drain warning');
    const mark = w.snaps.length;
    w.breakSave();
    await w.save(PLAIN);
    await w.settle();
    const left = staleMap(EVERY, failure('open broke'));
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [GREETING], left],
      ['cascade', EVERY, [DB, GREETING], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a watch that starts on a failed index holds its files stale, and the drain makes them ready with no save', async () => {
    const w = await watched(PY, { failFirst: 1 });
    await until(() => w.snaps.length > 0, "the drain's event");
    await w.settle();
    // Round two (review 7): the drain waits for `ready`. An index has no origin.
    expect(w.events[0]?.kind).toBe('ready');
    expect(await w.rowsFrom(0)).toEqual([['cascade', EVERY, [], {}]]);
    expect(await w.drift()).toEqual([]);
    expect(await healthOf(w)).toBe('pass');
  }, 60_000);

  it('a watch that starts on a failed index and whose retry fails keeps them stale until a save', async () => {
    const w = await watched(PY, { failFirst: 2 });
    await until(() => w.warnings().includes(halted(4, 'open broke')), 'the drain warning');
    await sleep(300);
    expect(w.events[0]?.kind).toBe('ready');
    expect(w.snaps).toEqual([]);
    expect(await w.staleNow()).toEqual(EVERY.map((path) => `${path} <- ${failure('open broke')}`));
    expect(await w.save(PLAIN)).toEqual(EVERY);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Round two (review 3).
  it('a deleted file whose pass fails: the files that read it are stale until the drain', async () => {
    const w = await watched(PY, { budget: WIDE });
    const mark = w.snaps.length;
    w.breakSave();
    await w.save({ file: DB, deleted: true });
    await w.settle();
    const left = staleMap([MAIN, SERVICE], failure('open broke'));
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [DB], left],
      ['cascade', [ROUTES, MAIN, SERVICE], [DB], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Round two (review 5): an import that binds no name has no ref site, and still has a LOADS edge.
  it('a file with a side-effect import alone is held stale and drained too, after a save and after a failed index', async () => {
    const SIDE = 'src/side.ts';
    const files = { [SIDE]: "import './t';\n", 'src/t.ts': 'export const t = 1;\n' };
    const w = await watched(await projectTree(files), { budget: WIDE });
    const mark = w.snaps.length;
    w.breakSave();
    await w.save({ file: SIDE, swap: ["import './t';\n", "import './t';\n// a note\n"] });
    await w.settle();
    const left = { [SIDE]: failure('open broke') };
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [SIDE], left],
      ['cascade', [], [SIDE], {}],
    ]);
    expect(await w.drift()).toEqual([]);

    const started = await watched(await projectTree(files), { failFirst: 1 });
    await until(() => started.snaps.length > 0, "the drain's event");
    await started.settle();
    expect(await started.rowsFrom(0)).toEqual([['cascade', [], [], {}]]);
    expect(await started.drift()).toEqual([]);
  }, 60_000);

  // C-WATCH INV-31 with failing passes: a file whose lines differ from a fresh index's is stale.
  it.each([
    ['Python', 559, PY, PY_POOL],
    ['Python', 560, PY, PY_POOL],
    ['TypeScript', 559, TS, TS_POOL],
    ['TypeScript', 560, TS, TS_POOL],
  ] as const)(
    'seeded saves, two in three failing: no outdated file is ready, and each drain or good save heals (%s, seed %i)',
    async (_name, seed, fixture, pool) => {
      const w = await watched(fixture, { budget: WIDE });
      const next = lcg(seed);
      const problems: string[] = [];
      const tally = { marked: 0, halted: 0 };
      /* oxlint-disable no-await-in-loop -- one save after the other */
      for (let i = 0; i < 9; i += 1) {
        const edits = await choose(w, pool, next, new Set());
        if (edits.length === 0) continue;
        // Round two (review 1): in turn, so every sequence has each.
        const how = (['fails', 'halts', 'passes'] as const)[i % 3];
        if (how !== 'passes') w.breakSave();
        const mark = w.snaps.length;
        const hold = w.holdDrain();
        await w.save(...edits);
        const state = await w.snaps[mark]?.state;
        if (state === undefined) throw new Error('no event');
        const stale = staleOf(state);
        const fresh = owned(await indexed(w.root));
        const outdated = drifted(owned(state), fresh).filter((path) => !(path in stale));
        if (outdated.length > 0) problems.push(`save ${String(i)}: ready ${outdated.join(', ')}`);
        if (Object.keys(stale).length === 0) {
          hold.disarm();
          continue;
        }
        tally.marked += 1;
        const warned = w.warnings().length;
        if (how === 'halts') w.breakDrain('pass');
        await hold.engaged;
        hold.release();
        if (how === 'halts') {
          tally.halted += 1;
          await until(() => w.warnings().length > warned, 'the drain warning');
          continue;
        }
        await w.settle();
        problems.push(...(await w.drift()).map((line) => `save ${String(i)}: ${line}`));
      }
      /* oxlint-enable no-await-in-loop */
      expect(problems).toEqual([]);
      expect(tally.marked).toBeGreaterThan(tally.halted);
      expect(tally.halted).toBeGreaterThan(0);
    },
    120_000,
  );

  it('after a drain failure the next save lifts the halt: the files a later save leaves stale are drained (post-implementation: sabotage watch #35)', async () => {
    if (DB_BODY === undefined) throw new Error('no step');
    const w = await watched(PY, { budget: 0 });
    w.breakDrain('pass');
    await w.save(RENAME);
    await until(() => w.warnings().length > 0, 'the drain warning');
    // The next save resolves every held file whole (the batches are gone) and leaves none stale.
    await w.save(DB_BODY);
    await w.settle();
    // The rename undone: main.py and item_service.py are stale again, and the drain, halted only
    // until a batch came, resolves them one per step.
    const mark = w.snaps.length;
    await w.save(RENAME);
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [DB], null, staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [], [DB], staleMap([MAIN, SERVICE], ID(DB))],
      ['cascade', [MAIN], [DB], staleMap([SERVICE], ID(DB))],
      ['cascade', [SERVICE], [DB], {}],
    ]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Post-implementation (V1 sabotage engine #10): the stop is checked again after the build's ask.
  it('a stop while a drain step waits for its build writes nothing: both files stay stale (BMO-186)', async () => {
    let asks = 0;
    let holdAt = Number.POSITIVE_INFINITY;
    const hold = holdPoint();
    const w = await watched(PY, {
      budget: 0,
      extractBuild: async () => {
        asks += 1;
        if (asks === holdAt) await hold.reach();
        return 'c'.repeat(64);
      },
    });
    // The save batch asks once (db.py); the drain step's first rewrite asks next, and waits.
    holdAt = asks + 2;
    await w.save(RENAME);
    await within(5000, hold.engaged);
    const batches = w.snaps.length;
    await within(5000, w.stop());
    hold.release();
    await sleep(200);
    expect(w.snaps).toHaveLength(batches);
    expect(await w.staleNow()).toEqual([`${MAIN} <- ${ID(DB)}`, `${SERVICE} <- ${ID(DB)}`]);
  }, 60_000);

  it('a stop during a drain step waits for nothing; the files left stale stay so until an index rewrites them', async () => {
    const w = await watched(PY, { budget: 0 });
    const hold = w.holdAsk(MAIN);
    await w.save(RENAME);
    await hold.engaged;
    const batches = w.snaps.length;
    await within(5000, w.stop());
    hold.release();
    await sleep(200);
    expect(w.snaps).toHaveLength(batches);
    expect(await w.staleNow()).toEqual([`${MAIN} <- ${ID(DB)}`, `${SERVICE} <- ${ID(DB)}`]);
    const after = await indexed(w.root, w.memory);
    expect(staleOf(after)).toEqual({});
    expect(differences(shapeOf(after), await freshIndex(w.root))).toEqual([]);
  }, 60_000);
});

// ── decision 264 (c): seeded sequences against a twin watch with a budget no save reaches. The twin
// gives each save's whole cascade (the files it asks, less those saved) and the dependents it
// rewrites; a fresh index of its tree gives the graph. The budgeted watch is then checked at every
// event it emits. ──

/** The file a node id is scoped to (`file:<path>` or `file:<path>:...`), a `dir:` id, or ''. */
function ownerOf(id: string): string {
  if (id.startsWith('dir:')) return id;
  if (!id.startsWith('file:')) return '';
  const rest = id.slice('file:'.length);
  const end = rest.indexOf(':');
  return end < 0 ? rest : rest.slice(0, end);
}

/** The paths a stale_reason names. */
const originsOf = (reason: string): Set<string> =>
  new Set(reason.split(', ').map((id) => id.slice('file:'.length)));

/** Each node and edge line, by the file (or `dir:` directory) that owns it; no SYMBOL is a file's. */
function owned(g: GraphPayload): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (owner: string, line: string): void => {
    if (owner === '') return;
    const lines = out.get(owner) ?? new Set<string>();
    lines.add(line);
    out.set(owner, lines);
  };
  for (const n of g.nodes) {
    if (n.type === 'SYMBOL') continue;
    const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
    add(ownerOf(n.id), `${n.id} ${sortedEntries(rest)}`);
  }
  for (const e of g.edges) {
    add(ownerOf(e.source), `${e.source} -${String(e.type)}-> ${e.target} ${sortedEntries(e.data)}`);
  }
  return out;
}

/** The owners whose lines differ, sorted. */
function drifted(ours: Map<string, Set<string>>, fresh: Map<string, Set<string>>): string[] {
  const none = new Set<string>();
  return [...new Set([...ours.keys(), ...fresh.keys()])]
    .filter((owner) => {
      const a = ours.get(owner) ?? none;
      const b = fresh.get(owner) ?? none;
      return a.size !== b.size || [...a].some((line) => !b.has(line));
    })
    .toSorted(byText);
}

interface Planned {
  readonly edits: readonly Edit[];
  /** Every path the save edited, sorted: its origins. */
  readonly saved: readonly string[];
  /** C_k: the files the twin asked, less those saved. */
  readonly cascade: ReadonlySet<string>;
  /** The files the twin's cascade event rewrote. */
  readonly dependents: ReadonlySet<string>;
  readonly fresh: Map<string, Set<string>>;
}

type Watched = Awaited<ReturnType<typeof watched>>;

/**
 * One or two pool edits that apply to the tree as it is; two times in three from the pool's edits
 * of the last path of `near` (the file a drain reaches last), or of any path of `near` when the
 * pool has none for the last.
 */
async function choose(
  w: Watched,
  pool: readonly Edit[],
  next: (n: number) => number,
  near: ReadonlySet<string>,
): Promise<Edit[]> {
  const last = [...near].toSorted(byText).at(-1);
  const lastOnes = pool.filter((e) => e.file === last);
  const close = lastOnes.length > 0 ? lastOnes : pool.filter((e) => near.has(e.file));
  const candidates = close.length > 0 && next(3) !== 0 ? close : pool;
  const edits: Edit[] = [];
  for (const _ of next(3) === 0 ? [0, 1] : [0]) {
    const pick = candidates[next(candidates.length)];
    if (pick === undefined || edits.some((e) => e.file === pick.file)) continue;
    // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
    const present = await w.exists(pick.file);
    if (pick.deleted === true) {
      const original = TS_ORIGINALS[pick.file] ?? (await w.original(pick.file));
      edits.push(present ? pick : { file: pick.file, text: original });
    } else if (present) {
      // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
      const text = await readFile(join(w.root, pick.file), 'utf8');
      const [from, to] = pick.swap ?? ['', ''];
      if (text.includes(from) || text.includes(to)) edits.push(pick);
    }
  }
  return edits;
}

async function plan(fixture: string, pool: readonly Edit[], seed: number, saves: number) {
  const twin = await watched(fixture, { budget: WIDE });
  const next = lcg(seed);
  const planned: Planned[] = [];
  const problems: string[] = [];
  let near = new Set<string>();
  for (let i = 0; i < saves; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const edits = await choose(twin, pool, next, near);
    if (edits.length === 0) continue;
    const mark = twin.snaps.length;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const asked = await twin.save(...edits);
    const saved = edits.map((e) => e.file).toSorted(byText);
    const cascade = new Set(asked.filter((path) => !saved.includes(path)));
    const dependents = new Set(
      twin.snaps
        .slice(mark)
        .filter((s) => s.event.cause === 'cascade')
        .flatMap((s) => s.event.deltas.map((d) => d.file)),
    );
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const fresh = owned(await indexed(twin.root));
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const twinDrift = drifted(owned(await twin.memory.readAll()), fresh);
    if (twinDrift.length > 0) problems.push(`twin, save ${String(i)}: ${twinDrift.join(', ')}`);
    planned.push({ edits, saved, cascade, dependents, fresh });
    near = cascade;
  }
  await twin.stop();
  return { planned, problems };
}

type Mode = 'settled' | 'stale' | 'held';

/** Replays `planned` on a budgeted watch; each save lands settled, while files are stale, or during a held drain step. */
async function replay(fixture: string, planned: readonly Planned[], seed: number, budget: number) {
  const clocked = budget > 0;
  const w = await watched(fixture, clocked ? { budget, jump: () => 10 } : { budget });
  const how = lcg(seed ^ 0x2_64);
  const wanted: Mode[] = planned.map((_, k) =>
    k === 0 ? 'settled' : ((['settled', 'stale', 'held'] as const)[how(3)] ?? 'settled'),
  );
  const used: Mode[] = [];
  const problems: string[] = [];
  const tally = { held: 0, onStale: 0, marked: 0, drained: 0, cut: 0, ambient: 0 };
  let armed: (Hold & { disarm(): boolean }) | undefined;
  for (const [k, p] of planned.entries()) {
    let mode = wanted[k] ?? 'settled';
    const hold = armed;
    armed = undefined;
    if (mode === 'held' && hold !== undefined) {
      const last = w.snaps.findLast((s) => s.event.cause === 'live');
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const stale = last === undefined ? {} : staleOf(await last.state);
      if (Object.keys(stale).length === 0) {
        if (!hold.disarm())
          problems.push(`save ${String(k)}: a pass took the drain hold with nothing stale`);
        mode = 'settled';
      } else {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await within(10_000, hold.engaged);
        tally.held += 1;
      }
    } else if (mode === 'held') {
      mode = 'settled';
    }
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    if (mode === 'settled') await w.settle();
    used.push(mode);
    if (wanted[k + 1] === 'held') armed = w.holdDrain();
    const saving = w.save(...p.edits);
    if (mode === 'held') {
      // oxlint-disable-next-line no-await-in-loop -- the batch reaches the watch, then the step goes on
      await sleep(150);
      hold?.release();
    }
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    await saving;
  }
  armed?.disarm();
  await w.settle();

  // The oracle, event by event. E: each stale path with its origins.
  let stale = new Map<string, ReadonlySet<string>>();
  let k = -1;
  let live:
    | { at: number; marked: number; deltas: string[]; stale: Record<string, string> }
    | undefined;
  let followed = true;
  const say = (what: string): void => {
    problems.push(`save ${String(k)}: ${what}`);
  };
  for (const [j, s] of w.snaps.entries()) {
    const ev = s.event;
    // oxlint-disable-next-line no-await-in-loop -- snapshots in order
    const state = await s.state;
    const got = staleOf(state);
    const keys = Object.keys(got).toSorted(byText);
    if (ev.cause === 'live') {
      if (!followed) say('no cascade event after a save that marked or rewrote a file');
      k += 1;
      const p = planned[k];
      if (p === undefined) {
        say('an event past the plan');
        break;
      }
      const saved = new Set(p.saved);
      const resolved = s.asked.filter((path) => !saved.has(path));
      if (!clocked && resolved.length > 0) say(`a budget of 0 resolved ${resolved.join(', ')}`);
      for (const path of resolved) {
        if (!p.cascade.has(path) && !stale.has(path))
          say(`resolved ${path}, neither cascade nor stale`);
      }
      if (p.saved.some((path) => stale.has(path))) tally.onStale += 1;
      const want = new Set([...stale.keys(), ...p.cascade]);
      for (const path of [...resolved, ...p.saved]) want.delete(path);
      const wantKeys = [...want].toSorted(byText);
      if (keys.join('|') !== wantKeys.join('|'))
        say(`stale [${keys.join(', ')}], want [${wantKeys.join(', ')}]`);
      let marked = 0;
      for (const path of keys) {
        const before = stale.get(path);
        const reason = got[path] ?? '';
        if (before === undefined) {
          marked += 1;
          if (reason !== reasonOf(p.saved))
            say(`${path} newly stale for "${reason}", want "${reasonOf(p.saved)}"`);
        } else {
          const now = originsOf(reason);
          if (
            ![...before].every((o) => now.has(o)) ||
            ![...now].every((o) => before.has(o) || saved.has(o))
          ) {
            say(`${path} stale for "${reason}", was ${[...before].join(', ')}`);
          }
          // Each of the pool's saves of the .d.ts reaches every file, the already stale ones too.
          if (saved.has(AMBIENT) && !now.has(AMBIENT))
            say(`${path} stale for "${reason}", which leaves out ${AMBIENT}`);
        }
      }
      tally.marked += marked;
      if (marked > 0 && p.saved.every((path) => path === AMBIENT)) tally.ambient += 1;
      const off = drifted(owned(state), p.fresh).filter((owner) => !(owner in got));
      if (off.length > 0) say(`fresh files differ from a fresh index: ${off.join(', ')}`);
      live = {
        at: ev.at,
        marked,
        deltas: resolved
          .filter((path) => p.dependents.has(path) || stale.has(path))
          .toSorted(byText),
        stale: got,
      };
      followed = marked === 0 && live.deltas.length === 0;
      stale = new Map(keys.map((path) => [path, originsOf(got[path] ?? '')]));
    } else if (s.asked.length === 0) {
      // The save's cascade event.
      const p = planned[k];
      if (live === undefined || p === undefined || w.snaps[j - 1]?.event.cause !== 'live') {
        say('a cascade event that asked nothing and follows no save');
        continue;
      }
      followed = true;
      if (JSON.stringify(ev.origins) !== JSON.stringify(p.saved))
        say(`origins ${JSON.stringify(ev.origins)}`);
      if (ev.changes.length > 0) say('a cascade event with changes');
      if (ev.at !== live.at) say('a cascade event later than its save');
      const files = ev.deltas.map((d) => d.file);
      if (files.join('|') !== live.deltas.join('|'))
        say(`cascade deltas [${files.join(', ')}], want [${live.deltas.join(', ')}]`);
      if (JSON.stringify(got) !== JSON.stringify(live.stale))
        say('the stale set moved between a save and its cascade event');
    } else {
      // A drain step.
      tally.drained += 1;
      const p = planned[k];
      if (p === undefined) continue;
      const resolved = s.asked;
      const order = [...stale.keys()].toSorted(byText);
      if (resolved.join('|') !== order.slice(0, resolved.length).join('|')) {
        say(
          `drain resolved [${resolved.join(', ')}], not a path-order prefix of [${order.join(', ')}]`,
        );
      }
      const files = ev.deltas.map((d) => d.file);
      if (files.join('|') !== resolved.join('|')) say(`drain deltas [${files.join(', ')}]`);
      const origins = [
        ...new Set(resolved.flatMap((path) => [...(stale.get(path) ?? [])])),
      ].toSorted(byText);
      if (JSON.stringify(ev.origins) !== JSON.stringify(origins))
        say(`drain origins ${JSON.stringify(ev.origins)}, want ${JSON.stringify(origins)}`);
      const rest = order.slice(resolved.length);
      if (keys.join('|') !== rest.join('|'))
        say(`after a drain step stale [${keys.join(', ')}], want [${rest.join(', ')}]`);
      for (const path of keys) {
        if (got[path] !== reasonOf([...(stale.get(path) ?? [])]))
          say(`${path}'s reason moved in a drain step`);
      }
      const nextMode = w.snaps[j + 1]?.event.cause === 'live' ? used[k + 1] : undefined;
      const full = clocked ? Math.min(2, order.length) : 1;
      if (nextMode === 'held') {
        if (resolved.length !== 1) say(`a held step cut after ${String(resolved.length)} files`);
        if (order.length >= 2) tally.cut += 1;
      } else if (resolved.length !== full && !(nextMode === 'stale' && resolved.length >= 1)) {
        say(`a drain step resolved ${String(resolved.length)} of ${String(order.length)}`);
      }
      if (clocked && ev.latencyMs.t2_t3 !== 10 * resolved.length)
        say(`a drain step took ${String(ev.latencyMs.t2_t3)} ms`);
      const off = drifted(owned(state), p.fresh).filter((owner) => !(owner in got));
      if (off.length > 0) say(`after a drain step, fresh files differ: ${off.join(', ')}`);
      stale = new Map(keys.map((path) => [path, stale.get(path) ?? new Set<string>()]));
    }
  }
  if (!followed) say('no cascade event after the last save');
  if (k !== planned.length - 1)
    problems.push(`${String(k + 1)} save events for ${String(planned.length)} saves`);
  const last = planned.at(-1);
  const end = last === undefined ? [] : drifted(owned(await w.memory.readAll()), last.fresh);
  return { tally, problems, end, drift: await w.drift(), used };
}

// Loop 13 decision 562. Expected values from its text and this tree: b.py and c.py import a.py's f, so a
// rename of f reaches both and a body edit reaches neither; nobody reads d.py.
describe('a file whose own resolution throws fails alone (loop 13 decision 562)', () => {
  const A = 'a.py';
  const B = 'b.py';
  const C = 'c.py';
  const TREE = {
    [A]: 'def f():\n    return 1\n',
    [B]: 'from a import f\n\nf()\n',
    [C]: 'from a import f\n\nf()\n',
    'd.py': 'x = 1\n',
  };
  const F_RENAME: Edit = { file: A, swap: ['def f(', 'def g('] };
  const F_BODY: Edit = { file: A, swap: ['return 1', 'return 2'] };
  const UNRELATED: Edit = { file: 'd.py', swap: ['x = 1', 'x = 2'] };
  const B_BODY: Edit = { file: B, swap: ['f()\n', 'f()\nf()\n'] };
  const WHY = 'resolve failed: b broke';
  const FIRST = `${WHY}; 1 file(s) left stale: b.py`;
  const AGAIN = `${WHY}; 1 file(s) failed again and stay stale until they, or a file they read, are saved: b.py`;

  async function start(options: WatchedOptions = {}, isBroken = true) {
    const throwingNow = new Map(isBroken ? [[B, 'b broke']] : []);
    const w = await watched(await projectTree(TREE), {
      budget: WIDE,
      ...options,
      throwing: throwingNow,
    });
    /** The edges out of b.py's own nodes that a resolve writes. */
    const linksOfB = async (): Promise<string[]> =>
      (await w.memory.readAll()).edges
        .filter(
          (e) => e.source.startsWith('file:b.py:') && /CALLS|IMPORTS|LOADS/.test(String(e.type)),
        )
        .map((e) => `${String(e.type)} ${e.target}`)
        .toSorted(byText);
    const healthRow = async () =>
      (await w.verify()).checks.find((check) => check.id === 'resolution-health');
    const health = async () => {
      const row = await healthRow();
      return [row?.state, row?.localisedTo];
    };
    /**
     * The drift that no stale file accounts for: lines of its own nodes, and a SYMBOL the fresh index
     * lacks that a last good link it keeps still ends on (562b), as an over-budget file's does.
     */
    const driftOfReady = async (): Promise<string[]> => {
      const graph = await w.memory.readAll();
      const stale = Object.keys(staleOf(graph)).map(ID);
      const kept = graph.edges.filter((e) => stale.some((id) => e.source.startsWith(`${id}:`)));
      return (await w.drift()).filter(
        (line) =>
          !stale.some((id) => line.includes(id)) &&
          !kept.some(({ target }) => line.startsWith(`- ${target} [`)),
      );
    };
    return { ...w, throwingNow, linksOfB, healthRow, health, driftOfReady };
  }
  /** b.py has failed in a save and in its retry; the marks are taken after both. */
  async function givenUp(options: WatchedOptions = {}) {
    const w = await start(options, false);
    w.throwingNow.set(B, 'b broke');
    await w.save(F_RENAME);
    await w.quiet();
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    return w;
  }
  const F_LINKS = ['CALLS `a.py`/f().', 'IMPORTS `a.py`/f().', 'LOADS `a.py`/'];

  it('a cascade file: the others are linked, it keeps its last good links and is stale; one retry, then none', async () => {
    const w = await start({}, false);
    expect(await w.linksOfB()).toEqual(F_LINKS);
    w.throwingNow.set(B, 'b broke');
    const [mark, before] = [w.snaps.length, w.asks.length];
    await w.save(F_RENAME);
    await w.quiet();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [B, C], null, { [B]: WHY }],
      ['cascade', [], [A], { [B]: WHY }],
    ]);
    // The save's ask, then the drain's one retry.
    expect(w.asks.slice(before)).toEqual([B, C, B]);
    // Post-implementation (sabotage): and no timer runs on for the file the drain gave up.
    const steps = w.drainTimers.length;
    expect(steps).toBeGreaterThan(0);
    await sleep(200);
    expect(w.drainTimers).toHaveLength(steps);
    expect(w.warnings()).toEqual([FIRST, AGAIN]);
    expect(await w.health()).toEqual(['fail', [B]]);
    // Nothing but b.py differs from a fresh index, and b.py says it is stale.
    expect(await w.driftOfReady()).toEqual([]);
    expect(await w.linksOfB()).toEqual(F_LINKS);
  }, 60_000);

  it('a failure that does not repeat is gone after the retry', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    await w.save(F_RENAME);
    await hold.engaged;
    expect(await w.health()).toEqual(['fail', [B]]);
    w.throwingNow.clear();
    hold.release();
    await w.settle();
    expect((await w.rowsFrom(mark)).slice(2)).toEqual([['cascade', [B], [A], {}]]);
    expect(w.warnings()).toEqual([FIRST]);
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  it('a saved file: written without its old links, stale; saving it again asks it again', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    expect(await w.save(B_BODY)).toEqual([B]);
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    expect(await w.linksOfB()).toEqual([]);
    await w.quiet();
    const before = w.asks.length;
    await w.save(B_BODY);
    await w.quiet();
    // Still throwing: the save's ask and one more retry.
    expect(w.asks.slice(before)).toEqual([B, B]);
    w.throwingNow.clear();
    expect(await w.save(B_BODY)).toEqual([B]);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  // Round two (review 2): thrown before it reads anything, its last good answer's reads still stand.
  it.each([
    ['after it read', {}],
    ['before it read', { throwsFirst: true }],
  ] as const)(
    'given up, thrown %s: a save it does not read leaves it stale, still named by verify; any save of a file it reads asks it',
    async (_when, options) => {
      const w = await givenUp(options);
      w.throwingNow.clear();
      const [before, mark] = [w.asks.length, w.snaps.length];
      await w.save(UNRELATED);
      await w.quiet();
      expect(w.asks.slice(before)).toEqual([]);
      // Post-implementation (sabotage): neither marked nor warned about again.
      expect(w.snaps.slice(mark).map((snap) => snap.event.cause)).toEqual(['live']);
      expect(w.warnings()).toEqual([FIRST, AGAIN]);
      expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
      expect(await w.health()).toEqual(['fail', [B]]);
      // No answer b.py read changes, so c.py, which read the same, is not asked.
      expect(await w.save(F_BODY)).toEqual([B]);
      expect(await w.staleNow()).toEqual([]);
      expect(await w.drift()).toEqual([]);
      expect(await w.health()).toEqual(['pass', []]);
    },
    60_000,
  );

  // Round two (review 2): what a saved file read before it threw counts, beside what it read before.
  it('given up as saved, now reading d.py: a save of d.py asks it', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    await w.save({ file: B, text: 'from d import x\n\nx()\n' });
    await w.quiet();
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    w.throwingNow.clear();
    expect(await w.save(UNRELATED)).toEqual([B]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Round two (review 5): a file with no held batch is never one the budget leaves (INV-31).
  it('given up, at a budget of 0: a save of a file it reads still asks it in the save', async () => {
    const w = await givenUp({ budget: 0 });
    w.throwingNow.clear();
    expect(await w.save(F_BODY)).toEqual([B]);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Post-implementation (sabotage): after a failed pass the drain asks every held file (INV-28), so it
  // can find a failure in one that was not stale.
  it('first found in a drain step that asks every held file: marked, and retried once', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    const before = w.asks.length;
    w.breakSave();
    await w.save({ file: C, swap: ['f()\n', 'f()\nf()\n'] });
    await w.quiet();
    expect(w.asks.slice(before)).toEqual([B, C, B]);
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    expect(await w.health()).toEqual(['fail', [B]]);
  }, 60_000);

  // Post-implementation (sabotage: a failure held after the file answered keeps the drain from it).
  it('given up, then answered: the drain is for it again when the budget leaves it', async () => {
    const w = await givenUp({ budget: 0 });
    w.throwingNow.clear();
    await w.save(F_BODY);
    await w.save(F_RENAME);
    await w.settle();
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  // Round two (reviews 1, 3): a configuration change asks every held file and writes no code here.
  it('a configuration change it fails in is on record at once, and the next one asks it again', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    const hold = w.holdDrain();
    expect(await w.save({ file: 'tsconfig.json', text: '{}' })).toEqual([B, C]);
    await hold.engaged;
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    expect(await w.health()).toEqual(['fail', [B]]);
    hold.release();
    await w.quiet();
    w.throwingNow.clear();
    const strict = '{ "compilerOptions": { "strict": true } }';
    expect(await w.save({ file: 'tsconfig.json', text: strict })).toEqual([B, C]);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  // Round two (review 6): b.py is held at its first ask, so the second save lands before its retry.
  it('a save that lands before the retry does not spend it', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    const before = w.asks.length;
    const hold = w.holdAsk(B);
    const first = w.save(F_RENAME);
    await hold.engaged;
    const second = w.save(UNRELATED);
    await sleep(300);
    hold.release();
    await Promise.all([first, second]);
    await w.quiet();
    expect(w.asks.slice(before)).toEqual([B, C, B]);
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
  }, 60_000);

  // Round two (review 4): b.py is asked at 0 ms and moves the clock to 20, past c.py's 15.
  it('one save fails b.py and has no time for c.py: one mark-stale for both, each with its own reason', async () => {
    const w = await start({ budget: 15, jump: () => 20 }, false);
    w.throwingNow.set(B, 'b broke');
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    await w.save(F_RENAME);
    await hold.engaged;
    const both = { [B]: WHY, [C]: ID(A) };
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [B], null, both],
      ['cascade', [], [A], both],
    ]);
    expect(w.snaps[mark + 1]?.event.write).toEqual({
      nodesWritten: 2,
      edgesWritten: 0,
      statementCount: 1,
    });
    hold.release();
    await w.quiet();
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    expect(await w.driftOfReady()).toEqual([]);
  }, 60_000);

  it('given up, then deleted: nothing is stale and verify passes', async () => {
    const w = await givenUp();
    await w.save({ file: B, deleted: true });
    await w.quiet();
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  it('given up, then a pass that fails whole: the drain asks every held file, it too', async () => {
    const w = await givenUp();
    w.throwingNow.clear();
    w.breakSave();
    // Round two (review 1): b.py does not read c.py, so nothing but the failed pass can reach it.
    await w.save({ file: C, swap: ['f()\n', 'f()\nf()\n'] });
    await w.settle();
    expect(await w.drift()).toEqual([]);
    expect(await w.health()).toEqual(['pass', []]);
  }, 60_000);

  it('a drain step that finds it: marked with its own reason, retried once, and the files after it are drained', async () => {
    const w = await start({ budget: 0 }, false);
    w.throwingNow.set(B, 'b broke');
    const [mark, before] = [w.snaps.length, w.asks.length];
    await w.save(F_RENAME);
    await w.quiet();
    const both = staleMap([B, C], ID(A));
    const rows = await w.rowsFrom(mark);
    expect(rows.slice(0, 3)).toEqual([
      ['live', [], null, both],
      ['cascade', [], [A], both],
      ['cascade', [B], [A], { ...both, [B]: WHY }],
    ]);
    expect(rows.at(-1)?.[3]).toEqual({ [B]: WHY });
    expect(w.asks.slice(before).toSorted(byText)).toEqual([B, B, C]);
    expect(w.warnings()).toEqual([FIRST, AGAIN]);
    expect(await w.health()).toEqual(['fail', [B]]);
  }, 60_000);

  // Round two (review 3): c.py is the last file, so its steps rewrite nothing and verify must still know.
  it('a drain step that only finds a failure is on record', async () => {
    const w = await start({ budget: 0 }, false);
    w.throwingNow.set(C, 'c broke');
    await w.save(F_RENAME);
    await w.quiet();
    expect(await w.staleNow()).toEqual([`${C} <- resolve failed: c broke`]);
    expect(await w.health()).toEqual(['fail', [C]]);
  }, 60_000);

  it('a retry that fails otherwise: the file says the newer reason, by an event', async () => {
    const w = await start({}, false);
    w.throwingNow.set(B, 'b broke');
    const mark = w.snaps.length;
    const hold = w.holdDrain();
    await w.save(F_RENAME);
    await hold.engaged;
    w.throwingNow.set(B, 'worse');
    hold.release();
    await w.quiet();
    expect((await w.rowsFrom(mark)).slice(2)).toEqual([
      ['cascade', [B], [A], { [B]: 'resolve failed: worse' }],
    ]);
    expect(await w.health()).toEqual(['fail', [B]]);
    expect((await w.healthRow())?.detail).toContain('b.py: worse');
  }, 60_000);

  it('a watch that starts on an index it failed in retries it once; a save of a file it read asks it again', async () => {
    const w = await start();
    await w.quiet();
    // The index's ask of both importers, then the drain's.
    expect(w.asks).toEqual([B, C, B]);
    expect(w.warnings()).toContain(AGAIN);
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    w.throwingNow.clear();
    expect(await w.save(F_BODY)).toEqual([B]);
    expect(await w.staleNow()).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('one that threw before it read anything, with no good answer before, waits for its own save', async () => {
    const w = await start({ throwsFirst: true });
    await w.quiet();
    w.throwingNow.clear();
    expect(await w.save(F_BODY)).toEqual([]);
    expect(await w.staleNow()).toEqual([`${B} <- ${WHY}`]);
    expect(await w.save(B_BODY)).toEqual([B]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // 562b as an invariant: a ready file's links are a fresh index's, whichever files throw when.
  it.each([13, 562])(
    'seed %i: only a stale file differs from a fresh index',
    async (seed) => {
      const w = await start({}, false);
      let state = seed;
      const next = (n: number): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * n);
      };
      const edits = [F_RENAME, F_BODY, UNRELATED, B_BODY];
      let failures = 0;
      for (let i = 0; i < 12; i += 1) {
        for (const path of [B, C]) {
          if (next(2) === 0) w.throwingNow.set(path, `${path} broke`);
          else w.throwingNow.delete(path);
        }
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await w.save(edits[next(edits.length)] ?? UNRELATED);
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await w.quiet();
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const stale = await w.staleNow();
        failures += stale.length;
        // Each by its own failure, so never for another file's.
        expect(stale).toEqual(
          [B, C]
            .map((path) => `${path} <- resolve failed: ${path} broke`)
            .filter((l) => stale.includes(l)),
        );
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        expect(await w.driftOfReady()).toEqual([]);
      }
      expect(failures).toBeGreaterThan(0);
      w.throwingNow.clear();
      await w.save(B_BODY, F_RENAME, { file: C, swap: ['f()\n', 'f()\nf()\n'] });
      await w.quiet();
      expect(await w.drift()).toEqual([]);
      expect(await w.health()).toEqual(['pass', []]);
    },
    60_000,
  );
});

describe('decision 264 (c): at every event the stale set is exactly the cascade not yet re-resolved, and the drained watch equals a fresh index', () => {
  const FIXTURES = {
    Python: [PY, PY_POOL],
    TypeScript: [TS, TS_POOL],
    'TypeScript with an ambient .d.ts': [TS, AMBIENT_POOL],
  } as const;
  type Tally = Awaited<ReturnType<typeof replay>>['tally'];
  const ALL: readonly (keyof Tally)[] = ['marked', 'drained', 'onStale', 'held', 'cut'];
  // Python's cascades hold two files at most: at 15 ms a save resolves the first itself, and a held
  // drain step always clears the one file left, so no save lands on a stale file and no step is
  // cut there. The TypeScript cases carry those.
  it.each([
    ['Python', 0, 264, ALL],
    ['Python', 15, 84, ['marked', 'drained', 'held']],
    ['TypeScript', 0, 264, ALL],
    ['TypeScript', 15, 88, ALL],
    ['TypeScript with an ambient .d.ts', 0, 556, [...ALL, 'ambient']],
    ['TypeScript with an ambient .d.ts', 15, 556, [...ALL, 'ambient']],
  ] as const)(
    '%s, budget %i, seed %i',
    async (name, budget, seed, needed) => {
      const [layered, pool] = FIXTURES[name];
      // use.ts's answer is the one an ambient .d.ts changes, so a file left ready too early shows.
      const fixture =
        pool === AMBIENT_POOL ? await projectTree({ 'src/use.ts': S14_USE_TS }) : layered;
      if (fixture !== layered) await cp(layered, fixture, { recursive: true });
      const twin = await plan(fixture, pool, seed, 14);
      expect(twin.problems).toEqual([]);
      const replayed = await replay(fixture, twin.planned, seed, budget);
      expect(replayed.problems).toEqual([]);
      expect(replayed.end).toEqual([]);
      expect(replayed.drift).toEqual([]);
      // Anti-vacuity: files went stale and drained, a save landed during a held drain step, one
      // landed on a stale file, and a held step was cut with files left (`cut`).
      const { tally } = replayed;
      expect(Object.fromEntries(needed.map((key) => [key, tally[key] > 0]))).toEqual(
        Object.fromEntries(needed.map((key) => [key, true])),
      );
    },
    180_000,
  );
});

// L5f round two (decisions 327, 328b; spec R7): a damaged file's FILE.syntax_error survives a cascade
// rewrite from its held form (rebuildReplaceFile keeps the held syntaxError), and its fix clears it.
// The expected value is R2's rule on the probed shape of DAMAGED: the first flagged named node holding
// no ERROR is the zero-width identifier at row 7, column 6 inside `y = a[]`, so `8:6 missing`.
describe('a damaged file keeps FILE.syntax_error through a cascade rewrite (L5f)', () => {
  const UTIL = 'def helper():\n    return 1\n';
  const CLEAN = 'from util import helper\n\n\ndef run():\n    return helper()\n';
  const DAMAGED = `${CLEAN}\n\ny = a[]\n`;

  it('save the damage, save the file it imports, save the fix: set, kept, cleared', async () => {
    const tree = await mkdtemp(join(tmpdir(), 'cpg-damaged-'));
    roots.push(tree);
    await writeFile(join(tree, 'util.py'), UTIL);
    await writeFile(join(tree, 'main.py'), CLEAN);
    const w = await watched(tree, { budget: WIDE });
    const syntaxErrorOf = async (path: string): Promise<unknown> => {
      const file = (await w.memory.readAll()).nodes.find((n) => n.id === `file:${path}`);
      expect(file?.data?.['status']).toBe('ready');
      return file?.data !== undefined && 'syntax_error' in file.data
        ? file.data['syntax_error']
        : 'absent';
    };
    const got: unknown[] = [['index', await syntaxErrorOf('main.py')]];

    await w.save({ file: 'main.py', text: DAMAGED });
    got.push(['damage saved', await syntaxErrorOf('main.py')]);

    // The rename of helper changes the read main.py's import recorded, so the save re-resolves
    // main.py and rewrites its FILE from the held form: main.py itself is not read again.
    const asked = await w.save({ file: 'util.py', text: UTIL.replace('helper', 'helper2') });
    got.push(['import saved', asked.includes('main.py'), await syntaxErrorOf('main.py')]);

    await w.save({
      file: 'main.py',
      text: CLEAN.replace('helper', 'helper2').replace('helper()', 'helper2()'),
    });
    got.push(['fix saved', await syntaxErrorOf('main.py')]);

    expect(got).toEqual([
      ['index', 'absent'],
      ['damage saved', '8:6 missing'],
      ['import saved', true, '8:6 missing'],
      ['fix saved', 'absent'],
    ]);
  }, 60_000);
});

// BMO-229 R1c (decision 411): the 9F Gherkin's watch scenario, verbatim. use.ts reads the declared
// return of store.ts's make (rule 5d's declaredReturns), so a save that changes it alone re-resolves
// use.ts, and its edge moves from A#put() to B#put(). store.ts has no ref site, so it is never asked.
const R1C_STORE =
  'export interface A { put(): void } export interface B { put(): void } export function make(): A { return { put() {} }; }';
const R1C_USE = "import { make } from './store'; export function f() { make().put(); }";

/** The targets of the CALLS edges out of the CALL `make().put()` in src/use.ts. */
function putTargets(g: GraphPayload): string[] {
  const calls = g.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    return (
      n.type === 'CALL' &&
      loc.state === 'present' &&
      loc.value.filePath === 'src/use.ts' &&
      loc.value.range.startRow === 0 &&
      R1C_USE.slice(loc.value.range.startColumn, loc.value.range.endColumn) === 'make().put()'
    );
  });
  const [only, extra] = calls;
  if (!only || extra) throw new Error(`expected 1 CALL make().put(), got ${String(calls.length)}`);
  return g.edges.filter((e) => e.type === 'CALLS' && e.source === only.id).map((e) => e.target);
}

describe("watch gives the same answers as index: a callee's declared return type changes (BMO-229 R1c)", () => {
  it('the save re-resolves use.ts, its edge moves to B#put(), and the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-call-result-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'store.ts'), `${R1C_STORE}\n`);
    await writeFile(join(fixture, 'src', 'use.ts'), `${R1C_USE}\n`);
    const w = await watched(fixture, { budget: WIDE });
    const before = putTargets(await w.memory.readAll());
    const asked = await w.save({ file: 'src/store.ts', swap: ['make(): A', 'make(): B'] });
    expect([before, asked, putTargets(await w.memory.readAll()), await w.drift()]).toEqual([
      ['`src/store.ts`/A#put().'],
      ['src/use.ts'],
      ['`src/store.ts`/B#put().'],
      [],
    ]);
  }, 60_000);
});

// BMO-229 R1d (decisions 394, 414): the 9G Gherkin's watch scenario. use.ts's deps.io.err('y') walks
// Deps's io member through typeMembers (its entry's type, read in types.ts), a read the cascade
// records, so a save that changes Deps's `io: Io` to `io: Other` in types.ts alone re-resolves use.ts
// and its edge moves from Io#err() to Other#err(). types.ts has no ref site, so it is never asked.
const R1D_TYPES =
  'export interface Io { err(line: string): void; } export interface Other { err(line: string): void; } export interface Deps { io: Io }';
const R1D_USE =
  "import type { Deps } from './types'; export function r05(deps: Deps) { deps.io.err('y'); }";

/** The targets of the CALLS edges out of the CALL `deps.io.err('y')` in src/use.ts. */
function errTargets(g: GraphPayload): string[] {
  const calls = g.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    return (
      n.type === 'CALL' &&
      loc.state === 'present' &&
      loc.value.filePath === 'src/use.ts' &&
      loc.value.range.startRow === 0 &&
      R1D_USE.slice(loc.value.range.startColumn, loc.value.range.endColumn) === "deps.io.err('y')"
    );
  });
  const [only, extra] = calls;
  if (!only || extra) throw new Error(`expected 1 CALL deps.io.err, got ${String(calls.length)}`);
  return g.edges.filter((e) => e.type === 'CALLS' && e.source === only.id).map((e) => e.target);
}

describe("watch gives the same answers as index: a member's declared type changes (BMO-229 R1d)", () => {
  it('the save re-resolves use.ts, its edge moves to Other#err(), and the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-receiver-path-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'types.ts'), `${R1D_TYPES}\n`);
    await writeFile(join(fixture, 'src', 'use.ts'), `${R1D_USE}\n`);
    const w = await watched(fixture, { budget: WIDE });
    const before = errTargets(await w.memory.readAll());
    const asked = await w.save({ file: 'src/types.ts', swap: ['io: Io', 'io: Other'] });
    expect([before, asked, errTargets(await w.memory.readAll()), await w.drift()]).toEqual([
      ['`src/types.ts`/Io#err().'],
      ['src/use.ts'],
      ['`src/types.ts`/Other#err().'],
      [],
    ]);
  }, 60_000);
});

// BMO-229 R1f (controller decision 419): use.ts's s.list({}) walks CommentService's base
// BaseResource (svc.ts) to ListResource (base.ts), reading typeMembers and typeBases of base.ts's
// types, reads the cascade records. A save that renames list re-resolves use.ts and drops its edge;
// undoing it brings the edge back. A save that changes only BaseResource's `extends` (to a
// Detached class base.ts already declares, so no symbol and no member changes) moves only
// typeBases, so it re-resolves use.ts through the typeBases read alone. base.ts holds a
// base site, so each save asks it too. Expected values by hand from tsc's answer (the nearest base
// declaration) and cascade.ts's docs.
const R1F_BASE_TS = `export class Detached {}
export abstract class ListResource<TRead> {
  abstract list(params: Record<string, string>): Promise<TRead[]>;
}
export abstract class BaseResource<TRead> extends ListResource<TRead> {
  abstract create(body: TRead): Promise<TRead>;
}
`;
const R1F_SVC_TS = `import { BaseResource } from './base';
export abstract class CommentService extends BaseResource<string> {}
`;
const R1F_USE_TS = `import type { CommentService } from './svc';
export function f(s: CommentService) { s.list({}); }
`;

/** The targets of the CALLS edges out of the CALL `s.list({})` in src/use.ts. */
function listTargets(g: GraphPayload): string[] {
  const calls = g.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    return (
      n.type === 'CALL' &&
      loc.state === 'present' &&
      loc.value.filePath === 'src/use.ts' &&
      loc.value.range.startRow === 1 &&
      (R1F_USE_TS.split('\n')[1] ?? '').slice(
        loc.value.range.startColumn,
        loc.value.range.endColumn,
      ) === 's.list({})'
    );
  });
  const [only, extra] = calls;
  if (!only || extra) throw new Error(`expected 1 CALL s.list({}), got ${String(calls.length)}`);
  return g.edges.filter((e) => e.type === 'CALLS' && e.source === only.id).map((e) => e.target);
}

describe('watch gives the same answers as index: an inherited member (BMO-229 R1f)', () => {
  it('a rename of the base member and a change of the extends clause each re-resolve use.ts; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-inherited-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'base.ts'), R1F_BASE_TS);
    await writeFile(join(fixture, 'src', 'svc.ts'), R1F_SVC_TS);
    await writeFile(join(fixture, 'src', 'use.ts'), R1F_USE_TS);
    const w = await watched(fixture, { budget: WIDE });
    const LIST = '`src/base.ts`/ListResource#list().';
    const ASKED = ['src/base.ts', 'src/use.ts'];
    const LIST_RENAME: Edit = { file: 'src/base.ts', swap: ['list(params', 'listAll(params'] };
    const DETACH: Edit = {
      file: 'src/base.ts',
      swap: ['extends ListResource<TRead> {', 'extends Detached {'],
    };
    const got: unknown[] = [['index', listTargets(await w.memory.readAll())]];
    for (const [label, edit] of [
      ['list renamed', LIST_RENAME],
      ['rename undone', LIST_RENAME],
      ['extends changed', DETACH],
      ['extends restored', DETACH],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked, listTargets(await w.memory.readAll()), await w.drift()]);
    }
    expect(got).toEqual([
      ['index', [LIST]],
      ['list renamed', ASKED, [], []],
      ['rename undone', ASKED, [LIST], []],
      ['extends changed', ASKED, [], []],
      ['extends restored', ASKED, [LIST], []],
    ]);
  }, 120_000);
});

// BMO-229 R1i + R1h (controller decision 420): service.ts's `this.list()` (inherited, (b)) and
// `this.client.get()` (inherited P, R1h) read base.ts's typeMembers and typeBases through decision
// 419's walk, so the cascade records them. A save that renames list re-resolves service.ts and drops
// the first edge; undoing it brings the edge back. A save that changes the annotation of base.ts's
// parameter property client to OtherClient re-targets the second edge; restoring it re-targets it
// back. client.ts has no ref site, so it is never asked. Expected values by hand from tsc's answer
// (the nearest base declaration, P's type read in the base's file, decision 394) and cascade.ts's
// docs.
const R1I_CLIENT_TS = `export class Client {
  get(): void {}
}
export class OtherClient {
  get(): void {}
}
`;
const R1I_BASE_TS = `import { Client, OtherClient } from './client';
export abstract class ListResource<T> {
  constructor(protected readonly client: Client) {}
  list(): T[] {
    return [];
  }
  other(): OtherClient | undefined {
    return undefined;
  }
}
`;
const R1I_SERVICE_TS = `import { ListResource } from './base';
export class UserService extends ListResource<string> {
  find(): string[] {
    return this.list();
  }
  search(): void {
    return this.client.get();
  }
}
`;

/** The targets of the CALLS edges out of the one CALL whose one-line text is `callText` in service.ts. */
function serviceTargets(g: GraphPayload, callText: string): string[] {
  const lines = R1I_SERVICE_TS.split('\n');
  const calls = g.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    if (n.type !== 'CALL' || loc.state !== 'present') return false;
    const { filePath, range } = loc.value;
    return (
      filePath === 'src/service.ts' &&
      range.startRow === range.endRow &&
      (lines[range.startRow] ?? '').slice(range.startColumn, range.endColumn) === callText
    );
  });
  const [only, extra] = calls;
  if (!only || extra) throw new Error(`expected 1 CALL ${callText}, got ${String(calls.length)}`);
  return g.edges.filter((e) => e.type === 'CALLS' && e.source === only.id).map((e) => e.target);
}

describe('watch gives the same answers as index: calls on this (BMO-229 R1i + R1h)', () => {
  it("a rename of the base's method and a change of its property's annotation each re-resolve service.ts; the store equals a fresh index", async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-this-calls-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'client.ts'), R1I_CLIENT_TS);
    await writeFile(join(fixture, 'src', 'base.ts'), R1I_BASE_TS);
    await writeFile(join(fixture, 'src', 'service.ts'), R1I_SERVICE_TS);
    const w = await watched(fixture, { budget: WIDE });
    const LIST = '`src/base.ts`/ListResource#list().';
    const GET = '`src/client.ts`/Client#get().';
    const OTHER_GET = '`src/client.ts`/OtherClient#get().';
    const ASKED = ['src/base.ts', 'src/service.ts'];
    const LIST_RENAME: Edit = { file: 'src/base.ts', swap: ['list(): T[]', 'listAll(): T[]'] };
    const RETYPE: Edit = {
      file: 'src/base.ts',
      swap: ['client: Client)', 'client: OtherClient)'],
    };
    const targets = async (): Promise<string[][]> => {
      const g = await w.memory.readAll();
      return [serviceTargets(g, 'this.list()'), serviceTargets(g, 'this.client.get()')];
    };
    const got: unknown[] = [['index', await targets()]];
    for (const [label, edit] of [
      ['list renamed', LIST_RENAME],
      ['rename undone', LIST_RENAME],
      ['client retyped', RETYPE],
      ['client restored', RETYPE],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked, await targets(), await w.drift()]);
    }
    expect(got).toEqual([
      ['index', [[LIST], [GET]]],
      ['list renamed', ASKED, [[], [GET]], []],
      ['rename undone', ASKED, [[LIST], [GET]], []],
      ['client retyped', ASKED, [[LIST], [OTHER_GET]], []],
      ['client restored', ASKED, [[LIST], [GET]], []],
    ]);
  }, 120_000);
});

// BMO-270 (controller decision 524): use.ts's `this.conn.send()` stands where `this.conn.isOpen()` is
// true, so its answer reads what conn.ts declares isOpen to return, a read the cascade records. A save
// that makes it `this is Open` narrows the call (TypeScript reads Open's send), so the edge goes; undoing
// it brings the edge back. conn.ts holds a base site, so each save asks it too.
const GUARD_CONN_TS = `export class Conn {
  isOpen(): boolean { return true; }
  send(): void {}
}
export class Open extends Conn { send(): void {} }
`;
const GUARD_USE_TS = `import { Conn } from './conn';
export class Use { conn = new Conn(); go() { if (this.conn.isOpen()) this.conn.send(); } }
`;

describe('watch gives the same answers as index: a tested member becomes a guard (BMO-270)', () => {
  it('each change of the return type re-resolves use.ts; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-this-guard-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'conn.ts'), GUARD_CONN_TS);
    await writeFile(join(fixture, 'src', 'use.ts'), GUARD_USE_TS);
    const w = await watched(fixture, { budget: WIDE });
    const SEND = '`src/conn.ts`/Conn#send().';
    const GUARD: Edit = {
      file: 'src/conn.ts',
      swap: ['isOpen(): boolean', 'isOpen(): this is Open'],
    };
    const targets = async (): Promise<string[]> => {
      const g = await w.memory.readAll();
      return g.edges
        .filter((e) => e.type === 'CALLS' && e.target === SEND)
        .map((e) => String(e.data?.['status']));
    };
    const before = await targets();
    const got: unknown[] = [];
    for (const label of ['a guard', 'a boolean again']) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(GUARD);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked, await targets(), await w.drift()]);
    }
    const ASKED = ['src/conn.ts', 'src/use.ts'];
    expect([before, ...got]).toEqual([
      ['resolved'],
      ['a guard', ASKED, [], []],
      ['a boolean again', ASKED, ['resolved'], []],
    ]);
  }, 120_000);
});

// BMO-272 (controller decision 528): use.js's `app.go()` runs what lib.js's object holds under `go`, and
// `own.go()` what util.js's `copy` copied, as long as `copy` is a COPY HELPER. So its answers read lib.js's
// entry and util.js's mark, and a save that moves either re-resolves use.js though use.js did not change:
// - `copy` leaves a name out: it is no helper, and own.go's function is not told;
// - lib.js holds `stop` under `go`: app.go runs that one.
// util.js and lib.js have no ref site, so no save asks them.
const OBJECT_FILES = {
  'util.js': `export function copy(a, b) {
  for (const k in b) { a[k] = b[k]; }
}
`,
  'lib.js': `function start() {}
function stop() {}
export const app = { go: start, stop };
`,
  'use.js': `import { copy } from './util.js';
import { app } from './lib.js';
const own = {};
copy(own, { go() {} });
export function run() { app.go(); own.go(); }
`,
};

describe('watch gives the same answers as index: what an object holds (BMO-272)', () => {
  it('a copy helper and an object of another file re-resolve use.js; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-objects-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await Promise.all(
      Object.entries(OBJECT_FILES).map(([name, text]) =>
        writeFile(join(fixture, 'src', name), text),
      ),
    );
    const w = await watched(fixture, { budget: WIDE });
    const targets = async (): Promise<string[]> => {
      const g = await w.memory.readAll();
      return g.edges
        .filter((e) => e.type === 'CALLS' && !e.target.endsWith('/copy().'))
        .map((e) => e.target.replaceAll('`', ''))
        .toSorted();
    };
    const START = 'src/lib.js/start().';
    const OWN = 'src/use.js/own.go().';
    const helper: Edit = {
      file: 'src/util.js',
      swap: ['{ a[k] = b[k]; }', "{ if (k !== 'go') a[k] = b[k]; }"],
    };
    const held: Edit = { file: 'src/lib.js', swap: ['go: start', 'go: stop'] };
    const before = await targets();
    const got: unknown[] = [];
    for (const edit of [helper, helper, held, held]) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([asked, await targets(), await w.drift()]);
    }
    const ASKED = ['src/use.js'];
    expect([before, ...got]).toEqual([
      [START, OWN],
      [ASKED, [START], []],
      [ASKED, [START, OWN], []],
      // The saved lib.js has a ref site of its own: `go: start` uses start (loop 13 decision 596).
      [['src/lib.js', ...ASKED], ['src/lib.js/stop().', OWN], []],
      [['src/lib.js', ...ASKED], [START, OWN], []],
    ]);
  }, 120_000);
});

// BMO-272 (controller decision 530): view.js's `this.app.go()` runs the `go` of what every `new View(..)` of the
// workspace gives, so its answer reads what each other file does with View, and a save of one of them
// re-resolves view.js though view.js did not change:
// - other.js constructs View with `two`: either object's `go` may run; it puts View in an array: no file
//   shows what else is made of it, so nothing is told;
// - barrel.js gives View on as Far in the place of Other, and far.js constructs Far with `two`.
// objs.js has no ref site and main.js reads nothing that moves, so no save asks them.
const CONSTRUCTOR_FILES = {
  'objs.js': `export const one = { go() {} };
export const two = { go() {} };
`,
  'view.js': `export class View {
  constructor(app) { this.app = app; }
  show() { this.app.go(); }
}
export class Other {}
`,
  'main.js': `import { one } from './objs.js';
import { View } from './view.js';
export const v = new View(one);
`,
  'other.js': `import { two } from './objs.js';
import { View } from './view.js';
export const w = [typeof View, two];
`,
  'barrel.js': `export { Other as Far } from './view.js';
`,
  'far.js': `import { Far } from './barrel.js';
import { two } from './objs.js';
export const f = new Far(two);
`,
};

describe('watch gives the same answers as index: what a constructor is given (BMO-272)', () => {
  it('a use of the class in another file re-resolves view.js; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-constructors-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await Promise.all(
      Object.entries(CONSTRUCTOR_FILES).map(([name, text]) =>
        writeFile(join(fixture, 'src', name), text),
      ),
    );
    await writeFile(join(fixture, 'package.json'), '{ "name": "p", "main": "src/main.js" }');
    const w = await watched(fixture, { budget: WIDE });
    const targets = async (): Promise<string[]> => {
      const g = await w.memory.readAll();
      return g.edges
        .filter((e) => e.type === 'CALLS' && e.target.endsWith('.go().'))
        .map((e) => e.target.replaceAll('`', ''))
        .toSorted();
    };
    const ONE = 'src/objs.js/one.go().';
    const TWO = 'src/objs.js/two.go().';
    const makes: Edit = { file: 'src/other.js', swap: ['typeof View', 'new View(two)'] };
    const keeps: Edit = { file: 'src/other.js', swap: ['[typeof View', '[View'] };
    const gives: Edit = { file: 'src/barrel.js', swap: ['Other as Far', 'View as Far'] };
    const before = await targets();
    const got: unknown[] = [];
    for (const edit of [makes, makes, keeps, keeps, gives, gives]) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([asked, await targets(), await w.drift()]);
    }
    const OTHER = ['src/other.js', 'src/view.js'];
    const BARREL = ['src/barrel.js', 'src/far.js', 'src/view.js'];
    expect([before, ...got]).toEqual([
      [ONE],
      [OTHER, [ONE, TWO], []],
      [OTHER, [ONE], []],
      [OTHER, [], []],
      [OTHER, [ONE], []],
      [BARREL, [ONE, TWO], []],
      [BARREL, [ONE], []],
    ]);
    // view.js is the package's entry then, so code outside may construct View (530c).
    const opens: Edit = { file: 'package.json', swap: ['src/main.js', 'src/view.js'] };
    await w.save(opens);
    expect([await targets(), await w.drift()]).toEqual([[], []]);
    await w.save(opens);
    expect([await targets(), await w.drift()]).toEqual([[ONE], []]);
  }, 120_000);
});

// BMO-273 (controller decision 532): base.js's `this.r.go()` runs the `go` of what Base and every class that
// extends it keep in r, and of what any file writes on the object there, so a save of another file
// re-resolves base.js though base.js did not change:
// - sub.js's Sub keeps a Two there, then a One again;
// - far.js's Far extends Base, and keeps a Two there;
// - set.js writes `go` on the r of an object it does not tell: no link can be sure.
// kinds.js has no ref site, so no save asks it.
const FIELD_FILES = {
  'kinds.js': `export class One { go() {} }
export class Two { go() {} }
`,
  'base.js': `import { One } from './kinds.js';
export class Base {
  constructor() { this.r = new One(); }
  show() { this.r.go(); }
}
export class Other {}
`,
  'sub.js': `import { Base } from './base.js';
import { One, Two } from './kinds.js';
export class Sub extends Base {
  constructor() { super(); this.r = new One(Two); }
}
`,
  'far.js': `import { Base, Other } from './base.js';
import { Two } from './kinds.js';
export class Far extends Other {
  constructor() { super(Base); this.r = new Two(); }
}
`,
  'set.js': `export function set(o, f) { o.s.go = f; }
`,
};

describe('watch gives the same answers as index: what a class below writes (BMO-273)', () => {
  it('a write in another file re-resolves base.js; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-fields-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await Promise.all(
      Object.entries(FIELD_FILES).map(([name, text]) =>
        writeFile(join(fixture, 'src', name), text),
      ),
    );
    const w = await watched(fixture, { budget: WIDE });
    const targets = async (): Promise<string[]> => {
      const g = await w.memory.readAll();
      return g.edges
        .filter((e) => e.type === 'CALLS' && e.target.endsWith('#go().'))
        .map((e) => e.target.replaceAll('`', ''))
        .toSorted();
    };
    const ONE = 'src/kinds.js/One#go().';
    const TWO = 'src/kinds.js/Two#go().';
    const keeps: Edit = { file: 'src/sub.js', swap: ['new One(Two)', 'new Two(One)'] };
    const extended: Edit = { file: 'src/far.js', swap: ['extends Other', 'extends Base'] };
    const writes: Edit = { file: 'src/set.js', swap: ['o.s.go', 'o.r.go'] };
    const before = await targets();
    const got: unknown[] = [];
    for (const edit of [keeps, keeps, extended, extended, writes, writes]) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([asked.includes('src/base.js'), await targets(), await w.drift()]);
    }
    expect([before, ...got]).toEqual([
      [ONE],
      [true, [ONE, TWO], []],
      [true, [ONE], []],
      [true, [ONE, TWO], []],
      [true, [ONE], []],
      [true, [], []],
      [true, [ONE], []],
    ]);
  }, 120_000);
});

// BMO-174 (controller decisions 496 to 503; decision 496h): view.js's `super.go()`, its inherited
// `this.stop()` and its own `this.draw()` read base.js's and root.js's typeMembers and typeBases, all
// through ts-path rules 5a and 5b, so the cascade records them and re-resolves view.js when one moves:
// - renaming Base's `go` drops the super edge, and undoing it brings the edge back;
// - a constructor write `this.draw = ..` in Root, two classes up, hides View's OWN method (an own
//   property is read before any prototype), though view.js and base.js did not change;
// - `stop` saved as a class field of Root is every instance's own property, so View's inherited call
//   answers that field and not Base's method;
// - while Root writes `draw`, Base extending Other instead takes Root off the chain, so View's method
//   answers again, and extending Root again hides it.
// A save of base.js asks it too (its base site); root.js has no ref site, so it is never asked. Expected values by hand from the rules above and cascade.ts's docs.
const S12D_ROOT_JS = `export class Root {
  constructor() {}
  /* field */
}
export class Other {}
`;
const S12D_BASE_JS = `import { Other, Root } from './root.js';
export class Base extends Root {
  go() {}
  stop() {}
  static other = Other;
}
`;
const S12D_VIEW_JS = `import { Base } from './base.js';
export class View extends Base {
  draw() {}
  go() {
    super.go();
  }
  run = () => {
    this.stop();
    this.draw();
  };
}
`;

/** `<callee> -> <targets>` of the file's CALLs (view.js's three), in row order. */
function viewCalls(g: GraphPayload, file = 'src/view.js'): string[] {
  return g.nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) {
        return [];
      }
      const to = g.edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => e.target)
        .toSorted();
      return [
        {
          row: loc.value.range.startRow,
          text: `${String(n.data?.['callee_name'])} -> ${to.join()}`,
        },
      ];
    })
    .toSorted((a, b) => a.row - b.row)
    .map((c) => c.text);
}

describe('watch gives the same answers as index: this and super calls in JavaScript (BMO-174)', () => {
  it('a save of a base that renames a method, or hides one two classes up, re-resolves view.js; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-class-this-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'root.js'), S12D_ROOT_JS);
    await writeFile(join(fixture, 'src', 'base.js'), S12D_BASE_JS);
    await writeFile(join(fixture, 'src', 'view.js'), S12D_VIEW_JS);
    const w = await watched(fixture, { budget: WIDE });
    const GO = 'go -> `src/base.js`/Base#go().';
    const STOP = 'stop -> `src/base.js`/Base#stop().';
    const DRAW = 'draw -> `src/view.js`/View#draw().';
    const ROOT = 'src/root.js';
    const GO_RENAME: Edit = { file: 'src/base.js', swap: ['  go() {}', '  went() {}'] };
    const WRITE: Edit = {
      file: ROOT,
      swap: ['constructor() {}', 'constructor() { this.draw = 1; }'],
    };
    const DETACH: Edit = { file: 'src/base.js', swap: ['extends Root', 'extends Other'] };
    const FIELD: Edit = { file: ROOT, swap: ['/* field */', 'stop = () => 1;'] };
    const got: unknown[] = [['index', viewCalls(await w.memory.readAll())]];
    for (const [label, edit] of [
      ['go renamed', GO_RENAME],
      ['rename undone', GO_RENAME],
      ['draw written in Root', WRITE],
      ['Base extends Other', DETACH],
      ['Base extends Root', DETACH],
      ['write undone', WRITE],
      ['stop a field of Root', FIELD],
      ['field undone', FIELD],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked, viewCalls(await w.memory.readAll()), await w.drift()]);
    }
    const SAVED = ['src/base.js', 'src/view.js'];
    expect(got).toEqual([
      ['index', [GO, STOP, DRAW]],
      ['go renamed', SAVED, ['go -> ', STOP, DRAW], []],
      ['rename undone', SAVED, [GO, STOP, DRAW], []],
      ['draw written in Root', ['src/view.js'], [GO, STOP, 'draw -> '], []],
      ['Base extends Other', SAVED, [GO, STOP, DRAW], []],
      ['Base extends Root', SAVED, [GO, STOP, 'draw -> '], []],
      ['write undone', ['src/view.js'], [GO, STOP, DRAW], []],
      ['stop a field of Root', ['src/view.js'], [GO, 'stop -> `src/root.js`/Root#stop.', DRAW], []],
      ['field undone', ['src/view.js'], [GO, STOP, DRAW], []],
    ]);
  }, 120_000);
});

// BMO-263 and BMO-250 (controller decision 514): app.js stores `use` and `mount` on its object, and
// `use` calls `this.mount()`. web.js makes an object of its own and copies app's functions onto it, so
// what web.js does decides whether that `this` is app alone (514d), though app.js never names web.js:
// - web.js storing its own `mount` on the object hides app's: no edge, and undoing it brings it back;
// - web.js copying a second object beside app does the same, through app.js's path and not a name;
// - a second function stored under `mount` in app.js itself gives an edge to each (514e).
// app.js is asked when web.js changes what it reads. Expected values by hand from ts-path's rule 5e.
const S12G_APP_JS = `const app = {};
app.use = function () {
  this.mount();
};
app.mount = function () {};
/* again */
export default app;
`;
const S12G_WEB_JS = `import mixin from 'some-mixin';
import app from './app.js';
import extra from './extra.js';
export function create() {
  const web = function () {};
  mixin(web, app);
  /* more */
  return web;
}
`;

describe('watch gives the same answers as index: functions stored on an object (BMO-263)', () => {
  it('a save of a file that copies the object elsewhere re-resolves its `this` calls; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-assigned-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'app.js'), S12G_APP_JS);
    await writeFile(join(fixture, 'src', 'web.js'), S12G_WEB_JS);
    await writeFile(join(fixture, 'src', 'extra.js'), 'export default { stop() {} };\n');
    const w = await watched(fixture, { budget: WIDE });
    const WEB = 'src/web.js';
    const OWN: Edit = { file: WEB, swap: ['/* more */', 'web.mount = () => {};'] };
    const OTHER: Edit = { file: WEB, swap: ['/* more */', 'web.start = () => {};'] };
    const SECOND: Edit = { file: WEB, swap: ['/* more */', 'mixin(web, extra);'] };
    const AGAIN: Edit = { file: 'src/app.js', swap: ['/* again */', 'app.mount = () => {};'] };
    const calls = async (): Promise<string[]> => viewCalls(await w.memory.readAll(), 'src/app.js');
    const got: unknown[] = [['index', await calls()]];
    for (const [label, edit] of [
      ['web stores mount', OWN],
      ['undone', OWN],
      ['web stores start', OTHER],
      ['undone', OTHER],
      ['web copies another object too', SECOND],
      ['undone', SECOND],
      ['app stores mount again', AGAIN],
      ['undone', AGAIN],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked.includes('src/app.js'), await calls(), await w.drift()]);
    }
    const MOUNT = ['mount -> `src/app.js`/app.mount().'];
    const NONE = ['mount -> '];
    expect(got).toEqual([
      ['index', MOUNT],
      ['web stores mount', true, NONE, []],
      ['undone', true, MOUNT, []],
      ['web stores start', false, MOUNT, []],
      ['undone', false, MOUNT, []],
      ['web copies another object too', true, NONE, []],
      ['undone', true, MOUNT, []],
      [
        'app stores mount again',
        true,
        ['mount -> `src/app.js`/app.`mount~1`().,`src/app.js`/app.mount().'],
        [],
      ],
      ['undone', true, MOUNT, []],
    ]);
  }, 120_000);
});

// BMO-263 part B (controller decision 516): sub.js calls the `m` it inherits, and what base.js's code
// stores on `this.m` decides which function that is (ts-path's rule 5a; base.js has no `this.m()` of its
// own, so only a re-resolved sub.js can change). Expected values by hand:
// - a constructor that stores it: the stored function alone, an own property of every object;
// - a method that stores it: either, since the call may run before;
// - a value the source does not tell: no edge.
const S12H_BASE_JS = `export class Base {
  constructor() {
    /* first */
  }
  m() {}
  /* later */
}
`;
const S12H_SUB_JS = `import { Base } from './base.js';
export class Sub extends Base {
  go() {
    this.m();
  }
}
`;

/** Replaces `mark` in base.js with `code`; saved again, it puts the mark back. */
const baseEdit = (mark: string, code: string): Edit => ({
  file: 'src/base.js',
  swap: [mark, code],
});

describe('watch gives the same answers as index: functions a class stores on `this` (BMO-263)', () => {
  it('a save of the base class that starts or stops a write re-resolves the subclass; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-class-assigned-watch-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(join(fixture, 'src', 'base.js'), S12H_BASE_JS);
    await writeFile(join(fixture, 'src', 'sub.js'), S12H_SUB_JS);
    const w = await watched(fixture, { budget: WIDE });
    const WRAP = baseEdit('/* first */', 'this.m = () => 1;');
    const GIVEN = baseEdit('/* first */', 'this.m = wrap(this.m);');
    const LATER = baseEdit('/* later */', 'arm() { this.m = () => 1; }');
    const calls = async (): Promise<string[]> => viewCalls(await w.memory.readAll(), 'src/sub.js');
    const got: unknown[] = [['index', await calls()]];
    for (const [label, edit] of [
      ['the constructor stores it', WRAP],
      ['undone', WRAP],
      ['an unknown value', GIVEN],
      ['undone', GIVEN],
      ['a method stores it', LATER],
      ['undone', LATER],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked.includes('src/sub.js'), await calls(), await w.drift()]);
    }
    const M = ['m -> `src/base.js`/Base#m().'];
    expect(got).toEqual([
      ['index', M],
      ['the constructor stores it', true, ['m -> `src/base.js`/Base#`m~1`().'], []],
      ['undone', true, M, []],
      ['an unknown value', true, ['m -> '], []],
      ['undone', true, M, []],
      [
        'a method stores it',
        true,
        ['m -> `src/base.js`/Base#`m~1`().,`src/base.js`/Base#m().'],
        [],
      ],
      ['undone', true, M, []],
    ]);
  }, 120_000);
});

// BMO-237 (controller decisions 423 and 427, criterion S14): use.ts's `console.log()` is rooted at
// the host root console, so ts-path answers it external external-root and reads augmented('log').
// A batch that creates a carrying aug.ts (S1's kind: it references the imported Mailer) re-resolves
// use.ts through the cascade, with no save of use.ts, and the answer refuses (unresolved
// receiver-unknown); deleting aug.ts brings external-root back; an inert aug.ts that declares a
// member `log` refuses it again (named), and renaming that member brings it back. aug.ts is asked
// only when it has a ref site (the carrying one's import; the inert one has none, and a deleted file
// is not resolved); mailer.ts has none and is never asked. Expected values by hand from the BMO-237
// rule and cascade.ts's docs.
const S14_USE_TS = 'export function f() {\n  console.log();\n}\n';

/** The one CALL `console.log()` of use.ts: its carrier and its CALLS edge count. */
function logAnswer(g: GraphPayload): string {
  const line = S14_USE_TS.split('\n')[1] ?? '';
  const calls = g.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    return (
      n.type === 'CALL' &&
      loc.state === 'present' &&
      loc.value.filePath === 'src/use.ts' &&
      loc.value.range.startRow === 1 &&
      line.slice(loc.value.range.startColumn, loc.value.range.endColumn) === 'console.log()'
    );
  });
  const [only, extra] = calls;
  if (!only || extra) throw new Error(`expected 1 CALL console.log(), got ${String(calls.length)}`);
  const edges = g.edges.filter((e) => e.type === 'CALLS' && e.source === only.id).length;
  return `${String(only.data?.['resolution_status'])} ${String(only.data?.['resolution_reason'])} edges=${String(edges)}`;
}

describe('watch gives the same answers as index: a workspace augmentation (BMO-237, S14)', () => {
  it('creating, deleting, rewriting and renaming an augmentation each re-resolve use.ts through the cascade; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-augment-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(
      join(fixture, 'src', 'mailer.ts'),
      'export interface Mailer { send(): void }\n',
    );
    await writeFile(join(fixture, 'src', 'use.ts'), S14_USE_TS);
    const w = await watched(fixture, { budget: WIDE });
    const ER = 'external external-root edges=0';
    const RU = 'unresolved receiver-unknown edges=0';
    const CREATE: Edit = {
      file: 'src/aug.ts',
      text: "import type { Mailer } from './mailer';\ndeclare module 'di-lib' { interface Registry { mailer: Mailer } }\n",
    };
    const DELETE: Edit = { file: 'src/aug.ts', deleted: true };
    const INERT: Edit = {
      file: 'src/aug.ts',
      text: 'export {};\ndeclare global { interface Console { log(x: number): void } }\n',
    };
    const LOG_RENAME: Edit = { file: 'src/aug.ts', swap: ['log(x', 'logx(x'] };
    const got: unknown[] = [['index', logAnswer(await w.memory.readAll())]];
    for (const [label, edit] of [
      ['carrying aug.ts created', CREATE],
      ['aug.ts deleted', DELETE],
      ['inert aug.ts naming log', INERT],
      ['log renamed', LOG_RENAME],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      const asked = await w.save(edit);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      got.push([label, asked, logAnswer(await w.memory.readAll()), await w.drift()]);
    }
    expect(got).toEqual([
      ['index', ER],
      ['carrying aug.ts created', ['src/aug.ts', 'src/use.ts'], RU, []],
      ['aug.ts deleted', ['src/use.ts'], ER, []],
      ['inert aug.ts naming log', ['src/use.ts'], RU, []],
      ['log renamed', ['src/use.ts'], ER, []],
    ]);
  }, 120_000);
});

// BMO-237, decision 428: the watch reads each source .d.ts for the augmentation channel alone, as
// index does. A created, changed, deleted or moved .d.ts re-runs the channel and re-resolves every
// held file, with no save of use.ts, and no node is ever minted for a .d.ts. use.ts's
// `console.log()` reads augmented('log'): a carrying block refuses it, an inert block naming `log`
// refuses it, one naming `log2` does not. The fake backend reports no native moves, so the move of
// step 7 is the delete and the create in one batch. Expected values by hand from the BMO-237 rule.
const D_CARRY =
  "import type { Mailer } from './mailer';\ndeclare module 'di-lib' { interface Registry { mailer: Mailer } }\n";
const D_INERT_LOG = 'export {};\ndeclare global { interface Console { log(x: number): void } }\n';

/** The file a node belongs to: its location's file, else a FILE node's path. */
function nodeFile(n: GraphPayload['nodes'][number]): unknown {
  const loc = readNodeLocation(n);
  if (loc.state === 'present') return loc.value.filePath;
  return n.type === 'FILE' ? n.data?.['path'] : undefined;
}

/** The ids of the nodes whose file is a .d.ts, or is one of `paths`, sorted. */
function nodesOf(g: GraphPayload, paths: readonly string[] = []): string[] {
  return g.nodes
    .filter((n) => {
      const file = nodeFile(n);
      return typeof file === 'string' && (file.endsWith('.d.ts') || paths.includes(file));
    })
    .map((n) => n.id)
    .toSorted(byText);
}

describe('watch gives the same answers as index: an ambient .d.ts (BMO-237, decision 428)', () => {
  it('creating, changing, renaming in, deleting and moving to a .d.ts each re-resolve use.ts; no node for a .d.ts; the store equals a fresh index', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cpg-augment-'));
    roots.push(fixture);
    await mkdir(join(fixture, 'src'));
    await writeFile(
      join(fixture, 'src', 'mailer.ts'),
      'export interface Mailer { send(): void }\n',
    );
    await writeFile(join(fixture, 'src', 'use.ts'), S14_USE_TS);
    const w = await watched(fixture, { budget: WIDE });
    const ER = 'external external-root edges=0';
    const RU = 'unresolved receiver-unknown edges=0';
    const state = async () => {
      const g = await w.memory.readAll();
      return [logAnswer(g), nodesOf(g), await w.drift()];
    };
    const got: unknown[] = [['index', ...(await state())]];
    const steps = async (list: readonly (readonly [string, readonly Edit[]])[]): Promise<void> => {
      for (const [label, edits] of list) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await w.save(...edits);
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        got.push([label, ...(await state())]);
      }
    };
    await steps([
      ['carrying aug.d.ts created', [{ file: 'src/aug.d.ts', text: D_CARRY }]],
      ['aug.d.ts now inert, naming log', [{ file: 'src/aug.d.ts', text: D_INERT_LOG }]],
      ['log renamed log2', [{ file: 'src/aug.d.ts', swap: ['log(x', 'log2(x'] }]],
      ['aug.d.ts deleted', [{ file: 'src/aug.d.ts', deleted: true }]],
      ['graph aug.ts created, naming log', [{ file: 'src/aug.ts', text: D_INERT_LOG }]],
      [
        'aug.ts moved to aug.d.ts',
        [
          { file: 'src/aug.ts', deleted: true },
          { file: 'src/aug.d.ts', text: D_INERT_LOG },
        ],
      ],
    ]);
    got.push(['after the move', nodesOf(await w.memory.readAll(), ['src/aug.ts', 'src/aug.d.ts'])]);
    await steps([
      [
        'aug.d.ts now a module with no block',
        [{ file: 'src/aug.d.ts', text: 'export interface Local { a: string }\n' }],
      ],
      ['aug.d.ts naming log again', [{ file: 'src/aug.d.ts', text: D_INERT_LOG }]],
      ['aug.d.ts deleted again', [{ file: 'src/aug.d.ts', deleted: true }]],
      ['types/aug.d.ts created, naming log', [{ file: 'src/types/aug.d.ts', text: D_INERT_LOG }]],
      ['directory src/types deleted', [{ file: 'src/types', deleted: true, dir: true }]],
    ]);
    expect(got).toEqual([
      ['index', ER, [], []],
      ['carrying aug.d.ts created', RU, [], []],
      ['aug.d.ts now inert, naming log', RU, [], []],
      ['log renamed log2', ER, [], []],
      ['aug.d.ts deleted', ER, [], []],
      ['graph aug.ts created, naming log', RU, [], []],
      ['aug.ts moved to aug.d.ts', RU, [], []],
      ['after the move', []],
      ['aug.d.ts now a module with no block', ER, [], []],
      ['aug.d.ts naming log again', RU, [], []],
      ['aug.d.ts deleted again', ER, [], []],
      ['types/aug.d.ts created, naming log', RU, [], []],
      ['directory src/types deleted', ER, [], []],
    ]);
  }, 240_000);
});

// ── BMO-258 (controller decisions 488 (f) and 489): the Python project files. Expected values by hand
// from projectPackagesOf's doc (what each text ships), FIND (python-path.ts), CASCADE
// (resolve-pass.ts step 4: what is shipped moved, so every held file with a ref site is asked) and
// C-WATCH INV-27 to INV-29. libs/core holds two packages, so nothing is shipped unless a text says it.
const WEB = 'apps/web/main.py';
const OTHER_PY = 'apps/other.py';
const CORE_TOML = 'libs/core/pyproject.toml';
const CORE_CFG = 'libs/core/setup.cfg';
const CORE_SETUP = 'libs/core/setup.py';
const ZETA = 'libs/core/zeta/__init__.py';
const UTIL = 'class Base:\n    def run(self):\n        return 1\n\n\ndef helper():\n    return 1\n';
const PROJECTS: Readonly<Record<string, string>> = {
  [WEB]:
    'from acme.util import Base, helper\n\n\nclass App(Base):\n    def go(self):\n        self.run()\n\n\nhelper()\n',
  [OTHER_PY]: 'import os\n',
  'libs/core/acme/__init__.py': '',
  'libs/core/acme/util.py': UTIL,
  [ZETA]: '',
};
const hatch = (name: string): string =>
  `[build-system]\nbuild-backend = "hatchling.build"\n\n[tool.hatch.build.targets.wheel]\npackages = ["${name}"]\n`;
/** main.py's edges into libs/core when acme is shipped. */
const INTO_CORE = [
  'CALLS `libs/core/acme/util.py`/Base#run().',
  'CALLS `libs/core/acme/util.py`/helper().',
  'IMPORTS `libs/core/acme/util.py`/Base#',
  'IMPORTS `libs/core/acme/util.py`/helper().',
  'INHERITS_FROM `libs/core/acme/util.py`/Base#',
  'LOADS `libs/core/acme/__init__.py`/',
  'LOADS `libs/core/acme/util.py`/',
];
const ALL_ASKED = [OTHER_PY, WEB];

async function projectTree(files: Readonly<Record<string, string>>): Promise<string> {
  const fixture = await mkdtemp(join(tmpdir(), 'cpg-cascade-fixture-'));
  roots.push(fixture);
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(join(fixture, path)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(fixture, path), text);
  }
  return fixture;
}
const intoCore = (g: GraphPayload): string[] => [
  ...new Set(
    g.edges
      .filter((e) => e.source.startsWith(`file:${WEB}:`) && e.target.startsWith('`libs/core/'))
      .map((e) => `${e.type} ${e.target}`)
      .toSorted(byText),
  ),
];

type ProjectStep = readonly [
  label: string,
  edits: readonly Edit[],
  linked: boolean,
  asked: readonly string[],
];
const { [ZETA]: _zeta, ...ONE_PACKAGE } = PROJECTS;
const PROJECT_STEPS: readonly (readonly [
  string,
  Readonly<Record<string, string>>,
  readonly ProjectStep[],
])[] = [
  [
    'pyproject.toml',
    PROJECTS,
    [
      ['created, shipping acme', [{ file: CORE_TOML, text: hatch('acme') }], true, ALL_ASKED],
      ['edited to ship zeta', [{ file: CORE_TOML, text: hatch('zeta') }], false, ALL_ASKED],
      ['edited back', [{ file: CORE_TOML, text: hatch('acme') }], true, ALL_ASKED],
      ['a comment', [{ file: CORE_TOML, text: `# x\n${hatch('acme')}` }], true, []],
      [
        'a line the reader leaves unread',
        [{ file: CORE_TOML, text: `${hatch('acme')}[tool.x]\nday = 1979-05-27\n` }],
        false,
        ALL_ASKED,
      ],
      ['edited back again', [{ file: CORE_TOML, text: hatch('acme') }], true, ALL_ASKED],
      ['deleted', [{ file: CORE_TOML, deleted: true }], false, ALL_ASKED],
      ['created again', [{ file: CORE_TOML, text: hatch('acme') }], true, ALL_ASKED],
      [
        'its directory deleted',
        [{ file: 'libs/core', deleted: true, dir: true }],
        false,
        ALL_ASKED,
      ],
    ],
  ],
  [
    'setup.cfg',
    PROJECTS,
    [
      ['created', [{ file: CORE_CFG, text: '[options]\npackages = acme\n' }], true, ALL_ASKED],
      ['edited', [{ file: CORE_CFG, text: '[options]\npackages = zeta\n' }], false, ALL_ASKED],
      ['edited back', [{ file: CORE_CFG, text: '[options]\npackages = acme\n' }], true, ALL_ASKED],
      ['deleted', [{ file: CORE_CFG, deleted: true }], false, ALL_ASKED],
    ],
  ],
  [
    'setup.py, and a package beside the only one',
    ONE_PACKAGE,
    [
      [
        'created',
        [{ file: CORE_SETUP, text: 'from setuptools import setup\n' }],
        true,
        [...ALL_ASKED, CORE_SETUP],
      ],
      ['edited', [{ file: CORE_SETUP, text: 'import setuptools\n' }], true, [CORE_SETUP]],
      ['a second package', [{ file: ZETA, text: '' }], false, [...ALL_ASKED, CORE_SETUP]],
      ['which goes', [{ file: ZETA, deleted: true }], true, [...ALL_ASKED, CORE_SETUP]],
      ['deleted', [{ file: CORE_SETUP, deleted: true }], false, ALL_ASKED],
    ],
  ],
];

describe('the Python project files of a watched workspace (BMO-258)', () => {
  it.each(PROJECT_STEPS)(
    '%s: each save links or unlinks the importer inside the save, as a fresh index does',
    async (_kind, files, steps) => {
      const w = await watched(await projectTree(files), { budget: WIDE });
      expect(intoCore(await w.memory.readAll())).toEqual([]);
      const got: unknown[] = [];
      for (const [label, edits] of steps) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const asked = await w.save(...edits);
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        got.push([label, intoCore(await w.memory.readAll()), asked, await w.drift()]);
      }
      expect(got).toEqual(
        steps.map(([label, , linked, asked]) => [label, linked ? INTO_CORE : [], asked, []]),
      );
    },
    120_000,
  );

  it.each(PROJECT_STEPS)(
    '%s at a budget of 0: the drain links and unlinks as a fresh index does',
    async (_kind, files, steps) => {
      const w = await watched(await projectTree(files), { budget: 0 });
      const got: unknown[] = [];
      for (const [label, edits] of steps) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await w.save(...edits);
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        await w.settle();
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        got.push([label, intoCore(await w.memory.readAll()), await w.drift()]);
      }
      expect(got).toEqual(steps.map(([label, , linked]) => [label, linked ? INTO_CORE : [], []]));
    },
    120_000,
  );

  it('the cascade names the project file as its origin', async () => {
    const w = await watched(await projectTree(PROJECTS), { budget: WIDE });
    const mark = w.snaps.length;
    await w.save({ file: CORE_CFG, text: '[options]\npackages = acme\n' });
    await w.settle();
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', ALL_ASKED, null, {}],
      ['cascade', [], [CORE_CFG], {}],
    ]);
  }, 60_000);

  it('a drain step after another save keeps the links into a shipped package', async () => {
    const files = { ...PROJECTS, [CORE_TOML]: hatch('acme') };
    const w = await watched(await projectTree(files), { budget: 0 });
    expect(intoCore(await w.memory.readAll())).toEqual(INTO_CORE);
    await w.save({ file: 'libs/core/acme/util.py', swap: ['def helper', 'def assist'] });
    await w.settle();
    expect(intoCore(await w.memory.readAll())).toEqual(
      INTO_CORE.filter((line) => !line.includes('helper')),
    );
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a setup.cfg the walk cannot read: its project ships nothing, though its pyproject.toml is read', async () => {
    const fixture = await projectTree({ ...ONE_PACKAGE, [CORE_TOML]: '[project]\nname = "x"\n' });
    expect(intoCore(await indexed(fixture))).toEqual(INTO_CORE);
    await writeFile(join(fixture, CORE_CFG), '[metadata]\nname = x\n');
    expect(intoCore(await indexed(fixture))).toEqual(INTO_CORE);
    await chmod(join(fixture, CORE_CFG), 0o000);
    expect(intoCore(await indexed(fixture))).toEqual([]);
  }, 60_000);

  // Step 4c: there on one side alone is a change, though both sides' text is undefined.
  it('a setup.cfg that appears and cannot be read unlinks the importer', async () => {
    const files = { ...ONE_PACKAGE, [CORE_TOML]: '[project]\nname = "x"\n' };
    const w = await watched(await projectTree(files), { budget: WIDE });
    expect(intoCore(await w.memory.readAll())).toEqual(INTO_CORE);
    await writeFile(join(w.root, CORE_CFG), Buffer.from([0xff]));
    await w.save({ file: CORE_CFG });
    expect(intoCore(await w.memory.readAll())).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // INV-27 with the projects in place: what is shipped stays, so the recorded reads alone decide.
  it('a module that appears in a shipped package re-resolves its importer alone', async () => {
    const files = {
      ...PROJECTS,
      [CORE_TOML]: hatch('acme'),
      [WEB]: 'from acme.more import helper\n\nhelper()\n',
    };
    const w = await watched(await projectTree(files), { budget: WIDE });
    const more = 'libs/core/acme/more.py';
    expect(await w.save({ file: more, text: 'def helper():\n    return 1\n' })).toEqual([WEB]);
    expect(intoCore(await w.memory.readAll())).toContain(`CALLS \`${more}\`/helper().`);
    expect(await w.save({ file: more, text: 'def helper():\n    return 2\n' })).toEqual([]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

// ── Decision 545 (loop 13, C-WATCH's decision 264 row as amended, INV-31, INV-33): an ambient .d.ts
// a batch creates, changes, deletes or moves is one of its ORIGINS, as a configuration path is, and so
// is each .d.ts that went with its directory. By hand: a change of what a .d.ts declares re-resolves
// every held file with a ref site (decision 428), here imp.ts and use.ts, so a budget of 0 marks both
// and drains them one per step, in path order. use.ts's `console.log()` is refused while some .d.ts
// declares Console's `log`, and external otherwise (BMO-237). ──
const G_DTS = 'types/g.d.ts';
const H_DTS = 'types/deep/h.d.ts';
const K_DTS = 'types/deep/k.d.ts';
const BESIDE_DTS = 'typesbeside/m.d.ts';
const A_DTS = 'ambient/a.d.ts';
const DEP = 'src/dep.ts';
const IMP = 'src/imp.ts';
const USE = 'src/use.ts';
const DEP_RENAME: Edit = { file: DEP, swap: ['function g(', 'function g2('] };
const NOTE = ['export {};\n', 'export {};\n// a note\n'] as const;
const CONSUMERS: Readonly<Record<string, string>> = {
  [DEP]: 'export function g(): number {\n  return 1;\n}\n',
  [IMP]: "import { g } from './dep';\n\nexport const h = (): number => g();\n",
  [USE]: S14_USE_TS,
};
const LOG_EXTERNAL = 'external external-root edges=0';
const LOG_REFUSED = 'unresolved receiver-unknown edges=0';

/** The events of a save that asked `asked` and left `left` stale for `origins`, the drain included. */
function drainedRows(
  asked: readonly string[],
  left: readonly string[],
  origins: readonly string[],
): Row[] {
  const reason = reasonOf(origins);
  const marked = staleMap(left, reason);
  if (left.length === 0) return [['live', asked, null, {}]];
  return [
    ['live', asked, null, marked],
    ['cascade', [], origins, marked],
    ...left.map((path, i): Row => [
      'cascade',
      [path],
      origins,
      staleMap(left.slice(i + 1), reason),
    ]),
  ];
}

type AmbientStep = readonly [
  label: string,
  edits: readonly Edit[],
  left: readonly string[],
  origins: readonly string[],
  answer: string,
];

async function runAmbient(files: Readonly<Record<string, string>>, steps: readonly AmbientStep[]) {
  const w = await watched(await projectTree(files), { budget: 0 });
  const got: unknown[] = [];
  for (const [label, edits] of steps) {
    const mark = w.snaps.length;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    await w.save(...edits);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    await w.settle();
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const answer = logAnswer(await w.memory.readAll());
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    got.push([label, await w.rowsFrom(mark), answer, await w.drift()]);
  }
  const want = steps.map(([label, , left, origins, answer]) => [
    label,
    drainedRows([], left, origins),
    answer,
    [],
  ]);
  return { got, want, warnings: w.warnings() };
}

describe('an ambient .d.ts is an origin of the files its save leaves stale (decision 545)', () => {
  it('a batch of .d.ts changes alone: each file is stale for the .d.ts, the drain makes it ready, nothing is refused', async () => {
    const both = [IMP, USE];
    const files = {
      ...CONSUMERS,
      [G_DTS]: D_INERT_LOG,
      'types/plain.d.ts': 'export interface Local { a: string }\n',
      [BESIDE_DTS]: D_INERT_LOG.replace('log', 'dir'),
    };
    const { got, want, warnings } = await runAmbient(files, [
      ['changed', [{ file: G_DTS, swap: ['log(x', 'log2(x'] }], both, [G_DTS], LOG_EXTERNAL],
      ['a note, which declares nothing', [{ file: G_DTS, swap: NOTE }], [], [], LOG_EXTERNAL],
      ['created', [{ file: H_DTS, text: D_INERT_LOG }], both, [H_DTS], LOG_REFUSED],
      [
        'renamed',
        [
          { file: H_DTS, deleted: true },
          { file: K_DTS, text: D_INERT_LOG },
        ],
        both,
        [H_DTS, K_DTS],
        LOG_REFUSED,
      ],
      // The session reports the directory alone, so the origins are the files the watch held a channel
      // of: not plain.d.ts, which augments nothing. typesbeside/m.d.ts only shares the prefix.
      [
        'gone with their directory',
        [{ file: 'types', deleted: true, dir: true }],
        both,
        [K_DTS, G_DTS],
        LOG_EXTERNAL,
      ],
      ['deleted', [{ file: BESIDE_DTS, deleted: true }], both, [BESIDE_DTS], LOG_EXTERNAL],
    ]);
    expect(got).toEqual(want);
    expect(warnings).toEqual([]);
  }, 60_000);

  it('a batch of a .d.ts and a .ts names both, in code-unit order', async () => {
    const files = { ...CONSUMERS, [A_DTS]: D_INERT_LOG };
    const { got, want, warnings } = await runAmbient(files, [
      [
        'both changed',
        [DEP_RENAME, { file: A_DTS, swap: ['log(x', 'log2(x'] }],
        [IMP, USE],
        [A_DTS, DEP],
        LOG_EXTERNAL,
      ],
      // The note changes no declaration, so dep.ts's export alone reaches a file: imp.ts.
      [
        'a note beside a rename',
        [DEP_RENAME, { file: A_DTS, swap: NOTE }],
        [IMP],
        [A_DTS, DEP],
        LOG_EXTERNAL,
      ],
      [
        // The text a.d.ts holds by now, so the session pairs the two as one move.
        'moved into the graph',
        [
          { file: A_DTS, deleted: true },
          {
            file: 'ambient/a.ts',
            text: D_INERT_LOG.replace('log(x', 'log2(x').replace(...NOTE),
          },
        ],
        [IMP, USE],
        [A_DTS, 'ambient/a.ts'],
        LOG_EXTERNAL,
      ],
    ]);
    expect(got).toEqual(want);
    expect(warnings).toEqual([]);
  }, 60_000);

  it("a save that resolves its whole cascade names the .d.ts as the cascade event's origin", async () => {
    const w = await watched(await projectTree({ ...CONSUMERS, [G_DTS]: D_INERT_LOG }), {
      budget: WIDE,
    });
    const mark = w.snaps.length;
    await w.save({ file: G_DTS, swap: ['log(x', 'log2(x'] });
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [IMP, USE], null, {}],
      ['cascade', [], [G_DTS], {}],
    ]);
  }, 60_000);
});

/**
 * The guard's warning: the batch, and the files it could not mark for an origin. Loop 13 decision
 * 559: its pass counts as failed, so it is those files' stale_reason.
 */
const unmarked = (batch: number, files: readonly string[]): string =>
  `resolve pass failed: batch ${String(batch)} left ${String(files.length)} file(s) unresolved and names no origin to mark them stale for (${files.join(', ')}); the next pass resolves every held file whole`;

describe('a file left unresolved with no origin is marked with the failure, never for no reason (decisions 545b, 559)', () => {
  it('the save warns with the batch and the files and counts its pass as failed; the drain resolves every held file', async () => {
    const w = await watched(await projectTree({ ...CONSUMERS, [G_DTS]: D_INERT_LOG }), {
      budget: 0,
    });
    const health = async (): Promise<string | undefined> =>
      (await w.verify()).checks.find((check) => check.id === 'resolution-health')?.state;
    const mark = w.snaps.length;
    const first = w.holdDrain();
    lost.origins = true;
    await w.save(DEP_RENAME);
    await first.engaged;
    // Batch 0 is the initial one.
    expect(w.warnings()).toEqual([unmarked(1, [IMP])]);
    const left = { [IMP]: unmarked(1, [IMP]) };
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [], left],
    ]);
    expect(await health()).toBe('fail');

    first.release();
    await w.settle();
    expect((await w.rowsFrom(mark)).slice(2)).toEqual([['cascade', [IMP, USE], [], {}]]);
    expect(await w.drift()).toEqual([]);
    expect(await health()).toBe('pass');

    // A batch that writes no code: its failure is on record all the same.
    const second = w.holdDrain();
    await w.save({ file: G_DTS, swap: ['log(x', 'log2(x'] });
    await second.engaged;
    expect(w.warnings()).toEqual([unmarked(1, [IMP]), unmarked(2, [IMP, USE])]);
    expect(await health()).toBe('fail');
    second.release();
    await w.settle();
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  // Post-implementation (survivor watch #7): the pass's own failure is the one warning and the reason.
  it('a pass that fails in such a batch says its own failure, once', async () => {
    const w = await watched(await projectTree(CONSUMERS), { budget: WIDE });
    const mark = w.snaps.length;
    lost.origins = true;
    w.breakSave();
    await w.save(DEP_RENAME);
    await w.settle();
    const left = { [IMP]: failure('open broke') };
    expect(await w.rowsFrom(mark)).toEqual([
      ['live', [], null, left],
      ['cascade', [], [], left],
      ['cascade', [IMP, USE], [], {}],
    ]);
    expect(w.warnings()).toEqual([failure('open broke')]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);

  it('a file already stale keeps its origins; the others are named and marked with the failure', async () => {
    const JMP = 'src/jmp.ts';
    const files = { ...CONSUMERS, [JMP]: CONSUMERS[IMP] ?? '', [G_DTS]: D_INERT_LOG };
    const w = await watched(await projectTree(files), { budget: 0 });
    // The first save marks imp.ts and jmp.ts; the second lands while the drain resolves imp.ts.
    const drain = w.holdAsk(IMP);
    await w.save(DEP_RENAME);
    await drain.engaged;
    lost.origins = true;
    const mark = w.snaps.length;
    const second = w.save({ file: G_DTS, swap: ['log(x', 'log2(x'] });
    await sleep(300);
    drain.release();
    await second;
    const rows = await w.rowsFrom(mark);
    const left = { [JMP]: reasonOf([DEP]), ...staleMap([IMP, USE], unmarked(2, [IMP, USE])) };
    expect(rows.find(([cause]) => cause === 'live')?.[3]).toEqual(left);
    // jmp.ts was marked, so the cascade event follows at once (INV-33; post-implementation: sabotage #14).
    expect(rows[rows.findIndex(([cause]) => cause === 'live') + 1]).toEqual([
      'cascade',
      [],
      [],
      left,
    ]);
    // Round two (review 4): one mark-stale for the three.
    const marked = w.snaps.slice(mark).filter((s) => s.event.cause === 'cascade');
    expect(marked.map((s) => s.event.write)).toContainEqual({
      nodesWritten: 3,
      edgesWritten: 0,
      statementCount: 1,
    });
    expect(w.warnings()).toEqual([unmarked(2, [IMP, USE])]);
    // The drain's next pass holds no batch, so it rewrites every file the save left (INV-28).
    await w.settle();
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});
