// REAL (U8.1.1, BMO-36). One language server over stdio, across its lives: spawned only through the
// injected ProcessHost (C-RESOLVE INV-18), initialized, gated on readiness, restarted within a budget
// and then permanently degraded (INV-23). It knows LSP, not RefSites: link.ts asks it.
import { isRecord } from '@cpg/model';
import type { BackendState, ProcessHost, ResolverError } from '../contract';
import {
  createLspConnection,
  defaultServerRequest,
  type LspConnection,
  type RpcOutcome,
} from './connection';

export interface LanguageServerOptions {
  readonly host: ProcessHost;
  /** The server's argv: `command[0]` is spawned with the rest as its arguments. */
  readonly command: readonly [string, ...string[]];
  /** The workspace root's `file:` URI: initialize's `rootUri` and its one workspace folder. */
  readonly rootUri: string;
  /** Unexpected exits absorbed before the server is degraded for good (U8.1.1: 3). */
  readonly restartBudget: number;
  /** `initialize`'s `initializationOptions`; absent, the key is not sent. */
  readonly initializationOptions?: unknown;
  /**
   * Asked with each life's ok `initialize` result: a reason not to use this server, or undefined. A
   * reason ends the server for good (`degraded`, lastError the reason, nothing spawned again).
   */
  readonly refuses?: (initializeResult: unknown) => string | undefined;
  /** Each `window/showMessage` of a life: LSP's MessageType (1 error, 2 warning, 3 info, 4 log). */
  readonly onShowMessage?: (type: number, message: string) => void;
}

/** How long `close()` waits for the `shutdown` answer before it kills the process anyway. */
export const SHUTDOWN_MS = 1000;

const NOT_READY: RpcOutcome = { ok: false, code: 'closed', message: 'language server not ready' };
const INIT_CAPS = {
  window: { workDoneProgress: true },
  textDocument: { definition: { linkSupport: true }, typeDefinition: { linkSupport: true } },
};

class Life {
  readonly spawnedAt = Date.now();
  connection?: LspConnection;
  state: 'starting' | 'warming' | 'ready' = 'starting';
  ended = false;
  timedOut = false;
  readonly tokens = new Set<string | number>();
  readonly opened = new Set<string>();
  readonly waiters = new Set<() => void>();
  wake(): void {
    const fns = [...this.waiters];
    this.waiters.clear();
    for (const fn of fns) fn();
  }
}

/**
 * The language server, across its lives. One life is one spawned process with its own connection
 * (`createLspConnection`), its own progress tokens and its own set of opened documents.
 *
 * `start()`: once, from `stopped` before any life: the first life. A life spawns
 * `host.spawn(command[0], command.slice(1))` (no options, so no cwd), is `starting`, and requests
 * `initialize` with `{ processId: null, rootUri, workspaceFolders: [{ uri: rootUri, name: 'cpg' }],
 * capabilities: { window: { workDoneProgress: true }, textDocument: { definition: { linkSupport:
 * true }, typeDefinition: { linkSupport: true } } } }`. When it answers ok, the life notifies
 * `initialized`, then what it is to be told (`tell`), and then `textDocument/didOpen` for every document
 * held, in the order each was first set, and is `warming` while one of its progress tokens is open, else `ready`. A token opens
 * on the server's `window/workDoneProgress/create` request (answered `null`) or on a `$/progress`
 * whose `value.kind` is `begin`, and closes on a `$/progress` whose `value.kind` is `end`; the life
 * moves between `warming` and `ready` as tokens open and close. `workspace/configuration` is
 * answered `{}` per item; any other server request `null`. An `initialize` that answers with an
 * error sets lastError `initialize failed: <message>` and kills the life.
 *
 * A life ends on an exit the server did not ask for: the process's own exit, a kill by `ready()`
 * or by a failed initialize, or `spawn` throwing (handled after `start` or the restart returns,
 * never inside it). The exit settles the life's pending requests as closed, sets lastError
 * (`language server exited with code <code>`, or for a throwing spawn its message with the thrown
 * value as `cause`; a reason already set for that life is kept) and spends one unit of
 * `restartBudget`. With a unit left, `restarts` grows by one and the next life starts at once.
 * With none left the server is `degraded` for good (INV-23): `request` answers closed, `ready`
 * returns at once, documents are only recorded, and nothing is spawned again.
 *
 * `state`: `stopped` before `start` and after `close`; `degraded` once the budget is spent;
 * otherwise the current life's (`starting`, `warming` or `ready`).
 */
export class LanguageServer {
  private readonly docs = new Map<string, { readonly text: string; readonly version: number }>();
  /** What every life is told, by method. */
  private readonly told = new Map<string, unknown>();
  private phase: 'init' | 'running' | 'degraded' | 'closed' = 'init';
  private budget: number;
  private life: Life | undefined;
  private restartCount = 0;
  private lastErr: ResolverError | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly options: LanguageServerOptions) {
    this.budget = options.restartBudget;
  }

  get state(): BackendState {
    if (this.phase === 'degraded') return 'degraded';
    return this.phase === 'running' ? (this.life?.state ?? 'stopped') : 'stopped';
  }
  /** Lives started after the first. */
  get restarts(): number {
    return this.restartCount;
  }
  /** Why the latest life ended; absent until one has. */
  get lastError(): ResolverError | undefined {
    return this.lastErr;
  }

  start(): void {
    if (this.phase !== 'init') return;
    this.phase = 'running';
    this.spawnLife();
  }

  /**
   * The readiness gate (C-RESOLVE: wait on initialized + progress tokens, 4 s budget). Resolves when
   * the current life is `ready`, or when `warmupMs` have passed since that life spawned, whichever
   * comes first; a life that ends meanwhile is replaced by the next, and the wait goes on for that
   * one under its own spawn time. A life still `starting` when its budget runs out is killed: lastError
   * `initialize did not answer within <warmupMs> ms`, which spends a unit like any exit; every wait
   * on that life resolves then, and the life is killed once, however many wait. Resolves at once when
   * `degraded` or `stopped`, and when `close` ends a wait. Never rejects. The caller reads `state`
   * afterwards.
   */
  async ready(warmupMs: number): Promise<void> {
    while (this.phase === 'running' && this.life && this.life.state !== 'ready') {
      const life = this.life;
      const ms = life.spawnedAt + warmupMs - Date.now();
      const timedOut =
        ms <= 0 ||
        (await new Promise<boolean>((resolve) => {
          const onEvent = () => {
            clearTimeout(t);
            resolve(false);
          };
          const t = setTimeout(() => {
            life.waiters.delete(onEvent);
            resolve(true);
          }, ms);
          life.waiters.add(onEvent);
        }));
      if (timedOut) {
        if (life.state === 'starting') {
          const message = `initialize did not answer within ${String(warmupMs)} ms`;
          this.end(life, { message }, true, true);
        }
        return;
      }
      if (!life.ended || life.timedOut) return;
    }
  }

  /**
   * A request on the current life when it is `warming` or `ready`; otherwise it settles at once as
   * `{ ok: false, code: 'closed', message: 'language server not ready' }`. Never rejects.
   */
  request(method: string, params: unknown): Promise<RpcOutcome> {
    const l = this.life;
    return this.phase === 'running' && l?.connection && !l.ended && l.state !== 'starting'
      ? l.connection.request(method, params)
      : Promise.resolve(NOT_READY);
  }

  /**
   * Holds `text` as the document at `uri`, version 1 when new, else its version plus one. When the
   * current life is `warming` or `ready`, the server is told at once: `textDocument/didOpen` (`{
   * textDocument: { uri, languageId: 'python', version, text } }`) when that life has not opened the
   * document, else `textDocument/didChange` (`{ textDocument: { uri, version }, contentChanges: [{
   * text }] }`, the full text). Otherwise the next initialized life opens it.
   */
  setDocument(uri: string, text: string): void {
    const version = (this.docs.get(uri)?.version ?? 0) + 1;
    this.docs.set(uri, { text, version });
    const l = this.life;
    if (this.phase !== 'running' || !l?.connection || l.ended || l.state === 'starting') return;
    if (!l.opened.has(uri)) this.openDoc(l, uri, text, version);
    else
      l.connection.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
  }

  /**
   * Holds a notification for every life: the current one is told at once when it is `warming` or `ready`,
   * and each later one right after `initialized`, before its documents. The last `params` of a method count.
   */
  tell(method: string, params: unknown): void {
    this.told.set(method, params);
    const l = this.life;
    if (this.phase === 'running' && l !== undefined && !l.ended && l.state !== 'starting')
      l.connection?.notify(method, params);
  }

  /** Forgets the document; `textDocument/didClose` (`{ textDocument: { uri } }`) when the current life opened it. */
  removeDocument(uri: string): void {
    this.docs.delete(uri);
    const l = this.life;
    if (l && !l.ended && l.opened.delete(uri))
      l.connection?.notify('textDocument/didClose', { textDocument: { uri } });
  }
  /** The text the server was last given for the document. */
  textOf(uri: string): string | undefined {
    return this.docs.get(uri)?.text;
  }

  hasDocument(uri: string): boolean {
    return this.docs.has(uri);
  }

  /**
   * Ends the server for good: `stopped`. An initialized life gets `shutdown` (awaited at most
   * SHUTDOWN_MS) and `exit`, then its connection is closed, which kills the process; a life still
   * starting is killed. That exit spends nothing and starts nothing. Idempotent; never rejects.
   */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.phase = 'closed';
    const life = this.life;
    this.life = undefined;
    const conn = life && life.state !== 'starting' ? life.connection : undefined;
    if (life) {
      life.ended = true;
      life.wake();
    }
    if (!conn) {
      life?.connection?.close();
      return (this.closing = Promise.resolve());
    }
    return (this.closing = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, SHUTDOWN_MS);
      void conn.request('shutdown').then(() => {
        clearTimeout(t);
        resolve();
      });
    }).then(() => {
      conn.notify('exit');
      conn.close();
    }));
  }

  private openDoc(life: Life, uri: string, text: string, version: number): void {
    life.connection?.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'python', version, text },
    });
    life.opened.add(uri);
  }

  private spawnLife(): void {
    const life = new Life();
    this.life = life;
    const { host, command, rootUri, initializationOptions } = this.options;
    let child;
    try {
      child = host.spawn(command[0], command.slice(1));
    } catch (cause) {
      queueMicrotask(() =>
        this.end(life, { message: cause instanceof Error ? cause.message : String(cause), cause }),
      );
      return;
    }

    const onToken = (token: unknown, open: boolean): void => {
      if (life.ended || (typeof token !== 'string' && typeof token !== 'number')) return;
      if (open) {
        life.tokens.add(token);
        if (life.state === 'ready') life.state = 'warming';
      } else if (life.tokens.delete(token) && life.state === 'warming' && life.tokens.size === 0) {
        life.state = 'ready';
        life.wake();
      }
    };
    const conn = createLspConnection(child, {
      onServerRequest: (method, params) => {
        if (method === 'window/workDoneProgress/create' && isRecord(params))
          onToken(params['token'], true);
        return defaultServerRequest(method, params);
      },
      onNotification: (method, params) => {
        if (method === 'window/showMessage' && isRecord(params)) {
          const { type, message } = params;
          if (typeof type === 'number' && typeof message === 'string')
            this.options.onShowMessage?.(type, message);
          return;
        }
        if (method !== '$/progress' || !isRecord(params) || !isRecord(params['value'])) return;
        const k = params['value']['kind'];
        if (k === 'begin' || k === 'end') onToken(params['token'], k === 'begin');
      },
    });
    life.connection = conn;
    child.onExit((c) =>
      this.end(life, { message: `language server exited with code ${String(c)}` }),
    );

    void conn
      .request('initialize', {
        processId: null,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: 'cpg' }],
        capabilities: INIT_CAPS,
        ...(initializationOptions === undefined ? {} : { initializationOptions }),
      })
      .then((out) => {
        if (life.ended || this.phase !== 'running') return;
        if (!out.ok) return this.end(life, { message: `initialize failed: ${out.message}` }, true);
        const refusal = this.options.refuses?.(out.result);
        if (refusal !== undefined) {
          this.budget = 0;
          return this.end(life, { message: refusal }, true);
        }
        conn.notify('initialized', {});
        for (const [method, params] of this.told) conn.notify(method, params);
        for (const [uri, doc] of this.docs) this.openDoc(life, uri, doc.text, doc.version);
        if (life.ended) return;
        life.state = life.tokens.size > 0 ? 'warming' : 'ready';
        if (life.state === 'ready') life.wake();
      });
  }

  private end(life: Life, error: ResolverError, kill = false, timedOut = false): void {
    if (life.ended || this.phase !== 'running') return;
    life.ended = true;
    life.timedOut ||= timedOut;
    this.lastErr = error;
    if (kill) life.connection?.close();
    if (--this.budget > 0) {
      this.restartCount += 1;
      this.spawnLife();
    } else {
      this.phase = 'degraded';
      this.life = undefined;
    }
    life.wake();
  }
}
