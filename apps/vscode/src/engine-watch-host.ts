// SEAT (BMO-155, sprint 71c, controller decision 179): the host's half of the watch backend proxy.
// The engine runs in a worker (engine-server.ts); its watch backend (@parcel/watcher, a native addon
// that must never load in a worker) runs here, on the extension host's main thread, and answers the
// worker's `backend-*` messages (engine-protocol.ts). engine-client.ts holds one per worker.

import {
  toWireError,
  toWireWatchError,
  type FromWorker,
  type ToWorker,
  type WatchBackend,
} from './engine-protocol';

/** One worker's subscriptions on the host's backend. */
export interface WatchHost {
  /**
   * Takes a `backend-subscribe` or a `backend-close` (see hostWatchBackend) and says true, after
   * `end()` too; says false for any other message and leaves it alone.
   */
  hear(message: FromWorker): boolean;
  /** The worker has ended (see hostWatchBackend). */
  end(): void;
}

/**
 * Serves `backend`'s subscriptions to one engine worker, posting to it with `post`.
 * - `backend-subscribe { sub, root, ignore? }`: `backend.subscribe(root, onEvents, { onError, ignore
 *   })`, with `ignore` only when the message has one. When it resolves, `backend-subscribed { sub,
 *   capabilities }` with the subscription's capabilities; when it rejects or throws,
 *   `backend-refused { sub, error }` with `toWireError` of what it threw.
 * - Until that subscription's close is asked, each `onEvents(events)` posts `backend-events { sub,
 *   events }`, and each `onError(error)` posts `backend-error { sub, error }` with
 *   `toWireWatchError(error)`.
 * - `backend-close { sub }`: the subscription's `close()`; then `backend-closed { sub }` when it
 *   resolves, or `backend-closed { sub, error }` with `toWireError` of what it threw. For a number
 *   with no open subscription, `backend-closed { sub }` at once.
 * - `end()`: from then on nothing is posted and a later message subscribes nothing. Each open
 *   subscription is closed, and so is each whose subscribe resolves after it; a rejection of those
 *   closes is dropped (there is no worker to tell).
 */
export function hostWatchBackend(
  backend: WatchBackend,
  post: (message: ToWorker) => void,
): WatchHost {
  void backend;
  void post;
  void toWireError;
  void toWireWatchError;
  throw new Error('SEAT: hostWatchBackend (BMO-155)');
}
