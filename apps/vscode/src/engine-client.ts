// SEAT (BMO-155, sprint 71c, controller decisions 177b and 179): the extension host's end of the
// engine worker. Each engine runs in a worker_thread with a capped young generation (spike 68 Q3/Q4:
// under Electron the watch's steady state goes from 301 to 261 MB). This is a HostEngine whose calls
// are messages (engine-protocol.ts) to that worker, which runs serveEngine (engine-server.ts) from
// engine-worker.ts; the worker's watch backend is a proxy to `backend` on this thread
// (engine-watch-host.ts), so the native watcher never loads in a worker (decision 179).

import type { ResourceLimits } from 'node:worker_threads';
import type { EngineConfig } from '@cpg/engine';
import {
  fromWireError,
  type FromWorker,
  type HostEngine,
  type ToWorker,
  type WatchBackend,
} from './engine-protocol';
import { hostWatchBackend } from './engine-watch-host';

/**
 * The engine worker's resource limits: the young generation alone, 12 MB (decision 177b). No
 * old-space cap: one thrashes or runs out as the graph grows (spike 68 Q3).
 */
export const ENGINE_RESOURCE_LIMITS: ResourceLimits = { maxYoungGenerationSizeMb: 12 };

/** The part of node:worker_threads' Worker the client uses. */
export interface EngineWorker {
  postMessage(message: ToWorker): void;
  on(event: 'message', listener: (message: FromWorker) => void): unknown;
  on(event: 'error' | 'messageerror', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
}

/** node:worker_threads' Worker, or a stand-in. */
export type EngineWorkerConstructor = new (
  filename: string,
  options: { readonly resourceLimits: ResourceLimits },
) => EngineWorker;

export interface WorkerEngineOptions {
  readonly Worker: EngineWorkerConstructor;
  /** The worker's entry: the built `engine-worker.js`. */
  readonly entry: string;
  /** The watch backend the worker's engine watches through, on this thread (decision 179). */
  readonly backend: WatchBackend;
}

/**
 * A HostEngine served by a new worker: `new Worker(entry, { resourceLimits: ENGINE_RESOURCE_LIMITS })`
 * at once, whose first message is `{ type: 'create', config, watch: backend.capabilities }`. Ids
 * count up from 1 per engine.
 * - The worker's `backend-subscribe` and `backend-close` messages go to `hostWatchBackend(backend,
 *   post)`, one per engine, which posts its answers to this worker.
 * - `connect` posts `connect` and resolves with a session whose `target` is the one the worker
 *   answered; its `close()` posts `close`. `inspect` posts `inspect` and resolves with the payload. A
 *   `failed` answer rejects with `fromWireError` of its error. A session this engine did not make is
 *   refused: the call rejects with a TypeError and posts nothing.
 * - `watch` posts `watch` (`rescan`: whether the request has a trigger) and gives each `event` to
 *   onEvent in order; it resolves on `done`, after them, and rejects on `failed`. When its signal
 *   aborts, or has aborted already, it posts `abort` once. A `subscribe` subscribes a listener on the
 *   request's trigger that posts `rescan` with its number; `unsubscribe` removes it, and so does the
 *   end of the watch for any still subscribed.
 * - The worker ends when no session is open and no connect is pending: after a close settles, or
 *   after a connect rejects, the client calls `terminate()` and the engine has ended with the
 *   message `the engine worker was stopped`.
 * - Any other end of the worker ends the engine too, with the first of: an `error` event (`the
 *   engine worker stopped: <its message>`), an `exit` (`the engine worker exited with code <code>`),
 *   or a `messageerror` (`the engine worker stopped: <its message>`; the client terminates the
 *   worker). An exit after the engine has ended adds nothing.
 * - However the engine ends, its watch host is ended (`end()`): the worker's subscriptions still
 *   open on `backend` are closed by the client itself (decision 179), and nothing more is posted.
 * - Once the engine has ended, every call pending and every later call fails with its message, and
 *   nothing more is posted. A connect or inspect rejects with an Error of that message. A watch gives
 *   onEvent `{ kind: 'error', error: { kind: 'engine-rejected', message } }` then `{ kind: 'closed',
 *   reason: 'error' }`, their seqs following the last event it gave (0 and 1 when none), `at` from
 *   Date.now(), and resolves (a watch never rejects: C-CLI). A close resolves: the worker's handles
 *   ended with it.
 * - Nothing restarts the worker: the next engine is a new worker (graph-session makes one engine per
 *   watch; decision 177b).
 */
export function createWorkerEngine(config: EngineConfig, options: WorkerEngineOptions): HostEngine {
  void config;
  void options;
  void fromWireError;
  void hostWatchBackend;
  throw new Error('SEAT: createWorkerEngine (BMO-155)');
}
