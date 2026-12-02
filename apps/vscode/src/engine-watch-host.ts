// REAL (BMO-155, sprint 71c, controller decision 179): the host's half of the watch backend proxy.
// The engine runs in a worker (engine-server.ts); its watch backend (@parcel/watcher, a native addon
// that must never load in a worker) runs here, on the extension host's main thread, and answers the
// worker's `backend-*` messages (engine-protocol.ts). engine-client.ts holds one per worker.

import {
  toWireError,
  toWireWatchError,
  type FromWorker,
  type RawWatchEvent,
  type ToWorker,
  type WatchBackend,
  type WatchError,
} from './engine-protocol';

type WatchSubscription = Awaited<ReturnType<WatchBackend['subscribe']>>;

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
  let ended = false;
  const open = new Map<
    number,
    { readonly subscription: WatchSubscription; readonly mute: () => void }
  >();

  const send = (message: ToWorker): void => {
    if (!ended) post(message);
  };

  async function closeQuietly(subscription: WatchSubscription): Promise<void> {
    try {
      await subscription.close();
    } catch {
      // Dropped: there is no worker to tell.
    }
  }

  async function closeAnswered(sub: number, subscription: WatchSubscription): Promise<void> {
    try {
      await subscription.close();
      send({ type: 'backend-closed', sub });
    } catch (thrown: unknown) {
      send({ type: 'backend-closed', sub, error: toWireError(thrown) });
    }
  }

  async function subscribe(
    sub: number,
    root: string,
    ignore: readonly string[] | undefined,
  ): Promise<void> {
    let muted = false;
    const onEvents = (events: readonly RawWatchEvent[]): void => {
      if (!muted) send({ type: 'backend-events', sub, events });
    };
    const onError = (error: WatchError): void => {
      if (!muted) send({ type: 'backend-error', sub, error: toWireWatchError(error) });
    };
    const options = ignore === undefined ? { onError } : { onError, ignore };
    let subscription: WatchSubscription;
    try {
      subscription = await backend.subscribe(root, onEvents, options);
    } catch (thrown: unknown) {
      muted = true;
      send({ type: 'backend-refused', sub, error: toWireError(thrown) });
      return;
    }
    if (ended) {
      muted = true;
      await closeQuietly(subscription);
      return;
    }
    open.set(sub, {
      subscription,
      mute: () => {
        muted = true;
      },
    });
    send({ type: 'backend-subscribed', sub, capabilities: subscription.capabilities });
  }

  return {
    hear(message) {
      if (message.type === 'backend-subscribe') {
        if (!ended) void subscribe(message.sub, message.root, message.ignore);
        return true;
      }
      if (message.type === 'backend-close') {
        if (!ended) {
          const entry = open.get(message.sub);
          if (entry === undefined) {
            send({ type: 'backend-closed', sub: message.sub });
          } else {
            open.delete(message.sub);
            entry.mute();
            void closeAnswered(message.sub, entry.subscription);
          }
        }
        return true;
      }
      return false;
    },
    end() {
      if (ended) return;
      ended = true;
      const entries = [...open.values()];
      open.clear();
      for (const entry of entries) {
        entry.mute();
        void closeQuietly(entry.subscription);
      }
    },
  };
}
