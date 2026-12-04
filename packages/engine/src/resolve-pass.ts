// The engine's resolve pass (U6c.2a, BMO-50; controller decisions 121, 123, 131): once every file of
// an index, or of a watch batch, is extracted, the files are sealed, chain(python-path > null) answers
// their ref sites one file at a time, and applyResolutions turns the answers into edges that each
// file's own replace-file carries (C-RESOLVE guarantees: resolution is a THIRD pass after every file
// is parsed, per-file batches; DQ-03: the resolve stage owns answers -> edges). C-RESOLVE
// default_chains v1_python_cli: chain(python-path > null) until basedpyright lands (U8).

import {
  sealExtractedFiles,
  type EdgeElement,
  type ExtractedFile,
  type PropertyValue,
  type SymbolElement,
} from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  applyResolutions,
  ChainResolver,
  createDefinitionLookup,
  type BackendState,
  type PythonPathOptions,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type ResolveReport,
  type TsPathOptions,
  type TsProjectConfig,
} from '@cpg/resolve';
import { lookupFile, type CompactResolution, type HeldFile } from './held-files';

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameResolution(a: Resolution, b: Resolution): boolean {
  if (
    a.status !== b.status ||
    a.reason !== b.reason ||
    a.resolvedBy !== b.resolvedBy ||
    a.confidence !== b.confidence ||
    a.module !== b.module
  ) {
    return false;
  }
  if (a.target === undefined || b.target === undefined) {
    if (a.target !== b.target) return false;
  } else if (a.target.fqn !== b.target.fqn || a.target.filePath !== b.target.filePath) {
    return false;
  }
  if (a.definition === undefined || b.definition === undefined) {
    if (a.definition !== b.definition) return false;
  } else if (
    a.definition.filePath !== b.definition.filePath ||
    a.definition.position.row !== b.definition.position.row ||
    a.definition.position.column !== b.definition.position.column
  ) {
    return false;
  }
  return true;
}

function probeMatchesHeld(probe: ResolveBatch, held: ResolveBatch): boolean {
  const heldByRefId = new Map<string, Resolution>();
  for (const answer of held.resolutions) {
    heldByRefId.set(answer.refId, answer);
  }
  for (const answer of probe.resolutions) {
    const prior = heldByRefId.get(answer.refId);
    if (prior === undefined || !sameResolution(answer, prior)) {
      return false;
    }
  }
  return true;
}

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
export function autoSourceRoots(paths: Iterable<WorkspacePath>): readonly WorkspacePath[] {
  // REAL
  const roots = new Set<WorkspacePath>();
  for (const path of paths) {
    if (!path.endsWith('.py') && !path.endsWith('.pyi')) continue;
    const segments = path.split('/');
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (segments[i] !== 'src') continue;
      const dir = segments.slice(0, i + 1).join('/');
      if (isWorkspacePath(dir)) {
        roots.add(dir);
      }
    }
  }
  return [...roots].toSorted(compareCodeUnits);
}

/** One file as its replace-file takes it after the pass. */
export interface ResolvedFile {
  /**
   * The extracted file with three changes, everything else as extracted:
   * - `nodes`: each node whose id applyResolutions' `nodeProperties` holds carries those properties
   *   besides its own (the resolution carrier, controller decisions 148, 155: `resolution_status`,
   *   `resolution_reason`, `target_module`), in place; every other node is the extracted one.
   * - `edges` without each CALLS edge E for which `resolved` has a CALLS edge R with `R.from.key ===
   *   E.from.key` and either R's `status` property is `'resolved'` or `'external'`, whatever either
   *   edge's target (controller decision 139: one CALLS edge per CALL; the resolver's edge, with its
   *   status, reason, confidence and resolvedBy, replaces the extractor's I11 edge of that CALL), or
   *   `R.to.key === E.to.key` (decision 123, which 139 amends: one edge per (CALL, SYMBOL) pair).
   *   Every other extractor edge stays as it is: an I11 edge of a CALL the resolver left unresolved
   *   or declined, or whose answer gave no edge (droppedNoSymbol), and of a CALL whose resolver edge
   *   says `'ambiguous'` and names another target (decision 139 names resolved and external only;
   *   python-path never answers ambiguous).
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
      /** One entry per ExtractedFile of the set, in set order (path order); a HeldFile has none. */
      readonly files: ReadonlyMap<WorkspacePath, ResolvedFile>;
      /**
       * One entry per HeldFile of the set, in set order (BMO-157): the CompactResolution of the
       * ResolvedFile the pass would give for that file's full extraction. `{}` with no HeldFile.
       */
      readonly compact: ReadonlyMap<WorkspacePath, CompactResolution>;
      /** The batch each file of the set was applied with (resolved now or held), in set order. */
      readonly batches: ReadonlyMap<WorkspacePath, ResolveBatch>;
      readonly summary: ResolveSummary;
      /**
       * The files of the set, in set order, that step 4 resolved although `options.resolve` was
       * given and does not name them: a held file whose probe answered differently, and a file
       * `options.held` has no batch for. `[]` when `options.resolve` is absent (every file is
       * resolved: nothing depends on anything). The watch rewrites each one (U6c.2b).
       */
      readonly dependents: readonly WorkspacePath[];
    }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * What the pass hands `createLinks`: python-path's options and ts-path's (controller decision 214
 * (a): configuration arrives as data, the resolver reads nothing).
 */
export type ResolverOptions = PythonPathOptions & TsPathOptions;

export interface ResolvePassOptions {
  /** The workspace root, absolute: the chain's `open({ rootPath })`. */
  readonly rootPath: string;
  readonly sourceRoots: SourceRootsSetting;
  /**
   * The TypeScript project configuration the engine read from the walk's tsconfig*.json and
   * package.json files (sprint 87, controller decision 214 (a)); absent when the caller read none.
   */
  readonly tsProject?: TsProjectConfig;
  /**
   * The chain's links, in chain order, built for this pass alone (each is opened once and closed
   * once), given `{ sourceRoots }` (the setting's list, or `autoSourceRoots` of the set's paths)
   * and, when `options.tsProject` is given, `tsProject`: that very object.
   */
  readonly createLinks: (options: ResolverOptions) => readonly Resolver[];
  /** The batches a previous pass applied, by file: reused for each file this pass does not resolve. */
  readonly held?: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /**
   * The files to resolve now. Absent: every file. A file of the set that `held` has no batch for is
   * resolved whatever `resolve` says.
   */
  readonly resolve?: ReadonlySet<WorkspacePath>;
}

/**
 * One resolve pass over `files`. Never throws or rejects. A file is an ExtractedFile, or a HeldFile
 * (one with no `nodes`: the watch's compact form of a file it does not extract now, BMO-157), which
 * every step reads as `lookupFile(file)`. In order:
 * 1. `sealExtractedFiles(files)`. `failed` is `{ kind: 'failed', message: 'duplicate paths: <the
 *    duplicate paths joined by ', '>' }`.
 * 2. `sourceRoots` = `options.sourceRoots` when it is a list (as given), else `autoSourceRoots` of the
 *    set's paths.
 * 3. `chain = new ChainResolver(options.createLinks({ sourceRoots, tsProject }))` (`tsProject` only
 *    when `options.tsProject` is given), then `await chain.open({
 *    rootPath: options.rootPath, definitions: createDefinitionLookup(set) })`, once.
 * 4. Each file of the set, in set order, one at a time: `await chain.resolve(path, file.refSites)`
 *    when `options.resolve` is absent or names it, or `options.held` has no batch for it. Otherwise
 *    (a held file, U6c.2b: a save re-resolves the files whose imports it changes):
 *    - with no ref site of kind `import`, its `held` batch is reused, unchanged, and no link is asked;
 *    - else `probe = await chain.resolve(path, its probe sites in refSites order)`: its `import`
 *      sites, and its `call` and `base` sites with more than one name part (controller decision
 *      233: ts-path answers a namespace member `ns.f()` through the module of a whole-module binding,
 *      whose own import answer names that module alone, so it does not change when the module stops
 *      exporting `f` or exports another definer as `f`). When every answer of `probe` is the same as
 *      the held batch's answer with its `refId`, the held batch is reused, unchanged. Otherwise the
 *      file is resolved whole, `await chain.resolve(path, file.refSites)`, after the probe. Two
 *      answers are the same when they agree on `status`, `reason`, `resolvedBy`, `confidence`,
 *      `target` (`fqn` and `filePath`), `definition` (`filePath`, `position.row`, `position.column`)
 *      and `module` (decision 155: it becomes the IMPORT's `target_module`), a field absent on both
 *      sides agreeing; an answer the held batch has no `refId` for is not the same.
 *    For python-path and ts-path this finds exactly the held files whose answers would change: an
 *    import answer reads only its own binding and the lookup; a call or base of one name part
 *    reaches another file only through an import binding of its own file, whose import answer it
 *    follows (or a builtin SYMBOL its own file mints); one of more parts only by ts-path's namespace
 *    rule, which the probe asks itself (python-path answers it `receiver-unknown`). The cost is every
 *    held file's import sites and dotted call and base sites, every pass.
 * 5. `applyResolutions(set, those batches in set order)`; `summary` from it and from one
 *    `chain.status()` read after the last batch, as ResolveSummary says; `files` as ResolvedFile says;
 *    `batches` the batch applied for each file (the held one when reused); `compact` and
 *    `dependents` as their own docs say.
 * 6. `await chain.close()`, whether the steps before it succeeded or not.
 * A throw or rejection anywhere from step 1 to step 6 (a link's open, resolve, status or close, or a
 * ChainResolver constructor refusal) is `{ kind: 'failed', message }` with the error's message (an
 * Error's `message`, else `String(error)`), close still attempted once when the chain was built. No
 * I/O of its own: only the links touch anything.
 */
export async function runResolvePass(
  files: readonly (ExtractedFile | HeldFile)[],
  options: ResolvePassOptions,
): Promise<ResolvePassOutcome> {
  // REAL
  let chain: ChainResolver | undefined;
  let outcome: ResolvePassOutcome;
  try {
    const heldPaths = new Set<WorkspacePath>();
    const sealed = sealExtractedFiles(
      files.map((file) => {
        if ('nodes' in file) return file;
        heldPaths.add(file.path);
        return lookupFile(file);
      }),
    );
    if (sealed.kind === 'failed') {
      return { kind: 'failed', message: `duplicate paths: ${sealed.duplicatePaths.join(', ')}` };
    }
    const { set } = sealed;
    const sourceRoots =
      options.sourceRoots === 'auto'
        ? autoSourceRoots(set.files.keys())
        : options.sourceRoots.filter(isWorkspacePath);

    chain = new ChainResolver(
      options.createLinks(
        options.tsProject === undefined
          ? { sourceRoots }
          : { sourceRoots, tsProject: options.tsProject },
      ),
    );
    await chain.open({
      rootPath: options.rootPath,
      definitions: createDefinitionLookup(set),
    });

    const batchMap = new Map<WorkspacePath, ResolveBatch>();
    const batches: ResolveBatch[] = [];
    const dependents: WorkspacePath[] = [];
    /* oxlint-disable no-await-in-loop */
    for (const [path, file] of set.files) {
      const heldBatch = options.held?.get(path);
      let batch: ResolveBatch;
      if (options.resolve === undefined || options.resolve.has(path)) {
        batch = await chain.resolve(path, file.refSites);
      } else if (heldBatch === undefined) {
        batch = await chain.resolve(path, file.refSites);
        dependents.push(path);
      } else {
        const importSites = file.refSites.filter((site) => site.kind === 'import');
        if (importSites.length === 0) {
          batch = heldBatch;
        } else {
          const probeSites = file.refSites.filter(
            (site) =>
              site.kind === 'import' ||
              ((site.kind === 'call' || site.kind === 'base') && site.nameParts.length > 1),
          );
          const probe = await chain.resolve(path, probeSites);
          if (probeMatchesHeld(probe, heldBatch)) {
            batch = heldBatch;
          } else {
            batch = await chain.resolve(path, file.refSites);
            dependents.push(path);
          }
        }
      }
      batchMap.set(path, batch);
      batches.push(batch);
    }
    /* oxlint-enable no-await-in-loop */

    const status = chain.status();
    const { edges, report, nodeProperties } = applyResolutions(set, batches);

    let calls = 0;
    let imports = 0;
    let inheritsFrom = 0;
    const fileByRefNodeId = new Map<string, WorkspacePath>();
    for (const site of set.refSites) {
      fileByRefNodeId.set(site.nodeId, site.filePath);
    }
    const resolvedByFile = new Map<WorkspacePath, EdgeElement[]>();
    for (const edge of edges) {
      if (edge.type === 'CALLS') calls += 1;
      else if (edge.type === 'IMPORTS') imports += 1;
      else if (edge.type === 'INHERITS_FROM') inheritsFrom += 1;

      const owner = fileByRefNodeId.get(edge.from.key);
      if (owner === undefined) continue;
      const list = resolvedByFile.get(owner);
      if (list !== undefined) list.push(edge);
      else resolvedByFile.set(owner, [edge]);
    }

    const symbolByFqn = new Map<string, SymbolElement>();
    for (const file of set.files.values()) {
      for (const sym of file.symbols) {
        if (!symbolByFqn.has(sym.fqn)) {
          symbolByFqn.set(sym.fqn, sym);
        }
      }
    }

    const carrierByFile = new Map<
      WorkspacePath,
      Map<string, Readonly<Record<string, PropertyValue>>>
    >();
    if (heldPaths.size > 0) {
      for (const [nodeId, props] of nodeProperties) {
        const owner = fileByRefNodeId.get(nodeId);
        if (owner === undefined || !heldPaths.has(owner)) continue;
        const existing = carrierByFile.get(owner);
        if (existing !== undefined) {
          existing.set(nodeId, props);
        } else {
          carrierByFile.set(owner, new Map([[nodeId, props]]));
        }
      }
    }

    const resolvedFiles = new Map<WorkspacePath, ResolvedFile>();
    const compactFiles = new Map<WorkspacePath, CompactResolution>();
    for (const [path, file] of set.files) {
      const resolved = resolvedByFile.get(path) ?? [];
      const heldFqns = new Set<string>(file.symbols.map((sym) => sym.fqn));
      const carriedSymbols: SymbolElement[] = [];
      for (const edge of resolved) {
        const fqn = edge.to.key;
        if (heldFqns.has(fqn)) continue;
        const definerSymbol = symbolByFqn.get(fqn);
        if (definerSymbol === undefined) continue;
        heldFqns.add(fqn);
        carriedSymbols.push(definerSymbol);
      }

      if (heldPaths.has(path)) {
        compactFiles.set(path, {
          carrier: carrierByFile.get(path) ?? new Map(),
          carried: carriedSymbols,
          resolved,
        });
        continue;
      }

      const resolvedCallSources = new Set<string>();
      const resolvedCallPairs = new Set<string>();
      for (const edge of resolved) {
        if (edge.type !== 'CALLS') continue;
        const edgeStatus = edge.properties['status'];
        if (edgeStatus === 'resolved' || edgeStatus === 'external') {
          resolvedCallSources.add(edge.from.key);
        } else {
          resolvedCallPairs.add(JSON.stringify([edge.from.key, edge.to.key]));
        }
      }
      const keptEdges =
        resolvedCallSources.size === 0 && resolvedCallPairs.size === 0
          ? file.edges
          : file.edges.filter(
              (edge) =>
                edge.type !== 'CALLS' ||
                (!resolvedCallSources.has(edge.from.key) &&
                  !resolvedCallPairs.has(JSON.stringify([edge.from.key, edge.to.key]))),
            );

      let carried = false;
      const nodes = file.nodes.map((node) => {
        const extra = nodeProperties.get(node.id);
        if (extra === undefined) return node;
        carried = true;
        return { ...node, properties: { ...node.properties, ...extra } };
      });
      const updatedFile: ExtractedFile =
        keptEdges === file.edges && carriedSymbols.length === 0 && !carried
          ? file
          : {
              ...file,
              nodes: carried ? nodes : file.nodes,
              edges: keptEdges,
              symbols:
                carriedSymbols.length === 0 ? file.symbols : [...file.symbols, ...carriedSymbols],
            };
      resolvedFiles.set(path, { file: updatedFile, resolved });
    }

    const degradedSet = new Set<WorkspacePath>();
    for (const batch of batches) {
      if (batch.diagnostics.degraded) {
        degradedSet.add(batch.diagnostics.filePath);
      }
    }

    const summary: ResolveSummary = {
      report: { ...report, backendRestarts: status.restarts },
      edgeCounts: { CALLS: calls, IMPORTS: imports, INHERITS_FROM: inheritsFrom },
      backend: status.state,
      degradedFiles: [...degradedSet].toSorted(compareCodeUnits),
    };

    outcome = {
      kind: 'resolved',
      files: resolvedFiles,
      compact: compactFiles,
      batches: batchMap,
      summary,
      dependents,
    };
  } catch (error) {
    outcome = { kind: 'failed', message: errorMessage(error) };
  }

  if (chain !== undefined) {
    try {
      await chain.close();
    } catch (closeError) {
      if (outcome.kind === 'resolved') {
        outcome = { kind: 'failed', message: errorMessage(closeError) };
      }
    }
  }

  return outcome;
}
