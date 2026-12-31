// BMO-155 (sprint 71b, controller decisions 177b and 179): serveEngine, the engine worker's side of
// the protocol, and the worker half of the watch backend proxy. Expected values: serveEngine's doc
// comment and engine-protocol.ts. The host's end is a real MessageChannel port, so every message
// crosses by structured clone as it does between threads.

import { MessageChannel, type MessagePort } from 'node:worker_threads';
import {
  EngineError,
  engineFailureOf,
  type EngineConfig,
  type EngineSession,
  type IndexConfig,
  type StoreTarget,
  type WatchEvent,
  type WatchRequest,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  FromWorker,
  HostEngine,
  RawWatchEvent,
  ToWorker,
  WatchBackend,
  WatchCapabilities,
  WatchError,
} from './engine-protocol';
import { serveEngine } from './engine-server';

const CONFIG: EngineConfig = {
  version: '9.8.7',
  consumers: { inspect: false, store: 'memory', vscode: true },
  grammarDir: '/install/grammars',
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
const WARNING: WatchEvent = { kind: 'warning', seq: 1, at: 21, message: 'one python file failed' };
const CLOSED: WatchEvent = { kind: 'closed', seq: 2, at: 34, reason: 'signal' };
const FAILURE = { kind: 'engine-rejected', message: 'the store refused' } as const;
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
const SUB_CAPS: WatchCapabilities = { ...CAPS, id: 'parcel-sub', honoursIgnore: 'none' };
const E1: RawWatchEvent = { kind: 'created', path: '/w/a.py', entry: 'file', observedAt: 11 };
const E2: RawWatchEvent = { kind: 'changed', path: '/v/b.py', entry: 'file', observedAt: 12 };
const E3: RawWatchEvent = { kind: 'deleted', path: '/w/c', entry: 'directory', observedAt: 13 };
/** A WatchError with no path and no cause: its wire form is itself. */
const OVERFLOW = {
  code: 'overflow',
  message: 'overflow: the kernel queue overflowed',
  fatal: false,
  rescanRequired: true,
} as const satisfies WatchError;

const ports: MessagePort[] = [];
afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

interface Watching {
  readonly request: WatchRequest;
  readonly onEvent: (event: WatchEvent) => void;
  readonly signal: AbortSignal;
  readonly end: () => void;
  readonly fail: (thrown: unknown) => void;
}

/** A HostEngine that records every call; every session it opens has the target OPENED. */
function standIn(over: Partial<HostEngine> = {}) {
  const made: EngineConfig[] = [];
  const connects: [StoreTarget, Parameters<HostEngine['connect']>[1]][] = [];
  const inspects: [EngineSession, IndexConfig][] = [];
  const watches: Watching[] = [];
  const sessions: EngineSession[] = [];
  const closed: EngineSession[] = [];
  const backends: WatchBackend[] = [];
  const create = (config: EngineConfig, backend: WatchBackend): HostEngine => {
    made.push(config);
    backends.push(backend);
    return {
      connect: (target, opts) => {
        connects.push([target, opts]);
        const session: EngineSession = {
          target: OPENED,
          close: () => {
            closed.push(session);
            return Promise.resolve();
          },
        };
        sessions.push(session);
        return Promise.resolve(session);
      },
      inspect: (session, scope) => {
        inspects.push([session, scope]);
        return Promise.resolve(PAYLOAD);
      },
      watch: (request, onEvent, signal) =>
        new Promise<void>((end, fail) => {
          watches.push({ request, onEvent, signal, end: () => end(), fail });
        }),
      ...over,
    };
  };
  return { create, made, connects, inspects, watches, sessions, closed, backends };
}

/** The host's end of a channel `serveEngine` serves: `next()` is the worker's next message. */
function channel(create: Parameters<typeof serveEngine>[1]) {
  const { port1, port2 } = new MessageChannel();
  ports.push(port1, port2);
  serveEngine(port2, create);
  const queue: FromWorker[] = [];
  const waiting: ((message: FromWorker) => void)[] = [];
  port1.on('message', (message: FromWorker) => {
    const take = waiting.shift();
    if (take === undefined) queue.push(message);
    else take(message);
  });
  return {
    send: (message: ToWorker): void => port1.postMessage(message),
    next: (): Promise<FromWorker> => {
      const head = queue.shift();
      return head === undefined
        ? new Promise((resolve) => {
            waiting.push(resolve);
          })
        : Promise.resolve(head);
    },
  };
}

/** create, then connect as call `id`. */
async function opened(
  create: (config: EngineConfig, backend: WatchBackend) => HostEngine,
  id: number,
) {
  const c = channel(create);
  c.send({ type: 'create', config: CONFIG, watch: CAPS });
  c.send({ type: 'connect', id, target: ASKED, readOnly: false });
  expect(await c.next()).toStrictEqual({ type: 'connected', id, target: OPENED });
  return c;
}

/** The listener number of a `subscribe` or `unsubscribe` message. */
function listenerOf(message: FromWorker): number {
  if (message.type !== 'subscribe' && message.type !== 'unsubscribe')
    throw new Error(`not a subscription: ${message.type}`);
  return message.listener;
}

describe('serveEngine: create and connect', () => {
  it('makes the engine once with the config; connect answers with the target its session has', async () => {
    const engine = standIn();
    const c = channel(engine.create);
    c.send({ type: 'create', config: CONFIG, watch: CAPS });
    c.send({ type: 'connect', id: 7, target: ASKED, readOnly: false });
    expect(await c.next()).toStrictEqual({ type: 'connected', id: 7, target: OPENED });
    c.send({ type: 'connect', id: 4, target: ASKED, readOnly: true });
    expect(await c.next()).toStrictEqual({ type: 'connected', id: 4, target: OPENED });
    expect([engine.made, engine.connects]).toEqual([
      [CONFIG],
      [
        [ASKED, { readOnly: false }],
        [ASKED, { readOnly: true }],
      ],
    ]);
  });

  it('connect with rebuild asks the engine for it (sprint 15D)', async () => {
    const engine = standIn();
    const c = channel(engine.create);
    c.send({ type: 'create', config: CONFIG, watch: CAPS });
    c.send({ type: 'connect', id: 7, target: ASKED, readOnly: false, rebuild: true });
    await c.next();
    expect(engine.connects).toEqual([[ASKED, { readOnly: false, rebuild: true }]]);
  });

  it('a second create makes nothing: the first engine keeps serving its sessions (sabotage #40)', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    c.send({ type: 'create', config: { ...CONFIG, version: '0.0.1' }, watch: SUB_CAPS });
    c.send({ type: 'inspect', id: 2, session: 1, config: SCOPE });
    expect(await c.next()).toStrictEqual({ type: 'inspected', id: 2, payload: PAYLOAD });
    expect([engine.made, engine.backends.map(({ capabilities }) => capabilities)]).toEqual([
      [CONFIG],
      [CAPS],
    ]);
  });

  it('when create throws, every call fails with what it threw, and create is not asked again', async () => {
    let asked = 0;
    const thrown = new EngineError(FAILURE);
    const c = channel(() => {
      asked += 1;
      throw thrown;
    });
    c.send({ type: 'create', config: CONFIG, watch: CAPS });
    c.send({ type: 'connect', id: 1, target: ASKED, readOnly: false });
    c.send({ type: 'inspect', id: 2, session: 1, config: SCOPE });
    // Round two (review): close and watch too, which need no engine to find a session.
    c.send({ type: 'close', id: 3, session: 1 });
    c.send({ type: 'watch', id: 4, session: 1, config: WATCH, rescan: false });
    const error = { name: 'EngineError', message: FAILURE.message, stack: thrown.stack };
    for (const id of [1, 2, 3, 4])
      expect(await c.next()).toStrictEqual({
        type: 'failed',
        id,
        error: { ...error, fields: { failure: FAILURE } },
      });
    expect(asked).toBe(1);
  });
});

// Sprint 15D: what the worker's search for ty hears of the host, and tells it.
describe('serveEngine: ty', () => {
  it("create gets the host's earlier failure, or none; what it says and why it failed are posted", async () => {
    const seen: (string | undefined)[] = [];
    const ask = (tyFailed?: string) => {
      const c = channel((config, backend, ty) => {
        seen.push(ty.failed);
        ty.say('downloading ty');
        ty.onFailed('its download failed: offline');
        return standIn().create(config, backend);
      });
      c.send({
        type: 'create',
        config: CONFIG,
        watch: CAPS,
        ...(tyFailed === undefined ? {} : { tyFailed }),
      });
      return c;
    };
    const c = ask();
    expect([await c.next(), await c.next()]).toStrictEqual([
      { type: 'say', line: 'downloading ty' },
      { type: 'ty-failed', why: 'its download failed: offline' },
    ]);
    await ask('it failed before').next();
    expect(seen).toEqual([undefined, 'it failed before']);
  });
});

describe('serveEngine: sessions', () => {
  it('inspect reads the session its connect opened; close closes it, and then it is not open', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 3);
    c.send({ type: 'connect', id: 9, target: ASKED, readOnly: false });
    expect(await c.next()).toStrictEqual({ type: 'connected', id: 9, target: OPENED });
    const [first, second] = engine.sessions;
    c.send({ type: 'inspect', id: 4, session: 3, config: SCOPE });
    expect(await c.next()).toStrictEqual({ type: 'inspected', id: 4, payload: PAYLOAD });
    expect(engine.inspects).toEqual([[first, SCOPE]]);
    expect(engine.inspects[0]?.[0]).toBe(first);
    c.send({ type: 'close', id: 5, session: 3 });
    expect(await c.next()).toStrictEqual({ type: 'done', id: 5 });
    expect(engine.closed).toHaveLength(1);
    expect(engine.closed[0]).toBe(first);
    c.send({ type: 'inspect', id: 6, session: 3, config: SCOPE });
    expect(await c.next()).toMatchObject({
      type: 'failed',
      id: 6,
      error: { name: 'Error', message: 'no open engine session 3' },
    });
    c.send({ type: 'inspect', id: 8, session: 9, config: SCOPE });
    expect(await c.next()).toStrictEqual({ type: 'inspected', id: 8, payload: PAYLOAD });
    expect(engine.inspects.map(([session]) => session === second)).toEqual([false, true]);
  });

  it('a call on a session never opened fails, and the engine is not called', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    c.send({ type: 'watch', id: 2, session: 5, config: WATCH, rescan: false });
    c.send({ type: 'inspect', id: 3, session: 5, config: SCOPE });
    c.send({ type: 'close', id: 4, session: 5 });
    const answers = [await c.next(), await c.next(), await c.next()];
    expect(answers).toMatchObject([2, 3, 4].map((id) => ({ type: 'failed', id })));
    for (const answer of answers)
      expect(answer).toMatchObject({ error: { message: 'no open engine session 5' } });
    expect([engine.watches, engine.inspects, engine.closed]).toEqual([[], [], []]);
  });
});

describe('serveEngine: watch', () => {
  it('each event in order, then done; the request is the config and the session, with no trigger', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 3);
    c.send({ type: 'watch', id: 10, session: 3, config: WATCH, rescan: false });
    await vi.waitFor(() => expect(engine.watches).toHaveLength(1));
    const [watching] = engine.watches;
    if (watching === undefined) throw new Error('no watch');
    expect(watching.request.config).toEqual(WATCH);
    expect(watching.request.session).toBe(engine.sessions[0]);
    expect(['rescan' in watching.request, watching.signal.aborted]).toEqual([false, false]);
    watching.onEvent(WARNING);
    watching.onEvent(CLOSED);
    watching.end();
    expect(await c.next()).toStrictEqual({ type: 'event', id: 10, event: WARNING });
    expect(await c.next()).toStrictEqual({ type: 'event', id: 10, event: CLOSED });
    expect(await c.next()).toStrictEqual({ type: 'done', id: 10 });
  });

  it('abort aborts the signal of the watch it names, and no other', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 3);
    c.send({ type: 'watch', id: 10, session: 3, config: WATCH, rescan: false });
    c.send({ type: 'watch', id: 11, session: 3, config: WATCH, rescan: false });
    await vi.waitFor(() => expect(engine.watches).toHaveLength(2));
    const [first, second] = engine.watches;
    if (first === undefined || second === undefined) throw new Error('no watches');
    c.send({ type: 'abort', id: 11 });
    await vi.waitFor(() => expect(second.signal.aborted).toBe(true));
    expect(first.signal.aborted).toBe(false);
    second.onEvent(CLOSED);
    second.end();
    expect(await c.next()).toStrictEqual({ type: 'event', id: 11, event: CLOSED });
    expect(await c.next()).toStrictEqual({ type: 'done', id: 11 });
    // An abort for a watch that has ended does nothing, and the channel goes on.
    c.send({ type: 'abort', id: 11 });
    c.send({ type: 'inspect', id: 12, session: 3, config: SCOPE });
    expect(await c.next()).toStrictEqual({ type: 'inspected', id: 12, payload: PAYLOAD });
    expect(first.signal.aborted).toBe(false);
  });

  it('rescan: each subscription is posted, a rescan calls the listener it names, a removed one hears nothing', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 3);
    c.send({ type: 'watch', id: 10, session: 3, config: WATCH, rescan: true });
    await vi.waitFor(() => expect(engine.watches).toHaveLength(1));
    const trigger = engine.watches[0]?.request.rescan;
    if (trigger === undefined) throw new Error('the request has no trigger');
    const heard: string[] = [];
    const dropA = trigger.subscribe(() => heard.push('a'));
    trigger.subscribe(() => heard.push('b'));
    const [subA, subB] = [await c.next(), await c.next()];
    expect([subA, subB]).toMatchObject([
      { type: 'subscribe', id: 10 },
      { type: 'subscribe', id: 10 },
    ]);
    const [a, b] = [listenerOf(subA), listenerOf(subB)];
    expect(a).not.toBe(b);
    // Round two (review): each listener is heard by its own number, a's before it is dropped too.
    c.send({ type: 'rescan', id: 10, listener: b });
    c.send({ type: 'rescan', id: 10, listener: a });
    await vi.waitFor(() => expect(heard).toEqual(['b', 'a']));
    dropA();
    expect(await c.next()).toStrictEqual({ type: 'unsubscribe', id: 10, listener: a });
    c.send({ type: 'rescan', id: 10, listener: a });
    c.send({ type: 'rescan', id: 10, listener: b });
    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(2));
    expect(heard).toEqual(['b', 'a', 'b']);
    // Listener numbers are unique per engine: another watch's subscription takes a new one.
    c.send({ type: 'watch', id: 11, session: 3, config: WATCH, rescan: true });
    await vi.waitFor(() => expect(engine.watches).toHaveLength(2));
    engine.watches[1]?.request.rescan?.subscribe(() => heard.push('c'));
    const subC = await c.next();
    expect(subC).toMatchObject({ type: 'subscribe', id: 11 });
    expect([a, b]).not.toContain(listenerOf(subC));
    c.send({ type: 'rescan', id: 11, listener: listenerOf(subC) });
    await vi.waitFor(() => expect(heard).toEqual(['b', 'a', 'b', 'c']));
  });
});

describe('serveEngine: failures', () => {
  it('a rejection or a throw is failed, with the error as data', async () => {
    const refused = new EngineError(FAILURE);
    const broken = new TypeError('no graph');
    const engine = standIn({
      inspect: () => {
        throw broken;
      },
    });
    const c = await opened(engine.create, 3);
    c.send({ type: 'inspect', id: 4, session: 3, config: SCOPE });
    expect(await c.next()).toStrictEqual({
      type: 'failed',
      id: 4,
      error: { name: 'TypeError', message: 'no graph', stack: broken.stack, fields: {} },
    });
    c.send({ type: 'watch', id: 5, session: 3, config: WATCH, rescan: false });
    c.send({ type: 'watch', id: 6, session: 3, config: WATCH, rescan: false });
    await vi.waitFor(() => expect(engine.watches).toHaveLength(2));
    engine.watches[0]?.fail(refused);
    expect(await c.next()).toStrictEqual({
      type: 'failed',
      id: 5,
      error: {
        name: 'EngineError',
        message: FAILURE.message,
        stack: refused.stack,
        fields: { failure: FAILURE },
      },
    });
    engine.watches[1]?.fail('stuck');
    expect(await c.next()).toStrictEqual({
      type: 'failed',
      id: 6,
      error: { name: 'Error', message: 'stuck', fields: {} },
    });
  });

  it('a connect that rejects is failed and opens no session', async () => {
    const thrown = new EngineError(FAILURE);
    const engine = standIn({ connect: () => Promise.reject(thrown) });
    const c = channel(engine.create);
    c.send({ type: 'create', config: CONFIG, watch: CAPS });
    c.send({ type: 'connect', id: 2, target: ASKED, readOnly: false });
    expect(await c.next()).toMatchObject({ type: 'failed', id: 2, error: { name: 'EngineError' } });
    c.send({ type: 'inspect', id: 3, session: 2, config: SCOPE });
    expect(await c.next()).toMatchObject({
      type: 'failed',
      id: 3,
      error: { message: 'no open engine session 2' },
    });
    expect(engine.inspects).toEqual([]);
  });

  it('a session close that rejects is failed with what it threw (round two, review)', async () => {
    const thrown = new EngineError(FAILURE);
    const engine = standIn({
      connect: () => Promise.resolve({ target: OPENED, close: () => Promise.reject(thrown) }),
    });
    const c = await opened(engine.create, 3);
    c.send({ type: 'close', id: 4, session: 3 });
    expect(await c.next()).toStrictEqual({
      type: 'failed',
      id: 4,
      error: {
        name: 'EngineError',
        message: FAILURE.message,
        stack: thrown.stack,
        fields: { failure: FAILURE },
      },
    });
  });
});

/** The proxy create was given: the one engine's backend. */
function backendOf(engine: { readonly backends: readonly WatchBackend[] }): WatchBackend {
  const [backend, ...more] = engine.backends;
  if (backend === undefined || more.length > 0) throw new Error('not one backend');
  return backend;
}

/** The subscription number of a `backend-subscribe` message. */
function subOf(message: FromWorker): number {
  if (message.type !== 'backend-subscribe')
    throw new Error(`not backend-subscribe: ${message.type}`);
  return message.sub;
}

/** A round trip through the worker: every message sent before it has been handled. */
async function settle(c: ReturnType<typeof channel>, id: number): Promise<void> {
  c.send({ type: 'inspect', id, session: 1, config: SCOPE });
  expect(await c.next()).toStrictEqual({ type: 'inspected', id, payload: PAYLOAD });
}

describe('serveEngine: the watch backend proxy (decision 179)', () => {
  it('create gets the proxy, whose capabilities are the host backend’s', async () => {
    const engine = standIn();
    await opened(engine.create, 1);
    expect(backendOf(engine).capabilities).toStrictEqual(CAPS);
  });

  it('subscribe posts backend-subscribe, ignore only when given; numbers count from 1; each answer resolves its own', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const backend = backendOf(engine);
    const first = backend.subscribe('/w', () => undefined, { ignore: ['.git', 'node_modules'] });
    expect(await c.next()).toStrictEqual({
      type: 'backend-subscribe',
      sub: 1,
      root: '/w',
      ignore: ['.git', 'node_modules'],
    });
    const second = backend.subscribe('/v', () => undefined);
    expect(await c.next()).toStrictEqual({ type: 'backend-subscribe', sub: 2, root: '/v' });
    void backend.subscribe('/u', () => undefined, { onError: () => undefined });
    expect(await c.next()).toStrictEqual({ type: 'backend-subscribe', sub: 3, root: '/u' });
    c.send({ type: 'backend-subscribed', sub: 2, capabilities: SUB_CAPS });
    expect((await second).capabilities).toStrictEqual(SUB_CAPS);
    c.send({ type: 'backend-subscribed', sub: 1, capabilities: CAPS });
    expect((await first).capabilities).toStrictEqual(CAPS);
  });

  it('backend-refused rejects that subscribe with fromWireError of its error; that number then hears nothing', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const heard: (readonly RawWatchEvent[])[] = [];
    const errors: WatchError[] = [];
    const refused = backendOf(engine).subscribe('/gone', (events) => heard.push(events), {
      onError: (error) => errors.push(error),
    });
    const sub = subOf(await c.next());
    c.send({
      type: 'backend-refused',
      sub,
      error: {
        name: 'EngineError',
        message: FAILURE.message,
        stack: 'EngineError: the store refused\n    at host (h.js:1:1)',
        fields: { failure: FAILURE },
      },
    });
    const error: unknown = await refused.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect(engineFailureOf(error)).toStrictEqual(FAILURE);
    expect(error instanceof Error ? [error.name, error.message, error.stack] : []).toEqual([
      'EngineError',
      FAILURE.message,
      'EngineError: the store refused\n    at host (h.js:1:1)',
    ]);
    // Round two (review): a refused number was never subscribed.
    c.send({ type: 'backend-events', sub, events: [E1] });
    c.send({ type: 'backend-error', sub, error: OVERFLOW });
    await settle(c, 2);
    expect([heard, errors]).toEqual([[], []]);
  });

  it('subscription numbers count from 1 for each engine (round two, review)', async () => {
    const one = standIn();
    const two = standIn();
    const c1 = await opened(one.create, 1);
    const c2 = await opened(two.create, 1);
    void backendOf(one).subscribe('/w', () => undefined);
    expect(subOf(await c1.next())).toBe(1);
    void backendOf(two).subscribe('/v', () => undefined);
    expect(subOf(await c2.next())).toBe(1);
    void backendOf(one).subscribe('/u', () => undefined);
    expect(subOf(await c1.next())).toBe(2);
  });

  it('events and errors reach the subscription they name, in order; another number reaches nothing', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const backend = backendOf(engine);
    const heard: [string, readonly RawWatchEvent[]][] = [];
    const errors: WatchError[] = [];
    const a = backend.subscribe('/w', (events) => heard.push(['a', events]), {
      onError: (error) => errors.push(error),
    });
    const b = backend.subscribe('/v', (events) => heard.push(['b', events]));
    const [subA, subB] = [subOf(await c.next()), subOf(await c.next())];
    c.send({ type: 'backend-subscribed', sub: subA, capabilities: CAPS });
    c.send({ type: 'backend-subscribed', sub: subB, capabilities: CAPS });
    await Promise.all([a, b]);
    c.send({ type: 'backend-events', sub: subA, events: [E1] });
    c.send({ type: 'backend-events', sub: subB, events: [E2] });
    c.send({ type: 'backend-events', sub: 9, events: [E3] });
    c.send({ type: 'backend-events', sub: subA, events: [E2, E3] });
    c.send({
      type: 'backend-error',
      sub: subA,
      error: { ...OVERFLOW, cause: { name: 'Error', message: 'queue full', fields: {} } },
    });
    // b has no onError, and 9 is no subscription: both are dropped, and the worker goes on.
    c.send({ type: 'backend-error', sub: subB, error: OVERFLOW });
    c.send({ type: 'backend-error', sub: 9, error: OVERFLOW });
    await settle(c, 2);
    expect(heard).toEqual([
      ['a', [E1]],
      ['b', [E2]],
      ['a', [E2, E3]],
    ]);
    expect(errors).toHaveLength(1);
    const [only] = errors;
    if (only === undefined) throw new Error('no error');
    const { cause, ...fields } = only;
    expect(fields).toStrictEqual(OVERFLOW);
    expect(cause instanceof Error ? cause.message : cause).toBe('queue full');
  });

  it('close posts backend-close once and settles on backend-closed; after close, nothing is heard', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const heard: (readonly RawWatchEvent[])[] = [];
    const errors: WatchError[] = [];
    const subscribing = backendOf(engine).subscribe('/w', (events) => heard.push(events), {
      onError: (error) => errors.push(error),
    });
    const sub = subOf(await c.next());
    c.send({ type: 'backend-subscribed', sub, capabilities: CAPS });
    const subscription = await subscribing;
    let settled = 0;
    const closing = subscription.close();
    void closing.then(() => {
      settled += 1;
    });
    expect(await c.next()).toStrictEqual({ type: 'backend-close', sub });
    const again = subscription.close();
    expect(again).toBe(closing);
    c.send({ type: 'backend-events', sub, events: [E1] });
    c.send({ type: 'backend-error', sub, error: OVERFLOW });
    await settle(c, 2);
    expect(settled).toBe(0);
    c.send({ type: 'backend-closed', sub });
    await again;
    expect([settled, heard, errors]).toEqual([1, [], []]);
    // The second close posted nothing: the next message is this inspect's answer.
    await settle(c, 3);
  });

  it('a close whose answer carries an error rejects with it, and so does a later close', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const subscribing = backendOf(engine).subscribe('/w', () => undefined);
    const sub = subOf(await c.next());
    c.send({ type: 'backend-subscribed', sub, capabilities: CAPS });
    const subscription = await subscribing;
    const closing = subscription.close();
    expect(await c.next()).toStrictEqual({ type: 'backend-close', sub });
    c.send({
      type: 'backend-closed',
      sub,
      error: { name: 'WatcherError', message: 'unsubscribe failed', fields: { code: 'EBADF' } },
    });
    const error: unknown = await closing.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(
      error instanceof Error
        ? [error.name, error.message, Object.getOwnPropertyDescriptor(error, 'code')?.value]
        : [],
    ).toEqual(['WatcherError', 'unsubscribe failed', 'EBADF']);
    const later = subscription.close();
    expect(later).toBe(closing);
    await expect(later).rejects.toBe(error);
    await settle(c, 2);
  });

  it('each close settles on its own backend-closed; closing one leaves the other heard (round two, review)', async () => {
    const engine = standIn();
    const c = await opened(engine.create, 1);
    const backend = backendOf(engine);
    const heard: [string, readonly RawWatchEvent[]][] = [];
    const a = backend.subscribe('/w', (events) => heard.push(['a', events]));
    const b = backend.subscribe('/v', (events) => heard.push(['b', events]));
    const [subA, subB] = [subOf(await c.next()), subOf(await c.next())];
    c.send({ type: 'backend-subscribed', sub: subA, capabilities: CAPS });
    c.send({ type: 'backend-subscribed', sub: subB, capabilities: CAPS });
    const [subscriptionA, subscriptionB] = await Promise.all([a, b]);
    const settled: string[] = [];
    const closingA = subscriptionA.close().then(() => settled.push('a'));
    expect(await c.next()).toStrictEqual({ type: 'backend-close', sub: subA });
    c.send({ type: 'backend-events', sub: subB, events: [E2] });
    c.send({ type: 'backend-events', sub: subA, events: [E1] });
    await settle(c, 2);
    expect(heard).toEqual([['b', [E2]]]);
    const closingB = subscriptionB.close().then(() => settled.push('b'));
    expect(await c.next()).toStrictEqual({ type: 'backend-close', sub: subB });
    c.send({ type: 'backend-closed', sub: subB });
    await closingB;
    await settle(c, 3);
    expect(settled).toEqual(['b']);
    c.send({ type: 'backend-closed', sub: subA });
    await closingA;
    expect(settled).toEqual(['b', 'a']);
  });
});
