// SEAT (BMO-155, sprint 71b, controller decisions 177b and 179): the engine worker's side of the
// protocol (engine-protocol.ts), and the worker half of the watch backend proxy. engine-worker.ts runs
// it on the worker's parentPort; tests run it on a MessageChannel port with a stand-in engine.

import type { EngineConfig } from '@cpg/engine';
import type { FromWorker, HostEngine, ToWorker, WatchBackend } from './engine-protocol';

/** The worker's end of the channel: `parentPort`, or one port of a MessageChannel. */
export interface ServerPort {
  postMessage(message: FromWorker): void;
  on(event: 'message', listener: (message: ToWorker) => void): unknown;
}

/**
 * Serves one engine on `port`.
 * - `create`: `create(config, backend)` makes the engine, once. When it throws, every later call is
 *   `failed` with what it threw. `backend` is the watch backend proxy below; its `capabilities` are
 *   `create.watch`.
 * - `connect`: `engine.connect(target, { readOnly })`; `connected` with the session's target, and the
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
  create: (config: EngineConfig, backend: WatchBackend) => HostEngine,
): void {
  void port;
  void create;
  throw new Error('SEAT: serveEngine (BMO-155)');
}
