// SEAT (U6c.3a, BMO-58; controller decision 141): basedpyright over stdio, out of band, driven by
// @cpg/resolve's createLspConnection. The process is spawned through a ProcessHost, never here.
import type { WorkspacePath } from '@cpg/model';
import type { ProcessHost } from '@cpg/resolve';
import type { HarnessSite, RawLocation } from './compare';

/** The version decision 141 pins; the report shows it beside the one the server names. */
export const PINNED_BASEDPYRIGHT = '1.40.2';
export const ORACLE_BINARY = 'basedpyright-langserver';

/**
 * Decision 141. With `env.CPG_BASEDPYRIGHT` set (non-empty): that path when `isFile` says so, else
 * undefined (an explicit path that is not there never falls back to PATH). Otherwise the first
 * `<dir>/basedpyright-langserver` that `isFile` accepts, over `env.PATH` split on `:` in order, empty
 * entries skipped; undefined when none.
 */
export function findOracle(
  _env: Readonly<Record<string, string | undefined>>,
  _isFile: (path: string) => boolean,
): string | undefined {
  throw new Error('SEAT: findOracle (U6c.3a)');
}

export type OracleReply =
  | { readonly kind: 'locations'; readonly locations: readonly RawLocation[] }
  | { readonly kind: 'failed'; readonly reason: 'error' | 'timeout' | 'unavailable' };

export interface OracleStats {
  /** Requests that did not settle within `timeoutMs`. */
  readonly timeouts: number;
  /** Servers spawned after the first. */
  readonly restarts: number;
  /** Requests answered with a JSON-RPC error. */
  readonly errors: number;
}

export interface Oracle {
  /** `serverInfo.name` and `.version` from initialize, `<name> <version>`; `unknown` when absent. */
  readonly server: string;
  ask(site: HarnessSite): Promise<OracleReply>;
  stats(): OracleStats;
  /** Sends `shutdown` (awaited, at most `timeoutMs`) and `exit`, then closes the connection. */
  close(): Promise<void>;
}

export interface OracleOptions {
  readonly host: ProcessHost;
  readonly command: string;
  /** The workspace root, absolute. Never the process's cwd: the server is spawned without one. */
  readonly root: string;
  /** Opened with didOpen after each initialize, in this order. */
  readonly files: readonly WorkspacePath[];
  readonly readText: (absolutePath: string) => string;
  readonly timeoutMs: number;
  readonly maxRestarts: number;
}

/**
 * Starts the server: `host.spawn(command, ['--stdio'])` (no options), `createLspConnection` over it,
 * `initialize` with `{ processId: null, rootUri, workspaceFolders: [{ uri: rootUri, name: 'harness' }],
 * capabilities: { textDocument: { definition: { linkSupport: true }, typeDefinition: { linkSupport:
 * true } } } }` (rootUri = `pathToFileURL(root).href`), then the `initialized` notification and one
 * `textDocument/didOpen` per file (`{ uri, languageId: 'python', version: 1, text: readText(abs) }`).
 * A failed initialize rejects with an Error whose message starts `oracle initialize failed:`.
 *
 * `ask(site)`: `textDocument/typeDefinition` for a `receiver-type` site, else
 * `textDocument/definition`, with `{ textDocument: { uri }, position: { line: row, character:
 * column } }`.
 * - ok: `locations` from the result: null -> []; one object or an array of them; each a LocationLink
 *   (`targetUri`, `targetSelectionRange ?? targetRange`) or a Location (`uri`, `range`), LSP's
 *   `{ line, character }` read as row and column.
 * - a numeric error: `failed` `error`, counted in `errors`.
 * - not settled within `timeoutMs`: `failed` `timeout`, counted in `timeouts` (a late answer is
 *   ignored).
 * - `closed` (the server exited): when `restarts < maxRestarts`, the server is started again exactly
 *   as above (once, however many asks saw that same server close), `restarts` counts it, and the site
 *   is asked once more on the new server, whose outcome is that ask's (a second `closed` is
 *   `failed` `unavailable`). With no restart left, or when the restart itself fails: `failed`
 *   `unavailable`.
 */
export function openOracle(_options: OracleOptions): Promise<Oracle> {
  throw new Error('SEAT: openOracle (U6c.3a)');
}

/** Asks every site, at most `concurrency` asks in flight; replies in `sites` order. */
export function askAll(
  _oracle: Oracle,
  _sites: readonly HarnessSite[],
  _concurrency: number,
): Promise<readonly OracleReply[]> {
  throw new Error('SEAT: askAll (U6c.3a)');
}
