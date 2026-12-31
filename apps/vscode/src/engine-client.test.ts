// BMO-155 (sprint 71c, controller decisions 177b and 179): createWorkerEngine, the extension host's
// end of the engine worker. Expected values: createWorkerEngine's and hostWatchBackend's doc comments,
// engine-protocol.ts, C-CLI's watch ("resolves after closed, never rejects") and spike 68 Q3 (young 12,
// no old-space cap). A FakeWorker stands in for node:worker_threads' Worker and a stand-in for the
// host's watch backend; the loopback case puts the real serveEngine behind a MessageChannel; one case
// starts a real Worker whose entry throws.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel, Worker, type ResourceLimits } from 'node:worker_threads';
import {
  EngineError,
  engineFailureOf,
  type EngineConfig,
  type EngineSession,
  type IndexConfig,
  type IndexReport,
  type RescanTrigger,
  type StoreTarget,
  type WatchEvent,
  type WatchRequest,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWorkerEngine,
  ENGINE_RESOURCE_LIMITS,
  type EngineWorker,
  type EngineWorkerConstructor,
} from './engine-client';
import type {
  FromWorker,
  HostEngine,
  RawWatchEvent,
  ToWorker,
  WatchBackend,
  WatchCapabilities,
} from './engine-protocol';
import { serveEngine } from './engine-server';

const ENTRY = '/install/apps/vscode/dist/engine-worker.js';
const CONFIG: EngineConfig = {
  version: '9.8.7',
  consumers: { inspect: false, store: 'memory', vscode: true },
  runtimeDir: '/install/grammars',
};
const ASKED: StoreTarget = { host: 'example.test', port: 7001, graph: 'asked' };
const OPENED: StoreTarget = { host: '127.0.0.1', port: 6382, graph: 'opened' };
const SCOPE: IndexConfig = { root: '/w', include: ['**/*.py'], exclude: ['.git'] };
const WATCH: WatchRequest['config'] = { root: '/w', trailingMs: 40, ceilingMs: 400 };
const PAYLOAD: GraphPayload = {
  seq: 3,
  nodes: [{ id: 'file:a.py', type: 'FILE', data: { path: 'a.py' } }],
  edges: [{ source: 'dir:.', target: 'file:a.py', type: 'HAS_ENTRY' }],
};
const REPORT: IndexReport = {
  root: '/w',
  walk: {
    filesSeen: 3,
    filesIndexed: 1,
    filesExcluded: 1,
    filesUnsupported: 1,
    filesTooLarge: 0,
    filesFailed: 0,
  },
  files: [],
  nodesWritten: 5,
  edgesWritten: 4,
  durationMs: 12.5,
  dryRun: false,
  interrupted: false,
  warnings: [
    'no extractor for typescript (C-PARSE Q2: parseable, not extractable): FILE tier only',
  ],
  target: null,
  consumers: ['memory'],
  // BMO-160 1a R3: IndexReport.python is always present; no Python target here.
  python: {
    targets: [],
    newerSyntax: [],
    floorUnknown: [],
    validity: { state: 'off', releases: [] },
  },
  unreadable: [],
};
const READY: WatchEvent = {
  kind: 'ready',
  seq: 0,
  at: 11,
  root: '/w',
  report: REPORT,
  graphSeq: 0,
};
const WARNING: WatchEvent = { kind: 'warning', seq: 1, at: 21, message: 'one python file failed' };
const CLOSED: WatchEvent = { kind: 'closed', seq: 2, at: 34, reason: 'signal' };
const FAILURE = { kind: 'engine-rejected', message: 'the store refused' } as const;
const STOPPED = 'the engine worker was stopped';
/** The host backend's capabilities (create's `watch`), and a subscription's, which differ. */
const CAPS: WatchCapabilities = {
  id: 'parcel',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: false,
  honoursIgnore: 'advisory',
  pathCase: 'sensitive',
};
const SUB_CAPS: WatchCapabilities = { ...CAPS, id: 'parcel-sub' };
const E1: RawWatchEvent = { kind: 'created', path: '/w/a.py', entry: 'file', observedAt: 11 };

/** One subscribe on the host's backend: its root and listener, and how many times it was closed. */
interface Subscription {
  readonly root: string;
  readonly onEvents: (events: readonly RawWatchEvent[]) => void;
  closes: number;
}

/** The host's watch backend: every subscribe resolves with SUB_CAPS, every close at once. */
function hostBackend(): { backend: WatchBackend; subscriptions: Subscription[] } {
  const subscriptions: Subscription[] = [];
  const backend: WatchBackend = {
    capabilities: CAPS,
    subscribe(root, onEvents) {
      const entry: Subscription = { root, onEvents, closes: 0 };
      subscriptions.push(entry);
      return Promise.resolve({
        capabilities: SUB_CAPS,
        close: () => {
          entry.closes += 1;
          return Promise.resolve();
        },
      });
    },
  };
  return { backend, subscriptions };
}

/** What EngineWorker.on takes, one tuple per event, so the listener narrows by its event. */
type On =
  | [event: 'message', listener: (message: FromWorker) => void]
  | [event: 'error' | 'messageerror', listener: (error: Error) => void]
  | [event: 'exit', listener: (code: number) => void];

/** A stand-in for node:worker_threads' Worker: what it was made with, sent, and asked to do. */
class FakeWorker implements EngineWorker {
  readonly posted: ToWorker[] = [];
  terminated = 0;
  private readonly messages: ((message: FromWorker) => void)[] = [];
  private readonly errors: [string, (error: Error) => void][] = [];
  private readonly exits: ((code: number) => void)[] = [];

  constructor(
    readonly filename: string,
    readonly options: {
      readonly resourceLimits: ResourceLimits;
      readonly execArgv: readonly string[];
    },
  ) {
    made.push(this);
  }

  postMessage(message: ToWorker): void {
    this.posted.push(structuredClone(message));
  }

  on(...[event, listener]: On): this {
    if (event === 'message') this.messages.push(listener);
    else if (event === 'exit') this.exits.push(listener);
    else this.errors.push([event, listener]);
    return this;
  }

  /** As node does: the exit comes later. */
  terminate(): Promise<number> {
    this.terminated += 1;
    setImmediate(() => this.exit(1));
    return Promise.resolve(1);
  }

  answer(message: FromWorker): void {
    const copy = structuredClone(message);
    for (const listener of this.messages) listener(copy);
  }

  error(event: 'error' | 'messageerror', error: Error): void {
    for (const [name, listener] of this.errors) if (name === event) listener(error);
  }

  exit(code: number): void {
    for (const listener of this.exits) listener(code);
  }
}

const made: FakeWorker[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  made.length = 0;
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** A new engine on a FakeWorker, that worker, and the host backend it was given. */
function fake(host = hostBackend(), ty: { failed?: string } = {}) {
  const said: string[] = [];
  const engine = createWorkerEngine(CONFIG, {
    Worker: FakeWorker,
    entry: ENTRY,
    backend: host.backend,
    say: (line) => said.push(line),
    ty,
  });
  const worker = made.at(-1);
  if (worker === undefined) throw new Error('no worker was made');
  return { engine, worker, subscriptions: host.subscriptions, said, ty };
}

/** connect, answered with OPENED. */
async function connected(engine: HostEngine, worker: FakeWorker): Promise<EngineSession> {
  const connecting = engine.connect(ASKED, { readOnly: false });
  const asked = worker.posted.at(-1);
  if (asked?.type !== 'connect') throw new Error('connect posted nothing');
  worker.answer({ type: 'connected', id: asked.id, target: OPENED });
  return connecting;
}

/** A watch whose events are recorded, and whether it has resolved. */
function watched(engine: HostEngine, request: WatchRequest, signal = new AbortController().signal) {
  const events: WatchEvent[] = [];
  const state = { ended: false };
  const done = engine
    .watch(request, (event) => events.push(event), signal)
    .then(() => {
      state.ended = true;
    });
  return { events, state, done };
}

const reasonOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

describe('createWorkerEngine: the worker', () => {
  it('is made at once from the entry with a 12 MB young generation and none of the host process flags; create comes first', () => {
    expect(ENGINE_RESOURCE_LIMITS).toStrictEqual({ maxYoungGenerationSizeMb: 12 });
    const { worker } = fake();
    expect([made.length, worker.filename, worker.options]).toStrictEqual([
      1,
      ENTRY,
      // F5 starts the host with --inspect-brk: a worker that inherits it waits for ever for a debugger.
      { resourceLimits: { maxYoungGenerationSizeMb: 12 }, execArgv: [] },
    ]);
    expect(worker.posted).toStrictEqual([{ type: 'create', config: CONFIG, watch: CAPS }]);
    fake();
    expect(made).toHaveLength(2);
  });
});

// Sprint 15D: the worker finds ty and may download it. Its lines go to the extension's log, and a failed
// download is remembered for the host's life, since each watch has a worker of its own.
describe('createWorkerEngine: ty', () => {
  it("the worker's say goes to say, as it is, and to nobody else", () => {
    const { worker, said } = fake();
    worker.answer({ type: 'say', line: 'downloading ty' });
    expect(said).toEqual(['downloading ty']);
    expect(worker.posted).toHaveLength(1);
  });

  it('create names no failure until there is one', () => {
    expect(fake().worker.posted[0]).toStrictEqual({ type: 'create', config: CONFIG, watch: CAPS });
  });

  it("a worker's ty-failed is told to the next worker's create", () => {
    const { worker, ty } = fake();
    worker.answer({ type: 'ty-failed', why: 'its download failed: offline' });
    const next = fake(hostBackend(), ty);
    expect(next.worker.posted[0]).toMatchObject({
      type: 'create',
      tyFailed: 'its download failed: offline',
    });
  });
});

describe('createWorkerEngine: calls', () => {
  // Sprint 15D: what the engine port takes is not dropped on the way to the worker.
  it('connect posts rebuild as it was given', () => {
    const { engine, worker } = fake();
    void reasonOf(engine.connect(ASKED, { readOnly: false, rebuild: true }));
    expect(worker.posted.at(-1)).toStrictEqual({
      type: 'connect',
      id: 1,
      target: ASKED,
      readOnly: false,
      rebuild: true,
    });
  });

  it('connect, inspect and close are messages; ids count from 1; the session has the answered target', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    expect(session.target).toStrictEqual(OPENED);
    const reading = engine.inspect(session, SCOPE);
    worker.answer({ type: 'inspected', id: 2, payload: PAYLOAD });
    expect(await reading).toStrictEqual(PAYLOAD);
    const closing = session.close();
    await tick();
    expect(worker.terminated).toBe(0);
    worker.answer({ type: 'done', id: 3 });
    await closing;
    expect(worker.posted).toStrictEqual([
      { type: 'create', config: CONFIG, watch: CAPS },
      { type: 'connect', id: 1, target: ASKED, readOnly: false },
      { type: 'inspect', id: 2, session: 1, config: SCOPE },
      { type: 'close', id: 3, session: 1 },
    ]);
    expect(worker.terminated).toBe(1);
  });

  it('a failed answer rejects with the error it carries: an EngineError stays one', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const reading = reasonOf(engine.inspect(session, SCOPE));
    const stack = 'EngineError: the store refused\n    at worker (engine-worker.js:9:9)';
    worker.answer({
      type: 'failed',
      id: 2,
      error: { name: 'EngineError', message: FAILURE.message, stack, fields: { failure: FAILURE } },
    });
    const error = await reading;
    expect(error).toBeInstanceOf(EngineError);
    expect(engineFailureOf(error)).toStrictEqual(FAILURE);
    expect(error).toMatchObject({ message: FAILURE.message, stack });
    expect(worker.terminated).toBe(0);
  });

  it('a session it did not make is refused with a TypeError, and nothing is posted', async () => {
    const { engine, worker } = fake();
    const foreign: EngineSession = { target: OPENED, close: () => Promise.resolve() };
    expect(await reasonOf(engine.inspect(foreign, SCOPE))).toBeInstanceOf(TypeError);
    // Round two (review): watch too, and a session another engine made.
    const watching = engine.watch(
      { config: WATCH, session: foreign },
      () => {},
      new AbortController().signal,
    );
    expect(await reasonOf(watching)).toBeInstanceOf(TypeError);
    const other = fake();
    const theirs = await connected(other.engine, other.worker);
    expect(await reasonOf(engine.inspect(theirs, SCOPE))).toBeInstanceOf(TypeError);
    expect([worker.posted.length, other.worker.posted.length]).toEqual([1, 2]);
  });

  it('the worker ends when no session is open and no connect is pending, after a close or a failed connect', async () => {
    const { engine, worker } = fake();
    const first = await connected(engine, worker);
    const second = engine.connect(ASKED, { readOnly: true });
    const closing = first.close();
    worker.answer({ type: 'done', id: 3 });
    await closing;
    await tick();
    expect(worker.terminated).toBe(0);
    worker.answer({ type: 'connected', id: 2, target: OPENED });
    const third = engine.connect(ASKED, { readOnly: false });
    const failure = { name: 'Error', message: 'refused', fields: {} };
    worker.answer({ type: 'failed', id: 4, error: failure });
    expect(await reasonOf(third)).toMatchObject({ message: 'refused' });
    expect(worker.terminated).toBe(0);
    const closingSecond = reasonOf((await second).close());
    worker.answer({
      type: 'failed',
      id: 5,
      error: { name: 'Error', message: 'stuck', fields: {} },
    });
    expect(await closingSecond).toMatchObject({ message: 'stuck' });
    expect(worker.terminated).toBe(1);
    // Ended: later calls fail with its message at once, and nothing more is posted.
    const posted = worker.posted.length;
    expect(await reasonOf(engine.connect(ASKED, { readOnly: false }))).toMatchObject({
      message: STOPPED,
    });
    await tick();
    expect(worker.posted).toHaveLength(posted);
  });

  it('two sessions open, or two connects pending: one ending is not enough (round two, review)', async () => {
    const { engine, worker } = fake();
    const one = await connected(engine, worker);
    const two = await connected(engine, worker);
    const closingOne = one.close();
    worker.answer({ type: 'done', id: 3 });
    await closingOne;
    await tick();
    expect(worker.terminated).toBe(0);
    const closingTwo = two.close();
    const refused = reasonOf(engine.connect(ASKED, { readOnly: false }));
    const later = engine.connect(ASKED, { readOnly: true });
    worker.answer({ type: 'done', id: 4 });
    await closingTwo;
    worker.answer({ type: 'failed', id: 5, error: { name: 'Error', message: 'no', fields: {} } });
    expect(await refused).toMatchObject({ message: 'no' });
    await tick();
    expect(worker.terminated).toBe(0);
    worker.answer({ type: 'connected', id: 6, target: OPENED });
    const three = await later;
    const reading = reasonOf(engine.inspect(three, SCOPE));
    const watch = watched(engine, { config: WATCH, session: three });
    const closingThree = three.close();
    // A session is named by its own connect's id; readOnly is posted as given.
    expect(worker.posted.slice(1)).toStrictEqual([
      { type: 'connect', id: 1, target: ASKED, readOnly: false },
      { type: 'connect', id: 2, target: ASKED, readOnly: false },
      { type: 'close', id: 3, session: 1 },
      { type: 'close', id: 4, session: 2 },
      { type: 'connect', id: 5, target: ASKED, readOnly: false },
      { type: 'connect', id: 6, target: ASKED, readOnly: true },
      { type: 'inspect', id: 7, session: 6, config: SCOPE },
      { type: 'watch', id: 8, session: 6, config: WATCH, rescan: false },
      { type: 'close', id: 9, session: 6 },
    ]);
    worker.answer({ type: 'done', id: 9 });
    await closingThree;
    expect(worker.terminated).toBe(1);
    expect(await reading).toHaveProperty('message', STOPPED);
    await watch.done;
  });

  it('a connect that fails with no session open ends the worker', async () => {
    const { engine, worker } = fake();
    const connecting = reasonOf(engine.connect(ASKED, { readOnly: false }));
    worker.answer({ type: 'failed', id: 1, error: { name: 'Error', message: 'no', fields: {} } });
    expect(await connecting).toMatchObject({ message: 'no' });
    expect(worker.terminated).toBe(1);
    // Round two (review): the engine ended with the stop, not with the exit that follows it.
    await tick();
    expect(await reasonOf(engine.connect(ASKED, { readOnly: false }))).toHaveProperty(
      'message',
      STOPPED,
    );
  });
});

describe('createWorkerEngine: watch', () => {
  it('posts the request; each event of its own, in order; resolves on done, after them', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const watch = watched(engine, { config: WATCH, session });
    expect(worker.posted.at(-1)).toStrictEqual({
      type: 'watch',
      id: 2,
      session: 1,
      config: WATCH,
      rescan: false,
    });
    worker.answer({ type: 'event', id: 2, event: READY });
    worker.answer({ type: 'event', id: 9, event: CLOSED });
    worker.answer({ type: 'event', id: 2, event: WARNING });
    await tick();
    expect([watch.events, watch.state.ended]).toEqual([[READY, WARNING], false]);
    worker.answer({ type: 'done', id: 2 });
    await watch.done;
    expect(watch.events).toEqual([READY, WARNING]);
  });

  it('a failed answer rejects the watch, which then drops its rescan listeners and its abort', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const removed: string[] = [];
    const rescan: RescanTrigger = { subscribe: () => () => removed.push('gone') };
    const stop = new AbortController();
    const watching = reasonOf(
      engine.watch({ config: WATCH, session, rescan }, () => {}, stop.signal),
    );
    worker.answer({ type: 'subscribe', id: 2, listener: 1 });
    worker.answer({ type: 'failed', id: 2, error: { name: 'Error', message: 'lost', fields: {} } });
    expect(await watching).toMatchObject({ message: 'lost' });
    // Round two (review): the end of the watch, by failed too.
    expect(removed).toEqual(['gone']);
    const posted = worker.posted.length;
    stop.abort();
    expect(worker.posted).toHaveLength(posted);
  });

  it('its signal posts abort once, at once when it has aborted already; none after the watch ends', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const stop = new AbortController();
    const first = watched(engine, { config: WATCH, session }, stop.signal);
    stop.abort();
    stop.signal.dispatchEvent(new Event('abort'));
    worker.answer({ type: 'event', id: 2, event: CLOSED });
    worker.answer({ type: 'done', id: 2 });
    await first.done;
    const gone = new AbortController();
    gone.abort();
    watched(engine, { config: WATCH, session }, gone.signal);
    const later = new AbortController();
    const third = watched(engine, { config: WATCH, session }, later.signal);
    worker.answer({ type: 'done', id: 4 });
    await third.done;
    later.abort();
    expect(worker.posted.slice(2)).toStrictEqual([
      { type: 'watch', id: 2, session: 1, config: WATCH, rescan: false },
      { type: 'abort', id: 2 },
      { type: 'watch', id: 3, session: 1, config: WATCH, rescan: false },
      { type: 'abort', id: 3 },
      { type: 'watch', id: 4, session: 1, config: WATCH, rescan: false },
    ]);
  });

  it("rescan follows the engine's subscriptions on the request's trigger, and the end drops the rest", async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const fire = new Map<number, () => void>();
    const removed: number[] = [];
    const rescan: RescanTrigger = {
      subscribe: (listener) => {
        const n = fire.size + 1;
        fire.set(n, listener);
        return () => {
          removed.push(n);
        };
      },
    };
    const watch = watched(engine, { config: WATCH, session, rescan });
    expect(worker.posted.at(-1)).toMatchObject({ type: 'watch', id: 2, rescan: true });
    expect(fire.size).toBe(0);
    worker.answer({ type: 'subscribe', id: 2, listener: 5 });
    worker.answer({ type: 'subscribe', id: 2, listener: 8 });
    fire.get(2)?.();
    fire.get(1)?.();
    expect(worker.posted.slice(-2)).toStrictEqual([
      { type: 'rescan', id: 2, listener: 8 },
      { type: 'rescan', id: 2, listener: 5 },
    ]);
    worker.answer({ type: 'unsubscribe', id: 2, listener: 5 });
    expect(removed).toEqual([1]);
    worker.answer({ type: 'done', id: 2 });
    await watch.done;
    expect(removed).toEqual([1, 2]);
  });
});

describe('createWorkerEngine: the watch backend on this thread (decision 179)', () => {
  it("the worker's backend messages reach the host's backend; its answers and events go back to that worker alone", async () => {
    const host = hostBackend();
    const one = fake(host);
    const two = fake(host);
    one.worker.answer({ type: 'backend-subscribe', sub: 1, root: '/w' });
    await tick();
    expect(host.subscriptions.map(({ root }) => root)).toEqual(['/w']);
    expect(one.worker.posted.slice(1)).toStrictEqual([
      { type: 'backend-subscribed', sub: 1, capabilities: SUB_CAPS },
    ]);
    host.subscriptions[0]?.onEvents([E1]);
    expect(one.worker.posted.at(-1)).toStrictEqual({
      type: 'backend-events',
      sub: 1,
      events: [E1],
    });
    one.worker.answer({ type: 'backend-close', sub: 1 });
    await tick();
    expect(one.worker.posted.at(-1)).toStrictEqual({ type: 'backend-closed', sub: 1 });
    expect(host.subscriptions[0]?.closes).toBe(1);
    expect(two.worker.posted).toStrictEqual([{ type: 'create', config: CONFIG, watch: CAPS }]);
    expect([one.worker.terminated, two.worker.terminated]).toEqual([0, 0]);
  });

  it('a worker that ends unasked has the subscriptions it left open closed by the client, and nothing more is posted to it', async () => {
    const ends: ((worker: FakeWorker) => void)[] = [
      (worker) => worker.error('error', new Error('boom')),
      (worker) => worker.exit(9),
      (worker) => worker.error('messageerror', new Error('could not deserialize')),
    ];
    for (const end of ends) {
      const { worker, subscriptions } = fake();
      worker.answer({ type: 'backend-subscribe', sub: 1, root: '/w' });
      worker.answer({ type: 'backend-subscribe', sub: 2, root: '/v' });
      await tick();
      worker.answer({ type: 'backend-close', sub: 2 });
      await tick();
      const posted = worker.posted.length;
      end(worker);
      await tick();
      expect(subscriptions.map(({ closes }) => closes)).toEqual([1, 1]);
      subscriptions[0]?.onEvents([E1]);
      worker.answer({ type: 'backend-subscribe', sub: 3, root: '/u' });
      await tick();
      expect([subscriptions.length, worker.posted.length]).toEqual([2, posted]);
    }
  });

  it('the stop after the last close ends it too: a subscription the worker left open is closed', async () => {
    const { engine, worker, subscriptions } = fake();
    const session = await connected(engine, worker);
    worker.answer({ type: 'backend-subscribe', sub: 1, root: '/w' });
    await tick();
    const closing = session.close();
    await tick();
    expect(subscriptions[0]?.closes).toBe(0);
    worker.answer({ type: 'done', id: 2 });
    await closing;
    await tick();
    expect([worker.terminated, subscriptions[0]?.closes]).toEqual([1, 1]);
  });
});

describe('createWorkerEngine: the worker ends unasked (no hang)', () => {
  it('an error event: pending and later calls fail with it; a watch says error then closed and resolves', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(4242);
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const removed: string[] = [];
    const rescan: RescanTrigger = { subscribe: () => () => removed.push('gone') };
    const watch = watched(engine, { config: WATCH, session, rescan });
    worker.answer({ type: 'event', id: 2, event: READY });
    worker.answer({ type: 'subscribe', id: 2, listener: 1 });
    const reading = reasonOf(engine.inspect(session, SCOPE));
    const connecting = reasonOf(engine.connect(ASKED, { readOnly: false }));
    worker.error(
      'error',
      new Error('Worker terminated due to reaching memory limit: JS heap out of memory'),
    );
    worker.exit(1);
    const message =
      'the engine worker stopped: Worker terminated due to reaching memory limit: JS heap out of memory';
    await watch.done;
    expect(watch.events).toStrictEqual([
      READY,
      { kind: 'error', seq: 1, at: 4242, error: { kind: 'engine-rejected', message } },
      { kind: 'closed', seq: 2, at: 4242, reason: 'error' },
    ]);
    expect(removed).toEqual(['gone']);
    for (const reason of [await reading, await connecting]) {
      expect(reason).toBeInstanceOf(Error);
      expect(reason).toHaveProperty('message', message);
    }
    const posted = worker.posted.length;
    await session.close();
    const later = watched(engine, { config: WATCH, session });
    await later.done;
    expect(later.events).toStrictEqual([
      { kind: 'error', seq: 0, at: 4242, error: { kind: 'engine-rejected', message } },
      { kind: 'closed', seq: 1, at: 4242, reason: 'error' },
    ]);
    expect(await reasonOf(engine.inspect(session, SCOPE))).toHaveProperty('message', message);
    expect(worker.posted).toHaveLength(posted);
  });

  it('a close pending when the worker ends resolves (round two, review)', async () => {
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    let settled = 'pending';
    const closing = session.close().then(
      () => {
        settled = 'resolved';
      },
      () => {
        settled = 'rejected';
      },
    );
    expect(worker.posted.at(-1)).toStrictEqual({ type: 'close', id: 2, session: 1 });
    worker.error('error', new Error('boom'));
    await closing;
    expect(settled).toBe('resolved');
  });

  it('an exit with no error before it: exited with its code, 0 too', async () => {
    for (const code of [3, 0]) {
      const { engine, worker } = fake();
      const connecting = reasonOf(engine.connect(ASKED, { readOnly: false }));
      worker.exit(code);
      expect(await connecting).toHaveProperty(
        'message',
        `the engine worker exited with code ${String(code)}`,
      );
    }
  });

  it('a messageerror: stopped with its message, and the worker is terminated', async () => {
    const { engine, worker } = fake();
    const connecting = reasonOf(engine.connect(ASKED, { readOnly: false }));
    worker.error('messageerror', new Error('could not deserialize'));
    expect(await connecting).toHaveProperty(
      'message',
      'the engine worker stopped: could not deserialize',
    );
    expect(worker.terminated).toBe(1);
  });

  it('a watch still running when the last session closes ends with the stop', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(77);
    const { engine, worker } = fake();
    const session = await connected(engine, worker);
    const watch = watched(engine, { config: WATCH, session });
    const closing = session.close();
    worker.answer({ type: 'done', id: 3 });
    await closing;
    await watch.done;
    expect(watch.events).toStrictEqual([
      { kind: 'error', seq: 0, at: 77, error: { kind: 'engine-rejected', message: STOPPED } },
      { kind: 'closed', seq: 1, at: 77, reason: 'error' },
    ]);
    await tick();
    expect(watch.events).toHaveLength(2);
  });

  it('a real Worker whose entry throws: connect rejects with what it threw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-client-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const entry = join(dir, 'throws.js');
    writeFileSync(entry, "throw new Error('no engine here');\n");
    const engine = createWorkerEngine(CONFIG, {
      Worker,
      entry,
      backend: hostBackend().backend,
      say: () => {},
      ty: {},
    });
    const reason = await reasonOf(engine.connect(ASKED, { readOnly: false }));
    expect(reason).toHaveProperty('message', 'the engine worker stopped: no engine here');
  });
});

/** A Worker whose other end is the real serveEngine on a MessageChannel, serving `create`. */
function loopback(
  create: (config: EngineConfig, backend: WatchBackend) => HostEngine,
): EngineWorkerConstructor {
  return class implements EngineWorker {
    private readonly channel = new MessageChannel();
    private readonly exits: ((code: number) => void)[] = [];

    constructor() {
      const { port1, port2 } = this.channel;
      serveEngine(port2, create);
      cleanups.push(() => {
        port1.close();
        port2.close();
      });
    }

    postMessage(message: ToWorker): void {
      this.channel.port1.postMessage(message);
    }

    on(...[event, listener]: On): this {
      if (event === 'message') this.channel.port1.on('message', listener);
      else if (event === 'exit') this.exits.push(listener);
      return this;
    }

    terminate(): Promise<number> {
      this.channel.port1.close();
      for (const exit of this.exits) setImmediate(() => exit(1));
      return Promise.resolve(1);
    }
  };
}

describe('createWorkerEngine with serveEngine (loopback)', () => {
  it('a watch through the proxy to the host backend: its events, rescan and abort; inspect; an EngineError; close', async () => {
    const heard: string[] = [];
    let signalOf: AbortSignal | undefined;
    let proxy: WatchBackend | undefined;
    const engineSide = (_config: EngineConfig, backend: WatchBackend): HostEngine => {
      proxy = backend;
      return {
        connect: (target) =>
          Promise.resolve({
            target: { ...target, graph: 'opened' },
            close: () => Promise.resolve(),
          }),
        inspect: () => Promise.reject(new EngineError(FAILURE)),
        watch: async (request, onEvent, signal) => {
          signalOf = signal;
          request.rescan?.subscribe(() => heard.push('rescan'));
          const subscription = await backend.subscribe(request.config.root, (events) => {
            const message = events.map(({ kind, path }) => `${kind} ${path}`).join(', ');
            onEvent({ kind: 'warning', seq: 1, at: 21, message });
          });
          heard.push(`subscribed ${subscription.capabilities.id}`);
          onEvent(READY);
          await new Promise((resolve) => {
            signal.addEventListener('abort', resolve, { once: true });
          });
          await subscription.close();
          onEvent(CLOSED);
        },
      };
    };
    const host = hostBackend();
    const engine = createWorkerEngine(CONFIG, {
      Worker: loopback(engineSide),
      entry: ENTRY,
      backend: host.backend,
      say: () => {},
      ty: {},
    });
    const session = await engine.connect(ASKED, { readOnly: false });
    expect(session.target).toStrictEqual({ ...ASKED, graph: 'opened' });
    expect(proxy?.capabilities).toStrictEqual(CAPS);
    let fire: (() => void) | undefined;
    const rescan: RescanTrigger = {
      subscribe: (listener) => {
        fire = listener;
        return () => {};
      },
    };
    const stop = new AbortController();
    const watch = watched(engine, { config: WATCH, session, rescan }, stop.signal);
    await vi.waitFor(() => expect(watch.events).toStrictEqual([READY]));
    expect(host.subscriptions.map(({ root }) => root)).toEqual(['/w']);
    expect(heard).toEqual(['subscribed parcel-sub']);
    host.subscriptions[0]?.onEvents([E1]);
    await vi.waitFor(() => expect(watch.events).toHaveLength(2));
    expect(watch.events[1]).toStrictEqual({
      kind: 'warning',
      seq: 1,
      at: 21,
      message: 'created /w/a.py',
    });
    fire?.();
    await vi.waitFor(() => expect(heard).toEqual(['subscribed parcel-sub', 'rescan']));
    stop.abort();
    await watch.done;
    expect([watch.events.at(-1), signalOf?.aborted, host.subscriptions[0]?.closes]).toStrictEqual([
      CLOSED,
      true,
      1,
    ]);
    const error = await reasonOf(engine.inspect(session, SCOPE));
    expect(engineFailureOf(error)).toStrictEqual(FAILURE);
    await session.close();
  });
});
