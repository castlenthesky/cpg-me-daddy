// REAL (U8.1.1, BMO-36; controller decision 174): C-RESOLVE's headless checker link,
// basedpyright-langserver over stdio. Ported from archive 21754b4:src/resolve/vscodeDefinitionResolver.ts
// (the nine host-independent behaviours) with the host's definition command replaced by an LSP
// request (lsp/server.ts), and its one synchronous call (realpathSync) replaced by the injected async
// `realpath`. Not in the engine's default chain yet (decision 174b). Since U9.1.2 (decision 546) the
// per-site loop and placement live in lsp/link.ts (LspCheckerLink), shared with the TypeScript link.
import type { WorkspacePath } from '@cpg/model';
import type { RefSite, ResolutionReason, ResolverCapabilities } from './contract';
import { fileURLToPath } from 'node:url';
import { LspCheckerLink, type LspLinkOptions, type OutsideKind } from './lsp/link';

export { canonicalPath, DEFAULT_BUDGET, placeAnswer } from './lsp/link';

/**
 * The server's argv, e.g. `[<node_modules/.bin/basedpyright-langserver>, '--stdio']`. The binary is
 * the composition root's to find: it is not a dependency of @cpg/resolve (decision 174c).
 */
export type BasedpyrightOptions = LspLinkOptions;

const isPython = (p: string) => p.endsWith('.py') || p.endsWith('.pyi');

/**
 * Owner request 2026-12-22: what a `file:` location outside the workspace is, by its path. In
 * order: typeshed's `stdlib/` (the stubs basedpyright ships) `builtin`; typeshed's `stubs/` (a
 * third-party package's stubs), a `site-packages/` or a `dist-packages/` directory `library`; a
 * `lib/python3/` or `lib/python3.N/` directory (an interpreter's standard library) `builtin`.
 * Anything else, and a URI that is not a file's, is not named.
 */
export function pythonOutside(uri: string): OutsideKind | undefined {
  if (!uri.startsWith('file:')) return undefined;
  let path: string;
  try {
    path = fileURLToPath(uri);
  } catch {
    return undefined;
  }
  if (/\/typeshed(-fallback)?\/stdlib\//.test(path)) return 'builtin';
  if (/\/typeshed(-fallback)?\/stubs\//.test(path)) return 'library';
  if (/\/(site|dist)-packages\//.test(path)) return 'library';
  if (/\/lib\/python3(\.\d+)?\//.test(path)) return 'builtin';
  return undefined;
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
export class BasedpyrightResolver extends LspCheckerLink {
  readonly id = 'basedpyright';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.py', '.pyi'],
    kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };

  protected reads(filePath: WorkspacePath): boolean {
    return isPython(filePath);
  }

  protected override outside(uri: string): OutsideKind | undefined {
    return pythonOutside(uri);
  }

  /** A whole-module import binding (no imported name) is `module-binding`, never asked. */
  protected override before(ref: RefSite): ResolutionReason | undefined {
    return ref.kind === 'import' &&
      ref.importBinding !== undefined &&
      ref.importBinding.imported === undefined
      ? 'module-binding'
      : undefined;
  }
}
