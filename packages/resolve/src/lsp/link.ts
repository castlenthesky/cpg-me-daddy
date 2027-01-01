// REAL (U8.1.1, BMO-36; controller decisions 174 and 546): a checker link over one LanguageServer, shared by
// TyResolver and TsCheckerResolver.
// Each link says which files it reads, which sites it answers without asking, and how an answer is
// settled; the per-site loop, the budget and the nine behaviours' placement are this file's.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRecord, toWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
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
} from '../contract';
import { isModuleTarget } from '../python-path';
import { ambiguous, unresolved } from '../resolution';
import type { RpcOutcome } from './connection';
import { LanguageServer, type LanguageServerOptions } from './server';

/** M-RESOLVE-warmup: 12 requests in flight (sequential never finishes; unbounded floods the server). */
const DEFAULT_CONCURRENCY = 12;
/** C-RESOLVE Q6: 3, then permanently degraded (INV-23). */
const DEFAULT_RESTART_BUDGET = 3;
/** C-RESOLVE ResolveBudget's defaults (perFileMs: owner decision 3B). */
export const DEFAULT_BUDGET: ResolveBudget = { perSiteMs: 250, perFileMs: 900, warmupMs: 4000 };

/** Building a program for a file no project holds took 250 ms (cpg's vitest.config.mts); 20 times that. */
const DEFAULT_COLD_SITE_MS = 5000;

export interface LspLinkOptions {
  readonly host: ProcessHost;
  /** The server's argv. The binary is the composition root's to find (decision 174c). */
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
  /** The allowance of a cold site (`asksCold`); default DEFAULT_COLD_SITE_MS. */
  readonly coldSiteMs?: number;
  /**
   * Owner request 2026-12-22: answer a site whose every location lies outside the workspace in a
   * place the link's `outside` names (the standard library, an installed library) `external`, as
   * `placeAnswer`'s `outside` says. For a link that fills (asked after the shipped links), never
   * one asked first: an external answer stops the chain. Default false.
   */
  readonly outsideExternal?: boolean;
  /** Each thing the user must hear of, once: sites the server left unanswered, a refused server or setting. */
  readonly onWarning: (message: string) => void;
}

/** The reasons of a site the server was asked and gave no answer to. */
const LOST: ReadonlySet<ResolutionReason> = new Set([
  'backend-unavailable',
  'not-warm',
  'provider-error',
  'timeout',
]);

export const isLost = (answer?: Resolution): boolean =>
  answer?.reason !== undefined && LOST.has(answer.reason);

/** Where a location outside the workspace is: the language's own library, or an installed one. */
export type OutsideKind = 'builtin' | 'library';

/** What a link's own server is told and asked beyond the command and the root (`LanguageServerOptions`). */
export type LinkServerOptions = Pick<
  LanguageServerOptions,
  'initializationOptions' | 'refuses' | 'onShowMessage'
>;

/** What `placeAnswer` reads of the workspace for one answer. */
export interface PlaceContext {
  readonly canonical: (uri: string) => Promise<WorkspacePath | undefined>;
  readonly isIndexed: (filePath: WorkspacePath) => boolean;
  /** The exact lookup each kept location maps through (controller decision 193). */
  readonly symbolAt: (filePath: WorkspacePath, row: number, column: number) => string | undefined;
  readonly warming: boolean;
  readonly resolvedBy: string;
  /** What a location outside the root is (`LspLinkOptions.outsideExternal`). */
  readonly outside?: (uri: string) => OutsideKind | undefined;
}

/** What a link's own `place` may read beside the context. */
export interface PlaceSources {
  readonly definitions: DefinitionLookup;
  /**
   * The result of another request, at the site or at another place of its file; undefined when the server
   * gave none.
   */
  readonly ask: (
    method: 'textDocument/hover' | 'textDocument/typeDefinition' | 'textDocument/definition',
    position?: DefinitionSite['position'],
  ) => Promise<unknown>;
  /** The text of the site's file, as the server was given it. */
  readonly text?: string | undefined;
}

/** A question a link asks for itself, about no site (`LspCheckerLink.askAll`). */
export interface OwnQuestion {
  readonly filePath: WorkspacePath;
  readonly position: DefinitionSite['position'];
  readonly method: 'textDocument/hover' | 'textDocument/definition';
}

interface Session {
  readonly workspace: ResolverWorkspace;
  readonly rootPath: string;
  readonly realRoot: string;
  readonly realpath: (absolutePath: string) => Promise<string>;
  readonly server: LanguageServer;
}

const placeIn = (uri: string, { row, column }: DefinitionSite['position']) => ({
  textDocument: { uri },
  position: { line: row, character: column },
});
const trimRoot = (r: string) => r.replace(/\/+$/, '');
export const absPath = (r: string, f: WorkspacePath) => `${trimRoot(r)}/${f}`;
const fileUri = (r: string, f: WorkspacePath) => pathToFileURL(absPath(r, f)).href;
const under = (r: string, p: string) => p === trimRoot(r) || p.startsWith(`${trimRoot(r)}/`);
function toWs(root: string, abs: string): WorkspacePath | undefined {
  try {
    return toWorkspacePath(root, abs);
  } catch {
    return undefined;
  }
}

export function parseLocations(result: unknown) {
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
 * The shared body of a checker link (its subclass's doc comment is the link's spec). A subclass
 * gives `id`, `capabilities` and three hooks: `reads(filePath)` (the files it opens and answers;
 * `fileChanged` ignores the rest and `resolve` answers every site of another file
 * `unsupported-language`), `before(ref)` (required: a reason to answer a site with, unresolved, without
 * asking the server; `undefined` asks), and `settle(ref, answer)` (applied to each answer `placeAnswer`
 * placed; default the answer itself).
 */
export abstract class LspCheckerLink implements Resolver {
  abstract readonly id: string;
  readonly precision = 'checker';
  abstract readonly capabilities: ResolverCapabilities;
  private session: Session | undefined;
  private live: { readonly rootPath: string; readonly server: LanguageServer } | undefined;
  private lastServer: LanguageServer | undefined;

  constructor(private readonly options: LspLinkOptions) {}

  protected abstract reads(filePath: WorkspacePath): boolean;

  protected abstract before(ref: RefSite): ResolutionReason | undefined;

  /**
   * Whether the first site asked of a file is asked alone, with `coldSiteMs` in place of
   * `perSiteMs`, and `perFileMs` starts after it (decision 544): a server that builds a program for the
   * file does it on that site. Default false. A cold site that times out is the link's last one.
   */
  protected readonly asksCold: boolean = false;
  private coldExpired = false;
  /** The files a site was asked of: the first site of any other is cold. */
  private readonly begun = new Set<WorkspacePath>();

  /**
   * Whether the link stops asking once as many asked sites in a row have timed out as it keeps in flight,
   * with no reply to any site in between, a late one included (loop 15 decision 690): each site from then
   * on is `backend-unavailable`. Default false.
   */
  protected readonly stopsWhenSilent: boolean = false;
  private timeoutsInARow = 0;
  /** Whether the link has stopped asking. */
  private silent = false;
  /** The sites the server left unanswered, over every file. */
  private lost = 0;

  /**
   * Says how many sites the server left unanswered, and why, if there are any (loop 15 decision 677): a server
   * that has started again is not `degraded`, and what it was asked before is lost all the same.
   */
  protected sayLost(checker: string, shipped: string): void {
    const { lost } = this;
    this.lost = 0;
    if (lost > 0)
      this.options.onWarning(
        `${checker} did not answer ${String(lost)} site(s)${this.because()}; they keep ${shipped}'s answers`,
      );
  }

  /** Counts sites that the server was to answer and did not, for `sayLost`. */
  protected unanswered(sites: number): void {
    this.lost += sites;
  }

  /** ` (<why the server last failed>)`, or nothing when it did not. */
  protected because(): string {
    const why = this.silent ? 'it stopped answering' : this.status().lastError?.message;
    return why === undefined ? '' : ` (${why})`;
  }

  private get concurrency(): number {
    return Math.max(1, this.options.concurrency ?? DEFAULT_CONCURRENCY);
  }

  protected settle(_ref: RefSite, answer: Resolution): Resolution {
    return answer;
  }

  /** What the link's server is told and asked at each start; default nothing. */
  protected serverOptions(): LinkServerOptions {
    return {};
  }

  /** The answer of an ok definition result; default `placeAnswer`'s. */
  protected place(
    ref: RefSite,
    result: unknown,
    ctx: PlaceContext,
    _sources: PlaceSources,
  ): Promise<Resolution> {
    return placeAnswer(ref, result, ctx);
  }

  /** The text the server is given for the file `text` was read from; default the same. */
  protected shown(_filePath: WorkspacePath, text: string): string {
    return text;
  }

  /** What a location's URI outside the workspace is, when the link knows; default none. */
  protected outside(_uri: string): OutsideKind | undefined {
    return undefined;
  }

  /**
   * Starts the server for `rootPath` before the workspace can be opened, so its load runs while the
   * caller still reads files (decision 544). `open` of the same root goes on with that server; `open`
   * of another root ends it and starts its own. A second warm on the same root does nothing. `close`
   * ends a warmed server that was never opened. A warmed link is not open.
   */
  warm(rootPath: string): void {
    // REAL (decision 544)
    this.serverFor(rootPath);
  }

  /** The live server of `rootPath`, started if there is none; another root's is ended. */
  private serverFor(rootPath: string): LanguageServer {
    if (this.live?.rootPath === rootPath) return this.live.server;
    void this.live?.server.close();
    const { host, command, restartBudget } = this.options;
    const server = new LanguageServer({
      host,
      command,
      rootUri: pathToFileURL(trimRoot(rootPath) || '/').href,
      restartBudget: restartBudget ?? DEFAULT_RESTART_BUDGET,
      ...this.serverOptions(),
    });
    server.start();
    this.live = { rootPath, server };
    this.lastServer = server;
    return server;
  }

  async open(workspace: ResolverWorkspace): Promise<void> {
    const { realpath } = this.options;
    const { rootPath } = workspace;
    const realRoot = await realpath(rootPath).catch(() => rootPath);
    this.session = { workspace, rootPath, realRoot, realpath, server: this.serverFor(rootPath) };
  }

  /** Tells the server, and each life of it to come, something that is not of the protocol. */
  protected tell(method: string, params: unknown): void {
    this.session?.server.tell(method, params);
  }

  /** The text of a file as `readText` has it; undefined when it has none. */
  protected textAt(filePath: WorkspacePath): Promise<string | undefined> {
    const path = absPath(this.session?.rootPath ?? '', filePath);
    return this.options.readText(path).catch(() => undefined);
  }

  /** Gives the server a file it reads for the others, one it is never asked about too. */
  protected give(filePath: WorkspacePath, text: string): void {
    const s = this.session;
    s?.server.setDocument(fileUri(s.rootPath, filePath), this.shown(filePath, text));
  }

  async fileChanged(filePath: WorkspacePath, text: string | null): Promise<void> {
    const s = this.session;
    if (!s || !this.reads(filePath)) return;
    if (text === null) s.server.removeDocument(fileUri(s.rootPath, filePath));
    else this.give(filePath, text);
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
    const batch = (resolutions: readonly Resolution[], timedOutSites = 0): ResolveBatch => {
      // Only what the server would have been asked: a dead one's file has one reason for every site.
      const lost = refs.filter(
        (ref, i) => this.before(ref) === undefined && isLost(resolutions[i]),
      ).length;
      this.unanswered(lost);
      return {
        resolutions,
        diagnostics: {
          resolverId: this.id,
          filePath,
          siteCount: refs.length,
          backend: server.state,
          degraded: server.state === 'degraded' || lost > 0,
          elapsedMs: Date.now() - startedAt,
          timedOutSites,
        },
      };
    };
    const all = (reason: ResolutionReason) =>
      batch(refs.map((ref) => unresolved(ref, this.id, reason)));

    if (refs.length === 0) return batch([]);
    if (ctx?.token?.isCancellationRequested) return all('cancelled');
    if (!this.reads(filePath)) return all('unsupported-language');

    const budget = ctx?.budget ?? this.options.budget ?? DEFAULT_BUDGET;
    await server.ready(budget.warmupMs);
    if (this.silent || server.state === 'degraded' || server.state === 'stopped')
      return all('backend-unavailable');
    if (server.state === 'starting') return all('not-warm');

    const uri = fileUri(rootPath, filePath);
    if (!server.hasDocument(uri)) {
      const text = await this.textAt(filePath);
      if (text === undefined) return all('provider-error');
      if (!server.hasDocument(uri)) this.give(filePath, text);
    }
    const cold = this.asksCold && !this.coldExpired && !this.begun.has(filePath);
    this.begun.add(filePath);

    const results = refs.map((ref) => unresolved(ref, this.id, 'cancelled'));
    let next = 0;
    let timedOutSites = 0;
    const first = cold ? refs.findIndex((ref) => this.before(ref) === undefined) : -1;
    const firstRef = refs[first];
    if (firstRef !== undefined) {
      const ms = this.options.coldSiteMs ?? DEFAULT_COLD_SITE_MS;
      const answer = await this.ask(s, uri, firstRef, budget.warmupMs, ms);
      results[first] = answer;
      if (answer.reason === 'timeout') {
        this.coldExpired = true;
        timedOutSites += 1;
      }
    }
    const deadline = Date.now() + budget.perFileMs;
    const worker = async (): Promise<void> => {
      while (!ctx?.token?.isCancellationRequested && next < refs.length) {
        const i = next++;
        const ref = refs[i];
        if (!ref) return;
        if (i === first) continue;
        const declined = this.before(ref);
        if (declined !== undefined) {
          results[i] = unresolved(ref, this.id, declined);
          continue;
        }
        if (this.silent) {
          results[i] = unresolved(ref, this.id, 'backend-unavailable');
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
    const n = Math.min(this.concurrency, refs.length);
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
    const { live } = this;
    this.session = undefined;
    this.live = undefined;
    // A link that is opened again starts afresh.
    this.silent = false;
    this.timeoutsInARow = 0;
    await live?.server.close();
  }

  /**
   * The server's definition result for the first row of `text` at `column`, a document of the root that is on
   * no disk; undefined when the server is not up or does not answer within a site's budget.
   */
  protected async definitionIn(text: string, column = 0): Promise<unknown> {
    const s = this.session;
    if (!s || this.silent || (s.server.state !== 'ready' && s.server.state !== 'warming'))
      return undefined;
    const uri = `${pathToFileURL(trimRoot(s.rootPath) || '/').href}/cpg-asks-this-of-no-file.py`;
    s.server.setDocument(uri, text);
    const out = await this.within(s, 'textDocument/definition', placeIn(uri, { row: 0, column }));
    s.server.removeDocument(uri);
    return out?.ok === true ? out.result : undefined;
  }

  /** The server's reply to one request, or undefined when it gives none within a site's budget. */
  private within(s: Session, method: string, at: unknown): Promise<RpcOutcome | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => resolve(undefined),
        (this.options.budget ?? DEFAULT_BUDGET).perSiteMs,
      );
      void s.server.request(method, at).then((reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
    });
  }

  /**
   * The server's result for each of `questions`, about documents it was given, in their order; undefined
   * for one it did not answer. As many are in flight as sites are, each within a site's budget, and as many
   * timeouts in a row silence a link that `stopsWhenSilent`.
   */
  protected async askAll(questions: readonly OwnQuestion[]): Promise<readonly unknown[]> {
    const s = this.session;
    if (!s) throw new Error('workspace-not-open');
    const results: unknown[] = questions.map(() => undefined);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < questions.length && !this.silent) {
        const i = next++;
        const question = questions[i];
        if (question === undefined) return;
        await s.server.ready((this.options.budget ?? DEFAULT_BUDGET).warmupMs);
        const at = placeIn(fileUri(s.rootPath, question.filePath), question.position);
        const reply = await this.within(s, question.method, at);
        if (reply === undefined) this.timedOut();
        else if (reply.ok || reply.code !== 'closed') this.timeoutsInARow = 0;
        if (reply?.ok === true) results[i] = reply.result ?? null;
      }
    };
    await Promise.all(Array.from({ length: this.concurrency }, worker));
    return results;
  }

  private timedOut(): void {
    this.timeoutsInARow += 1;
    this.silent ||= this.stopsWhenSilent && this.timeoutsInARow >= this.concurrency;
  }

  /** The workspace path of a location the server gave; undefined outside the workspace. */
  protected async pathOf(uri: string): Promise<WorkspacePath | undefined> {
    return this.session === undefined ? undefined : canonicalPath(uri, this.session);
  }

  private ask(s: Session, uri: string, ref: RefSite, warmupMs: number, ms: number) {
    const fail = (r: ResolutionReason) => unresolved(ref, this.id, r);
    let expired = false;
    return new Promise<Resolution>((resolve) => {
      const t = setTimeout(() => {
        expired = true;
        this.timedOut();
        resolve(fail('timeout'));
      }, ms);
      void (async () => {
        await s.server.ready(warmupMs);
        if (expired) return;
        const method =
          ref.kind === 'receiver-type' ? 'textDocument/typeDefinition' : 'textDocument/definition';
        const out = await s.server.request(method, placeIn(uri, ref.position));
        if (out.ok || out.code !== 'closed') this.timeoutsInARow = 0;
        if (expired) return;
        const answer = out.ok
          ? this.settle(
              ref,
              await this.place(
                ref,
                out.result,
                {
                  canonical: (u) => canonicalPath(u, s),
                  isIndexed: (p) => s.workspace.definitions.isIndexed(p),
                  symbolAt: (p, row, column) => s.workspace.definitions.symbolAt(p, row, column),
                  warming: s.server.state === 'warming',
                  resolvedBy: this.id,
                  ...(this.options.outsideExternal === true
                    ? { outside: (u: string) => this.outside(u) }
                    : {}),
                },
                {
                  definitions: s.workspace.definitions,
                  text: s.server.textOf(uri),
                  ask: async (other, position = ref.position) => {
                    const reply = await s.server.request(other, placeIn(uri, position));
                    return reply.ok ? reply.result : undefined;
                  },
                },
              ),
            )
          : fail(out.code === 'closed' ? 'backend-unavailable' : 'provider-error');
        clearTimeout(t);
        resolve(answer);
      })();
    });
  }
}

/** The unresolved answer of a site no kept location answers: `not-warm` while the server warms. */
export const missOf = (site: RefSite, ctx: Pick<PlaceContext, 'warming' | 'resolvedBy'>) =>
  unresolved(site, ctx.resolvedBy, ctx.warming ? 'not-warm' : 'no-definition');

/** The locations of an ok answer that `placeAnswer` keeps, at least one; or the answer when it keeps none. */
export type KeptLocations =
  | { readonly kept: readonly [DefinitionSite, ...DefinitionSite[]] }
  | { readonly kept?: undefined; readonly answer: Resolution };

/** `placeAnswer`'s first half, up to the kept locations: distinct, in the server's order. */
export async function keptLocations(
  site: RefSite,
  result: unknown,
  ctx: PlaceContext,
): Promise<KeptLocations> {
  const raw = parseLocations(result);
  if (!raw) return { answer: unresolved(site, ctx.resolvedBy, 'provider-error') };
  if (raw.length === 0) return { answer: missOf(site, ctx) };
  let nonSelf = 0;
  const outsideKinds: (OutsideKind | undefined)[] = [];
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
    if (!filePath) outsideKinds.push(ctx.outside?.(uri));
    if (!filePath || !ctx.isIndexed(filePath)) continue;
    const key = `${filePath}\0${String(p.row)}\0${String(p.column)}`;
    if (!distinct.has(key)) distinct.set(key, { filePath, position: p });
  }
  if (nonSelf === 0) return { answer: unresolved(site, ctx.resolvedBy, 'self') };
  if (
    ctx.outside !== undefined &&
    distinct.size === 0 &&
    outsideKinds.length === nonSelf &&
    outsideKinds.every((k) => k !== undefined)
  ) {
    return {
      answer: {
        refId: site.id,
        status: 'external',
        reason: outsideKinds.every((k) => k === 'builtin') ? 'builtin' : 'external-root',
        resolvedBy: ctx.resolvedBy,
        confidence: 1,
      },
    };
  }
  const [first, ...rest] = distinct.values();
  return first === undefined ? { answer: missOf(site, ctx) } : { kept: [first, ...rest] };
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
 * - `outside` (owner request 2026-12-22), when given: when no location was kept and every
 *   location that is not the site itself lies outside the root (`canonical` gives none) and
 *   `outside(uri)` names each one, the answer is `external`, confidence 1, with no definition and
 *   no target: reason `builtin` when every one is `builtin`, else `external-root`. A location in
 *   the root that is not indexed, or one `outside` does not name, leaves the miss.
 */
export async function placeAnswer(
  site: RefSite,
  result: unknown,
  ctx: PlaceContext,
): Promise<Resolution> {
  const placed = await keptLocations(site, result, ctx);
  if (placed.kept === undefined) return placed.answer;
  const [first, ...rest] = placed.kept;
  const miss = () => missOf(site, ctx);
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
