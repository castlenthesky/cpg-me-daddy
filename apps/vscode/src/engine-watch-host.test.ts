// BMO-155 (sprint 71c, controller decision 179): hostWatchBackend, the host's half of the watch
// backend proxy. Expected values: hostWatchBackend's doc comment and engine-protocol.ts (the wire
// forms come from its toWireError and toWireWatchError contracts, written out here as literals). The
// backend is a stand-in whose subscribes and closes settle when a test says so.

import { describe, expect, it } from 'vitest';
import type {
  FromWorker,
  RawWatchEvent,
  ToWorker,
  WatchBackend,
  WatchCapabilities,
  WatchError,
} from './engine-protocol';
import { hostWatchBackend } from './engine-watch-host';

/** The backend's own capabilities, and a subscription's, which differ. */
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
const E2: RawWatchEvent = { kind: 'changed', path: '/w/b.py', entry: 'file', observedAt: 12 };
const BADF = 'Error: Bad file descriptor\n    at parcel (watcher.js:1:1)';

/** One `backend.subscribe` call: what it was given, and how to settle it and its close. */
interface Asked {
  readonly root: string;
  readonly onEvents: (events: readonly RawWatchEvent[]) => void;
  readonly options: Parameters<WatchBackend['subscribe']>[2];
  readonly resolve: (capabilities: WatchCapabilities) => void;
  readonly reject: (thrown: unknown) => void;
  /** How many times its subscription's close() was called. */
  closes: number;
  /** Settle the latest close(). */
  closed?: { resolve: () => void; reject: (thrown: unknown) => void };
}

/** A backend whose subscribes and closes wait for the test; `throws` makes subscribe throw. */
function standIn(throws?: unknown) {
  const asked: Asked[] = [];
  const backend: WatchBackend = {
    capabilities: CAPS,
    subscribe(root, onEvents, options) {
      if (throws !== undefined) throw throws;
      return new Promise((resolve, reject) => {
        const entry: Asked = {
          root,
          onEvents,
          options,
          closes: 0,
          resolve: (capabilities) => {
            resolve({
              capabilities,
              close: () => {
                entry.closes += 1;
                return new Promise<void>((done, fail) => {
                  entry.closed = { resolve: done, reject: fail };
                });
              },
            });
          },
          reject,
        };
        asked.push(entry);
      });
    },
  };
  return { backend, asked };
}

/** A host on a stand-in backend, and what it posted. */
function host(throws?: unknown) {
  const { backend, asked } = standIn(throws);
  const posted: ToWorker[] = [];
  const watchHost = hostWatchBackend(backend, (message) => posted.push(structuredClone(message)));
  const at = (index: number): Asked => {
    const entry = asked[index];
    if (entry === undefined) throw new Error(`no subscribe ${String(index)}`);
    return entry;
  };
  return { watchHost, asked, at, posted };
}

const flush = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const subscribe = (sub: number, root: string, ignore?: readonly string[]): FromWorker => ({
  type: 'backend-subscribe',
  sub,
  root,
  ...(ignore === undefined ? {} : { ignore }),
});
const close = (sub: number): FromWorker => ({ type: 'backend-close', sub });

/** A host with subscription `sub` open on `root` (subscribe resolved with SUB_CAPS), answered. */
async function open(h: ReturnType<typeof host>, sub: number, root = '/w'): Promise<Asked> {
  h.watchHost.hear(subscribe(sub, root));
  const entry = h.asked.at(-1);
  if (entry === undefined) throw new Error('subscribe was not called');
  entry.resolve(SUB_CAPS);
  await flush();
  return entry;
}

describe('hostWatchBackend: subscribe', () => {
  it('subscribes root with onError, and ignore only when given; each answer is posted when its subscribe resolves', async () => {
    const h = host();
    expect(h.watchHost.hear(subscribe(1, '/w'))).toBe(true);
    expect(h.watchHost.hear(subscribe(2, '/v', ['.git', 'dist/**']))).toBe(true);
    expect(h.asked.map(({ root }) => root)).toEqual(['/w', '/v']);
    expect(Object.keys(h.at(0).options ?? {})).toEqual(['onError']);
    expect(typeof h.at(0).options?.onError).toBe('function');
    expect(Object.keys(h.at(1).options ?? {}).toSorted()).toEqual(['ignore', 'onError']);
    expect(h.at(1).options?.ignore).toEqual(['.git', 'dist/**']);
    await flush();
    expect(h.posted).toEqual([]);
    h.at(1).resolve(SUB_CAPS);
    await flush();
    expect(h.posted).toStrictEqual([
      { type: 'backend-subscribed', sub: 2, capabilities: SUB_CAPS },
    ]);
    h.at(0).resolve(CAPS);
    await flush();
    expect(h.posted.slice(1)).toStrictEqual([
      { type: 'backend-subscribed', sub: 1, capabilities: CAPS },
    ]);
  });

  it('a subscribe that rejects is refused with toWireError of what it threw', async () => {
    const h = host();
    h.watchHost.hear(subscribe(3, '/gone'));
    const thrown = Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
    thrown.stack = BADF;
    h.at(0).reject(thrown);
    await flush();
    expect(h.posted).toStrictEqual([
      {
        type: 'backend-refused',
        sub: 3,
        error: {
          name: 'Error',
          message: 'Bad file descriptor',
          stack: BADF,
          fields: { code: 'EBADF' },
        },
      },
    ]);
  });

  it('a subscribe that throws is refused too', async () => {
    const h = host('no watcher here');
    expect(h.watchHost.hear(subscribe(1, '/w'))).toBe(true);
    await flush();
    expect(h.posted).toStrictEqual([
      {
        type: 'backend-refused',
        sub: 1,
        error: { name: 'Error', message: 'no watcher here', fields: {} },
      },
    ]);
  });
});

describe('hostWatchBackend: an open subscription', () => {
  it('posts its events and errors, for its own number, in order, until its close is asked', async () => {
    const h = host();
    const a = await open(h, 1, '/w');
    const b = await open(h, 2, '/v');
    h.posted.length = 0;
    const cause = Object.assign(new Error('inotify limit'), { code: 'ENOSPC' });
    cause.stack = 'Error: inotify limit\n    at parcel (watcher.js:2:2)';
    const error: WatchError = {
      code: 'overflow',
      message: 'overflow: the kernel queue overflowed',
      fatal: false,
      rescanRequired: true,
      path: '/w/deep',
      cause,
    };
    a.onEvents([E1, E2]);
    b.onEvents([E2]);
    a.options?.onError?.(error);
    expect(h.posted).toStrictEqual([
      { type: 'backend-events', sub: 1, events: [E1, E2] },
      { type: 'backend-events', sub: 2, events: [E2] },
      {
        type: 'backend-error',
        sub: 1,
        error: {
          code: 'overflow',
          message: 'overflow: the kernel queue overflowed',
          fatal: false,
          rescanRequired: true,
          path: '/w/deep',
          cause: {
            name: 'Error',
            message: 'inotify limit',
            stack: 'Error: inotify limit\n    at parcel (watcher.js:2:2)',
            fields: { code: 'ENOSPC' },
          },
        },
      },
    ]);
    h.watchHost.hear(close(1));
    a.onEvents([E1]);
    a.options?.onError?.(error);
    b.onEvents([E1]);
    expect(h.posted.slice(3)).toStrictEqual([{ type: 'backend-events', sub: 2, events: [E1] }]);
  });
});

describe('hostWatchBackend: close', () => {
  it('closes the subscription, then answers once that close resolves', async () => {
    const h = host();
    const a = await open(h, 1);
    h.posted.length = 0;
    expect(h.watchHost.hear(close(1))).toBe(true);
    expect(a.closes).toBe(1);
    await flush();
    expect(h.posted).toEqual([]);
    a.closed?.resolve();
    await flush();
    expect(h.posted).toStrictEqual([{ type: 'backend-closed', sub: 1 }]);
  });

  it('a close that rejects is answered with toWireError of what it threw', async () => {
    const h = host();
    const a = await open(h, 4);
    h.posted.length = 0;
    h.watchHost.hear(close(4));
    const thrown = Object.assign(new Error('unsubscribe failed'), { code: 'EBADF' });
    thrown.stack = BADF;
    a.closed?.reject(thrown);
    await flush();
    expect(h.posted).toStrictEqual([
      {
        type: 'backend-closed',
        sub: 4,
        error: {
          name: 'Error',
          message: 'unsubscribe failed',
          stack: BADF,
          fields: { code: 'EBADF' },
        },
      },
    ]);
  });

  it('a number with no open subscription is answered at once: never subscribed, or closed already', async () => {
    const h = host();
    const a = await open(h, 1);
    h.watchHost.hear(close(1));
    a.closed?.resolve();
    await flush();
    h.posted.length = 0;
    h.watchHost.hear(close(9));
    h.watchHost.hear(close(1));
    await flush();
    expect(h.posted).toStrictEqual([
      { type: 'backend-closed', sub: 9 },
      { type: 'backend-closed', sub: 1 },
    ]);
    expect(a.closes).toBe(1);
  });
});

describe('hostWatchBackend: end', () => {
  it('closes every open subscription and posts nothing more; a close that rejects is dropped', async () => {
    const h = host();
    const a = await open(h, 1);
    const b = await open(h, 2);
    const c = await open(h, 3);
    h.watchHost.hear(close(3));
    h.posted.length = 0;
    h.watchHost.end();
    expect([a.closes, b.closes, c.closes]).toEqual([1, 1, 1]);
    a.closed?.resolve();
    b.closed?.reject(new Error('unsubscribe failed'));
    c.closed?.resolve();
    a.onEvents([E1]);
    a.options?.onError?.({ code: 'overflow', message: 'o', fatal: false, rescanRequired: true });
    await flush();
    expect(h.posted).toEqual([]);
  });

  it('a subscribe still pending is closed when it resolves, and answered with nothing', async () => {
    const h = host();
    h.watchHost.hear(subscribe(1, '/w'));
    h.watchHost.hear(subscribe(2, '/v'));
    h.watchHost.end();
    h.at(0).resolve(SUB_CAPS);
    h.at(1).reject(new Error('Bad file descriptor'));
    await flush();
    expect(h.at(0).closes).toBe(1);
    h.at(0).closed?.reject(new Error('unsubscribe failed'));
    await flush();
    expect(h.posted).toEqual([]);
  });

  it('after it, a subscribe subscribes nothing and a close answers nothing; both are still taken', async () => {
    const h = host();
    const a = await open(h, 1);
    h.posted.length = 0;
    h.watchHost.end();
    a.closed?.resolve();
    expect(h.watchHost.hear(subscribe(2, '/w'))).toBe(true);
    expect(h.watchHost.hear(close(1))).toBe(true);
    expect(h.watchHost.hear(close(7))).toBe(true);
    // Round two (review): any other message is still not taken.
    expect(h.watchHost.hear({ type: 'done', id: 1 })).toBe(false);
    await flush();
    expect([h.asked.length, a.closes, h.posted]).toEqual([1, 1, []]);
  });
});

describe('hostWatchBackend: other messages', () => {
  it('says false and leaves them alone', async () => {
    const h = host();
    const others: FromWorker[] = [
      { type: 'connected', id: 1, target: { host: '127.0.0.1', port: 6382, graph: 'g' } },
      { type: 'done', id: 2 },
      { type: 'subscribe', id: 3, listener: 1 },
      { type: 'failed', id: 4, error: { name: 'Error', message: 'no', fields: {} } },
    ];
    for (const message of others) expect(h.watchHost.hear(message)).toBe(false);
    await flush();
    expect([h.asked, h.posted]).toEqual([[], []]);
  });
});
