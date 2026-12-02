// SEAT (U8.1.1, BMO-36). One language server over stdio, across its lives: spawned only through the
// injected ProcessHost (C-RESOLVE INV-18), initialized, gated on readiness, restarted within a budget
// and then permanently degraded (INV-23). It knows LSP, not RefSites: basedpyright.ts asks it.
import type { BackendState, ProcessHost, ResolverError } from '../contract';
import type { RpcOutcome } from './connection';

export interface LanguageServerOptions {
  readonly host: ProcessHost;
  /** The server's argv: `command[0]` is spawned with the rest as its arguments. */
  readonly command: readonly [string, ...string[]];
  /** The workspace root's `file:` URI: initialize's `rootUri` and its one workspace folder. */
  readonly rootUri: string;
  /** Unexpected exits absorbed before the server is degraded for good (U8.1.1: 3). */
  readonly restartBudget: number;
}

/** How long `close()` waits for the `shutdown` answer before it kills the process anyway. */
export const SHUTDOWN_MS = 1000;

/**
 * The language server, across its lives. One life is one spawned process with its own connection
 * (`createLspConnection`), its own progress tokens and its own set of opened documents.
 *
 * `start()`: once, from `stopped` before any life: the first life. A life spawns
 * `host.spawn(command[0], command.slice(1))` (no options, so no cwd), is `starting`, and requests
 * `initialize` with `{ processId: null, rootUri, workspaceFolders: [{ uri: rootUri, name: 'cpg' }],
 * capabilities: { window: { workDoneProgress: true }, textDocument: { definition: { linkSupport:
 * true }, typeDefinition: { linkSupport: true } } } }`. When it answers ok, the life notifies
 * `initialized` and then `textDocument/didOpen` for every document held, in the order each was
 * first set, and is `warming` while one of its progress tokens is open, else `ready`. A token opens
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
  private readonly options: LanguageServerOptions;

  constructor(options: LanguageServerOptions) {
    this.options = options;
  }

  get state(): BackendState {
    throw new Error('SEAT: LanguageServer.state (U8.1.1)');
  }

  /** Lives started after the first. */
  get restarts(): number {
    throw new Error('SEAT: LanguageServer.restarts (U8.1.1)');
  }

  /** Why the latest life ended; absent until one has. */
  get lastError(): ResolverError | undefined {
    throw new Error('SEAT: LanguageServer.lastError (U8.1.1)');
  }

  start(): void {
    throw new Error('SEAT: LanguageServer.start (U8.1.1)');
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
  ready(_warmupMs: number): Promise<void> {
    throw new Error('SEAT: LanguageServer.ready (U8.1.1)');
  }

  /**
   * A request on the current life when it is `warming` or `ready`; otherwise it settles at once as
   * `{ ok: false, code: 'closed', message: 'language server not ready' }`. Never rejects.
   */
  request(_method: string, _params: unknown): Promise<RpcOutcome> {
    throw new Error('SEAT: LanguageServer.request (U8.1.1)');
  }

  /**
   * Holds `text` as the document at `uri`, version 1 when new, else its version plus one. When the
   * current life is `warming` or `ready`, the server is told at once: `textDocument/didOpen` (`{
   * textDocument: { uri, languageId: 'python', version, text } }`) when that life has not opened the
   * document, else `textDocument/didChange` (`{ textDocument: { uri, version }, contentChanges: [{
   * text }] }`, the full text). Otherwise the next initialized life opens it.
   */
  setDocument(_uri: string, _text: string): void {
    throw new Error('SEAT: LanguageServer.setDocument (U8.1.1)');
  }

  /** Forgets the document; `textDocument/didClose` (`{ textDocument: { uri } }`) when the current life opened it. */
  removeDocument(_uri: string): void {
    throw new Error('SEAT: LanguageServer.removeDocument (U8.1.1)');
  }

  hasDocument(_uri: string): boolean {
    throw new Error('SEAT: LanguageServer.hasDocument (U8.1.1)');
  }

  /**
   * Ends the server for good: `stopped`. An initialized life gets `shutdown` (awaited at most
   * SHUTDOWN_MS) and `exit`, then its connection is closed, which kills the process; a life still
   * starting is killed. That exit spends nothing and starts nothing. Idempotent; never rejects.
   */
  close(): Promise<void> {
    throw new Error('SEAT: LanguageServer.close (U8.1.1)');
  }
}
