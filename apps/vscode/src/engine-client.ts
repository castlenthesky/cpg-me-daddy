// REAL (BMO-155, sprint 71c, controller decisions 177b and 179): the extension host's end of the
// engine worker. Each engine runs in a worker_thread with a capped young generation (spike 68 Q3/Q4:
// under Electron the watch's steady state goes from 301 to 261 MB). This is a HostEngine whose calls
// are messages (engine-protocol.ts) to that worker, which runs serveEngine (engine-server.ts) from
// engine-worker.ts; the worker's watch backend is a proxy to `backend` on this thread
// (engine-watch-host.ts), so the native watcher never loads in a worker (decision 179).

import type { ResourceLimits } from 'node:worker_threads';
import type { EngineConfig, EngineSession, StoreTarget } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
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
  options: { readonly resourceLimits: ResourceLimits; readonly execArgv: string[] },
) => EngineWorker;

export interface WorkerEngineOptions {
  readonly Worker: EngineWorkerConstructor;
  /** The worker's entry: the built `engine-worker.js`. */
  readonly entry: string;
  /** The watch backend the worker's engine watches through, on this thread (decision 179). */
  readonly backend: WatchBackend;
  /** Takes each line the worker has for the log (its `say`). */
  readonly say: (line: string) => void;
  /** Shared by every engine of this host: why the download of ty failed (`ty-failed`), once it did. */
  readonly ty: { failed?: string };
}

const WORKER_STOPPED = 'the engine worker was stopped';

type CallMessage = Extract<FromWorker, { readonly id: number }>;

interface PendingCall {
  readonly onMessage: (message: CallMessage) => void;
  readonly onEnd: (message: string) => void;
}

/**
 * A HostEngine served by a new worker: `new Worker(entry, { resourceLimits: ENGINE_RESOURCE_LIMITS,
 * execArgv: [] })` at once, whose first message is `{ type: 'create', config, watch:
 * backend.capabilities }`. Ids count up from 1 per engine. `execArgv: []` because a worker inherits the
 * host's flags otherwise: F5 starts the extension host with --inspect-brk, js-debug does not attach to its
 * workers by default, and the worker then waits for a debugger before its first line, with no error.
 * - `create` carries `ty.failed` once there is one, so a new worker does not try the download of ty again;
 *   the worker's `ty-failed` sets it, and its `say` goes to `say` (sprint 15D).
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
  const worker = new options.Worker(options.entry, {
    resourceLimits: ENGINE_RESOURCE_LIMITS,
    execArgv: [],
  });
  let endedMessage: string | undefined;
  let nextId = 0;
  let pendingConnects = 0;
  const pending = new Map<number, PendingCall>();
  const openSessions = new Set<number>();
  const sessionIds = new WeakMap<EngineSession, number>();

  const post = (message: ToWorker): void => {
    if (endedMessage !== undefined) return;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage takes no targetOrigin (Window's does).
    worker.postMessage(message);
  };

  const watchHost = hostWatchBackend(options.backend, post);

  const endEngine = (message: string, terminate: boolean): void => {
    if (endedMessage !== undefined) return;
    endedMessage = message;
    watchHost.end();
    if (terminate) void worker.terminate();
    const calls = [...pending.values()];
    pending.clear();
    pendingConnects = 0;
    openSessions.clear();
    for (const call of calls) call.onEnd(message);
  };

  const stopIfIdle = (): void => {
    if (openSessions.size === 0 && pendingConnects === 0) {
      endEngine(WORKER_STOPPED, true);
    }
  };

  const makeSession = (sessionId: number, target: StoreTarget): EngineSession => ({
    target,
    close() {
      if (endedMessage !== undefined) return Promise.resolve();
      const id = ++nextId;
      return new Promise<void>((resolve, reject) => {
        pending.set(id, {
          onMessage: (message) => {
            if (message.type === 'done') {
              pending.delete(id);
              openSessions.delete(sessionId);
              resolve();
              stopIfIdle();
            } else if (message.type === 'failed') {
              pending.delete(id);
              openSessions.delete(sessionId);
              reject(fromWireError(message.error));
              stopIfIdle();
            }
          },
          onEnd: () => {
            resolve();
          },
        });
        post({ type: 'close', id, session: sessionId });
      });
    },
  });

  worker.on('message', (message: FromWorker) => {
    if (endedMessage !== undefined) return;
    if ('id' in message) pending.get(message.id)?.onMessage(message);
    else if (message.type === 'say') options.say(message.line);
    else if (message.type === 'ty-failed') options.ty.failed = message.why;
    else watchHost.hear(message);
  });
  worker.on('error', (error: Error) => {
    endEngine(`the engine worker stopped: ${error.message}`, false);
  });
  worker.on('messageerror', (error: Error) => {
    endEngine(`the engine worker stopped: ${error.message}`, true);
  });
  worker.on('exit', (code: number) => {
    endEngine(`the engine worker exited with code ${String(code)}`, false);
  });

  const { failed } = options.ty;
  post({
    type: 'create',
    config,
    watch: options.backend.capabilities,
    ...(failed === undefined ? {} : { tyFailed: failed }),
  });

  return {
    connect(target, opts) {
      if (endedMessage !== undefined) return Promise.reject(new Error(endedMessage));
      const id = ++nextId;
      pendingConnects += 1;
      return new Promise<EngineSession>((resolve, reject) => {
        pending.set(id, {
          onMessage: (message) => {
            if (message.type === 'connected') {
              pending.delete(id);
              pendingConnects -= 1;
              openSessions.add(id);
              const session = makeSession(id, message.target);
              sessionIds.set(session, id);
              resolve(session);
            } else if (message.type === 'failed') {
              pending.delete(id);
              pendingConnects -= 1;
              reject(fromWireError(message.error));
              stopIfIdle();
            }
          },
          onEnd: (message) => {
            reject(new Error(message));
          },
        });
        post({ type: 'connect', id, target, ...opts });
      });
    },

    inspect(session, scope) {
      const sessionId = sessionIds.get(session);
      if (sessionId === undefined) {
        return Promise.reject(new TypeError('session was not created by this engine'));
      }
      if (endedMessage !== undefined) return Promise.reject(new Error(endedMessage));
      const id = ++nextId;
      return new Promise<GraphPayload>((resolve, reject) => {
        pending.set(id, {
          onMessage: (message) => {
            if (message.type === 'inspected') {
              pending.delete(id);
              resolve(message.payload);
            } else if (message.type === 'failed') {
              pending.delete(id);
              reject(fromWireError(message.error));
            }
          },
          onEnd: (message) => {
            reject(new Error(message));
          },
        });
        post({ type: 'inspect', id, session: sessionId, config: scope });
      });
    },

    watch(request, onEvent, signal) {
      const sessionId = sessionIds.get(request.session);
      if (sessionId === undefined) {
        return Promise.reject(new TypeError('session was not created by this engine'));
      }
      if (endedMessage !== undefined) {
        const at = Date.now();
        onEvent({
          kind: 'error',
          seq: 0,
          at,
          error: { kind: 'engine-rejected', message: endedMessage },
        });
        onEvent({ kind: 'closed', seq: 1, at, reason: 'error' });
        return Promise.resolve();
      }
      const id = ++nextId;
      const trigger = request.rescan;
      let nextSeq = 0;
      let aborted = false;
      const unsubscribes = new Map<number, () => void>();
      const sendAbort = (): void => {
        if (aborted) return;
        aborted = true;
        post({ type: 'abort', id });
      };
      const cleanup = (): void => {
        signal.removeEventListener('abort', sendAbort);
        for (const unsubscribe of unsubscribes.values()) unsubscribe();
        unsubscribes.clear();
      };
      return new Promise<void>((resolve, reject) => {
        pending.set(id, {
          onMessage: (message) => {
            if (message.type === 'event') {
              nextSeq = message.event.seq + 1;
              onEvent(message.event);
            } else if (message.type === 'subscribe') {
              if (trigger === undefined) return;
              const { listener } = message;
              unsubscribes.set(
                listener,
                trigger.subscribe(() => {
                  post({ type: 'rescan', id, listener });
                }),
              );
            } else if (message.type === 'unsubscribe') {
              const drop = unsubscribes.get(message.listener);
              if (drop !== undefined) {
                unsubscribes.delete(message.listener);
                drop();
              }
            } else if (message.type === 'done') {
              pending.delete(id);
              cleanup();
              resolve();
            } else if (message.type === 'failed') {
              pending.delete(id);
              cleanup();
              reject(fromWireError(message.error));
            }
          },
          onEnd: (message) => {
            cleanup();
            const at = Date.now();
            onEvent({
              kind: 'error',
              seq: nextSeq,
              at,
              error: { kind: 'engine-rejected', message },
            });
            onEvent({ kind: 'closed', seq: nextSeq + 1, at, reason: 'error' });
            resolve();
          },
        });
        post({
          type: 'watch',
          id,
          session: sessionId,
          config: request.config,
          rescan: trigger !== undefined,
        });
        if (signal.aborted) sendAbort();
        else signal.addEventListener('abort', sendAbort, { once: true });
      });
    },
  };
}
