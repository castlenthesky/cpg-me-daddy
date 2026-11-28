// The engine's resolve pass (U6c.2a, BMO-50; controller decisions 121, 123, 131): once every file of
// an index, or of a watch batch, is extracted, the files are sealed, chain(python-path > null) answers
// their ref sites one file at a time, and applyResolutions turns the answers into edges that each
// file's own replace-file carries (C-RESOLVE guarantees: resolution is a THIRD pass after every file
// is parsed, per-file batches; DQ-03: the resolve stage owns answers -> edges). C-RESOLVE
// default_chains v1_python_cli: chain(python-path > null) until basedpyright lands (U8).

import type { EdgeElement, ExtractedFile } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type {
  BackendState,
  PythonPathOptions,
  ResolveBatch,
  Resolver,
  ResolveReport,
} from '@cpg/resolve';

/**
 * Config key `resolve.python.sourceRoots` (file `resolve.python.source_roots`, controller decision
 * 131): `'auto'`, or the root-relative directories python-path searches for absolute imports after
 * its built-in roots, in that order.
 */
export type SourceRootsSetting = 'auto' | readonly string[];

/**
 * Decision 131's `auto` source roots: every directory named `src` that holds, directly, a module or a
 * package of `paths`: each directory whose last segment is exactly `src` and that is an ancestor of a
 * path ending `.py` or `.pyi` (the file itself in it is a module; a directory below it on the way to
 * the file is a package, with or without `__init__.py`: PEP 420). At any depth, the top-level `src`
 * included. Each once, in UTF-16 code-unit order. A segment only matches whole (`srcx`, `my_src` and
 * `src.py` never do), and a path's own last segment is never a directory. `paths` are the files the
 * walk admitted, so a `src` under an excluded directory never appears. The root itself needs no
 * entry: python-path searches it first.
 */
export function autoSourceRoots(_paths: Iterable<WorkspacePath>): readonly WorkspacePath[] {
  throw new Error('SEAT: autoSourceRoots lands with U6c.2a');
}

/** One file as its replace-file takes it after the pass. */
export interface ResolvedFile {
  /**
   * The extracted file with two changes, everything else as extracted:
   * - `edges` without each CALLS edge whose (`from.key`, `to.key`) pair a CALLS edge of `resolved`
   *   has (controller decision 123: one CALLS edge per (CALL, SYMBOL); the resolver's edge, with its
   *   status, reason, confidence and resolvedBy, replaces the extractor's same-file I11 edge for that
   *   pair). An extractor edge whose pair no resolver edge has stays as it is.
   * - `symbols` followed by one copy of the definer's SymbolElement for each `to.key` of `resolved`
   *   that `symbols` does not hold: the SymbolElement of that fqn in the first file of the sealed set
   *   (set order) whose `symbols` hold it, once per fqn, in `resolved` order. So the target of every
   *   edge is a row of the op whatever order the files are written in (C-STORE replace-file: an edge
   *   endpoint is a row of the op or an identity node already held; schema 04 SYMBOL: merge on key,
   *   a caller's save never nulls the definer's properties). A fqn no file holds adds nothing.
   */
  readonly file: ExtractedFile;
  /**
   * The edges of applyResolutions whose `from.key` is the `nodeId` of one of this file's ref sites,
   * in applyResolutions' order. `[]` for a file with none.
   */
  readonly resolved: readonly EdgeElement[];
}

/** What a pass says about itself: resolution-health's input. */
export interface ResolveSummary {
  /**
   * applyResolutions' report over every file of the set, with `backendRestarts` replaced by the
   * chain's `status().restarts` read after the last batch (controller decision 121: applyResolutions
   * keeps reporting 0, the pass fills it).
   */
  readonly report: ResolveReport;
  /** How many of applyResolutions' edges have each of these three types. */
  readonly edgeCounts: {
    readonly CALLS: number;
    readonly IMPORTS: number;
    readonly INHERITS_FROM: number;
  };
  /** The chain's `status().state` read after the last batch: its worst link's. */
  readonly backend: BackendState;
  /** `diagnostics.filePath` of every batch with `diagnostics.degraded`, distinct, code-unit order. */
  readonly degradedFiles: readonly WorkspacePath[];
}

export type ResolvePassOutcome =
  | {
      readonly kind: 'resolved';
      /** One entry per file of the set, in set order (path order). */
      readonly files: ReadonlyMap<WorkspacePath, ResolvedFile>;
      /** The batch each file of the set was applied with (resolved now or held), in set order. */
      readonly batches: ReadonlyMap<WorkspacePath, ResolveBatch>;
      readonly summary: ResolveSummary;
    }
  | { readonly kind: 'failed'; readonly message: string };

export interface ResolvePassOptions {
  /** The workspace root, absolute: the chain's `open({ rootPath })`. */
  readonly rootPath: string;
  readonly sourceRoots: SourceRootsSetting;
  /**
   * The chain's links, in chain order, built for this pass alone (each is opened once and closed
   * once), given `{ sourceRoots }` (the setting's list, or `autoSourceRoots` of the set's paths).
   */
  readonly createLinks: (options: PythonPathOptions) => readonly Resolver[];
  /** The batches a previous pass applied, by file: reused for each file this pass does not resolve. */
  readonly held?: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /**
   * The files to resolve now. Absent: every file. A file of the set that `held` has no batch for is
   * resolved whatever `resolve` says.
   */
  readonly resolve?: ReadonlySet<WorkspacePath>;
}

/**
 * One resolve pass over `files`. Never throws or rejects. In order:
 * 1. `sealExtractedFiles(files)`. `failed` is `{ kind: 'failed', message: 'duplicate paths: <the
 *    duplicate paths joined by ', '>' }`.
 * 2. `sourceRoots` = `options.sourceRoots` when it is a list (as given), else `autoSourceRoots` of the
 *    set's paths.
 * 3. `chain = new ChainResolver(options.createLinks({ sourceRoots }))`, then `await chain.open({
 *    rootPath: options.rootPath, definitions: createDefinitionLookup(set) })`, once.
 * 4. Each file of the set, in set order, one at a time: `await chain.resolve(path, file.refSites)`
 *    when `options.resolve` is absent or names it, or `options.held` has no batch for it; otherwise
 *    its `held` batch is reused, unchanged.
 * 5. `applyResolutions(set, those batches in set order)`; `summary` from it and from one
 *    `chain.status()` read after the last batch, as ResolveSummary says; `files` as ResolvedFile says.
 * 6. `await chain.close()`, whether the steps before it succeeded or not.
 * A throw or rejection anywhere from step 1 to step 6 (a link's open, resolve, status or close, or a
 * ChainResolver constructor refusal) is `{ kind: 'failed', message }` with the error's message (an
 * Error's `message`, else `String(error)`), close still attempted once when the chain was built. No
 * I/O of its own: only the links touch anything.
 */
export async function runResolvePass(
  _files: readonly ExtractedFile[],
  _options: ResolvePassOptions,
): Promise<ResolvePassOutcome> {
  throw new Error('SEAT: runResolvePass lands with U6c.2a');
}
