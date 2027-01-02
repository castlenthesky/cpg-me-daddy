// The engine's resolve pass (U6c.2a, BMO-50; controller decisions 121, 123, 131): once every file of
// an index, or of a watch batch, is extracted, the pass takes them all, chain(python-path > null) answers
// their ref sites one file at a time, and applyFile turns each file's answers into edges that the
// file's own replace-file carries (C-RESOLVE guarantees: resolution is a THIRD pass after every file
// is parsed, per-file batches; DQ-03: the resolve stage owns answers -> edges). C-RESOLVE
// default_chains v1_python_cli: chain(python-path > null), and the checkers after them (index-run/resolve.ts).

import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, errorMessage, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  applyFile,
  ChainResolver,
  modulesBesideScripts,
  reportOf,
  sumTallies,
  unresolved,
  type ApplyTally,
  type BackendState,
  type ModulesBeside,
  type PythonPathOptions,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type ResolveReport,
  type TsPathOptions,
  type TsProjectConfig,
} from '@cpg/resolve';
import { ReadRecorder, type FileReads, type ReadIndex } from './cascade';
import {
  extractionOf,
  isHeldFile,
  type CompactResolution,
  type HeldFile,
  type PassFile,
} from './held-files';
import { projectPackagesOf } from './python-projects';
import { compactResolution, resolvedFile, type ResolvedFile } from './resolve-stages/by-file';
import {
  hasQuestions,
  resolveAgain,
  resolveWhole,
  type OpenedChain,
  type WholeFile,
} from './resolve-stages/whole-file';
import { PassWorkspace } from './resolve-stages/workspace';

export type { ResolvedFile } from './resolve-stages/by-file';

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

/**
 * A file that failed alone: its own resolution threw (loop 13 decision 562), or `options.refuses` refused
 * what the pass answered of it (issue 113): `isRefused`.
 */
export interface FailedFile {
  readonly path: WorkspacePath;
  /** The error's message, or the refusal. */
  readonly message: string;
  /** Whether this pass asked its links; else `options.failed` named it, and it is left as it was. */
  readonly isAsked: boolean;
  /**
   * What the store is to hold of it: its code without a link, each site `unresolved`, `too-many-rows`. Else
   * it is left as it was. Absent is false; one not asked is as `options.failed` says.
   */
  readonly isRefused?: boolean;
}

/** What a file's replace-file takes from the pass: a HeldFile's parts, or the whole ResolvedFile. */
export type AppliedAnswers =
  | { readonly kind: 'extracted'; readonly resolved: ResolvedFile }
  | { readonly kind: 'held'; readonly held: HeldFile; readonly parts: CompactResolution };

export type ResolvePassOutcome =
  | {
      readonly kind: 'resolved';
      /** One entry per ExtractedFile of the set, in set order (path order); a HeldFile has none. */
      readonly files: ReadonlyMap<WorkspacePath, ResolvedFile>;
      /**
       * The CompactResolution of each HeldFile the pass applied (`tallies` below), in set order
       * (BMO-157): that of the ResolvedFile the pass would give for the file's full extraction. `{}` with
       * no HeldFile. Every HeldFile has one unless it kept the tally `options.tallies` gave, so every
       * HeldFile of `cascade` has one; a file that kept its tally has none, not an empty one.
       */
      readonly compact: ReadonlyMap<WorkspacePath, CompactResolution>;
      /** The batch each file of the set was applied with (resolved now or held), in set order. */
      readonly batches: ReadonlyMap<WorkspacePath, ResolveBatch>;
      /**
       * Loop 13 decision 606: applyFile's tally of each file in `batches`, in set order, from this pass
       * or kept from `options.tallies` (that very object). `summary` counts these and no other.
       */
      readonly tallies: ReadonlyMap<WorkspacePath, ApplyTally>;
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
      /**
       * Loop 13 decision 562: the files of the set, in set order, that failed alone: their own
       * resolution threw, or `options.refuses` refused them (issue 113). Such a file has no batch and no
       * edge here; its `reads` entry, when this pass asked, is what it read (before it threw). One that threw
       * has no carrier, and is in neither `dependents` nor `cascade`. A refused one has the carrier of a file
       * whose every site is `unresolved`, `too-many-rows`; held, and not refused before, it is in both, for
       * its old links are still to go. Index and watch mark each one asked stale. Every other file is as if it
       * had not failed.
       */
      readonly failedFiles: readonly FailedFile[];
    }
  | {
      readonly kind: 'failed';
      readonly message: string;
      /**
       * Loop 13 decisions 559, 560: the files the pass had to resolve whole (step 4's rules, the budget
       * apart) that have something to resolve, a ref site or a module question; distinct, code-unit
       * order. Index and watch mark them stale: they are written without the edges the pass owed them.
       */
      readonly unresolved: readonly WorkspacePath[];
    };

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
   * Loop 13 decision 606: the `tallies` of the pass that gave `held`. A HeldFile step 4 leaves with its
   * held batch because nothing reaches it keeps its tally too and is not applied again: no recorded read
   * of it answers differently, and applyFile asks nothing else. A DEFERRED file is applied again (its
   * answers are outdated, but the edges they give must name what the set holds now), as is a file step 4
   * resolved whole, whose batch may be the held one; so is a file with no entry here. Absent: every file
   * is applied.
   */
  readonly tallies?: ReadonlyMap<WorkspacePath, ApplyTally>;
  /**
   * Loop 13 decision 606: the workspace the watch's passes share, one pass at a time. The pass takes its
   * files into it, which costs the files that are not the objects the pass before it had, and releases it.
   * It changes no answer. Absent: a new one.
   */
  readonly workspace?: PassWorkspace;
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
   * whatever CASCADE says: the watch's drain names its stale files here, and a batch that changed a Python
   * project file the files refused for their rows (issue 113), since packages are rows and no read.
   */
  readonly stale?: ReadonlySet<WorkspacePath>;
  /**
   * Loop 13 decision 562: the held files that failed alone when they were last asked, each to its
   * message; `held` has no batch for one. Step 4 asks one again only when `resolve`, CASCADE or `stale`
   * names it, or a path `cascade.before` names is one of a file it read; else it stays failed. With
   * `isRefused`, the store already holds it without its links (issue 113).
   */
  readonly failed?: ReadonlyMap<WorkspacePath, Pick<FailedFile, 'message' | 'isRefused'>>;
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
  /**
   * Issue 113: why a file this pass asked about cannot be written with these answers, undefined when it can
   * (`./row-limit`). A refused file fails alone with that message (step 5). Absent: none is refused.
   */
  readonly refuses?: (answers: AppliedAnswers) => Promise<string | undefined>;
}

/** What a pass gives a link of the workspace's Python layout: step 2's first two answers. */
interface PythonLayout {
  readonly sourceRoots: readonly WorkspacePath[];
  readonly projectPackages: ReadonlyMap<string, readonly WorkspacePath[]>;
}

type ProjectTexts = NonNullable<ResolvePassOptions['projects']>['now'];

/** The auto layout of `paths` and the project files' `texts`. */
function autoLayout(paths: ReadonlySet<WorkspacePath>, texts?: ProjectTexts): PythonLayout {
  const sourceRoots = autoSourceRoots(paths);
  const projectPackages =
    texts === undefined ? new Map() : projectPackagesOf(texts, paths, sourceRoots);
  return { sourceRoots, projectPackages };
}

/** The auto layout last worked out for a workspace's paths, with the texts it was worked out for. */
const layouts = new WeakMap<
  ReadonlySet<WorkspacePath>,
  { readonly texts: ProjectTexts | undefined; readonly layout: PythonLayout }
>();

/** Step 2: the source roots, and the names the workspace's projects ship. */
function pythonLayout(options: ResolvePassOptions, { paths }: PassWorkspace): PythonLayout {
  if (options.sourceRoots !== 'auto') {
    return {
      sourceRoots: options.sourceRoots.filter(isWorkspacePath),
      projectPackages: new Map(),
    };
  }
  const texts = options.projects?.now;
  const known = layouts.get(paths);
  if (known !== undefined && known.texts === texts) return known.layout;
  const layout = autoLayout(paths, texts);
  layouts.set(paths, { texts, layout });
  return layout;
}

/** Whether the auto layout differs from the one before the batch: no recorded query sees that. */
function layoutMoved(
  options: ResolvePassOptions,
  { paths }: PassWorkspace,
  before: ReadonlyMap<WorkspacePath, HeldFile | undefined>,
  layout: PythonLayout,
): boolean {
  if (options.sourceRoots !== 'auto') return false;
  const { projects } = options;
  const textsBefore = projects?.before ?? projects?.now;
  const isPathMoved = [...before].some(([path, held]) => (held === undefined) === paths.has(path));
  if (!isPathMoved && textsBefore === projects?.now) return false;
  const pathsBefore = new Set(paths);
  for (const [path, held] of before) {
    if (held === undefined) pathsBefore.delete(path);
    else pathsBefore.add(path);
  }
  const was = autoLayout(pathsBefore, textsBefore);
  return (
    !sameRoots(was.sourceRoots, layout.sourceRoots) ||
    !sameProjectPackages(was.projectPackages, layout.projectPackages)
  );
}

/** Whether two answers of `modulesBesideScripts` are the same. */
const sameBeside = (a: ModulesBeside, b: ModulesBeside): boolean =>
  a.size === b.size &&
  [...a].every(([file, modules]) => {
    const others = b.get(file);
    return (
      others?.size === modules.size &&
      [...modules].every(([module, path]) => others.get(module) === path)
    );
  });

/** Whether the workspace's scripts read other modules beside themselves than before the batch. */
function besideMoved(
  { rootPath }: ResolvePassOptions,
  { files }: PassWorkspace,
  before: ReadonlyMap<WorkspacePath, HeldFile | undefined>,
  { layout, besideScripts }: { layout: PythonLayout; besideScripts: ModulesBeside },
): boolean {
  const filesBefore = new Map<WorkspacePath, PassFile>(files);
  for (const [path, held] of before) {
    if (held === undefined) filesBefore.delete(path);
    else filesBefore.set(path, held);
  }
  return !sameBeside(modulesBesideScripts(rootPath, layout, filesBefore), besideScripts);
}

/** CASCADE (step 4): undefined resolves every held file whole. */
function cascadeOf(
  options: ResolvePassOptions,
  workspace: PassWorkspace,
  python: { readonly layout: PythonLayout; readonly besideScripts: ModulesBeside },
): ReadonlySet<WorkspacePath> | undefined {
  if (options.cascade === undefined) return undefined;
  const { index, before } = options.cascade;
  if (layoutMoved(options, workspace, before, python.layout)) return undefined;
  if (besideMoved(options, workspace, before, python)) return undefined;
  const reached = index.cascade(before, workspace, workspace.definitions);
  const failed = [...(options.failed?.keys() ?? [])];
  for (const path of index.readersOf(before, workspace, failed)) reached.add(path);
  return reached;
}

/** What step 4 made of the set's files, each list and map in set order. */
interface AnsweredFiles {
  readonly batches: Map<WorkspacePath, ResolveBatch>;
  readonly reads: Map<WorkspacePath, FileReads>;
  readonly dependents: WorkspacePath[];
  readonly cascade: WorkspacePath[];
  /** The held tally of each file nothing reaches. */
  readonly tallies: Map<WorkspacePath, ApplyTally>;
  readonly deferred: WorkspacePath[];
  readonly failedFiles: FailedFile[];
}

type ChainStatus = ReturnType<ChainResolver['status']>;

/** The rules of step 4 under which the links are asked about a file. */
type AskedRule =
  | { readonly kind: 'named' | 'unheld' }
  | { readonly kind: 'cascade'; readonly held: ResolveBatch };
/** Those under which it keeps the held batch or the held failure. */
type KeptRule =
  | { readonly kind: 'failed'; readonly failed: Pick<FailedFile, 'message' | 'isRefused'> }
  | { readonly kind: 'deferred'; readonly held: ResolveBatch }
  | { readonly kind: 'held'; readonly held: ResolveBatch };

/** Step 4's rule for `file`; `cascaded` is how many cascade files the pass has resolved so far. */
function ruleOf(
  options: ResolvePassOptions,
  cascadeSet: ReadonlySet<WorkspacePath> | undefined,
  file: PassFile,
  cascaded: number,
): AskedRule | KeptRule {
  const { path } = file;
  const held = options.held?.get(path);
  if (options.resolve === undefined || options.resolve.has(path)) return { kind: 'named' };
  const reached =
    cascadeSet === undefined || cascadeSet.has(path) || options.stale?.has(path) === true;
  if (held === undefined) {
    const failed = options.failed?.get(path);
    if (failed === undefined || reached) return { kind: 'unheld' };
    return { kind: 'failed', failed };
  }
  if (!reached) return { kind: 'held', held };
  const { budget } = options;
  const spent =
    budget !== undefined &&
    file.refSites.length > 0 &&
    cascaded >= budget.atLeast &&
    budget.now() >= budget.deadline;
  return spent ? { kind: 'deferred', held } : { kind: 'cascade', held };
}

/** A failed pass's warning, and the stale_reason of the files it left unresolved (loop 13 decision 560). */
export function passFailure(message: string): string {
  return `resolve pass failed: ${message}`;
}

/** The stale_reason of a file that failed alone (loop 13 decision 562). */
function fileFailure(message: string): string {
  return `resolve failed: ${message}`;
}

/** One warning per distinct message of the files that failed alone, naming them; `then` says what now. */
export function failedFileWarnings(
  failed: readonly FailedFile[],
  then = 'left stale',
): readonly string[] {
  const paths = new Map<string, WorkspacePath[]>();
  for (const { path, message } of failed) {
    const same = paths.get(message);
    if (same === undefined) paths.set(message, [path]);
    else same.push(path);
  }
  return [...paths].map(
    ([message, files]) =>
      `${fileFailure(message)}; ${String(files.length)} file(s) ${then}: ${files.join(', ')}`,
  );
}

/** The mark-stale entries of files that failed alone. */
export function failureMarks(
  failed: readonly FailedFile[],
): { readonly file: WorkspacePath; readonly stale_reason: string }[] {
  return failed.map(({ path, message }) => ({ file: path, stale_reason: fileFailure(message) }));
}

/** What a pass that fails leaves (ResolvePassOutcome): the files it had to resolve, with questions. */
function unresolvedOf(
  options: ResolvePassOptions,
  files: Iterable<PassFile>,
  cascadeSet: ReadonlySet<WorkspacePath> | undefined,
): WorkspacePath[] {
  const left = new Set<WorkspacePath>();
  for (const file of files) {
    const { kind } = ruleOf(options, cascadeSet, file, 0);
    if (kind !== 'held' && kind !== 'failed' && hasQuestions(extractionOf(file))) {
      left.add(file.path);
    }
  }
  return [...left].toSorted(compareCodeUnits);
}

/** A file that the links were asked about, and what came of it. */
interface AskedFile {
  readonly file: PassFile;
  readonly rule: AskedRule;
  whole: WholeFile;
}

/**
 * Step 4's rounds: each file of the set in turn, asked or kept; then, while a batch has `again`, those files
 * once more. The chain's status is read here, in the same tick as the last batch: a link's state can change in
 * the next one.
 */
async function askFiles(
  options: ResolvePassOptions,
  workspace: PassWorkspace,
  cascadeSet: ReadonlySet<WorkspacePath> | undefined,
  opened: OpenedChain,
): Promise<{
  readonly taken: ReadonlyMap<WorkspacePath, AskedFile | { readonly rule: KeptRule }>;
  readonly status: ChainStatus;
}> {
  const taken = new Map<WorkspacePath, AskedFile | { readonly rule: KeptRule }>();
  const asked = new Map<WorkspacePath, AskedFile>();
  /** The files asked that `options.resolve` does not name: the budget counts one that fails too. */
  let cascaded = 0;
  /* oxlint-disable no-await-in-loop */
  for (const [path, file] of workspace.files) {
    const rule = ruleOf(options, cascadeSet, file, cascaded);
    if (rule.kind === 'failed' || rule.kind === 'deferred' || rule.kind === 'held') {
      taken.set(path, { rule });
      continue;
    }
    if (rule.kind !== 'named') cascaded += 1;
    const whole = await resolveWhole(opened, path, workspace.extraction(file));
    const one: AskedFile = { file, rule, whole };
    taken.set(path, one);
    asked.set(path, one);
  }
  for (;;) {
    const open = [...asked].flatMap(([path, one]) =>
      one.whole.kind === 'resolved' && one.whole.batch.again !== undefined
        ? [{ path, one, before: one.whole }]
        : [],
    );
    if (open.length === 0) return { taken, status: opened.chain.status() };
    await opened.chain.nextRound();
    for (const { path, one, before } of open)
      one.whole = await resolveAgain(opened, path, workspace.extraction(one.file), before);
  }
  /* oxlint-enable no-await-in-loop */
}

/** Step 4: each file of the set resolved whole, deferred, or left with what is held of it. */
async function answerFiles(
  options: ResolvePassOptions,
  workspace: PassWorkspace,
  cascadeSet: ReadonlySet<WorkspacePath> | undefined,
  opened: OpenedChain,
): Promise<{ readonly answered: AnsweredFiles; readonly status: ChainStatus }> {
  const answered: AnsweredFiles = {
    batches: new Map(),
    tallies: new Map(),
    reads: new Map(),
    dependents: [],
    cascade: [],
    deferred: [],
    failedFiles: [],
  };
  const { status, taken } = await askFiles(options, workspace, cascadeSet, opened);
  for (const [path, one] of taken) {
    if (!('whole' in one)) {
      const { rule } = one;
      if (rule.kind === 'failed') {
        const { message, isRefused = false } = rule.failed;
        answered.failedFiles.push({
          path,
          message,
          isAsked: false,
          ...(isRefused ? { isRefused } : {}),
        });
        continue;
      }
      answered.batches.set(path, rule.held);
      if (rule.kind === 'deferred') answered.deferred.push(path);
      const tally = rule.kind === 'held' ? options.tallies?.get(path) : undefined;
      if (tally !== undefined) answered.tallies.set(path, tally);
      continue;
    }
    const { rule, whole } = one;
    answered.reads.set(path, whole.reads);
    if (whole.kind === 'failed') {
      answered.failedFiles.push({ path, message: whole.message, isAsked: true });
      continue;
    }
    if (rule.kind !== 'named') answered.cascade.push(path);
    if (rule.kind === 'cascade' && sameBatch(whole.batch, rule.held)) {
      answered.batches.set(path, rule.held);
      continue;
    }
    if (rule.kind !== 'named') answered.dependents.push(path);
    answered.batches.set(path, whole.batch);
  }
  return { answered, status };
}

type ResolvedOutcome = Extract<ResolvePassOutcome, { readonly kind: 'resolved' }>;

/** The batch of a refused file: whatever a site's answer was, its link is not written. */
function refusedBatch({ path, refSites }: ExtractedFile): ResolveBatch {
  const resolverId = 'row-limit';
  return {
    resolutions: refSites.map((site) => unresolved(site, resolverId, 'too-many-rows')),
    diagnostics: {
      resolverId,
      filePath: path,
      siteCount: refSites.length,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    },
  };
}

/**
 * `answered` with each file of `refused` failed alone, in set order (path order). A held one is rewritten, to
 * take its old links away, unless `failed` says that the store holds it without them already.
 */
function withRefused(
  answered: AnsweredFiles,
  refused: ReadonlyMap<WorkspacePath, string>,
  failed: ResolvePassOptions['failed'],
): AnsweredFiles {
  if (refused.size === 0) return answered;
  const dependents = new Set(answered.dependents);
  const isRewritten = (path: WorkspacePath): boolean => failed?.get(path)?.isRefused !== true;
  const now = [...refused].map(([path, message]) => ({
    path,
    message,
    isAsked: true,
    isRefused: true,
  }));
  return {
    ...answered,
    batches: new Map([...answered.batches].filter(([path]) => !refused.has(path))),
    dependents: answered.cascade.filter((path) =>
      refused.has(path) ? isRewritten(path) : dependents.has(path),
    ),
    cascade: answered.cascade.filter((path) => !refused.has(path) || isRewritten(path)),
    failedFiles: [...answered.failedFiles, ...now].toSorted((a, b) =>
      compareCodeUnits(a.path, b.path),
    ),
  };
}

/**
 * Step 5: applies the answers of each file that does not keep its tally, in set order; resolves with them and
 * with `given` less the files `refuses` refused.
 */
async function applyAnswers(
  workspace: PassWorkspace,
  given: AnsweredFiles,
  { refuses, failed }: ResolvePassOptions,
): Promise<
  Pick<ResolvedOutcome, 'files' | 'compact' | 'tallies'> & { readonly answered: AnsweredFiles }
> {
  const { definitions } = workspace;
  const files = new Map<WorkspacePath, ResolvedFile>();
  const compact = new Map<WorkspacePath, CompactResolution>();
  const tallies = new Map<WorkspacePath, ApplyTally>();
  const refused = new Map<WorkspacePath, string>();
  const answersOf = (one: PassFile, batch: ResolveBatch | undefined) => {
    const file = workspace.extraction(one);
    const applied = batch === undefined ? undefined : applyFile(file, [batch], definitions);
    const answers: AppliedAnswers = isHeldFile(one)
      ? { kind: 'held', held: one, parts: compactResolution({ file, applied }, definitions) }
      : { kind: 'extracted', resolved: resolvedFile({ file, applied }, definitions) };
    return { applied, answers };
  };
  for (const [path, one] of workspace.files) {
    const kept = isHeldFile(one) ? given.tallies.get(path) : undefined;
    if (kept !== undefined) {
      tallies.set(path, kept);
      continue;
    }
    const batch = given.batches.get(path);
    const { applied, answers } = answersOf(one, batch);
    const message =
      refuses !== undefined && batch !== undefined && given.reads.has(path)
        ? // oxlint-disable-next-line no-await-in-loop -- one file's rows at a time
          await refuses(answers)
        : undefined;
    let written = answers;
    if (message !== undefined) {
      refused.set(path, message);
      written = answersOf(one, refusedBatch(workspace.extraction(one))).answers;
    } else if (applied !== undefined) tallies.set(path, applied.tally);
    if (written.kind === 'held') compact.set(path, written.parts);
    else files.set(path, written.resolved);
  }
  return { files, compact, tallies, answered: withRefused(given, refused, failed) };
}

/** The pass's summary; `status` is the chain's, read after the last batch. */
function summaryOf(
  batches: Iterable<ResolveBatch>,
  tallies: Iterable<ApplyTally>,
  status: ChainStatus,
): ResolveSummary {
  const degradedSet = new Set<WorkspacePath>();
  let degradedBatches = 0;
  let timedOutSites = 0;
  for (const { diagnostics } of batches) {
    timedOutSites += diagnostics.timedOutSites;
    if (!diagnostics.degraded) continue;
    degradedBatches += 1;
    degradedSet.add(diagnostics.filePath);
  }
  const tally = sumTallies(tallies);
  const { CALLS = 0, IMPORTS = 0, INHERITS_FROM = 0 } = tally.edgesByType;
  return {
    report: { ...reportOf(tally, degradedBatches), backendRestarts: status.restarts },
    edgeCounts: { CALLS, IMPORTS, INHERITS_FROM },
    backend: status.state,
    degradedFiles: [...degradedSet].toSorted(compareCodeUnits),
    timedOutSites,
  };
}

/**
 * One resolve pass over `files`. Never throws or rejects. A file is an ExtractedFile, or a HeldFile
 * (one with no `nodes`: the watch's compact form of a file it does not extract now, BMO-157), which
 * every step reads as `lookupFile(file)`. In order:
 * 1. `options.workspace`, or a new PassWorkspace, takes `files` and `options.ambient`: from here on they
 *    are THE SET, in path order, and `lookup` is its `definitions`, what `createDefinitionLookup` answers
 *    over them sealed. Paths two files share are a failed outcome, its message `duplicate paths: <the
 *    duplicate paths joined by ', '>`. The workspace is released last, whatever the outcome.
 * 2. `sourceRoots` = `options.sourceRoots` when it is a list (as given), else `autoSourceRoots` of the
 *    set's paths. `projectPackages` = `projectPackagesOf(options.projects.now, the set's paths,
 *    sourceRoots)` when `options.sourceRoots` is `'auto'` and `options.projects` is given, else empty: a
 *    configured list is exact (BMO-258, controller decision 489). `besideScripts` =
 *    `modulesBesideScripts` of the set's files with those two (loop 15 item 3).
 * 3. `chain = new ChainResolver(options.createLinks({ sourceRoots, projectPackages, tsProject }))`
 *    (`projectPackages` and `besideScripts` only with an entry, `tsProject` only when `options.tsProject`
 *    is given), then `await chain.open({ rootPath: options.rootPath, definitions: recorder.lookup })`,
 *    once, where `recorder = new ReadRecorder(lookup)` (U7.1.1). CASCADE (step 4) is worked out before any
 *    link is made.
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
 *    LATER ROUNDS (loop 15 decision 809, C-RESOLVE INV-33): when every file has been asked, and while a
 *    batch has `again`, `await chain.nextRound()` once, then each such file in set order, one at a time:
 *    `recorder.begin` with the reads it has, `chain.resolve(path, its sites in `again`)`, the new answers in
 *    the place of the old ones, and their queries noted. `degraded` is true when either round's is,
 *    `elapsedMs` and `timedOutSites` add up, `loads` stays, and the batch has the later round's `again`. Which
 *    file falls under which rule below is settled in the first round, the budget included; whether it is a
 *    dependent is worked out from its last batch.
 *    A throw from the first of these to the last fails this file alone (loop 13 decision 562): it is
 *    appended to `failedFiles` with the error's message, its recording ends and is its `reads` entry,
 *    it has no batch and is in neither `cascade` nor `dependents`, and the next file is asked.
 *    Which files (U6c.2b; U7.1.1, controller decisions 237, 239):
 *    - `options.resolve` absent or naming it: resolved whole;
 *    - else, `options.held` has no batch for it, `options.failed` names it, and neither CASCADE nor
 *      `options.stale` holds it (CASCADE is not undefined): not asked, in `failedFiles` with the held
 *      message (loop 13 decision 562);
 *    - else, `options.held` has no batch for it: resolved whole, a cascade file and a dependent;
 *    - else, when the next rule would resolve it whole, `options.budget` is given, its `refSites`
 *      are not empty, at least `budget.atLeast` files that `resolve` does not name were
 *      asked before it (one that failed counts), and `budget.now()`,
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
 *    `autoSourceRoots` and `projects.before` (else `now`) differs from step 2's; or, whatever
 *    `sourceRoots` is, when `besideScripts` of the files before the batch does: what python-path searches
 *    moved, and no recorded query sees that. Otherwise CASCADE is
 *    `options.cascade.index.cascade(options.cascade.before, set, lookup)`, with the paths of
 *    `options.failed` that read a file of `before`, whatever it answers now (ReadIndex.readersOf).
 *    Two answers are the same when they agree on `status`, `reason`, `resolvedBy`, `confidence`,
 *    `target` (`fqn` and `filePath`), `candidates` (each entry's `fqn` and `filePath`, in order; BMO-266:
 *    a call has an edge to each), `definition` (`filePath`, `position.row`, `position.column`)
 *    and `module` (decision 155: it becomes the IMPORT's `target_module`), a field absent on both
 *    sides agreeing. For python-path and ts-path a held file outside CASCADE answers as its held
 *    batch: its answers read only its own sites, the options and the queries it recorded, and none of
 *    those answers differently (C-RESOLVE INV-27).
 * 5. `applyFile(file, [its batch], lookup)` for each file with a batch that does not keep its tally
 *    (`options.tallies`), in set order: together, over every file, what `applyResolutions(set, those
 *    batches)` gives. `tallies` those files' tallies and the kept ones; `summary` from their sum and from
 *    one `chain.status()` read after the last batch, as ResolveSummary says; `files` as ResolvedFile
 *    says; `batches` the batch applied for each file (the held one when reused); `compact`,
 *    `dependents`, `cascade`, `reads` and `deferred` as their own docs say. With `options.refuses`, each
 *    file this pass asked about that has a batch is given to it once applied; one it refuses fails alone
 *    (issue 113): no batch, no tally, in `failedFiles` with the refusal, its `reads` kept, and every site of
 *    it applied as `unresolved`, `too-many-rows`, in `files` or `compact`. One of `cascade` is a dependent,
 *    for its links in the store are to go; when `options.failed` says they are gone, it is in neither.
 * 6. `await chain.close()`, whether the steps before it succeeded or not.
 * A throw or rejection anywhere else from step 1 to step 6 (a link's open, status or close, or a
 * ChainResolver constructor refusal) is `{ kind: 'failed', message, unresolved }` with the error's
 * message (an Error's `message`, else `String(error)`), close still attempted once when the chain was
 * built. `unresolved` is worked out with CASCADE once it is known, so a link that cannot open leaves
 * only the files the pass had to resolve; a throw before that leaves every file, as when it is
 * undefined. No I/O of its own: only the links touch anything.
 */
export async function runResolvePass(
  files: readonly PassFile[],
  options: ResolvePassOptions,
): Promise<ResolvePassOutcome> {
  // REAL
  let chain: ChainResolver | undefined;
  let recorder: ReadRecorder | undefined;
  let outcome: ResolvePassOutcome;
  let cascadeSet: ReadonlySet<WorkspacePath> | undefined;
  const workspace = options.workspace ?? new PassWorkspace();
  const failed = (message: string): ResolvePassOutcome => ({
    kind: 'failed',
    message,
    unresolved: unresolvedOf(options, files, cascadeSet),
  });
  try {
    const duplicates = workspace.take(files, options.ambient);
    if (duplicates.length > 0) return failed(`duplicate paths: ${duplicates.join(', ')}`);
    const layout = pythonLayout(options, workspace);
    const besideScripts = modulesBesideScripts(options.rootPath, layout, workspace.files);
    cascadeSet = cascadeOf(options, workspace, { layout, besideScripts });

    chain = new ChainResolver(
      options.createLinks({
        sourceRoots: layout.sourceRoots,
        ...(layout.projectPackages.size > 0 ? { projectPackages: layout.projectPackages } : {}),
        ...(besideScripts.size > 0 ? { besideScripts } : {}),
        ...(options.tsProject === undefined ? {} : { tsProject: options.tsProject }),
      }),
    );
    recorder = new ReadRecorder(workspace.definitions);
    await chain.open({ rootPath: options.rootPath, definitions: recorder.lookup });

    const opened = { chain, recorder };
    const { answered: given, status } = await answerFiles(options, workspace, cascadeSet, opened);
    const { answered, ...applied } = await applyAnswers(workspace, given, options);

    outcome = {
      kind: 'resolved',
      deferred: answered.deferred,
      ...applied,
      batches: answered.batches,
      summary: summaryOf(answered.batches.values(), applied.tallies.values(), status),
      dependents: answered.dependents,
      cascade: answered.cascade,
      reads: answered.reads,
      failedFiles: answered.failedFiles,
    };
  } catch (error) {
    outcome = failed(errorMessage(error));
  }

  if (chain !== undefined) {
    try {
      await chain.close();
    } catch (closeError) {
      if (outcome.kind === 'resolved') {
        outcome = failed(errorMessage(closeError));
      }
    }
  }

  // A workspace of this pass alone goes with it.
  options.workspace?.release();

  // The reads are judged once the chain is closed: a read outside resolve() leaves them untracked.
  if (outcome.kind === 'resolved' && recorder?.untracked === true) {
    outcome = { ...outcome, reads: undefined };
  }

  return outcome;
}
