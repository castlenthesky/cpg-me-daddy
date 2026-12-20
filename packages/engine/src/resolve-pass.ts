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
  type FileAugmentation,
  type PropertyValue,
  type SymbolElement,
} from '@cpg/extract';
import { isWorkspacePath, makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import {
  applyResolutions,
  ChainResolver,
  createDefinitionLookup,
  type BackendState,
  type ModuleQuestion,
  type PythonPathOptions,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type ResolveReport,
  type TsPathOptions,
  type TsProjectConfig,
} from '@cpg/resolve';
import { ReadRecorder, type FileReads, type ReadIndex } from './cascade';
import { lookupFile, type CompactResolution, type HeldFile } from './held-files';
import { projectPackagesOf } from './python-projects';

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
  if (
    a.candidates?.length !== b.candidates?.length ||
    a.candidates?.some(
      (c, i) => c.fqn !== b.candidates?.[i]?.fqn || c.filePath !== b.candidates[i]?.filePath,
    ) === true
  ) {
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

/**
 * Whether `fresh` is the same batch as `held` (step 4): as many answers, and each answer of `fresh`
 * the same as the held answer with its `refId`, and the same `loads` (BMO-204): the same keys, each
 * with the same files in the same order, an absent `loads` reading as `{}`. Diagnostics are not
 * compared.
 */
function sameBatch(fresh: ResolveBatch, held: ResolveBatch): boolean {
  if (fresh.resolutions.length !== held.resolutions.length) return false;
  const freshLoads = fresh.loads ?? {};
  const heldLoads = held.loads ?? {};
  const loadKeys = Object.keys(freshLoads);
  if (loadKeys.length !== Object.keys(heldLoads).length) return false;
  for (const key of loadKeys) {
    const a = freshLoads[key];
    const b = heldLoads[key];
    if (a === undefined || b === undefined || a.length !== b.length) return false;
    if (a.some((file, i) => file !== b[i])) return false;
  }
  const heldByRefId = new Map<string, Resolution>();
  for (const answer of held.resolutions) {
    heldByRefId.set(answer.refId, answer);
  }
  for (const answer of fresh.resolutions) {
    const prior = heldByRefId.get(answer.refId);
    if (prior === undefined || !sameResolution(answer, prior)) {
      return false;
    }
  }
  return true;
}

const sameRoots = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((root, i) => root === b[i]);

/** Whether two `projectPackages` ship the same names, each from the same roots. */
const sameProjectPackages = (
  a: ReadonlyMap<string, readonly WorkspacePath[]>,
  b: ReadonlyMap<string, readonly WorkspacePath[]>,
): boolean =>
  a.size === b.size && [...a].every(([name, roots]) => sameRoots(roots, b.get(name) ?? []));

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
   *   besides its own (the resolution carrier, controller decisions 148, 155, 272, 273: `resolution_status`,
   *   `resolution_reason`, `target_module`, `target_symbol`, `base_resolution_status`,
   *   `base_resolution_reason`, `base_target_symbol`, `base_target_module`), in place; every other node is the extracted one.
   * - `edges` without each CALLS edge E for which `resolved` has a CALLS edge R with `R.from.key ===
   *   E.from.key` and either R's `status` property is `'resolved'` or `'external'`, whatever either
   *   edge's target (controller decision 139: one CALLS edge per CALL; the resolver's edge, with its
   *   status, reason, confidence and resolvedBy, replaces the extractor's I11 edge of that CALL), or
   *   `R.to.key === E.to.key` (decision 123, which 139 amends: one edge per (CALL, SYMBOL) pair).
   *   Every other extractor edge stays as it is: an I11 edge of a CALL the resolver left unresolved
   *   or declined, or whose answer gave no edge (droppedNoSymbol), and of a CALL whose resolver edges
   *   all say `'ambiguous'` and name other targets (decision 139 names resolved and external only; an
   *   ambiguous answer has one edge per candidate, BMO-266, and the extractor gives no I11 edge to a
   *   method call, so only python-path's call of an import fallback, decision 315, meets one, and that
   *   names the I11 edge's own target: the same-pair rule replaces it).
   * - `symbols` followed by one copy of the definer's SymbolElement for each `to.key` of `resolved`
   *   that `symbols` does not hold: the SymbolElement of that fqn in the first file of the sealed set
   *   (set order) whose `symbols` hold it, once per fqn, in `resolved` order. So the target of every
   *   edge is a row of the op whatever order the files are written in (C-STORE replace-file: an edge
   *   endpoint is a row of the op or an identity node already held; schema 04 SYMBOL: merge on key,
   *   a caller's save never nulls the definer's properties). A fqn no file holds adds nothing.
   */
  readonly file: ExtractedFile;
  /**
   * The edges of applyResolutions whose `from.key` is the `nodeId` of one of this file's ref sites
   * or the id of one of this file's IMPORT nodes (BMO-204: a side-effect import's LOADS has no ref
   * site), in applyResolutions' order. `[]` for a file with none.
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
  /** The sum of `diagnostics.timedOutSites` over every batch applied, held ones included (sprint 91a). */
  readonly timedOutSites: number;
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
       * The files of `cascade`, in set order, whose answers changed (U6c.2b, U7.1.1): a file
       * `options.held` has no batch for, and a held file one of whose answers differs from its held
       * batch's (step 4). `[]` when `options.resolve` is absent (every file is resolved: nothing
       * depends on anything). The watch rewrites each one.
       */
      readonly dependents: readonly WorkspacePath[];
      /**
       * U7.1.1: the files of the set, in set order, that step 4 resolved whole although
       * `options.resolve` was given and does not name them (the cascade; `dependents` is a subset).
       * `[]` when `options.resolve` is absent.
       */
      readonly cascade: readonly WorkspacePath[];
      /**
       * U7.1.1: each file step 4 resolved whole, in set order, to the queries recorded while it was
       * resolved (`ReadRecorder.end()`). `undefined` when the recorder is `untracked` once step 6
       * has closed the chain: some link read the lookup outside a resolve call (in open(), status(),
       * close() or anywhere else; C-RESOLVE INV-27).
       */
      readonly reads: ReadonlyMap<WorkspacePath, FileReads> | undefined;
      /**
       * U7.1.1 part 2 (controller decision 264): the held files, in set order, that step 4 would
       * have resolved whole as cascade files but left with their held batch because
       * `options.budget` had run out. `[]` without `options.budget`.
       */
      readonly deferred: readonly WorkspacePath[];
    }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * What the pass hands `createLinks`: python-path's options and ts-path's (controller decision 214
 * (a): configuration arrives as data, the resolver reads nothing).
 */
export type ResolverOptions = PythonPathOptions & TsPathOptions;

export interface ResolvePassOptions {
  /**
   * BMO-237, decision 428: the augmentation channel of each AMBIENT declaration file (a source
   * `.d.ts`), given to `createDefinitionLookup` as its `ambient`. Absent: none.
   */
  readonly ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>;
  /** The workspace root, absolute: the chain's `open({ rootPath })`. */
  readonly rootPath: string;
  readonly sourceRoots: SourceRootsSetting;
  /**
   * BMO-258 (controller decision 489): the texts of the workspace's Python project files
   * (`isPythonProjectFile`), undefined for one that could not be read: `now`, and `before`, as they were
   * for the pass that made the held batches (absent: as `now`). Absent: no project ships a name.
   */
  readonly projects?: {
    readonly now: ReadonlyMap<WorkspacePath, string | undefined>;
    readonly before?: ReadonlyMap<WorkspacePath, string | undefined>;
  };
  /**
   * The TypeScript project configuration the engine read from the walk's tsconfig*.json and
   * package.json files (sprint 87, controller decision 214 (a)); absent when the caller read none.
   */
  readonly tsProject?: TsProjectConfig;
  /**
   * The chain's links, in chain order, built for this pass alone (each is opened once and closed
   * once), given `{ sourceRoots }` (the setting's list, or `autoSourceRoots` of the set's paths),
   * `projectPackages` when step 2 finds at least one name, and, when `options.tsProject` is given,
   * `tsProject`: that very object.
   */
  readonly createLinks: (options: ResolverOptions) => readonly Resolver[];
  /** The batches a previous pass applied, by file: reused for each file this pass does not resolve. */
  readonly held?: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /**
   * The files to resolve now. Absent: every file. A file of the set that `held` has no batch for is
   * resolved whatever `resolve` says.
   */
  readonly resolve?: ReadonlySet<WorkspacePath>;
  /**
   * U7.1.1: the watch's held reads and, for each path its batch deleted or extracted, the HeldFile
   * held for it before the batch (undefined when none: created). Absent: every held file the set
   * holds is resolved whole (a configuration change, or held reads the watch cannot trust).
   */
  readonly cascade?: {
    readonly index: ReadIndex;
    readonly before: ReadonlyMap<WorkspacePath, HeldFile | undefined>;
  };
  /**
   * U7.1.1 part 2 (controller decision 264): held files step 4 resolves whole as cascade files
   * whatever CASCADE says: the watch's drain names its stale files here.
   */
  readonly stale?: ReadonlySet<WorkspacePath>;
  /**
   * U7.1.1 part 2 (controller decision 264): step 4's budget. A held file with a held batch that
   * step 4 would resolve whole as a cascade file is DEFERRED once `cascade` holds at least
   * `atLeast` files and `now()`, read before the file, is at least `deadline`. Files `resolve` names
   * (or every file, `resolve` absent), files `held` has no batch for, and files with no ref site
   * (no link is asked about them) are never deferred.
   */
  readonly budget?: {
    readonly deadline: number;
    readonly now: () => number;
    readonly atLeast: number;
  };
}

/**
 * One resolve pass over `files`. Never throws or rejects. A file is an ExtractedFile, or a HeldFile
 * (one with no `nodes`: the watch's compact form of a file it does not extract now, BMO-157), which
 * every step reads as `lookupFile(file)`. In order:
 * 1. `sealExtractedFiles(files)`. `failed` is `{ kind: 'failed', message: 'duplicate paths: <the
 *    duplicate paths joined by ', '>' }`.
 * 2. `sourceRoots` = `options.sourceRoots` when it is a list (as given), else `autoSourceRoots` of the
 *    set's paths. `projectPackages` = `projectPackagesOf(options.projects.now, the set's paths,
 *    sourceRoots)` when `options.sourceRoots` is `'auto'` and `options.projects` is given, else empty: a
 *    configured list is exact (BMO-258, controller decision 489).
 * 3. `chain = new ChainResolver(options.createLinks({ sourceRoots, projectPackages, tsProject }))`
 *    (`projectPackages` only when it has an entry, `tsProject` only when `options.tsProject` is given), then `await chain.open({ rootPath: options.rootPath,
 *    definitions: recorder.lookup })`, once, where `recorder = new ReadRecorder(lookup)` and `lookup =
 *    createDefinitionLookup(set)` (U7.1.1).
 * 4. Each file of the set, in set order, one at a time, is either RESOLVED WHOLE or keeps its held
 *    batch (no link is asked about it). Resolved whole: `recorder.begin(path, the fqns of its
 *    symbols)`, `batch = await chain.resolve(path, file.refSites)`; then its MODULE QUESTIONS
 *    (BMO-204, controller decisions 354 and 354a): one per ref site of kind `import` that has an
 *    `importBinding`, in `refSites` order, `{ id: site.id, nodeId: site.nodeId, module, relativeDepth,
 *    imported }` (the binding's; no `imported` key when it has none); then, unless the file's
 *    `grammarId` is `python` (every Python import binds a name, so has a site), one per IMPORT node of
 *    the file, in node order, that no `import` site names by `nodeId` and whose `source_text` is a
 *    non-empty string, `{ id: node.id, nodeId: node.id, module: source_text, relativeDepth: 0 }` (a
 *    side-effect import, decision 354a Q3; a HeldFile keeps it, HeldLookupNode.sourceText). With at
 *    least one, `answer = await chain.loads(path, questions)`, still inside the recording, and the
 *    batch is `{ ...batch, loads }`: each question's `nodeId` maps to the union, in question order
 *    without repeats, of `answer.get(q.id) ?? []` over that node's questions, a node whose union is
 *    empty having no key; with none, the batch has no `loads` key and `chain.loads` is not asked.
 *    Then, for each answer of the batch in order, the queries applyResolutions makes of it (step 5)
 *    are noted: `hasSymbol` of `target.fqn` when it has a target, else `symbolAt(definition.filePath,
 *    row, column)` when it has a definition; then `hasSymbol` of the fqn of each of its `candidates`, in
 *    order (BMO-266); then `isIndexed(module)` when it has a `module`; then
 *    `hasSymbol` of `makeSymbolFqn({ form: 'local', path: P, descriptors: [] })` for each file P of
 *    `loads` other than `path`, in key then list order; then `recorder.end()` is the file's `reads`
 *    entry. So a file whose loads read a package file that appears or goes is in the next CASCADE.
 *    Which files (U6c.2b; U7.1.1, controller decisions 237, 239):
 *    - `options.resolve` absent or naming it: resolved whole;
 *    - else, `options.held` has no batch for it: resolved whole, a cascade file and a dependent;
 *    - else, when the next rule would resolve it whole, `options.budget` is given, its `refSites`
 *      are not empty, `cascade` already holds at least `budget.atLeast` files, and `budget.now()`,
 *      read before it, is at least `budget.deadline`: DEFERRED (U7.1.1 part 2, controller decision
 *      264). It keeps its held batch, no link is asked about it, it has no `reads` entry, it is in
 *      neither `cascade` nor `dependents`, and it is appended to `deferred`;
 *    - else, when CASCADE is undefined or holds it, or `options.stale` names it: resolved whole and
 *      a cascade file; a dependent
 *      when its batch differs from the held one (another number of answers, or an answer that is
 *      not the same as the held answer with its `refId`, or has none, or other `loads`: sameBatch),
 *      and then its batch is the new one; else its batch is the held one;
 *    - else its held batch, unchanged.
 *    CASCADE is undefined when `options.cascade` is absent, or when `options.sourceRoots` is `'auto'`
 *    and `autoSourceRoots` of the set's paths differs from `autoSourceRoots` of the paths before the
 *    batch (the set's paths, less each path `before` maps to undefined, plus each path it maps to a
 *    HeldFile), or, with `options.projects`, the `projectPackages` of those paths before the batch, their
 *    `autoSourceRoots` and `projects.before` (else `now`) differs from step 2's: python-path's roots
 *    moved, and no recorded query sees that. Otherwise CASCADE is
 *    `options.cascade.index.cascade(options.cascade.before, set, lookup)`.
 *    Two answers are the same when they agree on `status`, `reason`, `resolvedBy`, `confidence`,
 *    `target` (`fqn` and `filePath`), `candidates` (each entry's `fqn` and `filePath`, in order; BMO-266:
 *    a call has an edge to each), `definition` (`filePath`, `position.row`, `position.column`)
 *    and `module` (decision 155: it becomes the IMPORT's `target_module`), a field absent on both
 *    sides agreeing. For python-path and ts-path a held file outside CASCADE answers as its held
 *    batch: its answers read only its own sites, the options and the queries it recorded, and none of
 *    those answers differently (C-RESOLVE INV-27).
 * 5. `applyResolutions(set, those batches in set order)`; `summary` from it and from one
 *    `chain.status()` read after the last batch, as ResolveSummary says; `files` as ResolvedFile says;
 *    `batches` the batch applied for each file (the held one when reused); `compact`,
 *    `dependents`, `cascade`, `reads` and `deferred` as their own docs say.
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
  let recorder: ReadRecorder | undefined;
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
    const projectPackages =
      options.sourceRoots === 'auto' && options.projects !== undefined
        ? projectPackagesOf(options.projects.now, set.files.keys(), sourceRoots)
        : new Map<string, readonly WorkspacePath[]>();

    const opened = new ChainResolver(
      options.createLinks({
        sourceRoots,
        ...(projectPackages.size > 0 ? { projectPackages } : {}),
        ...(options.tsProject === undefined ? {} : { tsProject: options.tsProject }),
      }),
    );
    chain = opened;
    const lookup = createDefinitionLookup(set, options.ambient);
    const reader = new ReadRecorder(lookup);
    recorder = reader;
    await opened.open({ rootPath: options.rootPath, definitions: reader.lookup });

    // CASCADE (step 4): undefined resolves every held file whole.
    let cascadeSet: ReadonlySet<WorkspacePath> | undefined;
    if (options.cascade !== undefined) {
      const { index, before } = options.cascade;
      let moved = false;
      if (options.sourceRoots === 'auto') {
        const pathsBefore = new Set<WorkspacePath>(set.files.keys());
        let pathsChanged = false;
        for (const [path, held] of before) {
          if (held === undefined) pathsBefore.delete(path);
          else pathsBefore.add(path);
          pathsChanged ||= (held === undefined) === set.files.has(path);
        }
        const rootsBefore = autoSourceRoots(pathsBefore);
        moved = !sameRoots(rootsBefore, sourceRoots);
        const { projects } = options;
        if (
          !moved &&
          projects !== undefined &&
          (pathsChanged || (projects.before !== undefined && projects.before !== projects.now))
        ) {
          const shippedBefore = projectPackagesOf(
            projects.before ?? projects.now,
            pathsBefore,
            rootsBefore,
          );
          moved = !sameProjectPackages(shippedBefore, projectPackages);
        }
      }
      if (!moved) cascadeSet = index.cascade(before, set, lookup);
    }

    const reads = new Map<WorkspacePath, FileReads>();
    /** Resolves one file whole, recording what its links and its answers read (step 4). */
    const resolveWhole = async (
      path: WorkspacePath,
      file: ExtractedFile,
    ): Promise<ResolveBatch> => {
      reader.begin(path, new Set(file.symbols.map((sym) => sym.fqn)));
      let batch = await opened.resolve(path, file.refSites);
      const questions: ModuleQuestion[] = [];
      const namedByImportSite = new Set<string>();
      for (const site of file.refSites) {
        if (site.kind !== 'import') continue;
        namedByImportSite.add(site.nodeId);
        const binding = site.importBinding;
        if (binding === undefined) continue;
        questions.push({
          id: site.id,
          nodeId: site.nodeId,
          module: binding.module,
          relativeDepth: binding.relativeDepth,
          ...(binding.imported !== undefined ? { imported: binding.imported } : {}),
        });
      }
      if (file.grammarId !== 'python') {
        for (const node of file.nodes) {
          const text = node.properties['source_text'];
          if (
            node.label !== 'IMPORT' ||
            namedByImportSite.has(node.id) ||
            typeof text !== 'string' ||
            text === ''
          ) {
            continue;
          }
          questions.push({ id: node.id, nodeId: node.id, module: text, relativeDepth: 0 });
        }
      }
      if (questions.length > 0) {
        const answer = await opened.loads(path, questions);
        const loads: Record<string, WorkspacePath[]> = {};
        for (const q of questions) {
          const loaded = answer.get(q.id) ?? [];
          if (loaded.length === 0) continue;
          const union = loads[q.nodeId] ?? [];
          for (const f of loaded) if (!union.includes(f)) union.push(f);
          loads[q.nodeId] = union;
        }
        batch = { ...batch, loads };
      }
      for (const answer of batch.resolutions) {
        if (answer.target !== undefined) {
          reader.note({ method: 'hasSymbol', fqn: answer.target.fqn });
        } else if (answer.definition !== undefined) {
          reader.note({
            method: 'symbolAt',
            path: answer.definition.filePath,
            row: answer.definition.position.row,
            column: answer.definition.position.column,
          });
        }
        for (const { fqn } of answer.candidates ?? []) reader.note({ method: 'hasSymbol', fqn });
        if (answer.module !== undefined) {
          reader.note({ method: 'isIndexed', path: answer.module });
        }
      }
      for (const loadedFiles of Object.values(batch.loads ?? {})) {
        for (const p of loadedFiles) {
          if (p === path) continue;
          reader.note({
            method: 'hasSymbol',
            fqn: makeSymbolFqn({ form: 'local', path: p, descriptors: [] }),
          });
        }
      }
      reads.set(path, reader.end());
      return batch;
    };

    const batchMap = new Map<WorkspacePath, ResolveBatch>();
    const batches: ResolveBatch[] = [];
    const dependents: WorkspacePath[] = [];
    const cascade: WorkspacePath[] = [];
    const deferred: WorkspacePath[] = [];
    const { budget } = options;
    /* oxlint-disable no-await-in-loop */
    for (const [path, file] of set.files) {
      const heldBatch = options.held?.get(path);
      let batch: ResolveBatch;
      if (options.resolve === undefined || options.resolve.has(path)) {
        batch = await resolveWhole(path, file);
      } else if (heldBatch === undefined) {
        batch = await resolveWhole(path, file);
        cascade.push(path);
        dependents.push(path);
      } else if (
        (cascadeSet === undefined || cascadeSet.has(path) || options.stale?.has(path) === true) &&
        budget !== undefined &&
        file.refSites.length > 0 &&
        cascade.length >= budget.atLeast &&
        budget.now() >= budget.deadline
      ) {
        deferred.push(path);
        batchMap.set(path, heldBatch);
        batches.push(heldBatch);
        continue;
      } else if (
        cascadeSet === undefined ||
        cascadeSet.has(path) ||
        options.stale?.has(path) === true
      ) {
        const fresh = await resolveWhole(path, file);
        cascade.push(path);
        if (sameBatch(fresh, heldBatch)) {
          batch = heldBatch;
        } else {
          batch = fresh;
          dependents.push(path);
        }
      } else {
        batch = heldBatch;
      }
      batchMap.set(path, batch);
      batches.push(batch);
    }
    /* oxlint-enable no-await-in-loop */

    const status = opened.status();
    const { edges, report, nodeProperties } = applyResolutions(set, batches);

    let calls = 0;
    let imports = 0;
    let inheritsFrom = 0;
    const fileByRefNodeId = new Map<string, WorkspacePath>();
    for (const site of set.refSites) {
      fileByRefNodeId.set(site.nodeId, site.filePath);
    }
    for (const file of set.files.values()) {
      for (const node of file.nodes) {
        if (node.label === 'IMPORT') fileByRefNodeId.set(node.id, file.path);
      }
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
    let timedOutSites = 0;
    for (const batch of batches) {
      timedOutSites += batch.diagnostics.timedOutSites;
      if (batch.diagnostics.degraded) {
        degradedSet.add(batch.diagnostics.filePath);
      }
    }

    const summary: ResolveSummary = {
      report: { ...report, backendRestarts: status.restarts },
      edgeCounts: { CALLS: calls, IMPORTS: imports, INHERITS_FROM: inheritsFrom },
      backend: status.state,
      degradedFiles: [...degradedSet].toSorted(compareCodeUnits),
      timedOutSites,
    };

    outcome = {
      kind: 'resolved',
      deferred,
      files: resolvedFiles,
      compact: compactFiles,
      batches: batchMap,
      summary,
      dependents,
      cascade,
      reads,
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

  // The reads are judged once the chain is closed: a read outside resolve() leaves them untracked.
  if (outcome.kind === 'resolved' && recorder?.untracked === true) {
    outcome = { ...outcome, reads: undefined };
  }

  return outcome;
}
