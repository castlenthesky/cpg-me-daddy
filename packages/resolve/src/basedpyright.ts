// SEAT (U8.1.1, BMO-36; controller decision 174): C-RESOLVE's headless checker link,
// basedpyright-langserver over stdio. Ported from archive 21754b4:src/resolve/vscodeDefinitionResolver.ts
// (the nine host-independent behaviours) with the host's definition command replaced by an LSP
// request (lsp/server.ts), and its one synchronous call (realpathSync) replaced by the injected async
// `realpath`. Not in the engine's default chain yet (decision 174b).
import type { WorkspacePath } from '@cpg/model';
import type {
  ProcessHost,
  RefSite,
  Resolution,
  ResolveBatch,
  ResolveBudget,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';

/** M-RESOLVE-warmup: 12 requests in flight (sequential never finishes; unbounded floods the server). */
export const DEFAULT_CONCURRENCY = 12;
/** C-RESOLVE Q6: 3, then permanently degraded (INV-23). */
export const DEFAULT_RESTART_BUDGET = 3;
/** C-RESOLVE ResolveBudget's defaults (perFileMs: owner decision 3B). */
export const DEFAULT_BUDGET: ResolveBudget = { perSiteMs: 250, perFileMs: 900, warmupMs: 4000 };

export interface BasedpyrightOptions {
  readonly host: ProcessHost;
  /**
   * The server's argv, e.g. `[<node_modules/.bin/basedpyright-langserver>, '--stdio']`. The binary is
   * the composition root's to find: it is not a dependency of @cpg/resolve (decision 174c).
   */
  readonly command: readonly [string, ...string[]];
  /** Reads a source file the server must open before it is asked about it (fs.promises.readFile). */
  readonly readText: (absolutePath: string) => Promise<string>;
  /** The canonical spelling of an absolute path (fs.promises.realpath); rejects when there is none. */
  readonly realpath: (absolutePath: string) => Promise<string>;
  /** Requests in flight per batch; default DEFAULT_CONCURRENCY. */
  readonly concurrency?: number;
  /** Default DEFAULT_RESTART_BUDGET (lsp/server.ts `restartBudget`). */
  readonly restartBudget?: number;
  /** The budget of a resolve whose `ctx.budget` is absent; default DEFAULT_BUDGET. */
  readonly budget?: ResolveBudget;
}

/**
 * id `basedpyright`, precision `checker`; capabilities: extensions `['.py', '.pyi']`, kinds `['call',
 * 'import', 'receiver', 'receiver-type', 'base']`, host `headless`, maxConcurrentFiles 1. A site's
 * absolute path is `<rootPath>/<filePath>` (rootPath's trailing `/` dropped), its URI that path's
 * `file:` URL (node:url pathToFileURL).
 *
 * `open(workspace)`: keeps the workspace; realRoot is `await realpath(rootPath)`, or rootPath when
 * that rejects; then starts one LanguageServer (lsp/server.ts: `command`, rootUri the root's URI,
 * `restartBudget`) without waiting for it. `close()`: closes it; resolve rejects again after.
 *
 * `fileChanged(filePath, text)`: for a `.py` or `.pyi` path while open: text sets the document at
 * its URI (the server sends didOpen or didChange); null removes it (didClose). Otherwise nothing.
 * Never rejects.
 *
 * `resolve(filePath, refs, ctx)`, budget `ctx.budget ?? options.budget ?? DEFAULT_BUDGET`; one answer per ref, in
 * ref order, resolvedBy `basedpyright`; every open answer confidence 0 (`unresolved` of
 * resolution.ts). In order:
 * 1. Before open or after close: rejects `workspace-not-open` (INV-6). No refs: no answers.
 * 2. `ctx.token` already cancelled: every site `cancelled` (INV-20). A path not ending `.py` or
 *    `.pyi`: every site `unsupported-language`. Neither asks the server.
 * 3. The readiness gate, `server.ready(warmupMs)`. Then `degraded` or `stopped`: every site
 *    `backend-unavailable` (INV-23); `starting`: every site `not-warm`.
 * 4. When the server holds no document at the file's URI: `readText(<absolute path>)`, then set it
 *    (unless fileChanged set it meanwhile). A rejection: every site `provider-error`.
 * 5. The deadline is now + perFileMs (INV-19). min(concurrency, refs.length) workers take the sites
 *    in ref order. Before taking a site, a cancelled token answers it and every site not yet taken
 *    `cancelled` (checked between requests, INV-20); a passed deadline answers it `timeout`. Each
 *    site: `await server.ready(warmupMs)`, then `textDocument/typeDefinition` for a `receiver-type`
 *    site, else `textDocument/definition`, with `{ textDocument: { uri }, position: { line: row,
 *    character: column } }`. When neither has settled by min(now + perSiteMs, deadline), the site is
 *    `timeout` (a late answer is ignored).
 * 6. An answer that settled closed is `backend-unavailable`; one with a JSON-RPC error
 *    `provider-error`; an ok one is placed as `placeAnswer` says.
 * Diagnostics: backend the server's state after the last site, timedOutSites the `timeout` answers,
 * degraded when that state is `degraded` or timedOutSites > 0 (INV-19), elapsedMs from the call.
 * `status()`: the server's state (`stopped` before open and after close), restarts and lastError.
 */
export class BasedpyrightResolver implements Resolver {
  readonly id = 'basedpyright';
  readonly precision = 'checker';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.py', '.pyi'],
    kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };
  private readonly options: BasedpyrightOptions;

  constructor(options: BasedpyrightOptions) {
    this.options = options;
  }

  async open(_workspace: ResolverWorkspace): Promise<void> {
    throw new Error('SEAT: BasedpyrightResolver.open (U8.1.1)');
  }

  async fileChanged(_filePath: WorkspacePath, _text: string | null): Promise<void> {
    throw new Error('SEAT: BasedpyrightResolver.fileChanged (U8.1.1)');
  }

  async resolve(
    _filePath: WorkspacePath,
    _refs: readonly RefSite[],
    _ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    throw new Error('SEAT: BasedpyrightResolver.resolve (U8.1.1)');
  }

  status(): ResolverStatus {
    throw new Error('SEAT: BasedpyrightResolver.status (U8.1.1)');
  }

  async close(): Promise<void> {
    throw new Error('SEAT: BasedpyrightResolver.close (U8.1.1)');
  }
}

/**
 * The archive's nine behaviours on one ok answer, for `site` (the archive's resolveOne):
 * - The result is null (no locations), a Location (`uri`, `range`), a LocationLink (`targetUri`;
 *   `targetSelectionRange`, else `targetRange`), or an array of those. Anything else, or an array
 *   holding anything else: `provider-error`. A location's position is its range's `start` (`line`
 *   as row, `character` as column).
 * - Each location's path is `canonical(uri)`, in the walker's literal form or none.
 * - No location: `no-definition`. Drop every location equal to the site's own file and position;
 *   none left: `self`. Keep those whose path `isIndexed` holds; none: `no-definition`
 *   (unresolved, never external: an external answer would stop the chain before python-path's
 *   builtin answer). Dedupe on path, row and column, first seen kept: more than one left is
 *   `ambiguous`, confidence 0.5, definition the first; one is `resolved`, confidence 1. The
 *   definition is `{ filePath, position: { row, column } }`.
 * - `warming` is true when the server was `warming` when the answer arrived: a `no-definition`
 *   is then `not-warm` (C-RESOLVE may_not: no-definition while warming).
 */
export function placeAnswer(
  _site: RefSite,
  _result: unknown,
  _context: {
    readonly canonical: (uri: string) => Promise<WorkspacePath | undefined>;
    readonly isIndexed: (filePath: WorkspacePath) => boolean;
    readonly warming: boolean;
    readonly resolvedBy: string;
  },
): Promise<Resolution> {
  throw new Error('SEAT: placeAnswer (U8.1.1)');
}

/**
 * Path canonicalisation to the walker's literal form (the archive's toWorkspacePath, made async).
 * A `file:` URI's path (node:url fileURLToPath; any other URI, or one it refuses: undefined). Under
 * `rootPath` (its trailing `/` dropped) at a segment boundary: model's toWorkspacePath(rootPath,
 * path). Else `await realpath(path)` (a rejection: undefined), and under `realRoot` the same with
 * realRoot. Else undefined: a location outside the workspace. A path toWorkspacePath refuses is
 * undefined. Never rejects.
 */
export function canonicalPath(
  _uri: string,
  _roots: {
    readonly rootPath: string;
    readonly realRoot: string;
    readonly realpath: (absolutePath: string) => Promise<string>;
  },
): Promise<WorkspacePath | undefined> {
  throw new Error('SEAT: canonicalPath (U8.1.1)');
}
