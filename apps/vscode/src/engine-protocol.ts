// REAL (BMO-155, sprint 71b, controller decisions 177b and 179): the messages between the extension
// host and its engine worker, and how an error crosses them. Every message is plain data: postMessage
// carries it by structured clone, which keeps no class and no function. The engine runs in the
// worker; its watch backend (@parcel/watcher, a native addon) stays on the host's main thread, and the
// worker's engine reaches it through the `backend-*` messages (decision 179).

import {
  EngineError,
  type CpgEngine,
  type EngineConfig,
  type EngineDeps,
  type IndexConfig,
  type StoreTarget,
  type WatchEvent,
  type WatchRequest,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';

/**
 * The engine calls the extension makes (graph-session.ts), and the only ones the worker serves:
 * `connect`, `watch` (its events, its rescan trigger and its signal), `inspect`, and the close of a
 * session `connect` returned. A CpgEngine is one.
 */
export type HostEngine = Pick<CpgEngine, 'connect' | 'watch' | 'inspect' | 'inspectShared'>;

/** The engine's watch backend seam (C-WATCH layer A), named through EngineDeps: apps/vscode has no @cpg/watch. */
export type WatchBackend = NonNullable<EngineDeps['watchBackend']>;
export type WatchCapabilities = WatchBackend['capabilities'];
type SubscribeArguments = Parameters<WatchBackend['subscribe']>;
export type RawWatchEvent = Parameters<SubscribeArguments[1]>[0][number];
export type WatchError = Parameters<NonNullable<NonNullable<SubscribeArguments[2]>['onError']>>[0];

/**
 * An error as data. `fields` are the error's own enumerable properties other than these three
 * (EngineError's `failure`); a value thrown that is not an Error is `{ name: 'Error', message:
 * String(thrown), fields: {} }` with no stack.
 */
export interface WireError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** A WatchError as data: its own fields, and its `cause` (when it has one) as a WireError. */
export type WireWatchError = Omit<WatchError, 'cause'> & { readonly cause?: WireError };

/**
 * Extension host to worker. `create` is the first message and comes once; `watch` is the host's
 * watch backend's capabilities. Every engine call names itself by `id`, unique per engine and never
 * reused; a session is named by the `id` of the connect that opened it. `abort` says the signal of the
 * watch call `id` aborted; `rescan` fires the listener `listener` the engine subscribed on the watch
 * call `id`'s trigger. The `backend-*` messages answer the worker's `backend-subscribe` and
 * `backend-close` for the subscription `sub`: `backend-subscribed` with the subscription's
 * capabilities, or `backend-refused` with what the host's subscribe rejected with; then its
 * `backend-events` and `backend-error`s; `backend-closed` once the host's close settled, with `error`
 * when it rejected.
 */
export type ToWorker =
  | {
      readonly type: 'create';
      readonly config: EngineConfig;
      readonly watch: WatchCapabilities;
      /** Why the download of ty failed in an earlier worker of this host: it is not tried again. */
      readonly tyFailed?: string;
    }
  | {
      readonly type: 'connect';
      readonly id: number;
      readonly target: StoreTarget;
      readonly readOnly: boolean;
      readonly rebuild?: boolean;
    }
  | {
      readonly type: 'watch';
      readonly id: number;
      readonly session: number;
      readonly config: WatchRequest['config'];
      /** The request carried a rescan trigger. */
      readonly rescan: boolean;
    }
  | { readonly type: 'abort'; readonly id: number }
  | { readonly type: 'rescan'; readonly id: number; readonly listener: number }
  | {
      readonly type: 'inspect';
      readonly id: number;
      readonly session: number;
      readonly config: IndexConfig;
    }
  | { readonly type: 'close'; readonly id: number; readonly session: number }
  | {
      readonly type: 'backend-subscribed';
      readonly sub: number;
      readonly capabilities: WatchCapabilities;
    }
  | { readonly type: 'backend-refused'; readonly sub: number; readonly error: WireError }
  | {
      readonly type: 'backend-events';
      readonly sub: number;
      readonly events: readonly RawWatchEvent[];
    }
  | { readonly type: 'backend-error'; readonly sub: number; readonly error: WireWatchError }
  | { readonly type: 'backend-closed'; readonly sub: number; readonly error?: WireError };

/**
 * Worker to extension host. The engine-call messages are each about the call `id`: `connected`
 * answers a connect with its session's target, `inspected` an inspect with its payload, `done` a watch
 * that resolved or a close that resolved, `failed` any call that rejected. `event` is one WatchEvent
 * of the watch call `id`, every one posted before that call's `done`. `subscribe` and `unsubscribe`
 * say the engine subscribed the listener `listener` on, or removed it from, the watch call `id`'s
 * trigger. `backend-subscribe` asks the host's watch backend to subscribe `root` (with `ignore` when
 * the engine gave one) as the subscription `sub`, a number unique per engine and never reused;
 * `backend-close` asks it to close `sub`. `say` is a line for the extension's log; `ty-failed` says why
 * the download of ty failed, for the next worker's `create` (sprint 15D).
 */
export type FromWorker =
  | { readonly type: 'say'; readonly line: string }
  | { readonly type: 'ty-failed'; readonly why: string }
  | { readonly type: 'connected'; readonly id: number; readonly target: StoreTarget }
  | { readonly type: 'inspected'; readonly id: number; readonly payload: GraphPayload }
  | { readonly type: 'done'; readonly id: number }
  | { readonly type: 'failed'; readonly id: number; readonly error: WireError }
  | { readonly type: 'event'; readonly id: number; readonly event: WatchEvent }
  | { readonly type: 'subscribe'; readonly id: number; readonly listener: number }
  | { readonly type: 'unsubscribe'; readonly id: number; readonly listener: number }
  | {
      readonly type: 'backend-subscribe';
      readonly sub: number;
      readonly root: string;
      readonly ignore?: readonly string[];
    }
  | { readonly type: 'backend-close'; readonly sub: number };

/** `thrown` as a WireError (see there). */
export function toWireError(thrown: unknown): WireError {
  if (!(thrown instanceof Error)) {
    return { name: 'Error', message: String(thrown), fields: {} };
  }
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(thrown)) {
    if (key !== 'name' && key !== 'message' && key !== 'stack') fields[key] = value;
  }
  return {
    name: thrown.name,
    message: thrown.message,
    ...(thrown.stack !== undefined ? { stack: thrown.stack } : {}),
    fields,
  };
}

/**
 * The Error a WireError stands for: its `name`, `message` and `stack` (absent: the new Error's own),
 * and each of `fields` as an own property. One named `EngineError` is an `EngineError` (instanceof,
 * so `engineFailureOf` reads its `failure`); any other is an `Error`.
 */
export function fromWireError(wire: WireError): Error {
  const error = new Error(wire.message);
  if (wire.name === 'EngineError') Object.setPrototypeOf(error, EngineError.prototype);
  Object.assign(error, wire.fields);
  error.name = wire.name;
  if (wire.stack !== undefined) error.stack = wire.stack;
  return error;
}

/** `error` as data: `code`, `message`, `fatal`, `rescanRequired`, `path` when it has one, and `cause` as toWireError of it when it has one. */
export function toWireWatchError(error: WatchError): WireWatchError {
  return {
    code: error.code,
    message: error.message,
    fatal: error.fatal,
    rescanRequired: error.rescanRequired,
    ...(error.path !== undefined ? { path: error.path } : {}),
    ...(error.cause !== undefined ? { cause: toWireError(error.cause) } : {}),
  };
}

/** The WatchError a WireWatchError stands for: the same fields, and `cause` (when present) as fromWireError of it. */
export function fromWireWatchError(wire: WireWatchError): WatchError {
  return {
    code: wire.code,
    message: wire.message,
    fatal: wire.fatal,
    rescanRequired: wire.rescanRequired,
    ...(wire.path !== undefined ? { path: wire.path } : {}),
    ...(wire.cause !== undefined ? { cause: fromWireError(wire.cause) } : {}),
  };
}
