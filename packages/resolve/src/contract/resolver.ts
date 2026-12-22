// C-RESOLVE, the resolver itself: what it is opened with, what it gives back per file, and the resolve
// stage's report. Types only; see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from './lookup';
import type { RefSite } from './ref-site';
import type { RefKind, ResolutionReason } from './ref-vocabulary';
import type { Resolution, ResolutionStatus } from './resolution';

/** Structural subset of `vscode.CancellationToken`, so a host can pass one through. */
export interface CancellationLike {
  readonly isCancellationRequested: boolean;
}

/** Defaults 250 / 900 / 4000 ms (perFileMs: owner decision 3B, 2026-11-29; was 500). */
export interface ResolveBudget {
  readonly perSiteMs: number;
  readonly perFileMs: number;
  readonly warmupMs: number;
}

export interface ResolveContext {
  readonly token?: CancellationLike;
  readonly budget?: ResolveBudget;
}

export interface ResolverWorkspace {
  /** Absolute; plain string (DQ-02 confines AbsolutePath to FilesystemProbe and SourceOpener). */
  readonly rootPath: string;
  readonly definitions: DefinitionLookup;
}

export interface ResolverCapabilities {
  readonly extensions: readonly string[];
  readonly kinds: readonly RefKind[];
  readonly host: 'headless' | 'host-accelerator';
  readonly maxConcurrentFiles: number;
}

export type BackendState = 'stopped' | 'starting' | 'warming' | 'ready' | 'degraded';

/** Codes arrive additively with the LSP driver (U8). */
export interface ResolverError {
  readonly message: string;
  readonly cause?: unknown;
}

export interface ResolverStatus {
  readonly resolverId: string;
  readonly state: BackendState;
  readonly restarts: number;
  readonly lastError?: ResolverError;
}

export interface ResolveDiagnostics {
  readonly resolverId: string;
  readonly filePath: WorkspacePath;
  readonly siteCount: number;
  readonly backend: BackendState;
  readonly degraded: boolean;
  readonly elapsedMs: number;
  readonly timedOutSites: number;
}

/** Exactly one Resolution per input ref, in input order. */
export interface ResolveBatch {
  readonly resolutions: readonly Resolution[];
  readonly diagnostics: ResolveDiagnostics;
  /**
   * BMO-204 (controller decisions 354, 354a): the module files each IMPORT of the file loads, keyed by
   * the IMPORT's node id: the union, in question order without repeats, of `Resolver.loads`' answers
   * for that IMPORT's questions. The resolve pass sets it on the batch it applies (absent: none
   * asked); `applyResolutions` writes the LOADS edges from it. An IMPORT that loads nothing has no key.
   */
  readonly loads?: Readonly<Record<string, readonly WorkspacePath[]>>;
}

/**
 * One import question for `Resolver.loads` (BMO-204): an import site, or an IMPORT with no site (a
 * TypeScript side-effect import, `import './x'`).
 */
export interface ModuleQuestion {
  /** The site's `RefSite.id`, or the IMPORT's node id when it has no site. */
  readonly id: string;
  /** The IMPORT's node id. */
  readonly nodeId: string;
  /** The site's `importBinding.module`; for an IMPORT with no site, its `source_text`. */
  readonly module: string;
  /** The site's `importBinding.relativeDepth`; 0 for an IMPORT with no site. */
  readonly relativeDepth: number;
  /**
   * The site's `importBinding.imported` (`*` for a wildcard); absent for a whole-module binding or
   * no site.
   */
  readonly imported?: string;
}

/**
 * The resolve stage's staleness assertion for one `applyResolutions` call, over the ref sites of
 * every file a batch answers for. Feeds verify's `resolution-health` (CS-5).
 */
export interface ResolveReport {
  readonly siteCount: Readonly<Record<RefKind, number>>;
  readonly statusCount: Readonly<Record<RefKind, Partial<Record<ResolutionStatus, number>>>>;
  readonly reasonCount: Partial<Record<ResolutionReason, number>>;
  /** Sites per `Resolution.resolvedBy`. */
  readonly byResolver: Readonly<Record<string, number>>;
  /** Unresolved sites over that kind's own sites (INV-21: no two kinds share a denominator). */
  readonly unresolvedRate: Partial<Record<RefKind, number>>;
  /** Batches whose diagnostics say degraded (INV-25). */
  readonly degradedBatches: number;
  readonly backendRestarts: number;
  readonly edgeCount: number;
  /** Answered (rank >= 2) sites that yield no edge (INV-26): never counted as unresolved. */
  readonly droppedNoSymbol: number;
}

/**
 * Answers WHERE a reference points, never what it is called: symbol identity stays on the graph side,
 * so swapping a resolver can never change a symbol id.
 *
 * Batch-shaped (one call per file) because the precise implementation is a language-server round trip
 * per site; a per-site interface would push concurrency control into every caller. It never throws for
 * an unanswerable site: that site comes back `status: 'unresolved'` with a reason, because an
 * unanswerable reference is the normal case and a short array is one every caller would misreconcile.
 */
export interface Resolver {
  /** Stable identifier, recorded on every edge this resolver produces. */
  readonly id: string;
  readonly precision: 'syntactic' | 'checker' | 'index';
  readonly capabilities: ResolverCapabilities;
  open(workspace: ResolverWorkspace): Promise<void>;
  /** `null` text means the file was deleted. */
  fileChanged(filePath: WorkspacePath, text: string | null): Promise<void>;
  resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch>;
  /**
   * Optional (BMO-204, controller decisions 354, 354a): which indexed module files each question's
   * import loads, read through the workspace's DefinitionLookup only, whatever link answers the sites.
   * A LOADED module is one whose code the statement needs to have run: for Python, each package
   * `__init__` on the dotted path, the module, and the submodules a from-import loads; for TypeScript
   * and JavaScript, the one file the specifier names. The importing file itself and the packages that
   * contain it are never named: they are necessarily already initialised. A question whose module is
   * not found, or that loads nothing indexed, maps to `[]` or has no entry. Rejects
   * `workspace-not-open` before `open` and after `close`, as `resolve` does.
   */
  loads?(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>>;
  status(): ResolverStatus;
  close(): Promise<void>;
}
