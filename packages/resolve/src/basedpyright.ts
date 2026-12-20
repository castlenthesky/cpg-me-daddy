// REAL (U8.1.1, BMO-36; controller decision 174): C-RESOLVE's headless checker link,
// basedpyright-langserver over stdio. Ported from archive 21754b4:src/resolve/vscodeDefinitionResolver.ts
// (the nine host-independent behaviours) with the host's definition command replaced by an LSP
// request (lsp/server.ts), and its one synchronous call (realpathSync) replaced by the injected async
// `realpath`. Not in the engine's default chain yet (decision 174b).
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRecord, toWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionSite,
  ProcessHost,
  RefSite,
  Resolution,
  ResolutionReason,
  ResolveBatch,
  ResolveBudget,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
  ResolutionTarget,
} from './contract';
import { LanguageServer } from './lsp/server';
import { isModuleTarget } from './python-path';
import { ambiguous, unresolved } from './resolution';

/** M-RESOLVE-warmup: 12 requests in flight (sequential never finishes; unbounded floods the server). */
const DEFAULT_CONCURRENCY = 12;
/** C-RESOLVE Q6: 3, then permanently degraded (INV-23). */
const DEFAULT_RESTART_BUDGET = 3;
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

interface Session {
  readonly workspace: ResolverWorkspace;
  readonly rootPath: string;
  readonly realRoot: string;
  readonly realpath: (absolutePath: string) => Promise<string>;
  readonly server: LanguageServer;
}

const isPython = (p: string) => p.endsWith('.py') || p.endsWith('.pyi');
const trimRoot = (r: string) => r.replace(/\/+$/, '');
const absPath = (r: string, f: WorkspacePath) => `${trimRoot(r)}/${f}`;
const fileUri = (r: string, f: WorkspacePath) => pathToFileURL(absPath(r, f)).href;
const under = (r: string, p: string) => p === trimRoot(r) || p.startsWith(`${trimRoot(r)}/`);
function toWs(root: string, abs: string): WorkspacePath | undefined {
  try {
    return toWorkspacePath(root, abs);
  } catch {
    return undefined;
  }
}

function parseLocations(result: unknown) {
  if (result === null) return [];
  const out: { uri: string; position: { row: number; column: number } }[] = [];
  for (const item of Array.isArray(result) ? result : [result]) {
    if (!isRecord(item)) return undefined;
    const link = 'targetUri' in item;
    const uri = link ? item['targetUri'] : item['uri'];
    const range = link ? (item['targetSelectionRange'] ?? item['targetRange']) : item['range'];
    const s = isRecord(range) && isRecord(range['start']) ? range['start'] : undefined;
    const [line, col] = s ? [s['line'], s['character']] : [undefined, undefined];
    if (typeof uri !== 'string' || typeof line !== 'number' || typeof col !== 'number')
      return undefined;
    out.push({ uri, position: { row: line, column: col } });
  }
  return out;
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
  private session: Session | undefined;
  private lastServer: LanguageServer | undefined;

  constructor(private readonly options: BasedpyrightOptions) {}

  async open(workspace: ResolverWorkspace): Promise<void> {
    const { host, command, realpath, restartBudget } = this.options;
    const realRoot = await realpath(workspace.rootPath).catch(() => workspace.rootPath);
    const server = new LanguageServer({
      host,
      command,
      rootUri: pathToFileURL(trimRoot(workspace.rootPath) || '/').href,
      restartBudget: restartBudget ?? DEFAULT_RESTART_BUDGET,
    });
    server.start();
    this.session = { workspace, rootPath: workspace.rootPath, realRoot, realpath, server };
    this.lastServer = server;
  }

  async fileChanged(filePath: WorkspacePath, text: string | null): Promise<void> {
    const s = this.session;
    if (!s || !isPython(filePath)) return;
    const uri = fileUri(s.rootPath, filePath);
    if (text === null) s.server.removeDocument(uri);
    else s.server.setDocument(uri, text);
  }

  async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const startedAt = Date.now();
    const s = this.session;
    if (!s) throw new Error('workspace-not-open');
    const { server, rootPath } = s;
    const batch = (resolutions: readonly Resolution[], timedOutSites = 0): ResolveBatch => ({
      resolutions,
      diagnostics: {
        resolverId: this.id,
        filePath,
        siteCount: refs.length,
        backend: server.state,
        degraded: server.state === 'degraded' || timedOutSites > 0,
        elapsedMs: Date.now() - startedAt,
        timedOutSites,
      },
    });
    const all = (reason: ResolutionReason) =>
      batch(refs.map((ref) => unresolved(ref, this.id, reason)));

    if (refs.length === 0) return batch([]);
    if (ctx?.token?.isCancellationRequested) return all('cancelled');
    if (!isPython(filePath)) return all('unsupported-language');

    const budget = ctx?.budget ?? this.options.budget ?? DEFAULT_BUDGET;
    await server.ready(budget.warmupMs);
    if (server.state === 'degraded' || server.state === 'stopped')
      return all('backend-unavailable');
    if (server.state === 'starting') return all('not-warm');

    const uri = fileUri(rootPath, filePath);
    if (!server.hasDocument(uri)) {
      const text = await this.options.readText(absPath(rootPath, filePath)).catch(() => undefined);
      if (text === undefined) return all('provider-error');
      if (!server.hasDocument(uri)) server.setDocument(uri, text);
    }

    const deadline = Date.now() + budget.perFileMs;
    const results = refs.map((ref) => unresolved(ref, this.id, 'cancelled'));
    let next = 0;
    let timedOutSites = 0;
    const worker = async (): Promise<void> => {
      while (!ctx?.token?.isCancellationRequested && next < refs.length) {
        const i = next++;
        const ref = refs[i];
        if (!ref) return;
        if (
          ref.kind === 'import' &&
          ref.importBinding !== undefined &&
          ref.importBinding.imported === undefined
        ) {
          results[i] = unresolved(ref, this.id, 'module-binding');
          continue;
        }
        const ms = Math.min(budget.perSiteMs, deadline - Date.now());
        const answer =
          ms <= 0
            ? unresolved(ref, this.id, 'timeout')
            : await this.ask(s, uri, ref, budget.warmupMs, ms);
        if (answer.reason === 'timeout') timedOutSites += 1;
        results[i] = answer;
      }
    };
    const n = Math.min(Math.max(1, this.options.concurrency ?? DEFAULT_CONCURRENCY), refs.length);
    await Promise.all(Array.from({ length: n }, worker));
    return batch(results, timedOutSites);
  }

  status(): ResolverStatus {
    const s = this.session?.server ?? this.lastServer;
    return {
      resolverId: this.id,
      state: s?.state ?? 'stopped',
      restarts: s?.restarts ?? 0,
      ...(s?.lastError ? { lastError: s.lastError } : {}),
    };
  }

  async close(): Promise<void> {
    const s = this.session;
    this.session = undefined;
    await s?.server.close();
  }

  private ask(s: Session, uri: string, ref: RefSite, warmupMs: number, ms: number) {
    const fail = (r: ResolutionReason) => unresolved(ref, this.id, r);
    let expired = false;
    return new Promise<Resolution>((resolve) => {
      const t = setTimeout(() => {
        expired = true;
        resolve(fail('timeout'));
      }, ms);
      void (async () => {
        await s.server.ready(warmupMs);
        if (expired) return;
        const method =
          ref.kind === 'receiver-type' ? 'textDocument/typeDefinition' : 'textDocument/definition';
        const out = await s.server.request(method, {
          textDocument: { uri },
          position: { line: ref.position.row, character: ref.position.column },
        });
        if (expired) return;
        const answer = out.ok
          ? await placeAnswer(ref, out.result, {
              canonical: (u) => canonicalPath(u, s),
              isIndexed: (p) => s.workspace.definitions.isIndexed(p),
              symbolAt: (p, row, column) => s.workspace.definitions.symbolAt(p, row, column),
              warming: s.server.state === 'warming',
              resolvedBy: this.id,
            })
          : fail(out.code === 'closed' ? 'backend-unavailable' : 'provider-error');
        clearTimeout(t);
        resolve(answer);
      })();
    });
  }
}

/**
 * The archive's nine behaviours on one ok answer, for `site` (the archive's resolveOne), plus exact
 * symbol mapping (controller decision 193):
 * - The result is null (no locations), a Location (`uri`, `range`), a LocationLink (`targetUri`;
 *   `targetSelectionRange`, else `targetRange`), or an array of those. Anything else, or an array
 *   holding anything else: `provider-error`. A location's position is its range's `start` (`line`
 *   as row, `character` as column).
 * - Each location's path is `canonical(uri)`, in the walker's literal form or none.
 * - No location: `no-definition`. Drop every location equal to the site's own file and position;
 *   none left: `self`. Keep those whose path `isIndexed` holds; none: `no-definition`
 *   (unresolved, never external: an external answer would stop the chain before python-path's
 *   builtin answer). Dedupe on path, row and column, first seen kept.
 * - Map each kept location in order through `symbolAt(filePath, row, column)` (decision 193). When
 *   any maps to `undefined`, return `no-definition` (no definition, no target). Otherwise, more
 *   than one kept location is `ambiguous`, confidence 0.5, and one is `resolved`, confidence 1;
 *   `definition` is the first `{ filePath, position: { row, column } }`, and `target` is
 *   `{ fqn, filePath }` for the first location's fqn (INV-13). An `ambiguous` answer also has
 *   `candidates` (contract.ts; BMO-266) when its locations map to two or more fqns.
 * - `warming` is true when the server was `warming` when the answer arrived: a `no-definition`
 *   is then `not-warm` (C-RESOLVE may_not: no-definition while warming).
 */
export async function placeAnswer(
  site: RefSite,
  result: unknown,
  ctx: {
    readonly canonical: (uri: string) => Promise<WorkspacePath | undefined>;
    readonly isIndexed: (filePath: WorkspacePath) => boolean;
    /** The exact lookup each kept location maps through (controller decision 193). */
    readonly symbolAt: (filePath: WorkspacePath, row: number, column: number) => string | undefined;
    readonly warming: boolean;
    readonly resolvedBy: string;
  },
): Promise<Resolution> {
  const raw = parseLocations(result);
  if (!raw) return unresolved(site, ctx.resolvedBy, 'provider-error');
  const miss = () => unresolved(site, ctx.resolvedBy, ctx.warming ? 'not-warm' : 'no-definition');
  if (raw.length === 0) return miss();
  let nonSelf = 0;
  const distinct = new Map<string, DefinitionSite>();
  for (const { uri, position: p } of raw) {
    const filePath = await ctx.canonical(uri);
    if (
      filePath === site.filePath &&
      p.row === site.position.row &&
      p.column === site.position.column
    )
      continue;
    nonSelf += 1;
    if (!filePath || !ctx.isIndexed(filePath)) continue;
    const key = `${filePath}\0${String(p.row)}\0${String(p.column)}`;
    if (!distinct.has(key)) distinct.set(key, { filePath, position: p });
  }
  if (nonSelf === 0) return unresolved(site, ctx.resolvedBy, 'self');
  const [first, ...rest] = distinct.values();
  if (!first) return miss();
  const firstFqn = ctx.symbolAt(first.filePath, first.position.row, first.position.column);
  if (firstFqn === undefined) return miss();
  const target = { fqn: firstFqn, filePath: first.filePath };
  const others: ResolutionTarget[] = [];
  let anyModule = isModuleTarget(target);
  for (const { filePath, position } of rest) {
    const fqn = ctx.symbolAt(filePath, position.row, position.column);
    if (fqn === undefined) return miss();
    others.push({ fqn, filePath });
    if (isModuleTarget({ fqn, filePath })) anyModule = true;
  }
  if (anyModule) {
    return site.kind === 'import' ? unresolved(site, ctx.resolvedBy, 'module-binding') : miss();
  }
  if (others.length > 0)
    return { ...ambiguous(site, ctx.resolvedBy, target, others), definition: first };
  return {
    refId: site.id,
    status: 'resolved',
    definition: first,
    target,
    resolvedBy: ctx.resolvedBy,
    confidence: 1,
  };
}

/**
 * Path canonicalisation to the walker's literal form (the archive's toWorkspacePath, made async).
 * A `file:` URI's path (node:url fileURLToPath; any other URI, or one it refuses: undefined). Under
 * `rootPath` (its trailing `/` dropped) at a segment boundary: model's toWorkspacePath(rootPath,
 * path). Else `await realpath(path)` (a rejection: undefined), and under `realRoot` the same with
 * realRoot. Else undefined: a location outside the workspace. A path toWorkspacePath refuses is
 * undefined. Never rejects.
 */
export async function canonicalPath(
  uri: string,
  roots: {
    readonly rootPath: string;
    readonly realRoot: string;
    readonly realpath: (absolutePath: string) => Promise<string>;
  },
): Promise<WorkspacePath | undefined> {
  if (!uri.startsWith('file:')) return undefined;
  let filePath: string;
  try {
    filePath = fileURLToPath(uri);
  } catch {
    return undefined;
  }
  if (under(roots.rootPath, filePath)) return toWs(roots.rootPath, filePath);
  const real = await roots.realpath(filePath).catch(() => undefined);
  return real !== undefined && under(roots.realRoot, real) ? toWs(roots.realRoot, real) : undefined;
}
