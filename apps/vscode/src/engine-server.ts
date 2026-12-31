// REAL (BMO-155, sprint 71b, controller decisions 177b and 179): the engine worker's side of the
// protocol (engine-protocol.ts), and the worker half of the watch backend proxy. engine-worker.ts runs
// it on the worker's parentPort; tests run it on a MessageChannel port with a stand-in engine.

import type { EngineConfig, EngineSession, WatchRequest } from '@cpg/engine';
import {
  fromWireError,
  fromWireWatchError,
  toWireError,
  type FromWorker,
  type HostEngine,
  type ToWorker,
  type WatchBackend,
  type WatchCapabilities,
} from './engine-protocol';

/** The worker's end of the channel: `parentPort`, or one port of a MessageChannel. */
export interface ServerPort {
  postMessage(message: FromWorker): void;
  on(event: 'message', listener: (message: ToWorker) => void): unknown;
}

/** What the worker's search for ty takes from the extension host, and tells it (sprint 15D). */
export interface TyHost {
  /** `create.tyFailed`. */
  readonly failed: string | undefined;
  /** Posts `say`. */
  readonly say: (line: string) => void;
  /** Posts `ty-failed`. */
  readonly onFailed: (why: string) => void;
}

/**
 * Serves one engine on `port`.
 * - `create`: `create(config, backend, ty)` makes the engine, once. When it throws, every later call is
 *   `failed` with what it threw. `backend` is the watch backend proxy below; its `capabilities` are
 *   `create.watch`.
 * - `connect`: `engine.connect(target, { readOnly, rebuild })`, `rebuild` only when true; `connected` with
 *   the session's target, and the
 *   session is kept under the call's id.
 * - `watch`: `engine.watch({ config, session, rescan? }, onEvent, signal)` on the session named, with a
 *   signal of its own that `abort` for this call aborts. Each event is posted as `event`, in order;
 *   `done` once watch resolves, `failed` if it rejects. With `rescan: true` the request carries a
 *   trigger whose `subscribe(listener)` keeps the listener under a new number (unique per engine),
 *   posts `subscribe`, and returns the call that drops it and posts `unsubscribe`; a `rescan`
 *   message calls the listener it names, and one for a dropped listener does nothing. Without it the
 *   request has no `rescan`.
 * - `inspect`: `engine.inspect(session, config)`; `inspected` with the payload.
 * - `close`: the session's `close()`; `done`, and the session is forgotten.
 * - A call that rejects or throws is `failed` with `toWireError` of what it threw. A call naming a
 *   session that is not open (never opened, or closed) is `failed` with an Error whose message is
 *   `no open engine session <n>`, and the engine is not called.
 *
 * The watch backend proxy (decision 179: the host's main thread runs the real backend):
 * - `subscribe(root, onEvents, options)` takes the next subscription number (per engine, from 1) and
 *   posts `backend-subscribe` with it and `root`, and `ignore` only when `options` has one. It
 *   resolves on `backend-subscribed` for that number with a subscription whose `capabilities` are the
 *   answered ones, or rejects on `backend-refused` with `fromWireError` of its error.
 * - Until its close is called, `backend-events` for the subscription calls `onEvents` with the events,
 *   and `backend-error` calls `options.onError` (when given) with `fromWireWatchError` of the error.
 *   For a number never subscribed, or after close was called, they do nothing.
 * - The subscription's first `close()` posts `backend-close` and settles on `backend-closed`: it
 *   resolves, or rejects with `fromWireError` of the answer's `error` when it has one. A later
 *   `close()` returns the same promise and posts nothing.
 */
export function serveEngine(
  port: ServerPort,
  create: (config: EngineConfig, backend: WatchBackend, ty: TyHost) => HostEngine,
): void {
  const post = (message: FromWorker): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePort.postMessage takes no targetOrigin (Window's does).
    port.postMessage(message);
  };

  let engine: (() => HostEngine) | undefined;
  const sessions = new Map<number, EngineSession>();
  const watches = new Map<number, AbortController>();
  const rescans = new Map<number, () => void>();
  const subs = new Map<number, (message: Extract<ToWorker, { readonly sub: number }>) => void>();
  let nextListener = 0;
  let nextSub = 0;

  const opened = (sessionId: number): EngineSession => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw new Error(`no open engine session ${String(sessionId)}`);
    return session;
  };

  async function run(id: number, fn: (current: HostEngine) => Promise<FromWorker>): Promise<void> {
    if (engine === undefined) return;
    try {
      post(await fn(engine()));
    } catch (thrown: unknown) {
      post({ type: 'failed', id, error: toWireError(thrown) });
    }
  }

  const rescanFor = (id: number): NonNullable<WatchRequest['rescan']> => ({
    subscribe(listener) {
      const n = ++nextListener;
      rescans.set(n, listener);
      post({ type: 'subscribe', id, listener: n });
      return () => {
        if (rescans.delete(n)) post({ type: 'unsubscribe', id, listener: n });
      };
    },
  });

  const makeBackend = (capabilities: WatchCapabilities): WatchBackend => ({
    capabilities,
    subscribe(root, onEvents, options) {
      const sub = ++nextSub;
      const onError = options?.onError;
      return new Promise((resolve, reject) => {
        let closing: Promise<void> | undefined;
        const close = (): Promise<void> =>
          (closing ??= new Promise<void>((done, fail) => {
            subs.set(sub, (m) => {
              if (m.type !== 'backend-closed') return;
              subs.delete(sub);
              if (m.error === undefined) done();
              else fail(fromWireError(m.error));
            });
            post({ type: 'backend-close', sub });
          }));
        subs.set(sub, (m) => {
          if (m.type === 'backend-subscribed') {
            subs.set(sub, (open) => {
              if (open.type === 'backend-events') onEvents(open.events);
              else if (open.type === 'backend-error') onError?.(fromWireWatchError(open.error));
            });
            resolve({ capabilities: m.capabilities, close });
          } else if (m.type === 'backend-refused') {
            subs.delete(sub);
            reject(fromWireError(m.error));
          }
        });
        const ignore = options?.ignore;
        post({ type: 'backend-subscribe', sub, root, ...(ignore !== undefined ? { ignore } : {}) });
      });
    },
  });

  port.on('message', (message: ToWorker) => {
    if ('sub' in message) {
      subs.get(message.sub)?.(message);
      return;
    }
    switch (message.type) {
      case 'create':
        if (engine !== undefined) return;
        try {
          const made = create(message.config, makeBackend(message.watch), {
            failed: message.tyFailed,
            say: (line) => post({ type: 'say', line }),
            onFailed: (why) => post({ type: 'ty-failed', why }),
          });
          engine = () => made;
        } catch (thrown: unknown) {
          engine = () => {
            throw thrown;
          };
        }
        return;
      case 'connect':
        void run(message.id, async (current) => {
          const { readOnly, rebuild = false } = message;
          const opts = { readOnly, ...(rebuild ? { rebuild } : {}) };
          const session = await current.connect(message.target, opts);
          sessions.set(message.id, session);
          return { type: 'connected', id: message.id, target: session.target };
        });
        return;
      case 'watch':
        void run(message.id, async (current) => {
          const session = opened(message.session);
          const controller = new AbortController();
          watches.set(message.id, controller);
          try {
            await current.watch(
              message.rescan
                ? { config: message.config, session, rescan: rescanFor(message.id) }
                : { config: message.config, session },
              (event) => post({ type: 'event', id: message.id, event }),
              controller.signal,
            );
            return { type: 'done', id: message.id };
          } finally {
            watches.delete(message.id);
          }
        });
        return;
      case 'abort':
        watches.get(message.id)?.abort();
        return;
      case 'rescan':
        rescans.get(message.listener)?.();
        return;
      case 'inspect':
        void run(message.id, async (current) => ({
          type: 'inspected',
          id: message.id,
          // Shared, not copied: posting the reply copies it.
          payload:
            (await current.inspectShared?.(opened(message.session), message.config)) ??
            (await current.inspect(opened(message.session), message.config)),
        }));
        return;
      case 'close':
        void run(message.id, async () => {
          const session = opened(message.session);
          sessions.delete(message.session);
          await session.close();
          return { type: 'done', id: message.id };
        });
        return;
    }
  });
}
