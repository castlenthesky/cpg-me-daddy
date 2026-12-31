// What `index()` hands the watch (IndexRun) and what createEngine hands `runWatch` (WatchDeps).
// Types only; `../watch` re-exports both.

import type { DeclaredNames } from '../checker-answers';
import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { ApplyTally, ResolveBatch, TsProjectConfig } from '@cpg/resolve';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import type { TimerApi, WatchBackend } from '@cpg/watch';
import type { FileReads, ReadIndex } from '../cascade';
import type { CodeTier } from '../code-tier';
import type { FileSlice, HeldFile } from '../held-files';
import type { IndexProgress, IndexReport, IndexRequest } from '../port';
import type { ValidatedFiles } from '../python-validity';
import type { PythonTargets } from '../python-versions';
import type { FailedFile, ResolvePassOptions, ResolvePassOutcome } from '../resolve-pass';
import type { WalkResult } from '../walker/walker';

/** What `index()` computed: its report, the walk it wrote, and the code tier it left held. */
export interface IndexRun {
  readonly report: IndexReport;
  readonly walk: WalkResult;
  /**
   * The code tier's file-owned node ids per file, as the store holds them after this index
   * (controller decision 102: the watch's HeldCode starts from it). With a session: from the one
   * store read index() already makes (decision 77), every node whose label is file-owned and whose
   * `data.file` is a string, grouped by that file in payload order; then each delete-file this index
   * wrote forgets its file, and each replace-file whose first receipt is `applied` holds its file's
   * NodeElement ids (`ExtractedFile.nodes`, in order). A file with no ids is absent. A dry run, or an
   * index interrupted before it wrote: empty.
   */
  readonly heldCode: ReadonlyMap<WorkspacePath, readonly string[]>;
  /** The `reported` set `failureWarnings` left after this index's code-tier warnings. */
  readonly reportedFailures: ReadonlySet<string>;
  /**
   * Each extracted file in its compact held form (`compactFile`), by path, in codeResults order
   * (BMO-157: seeds the watch's held files for batch resolve passes, keeping no extraction's nodes
   * or full edges). Empty for a dry run or an interrupted run.
   */
  readonly heldFiles: ReadonlyMap<WorkspacePath, HeldFile>;
  /**
   * The ResolveBatch applied to each file by the index's resolve pass (`pass.batches` when it
   * resolved, else empty; empty for an interrupted run). Seeds the watch's held batches.
   */
  readonly resolved: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /** The same pass's `tallies`; absent, the watch's first pass applies every file (loop 13 decision 606). */
  readonly tallies?: ReadonlyMap<WorkspacePath, ApplyTally> | undefined;
  /**
   * U7.1.1: the index's resolve pass's `reads` (each file's recorded queries) when it resolved;
   * absent or undefined otherwise (an interrupted run, a failed pass, an untracked read). Seeds the
   * watch's held reads; without it the watch's first resolve pass resolves every held file whole.
   */
  readonly reads?: ReadonlyMap<WorkspacePath, FileReads> | undefined;
  /**
   * Loop 13 decision 560: the files the index's resolve pass left unresolved when it failed, which the
   * index marked stale; else empty. Seeds the watch's stale files, so its drain resolves them.
   */
  readonly unresolved: readonly WorkspacePath[];
  /**
   * Loop 13 decision 562: the files that failed alone in the index's resolve pass, which the index
   * marked stale; else empty. Seeds the watch's stale files and its failures: its drain retries each.
   */
  readonly failedFiles: readonly FailedFile[];
  /**
   * The walk's configuration files (sprint 87, controller decision 214 (a)): every walked path that
   * `isTsProjectFile` accepts, mapped to `decodeConfigText` of the bytes the walk read, in walk order;
   * the input of the index's `buildTsProject`. Empty for an interrupted run. Seeds the watch's held
   * configuration.
   */
  readonly configTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  /**
   * The root linker files present on disk that the walk did not read (sprint W1, controller decision
   * 349b (a)), each mapped to its reason: `unreadLinkerFiles`' result, the index's `buildTsProject`'s
   * `unread`. Empty for an interrupted run. Seeds the watch's held configuration with `configTexts`.
   */
  readonly configUnread: ReadonlyMap<WorkspacePath, string>;
  /**
   * The extends targets that were another text, or none, when the index read them again after its walk
   * (`ProjectConfiguration.readOtherwise`). The facts of each are of two texts, so the watch looks at it anew.
   */
  readonly readOtherwise: ReadonlyMap<WorkspacePath, string>;
  /**
   * Schema version 15 (ND-17, U5b): each walked pyproject.toml's text (`undefined` when unreadable),
   * for the Python half of the package scope; and (BMO-258) each walked setup.cfg's, for what the
   * Python projects ship (`isPythonProjectFile`). Empty for an
   * interrupted run.
   */
  readonly pyprojectTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  /**
   * BMO-191 (PV1a): the Python targets of the index, `buildPythonTargets(the walk's pyproject texts,
   * config.pythonRequiresPython)`, interrupted or not. The watch judges every batch against them.
   */
  readonly pythonTargets: PythonTargets;
  /**
   * BMO-237 (decision 428): the augmentation channel of each source `.d.ts` the index read (see
   * readAmbient), by path; no node was written for any. Empty for an interrupted run. Seeds the
   * watch's held ambient files.
   */
  readonly ambient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  /** The walk's revision_id of each source `.d.ts` it read, to seed the watch session (decision 428). */
  readonly ambientRevisions: ReadonlyMap<WorkspacePath, string>;
  /** What the stubs and declaration files name, for a watch (C-WATCH INV-36); empty with no checker on. */
  readonly declared: DeclaredNames;
}

/** What `runWatch` takes from createEngine. */
export interface WatchDeps {
  /** `index()`'s own code (decision 60): the walk, the one op through every sink, the report. */
  readonly runIndex: (
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
  ) => Promise<IndexRun>;
  /**
   * `index()`'s write: every sink in order, one after another; resolves with the first's receipt.
   * `onAnswer` has the receipt of the store the session's `inspect` reads (FalkorDB's in a session that
   * writes to it, else the memory store's) as soon as that store answers, whatever a later sink then does;
   * it is not called when that store throws (loop 14 decision 662).
   */
  readonly write: (
    op: WriteOp,
    onAnswer?: (receipt: WriteReceipt) => void,
  ) => Promise<WriteReceipt>;
  /** The registry's language for a path, as the walk uses it. */
  readonly languageOf: (path: string) => string | undefined;
  readonly backend: WatchBackend;
  /** The one clock: `WatchEvent.at`, the session's `clock.settledAt`, and the write's end (T3). */
  readonly now: () => number;
  /** The session's timers (debounce, retry backoff). Default: the global ones. */
  readonly timers?: TimerApi;
  /** `index()`'s code tier (one ParseService per engine): each batch runs it (decision 102). */
  readonly codeTier: CodeTier;
  /**
   * BMO-191 (PV1a): judges a batch's extracted Python files (`validateFiles` over the watch's one
   * validator; EngineDeps.locatePython says when and how). Absent: the watch judges nothing.
   */
  readonly validatePython?: (
    targets: PythonTargets,
    files: readonly { readonly file: ExtractedFile; readonly bytes: Uint8Array }[],
  ) => Promise<ValidatedFiles>;
  /** The store's write seq (decision 98a): every replace-file and delete-file takes the next. */
  readonly nextWriteSeq: () => number;
  /**
   * BMO-186 (C-STORE INV-30): the engine's extractBuild. The session asks it right before each
   * replace-file it writes (a saved file's, an error FILE's, or a dependent's or drained file's
   * rebuild), and that replace-file carries its answer; a rejection fails that batch or drain step
   * as a throw from `write` does (a batch is retried whole).
   */
  readonly extractBuild: () => Promise<string>;
  /**
   * Runs one resolve pass over `files`, reusing `held` for files not named in `resolve` (U6c.2a),
   * its links given `tsProject` (sprint 87), and, when `cascade` is given, resolving whole only the
   * held files its index says a changed answer reaches (U7.1.1: `ResolvePassOptions.cascade`).
   * `extra` (U7.1.1 part 2, controller decision 264; loop 13 decision 562) is `ResolvePassOptions`'
   * `stale`, `failed` and `budget`, passed through as given.
   */
  readonly resolvePass: (
    files: readonly (ExtractedFile | HeldFile)[],
    held: ReadonlyMap<WorkspacePath, ResolveBatch>,
    resolve: ReadonlySet<WorkspacePath>,
    tsProject: TsProjectConfig,
    cascade?: {
      readonly index: ReadIndex;
      readonly before: ReadonlyMap<WorkspacePath, HeldFile | undefined>;
    },
    extra?: Pick<
      ResolvePassOptions,
      'stale' | 'failed' | 'budget' | 'ambient' | 'projects' | 'tallies' | 'changed' | 'declared'
    >,
  ) => Promise<ResolvePassOutcome>;
  /** Whether a type checker answered in the index the watch started with (C-WATCH INV-36). Absent: none did. */
  readonly isCheckerOn?: () => boolean;
  /** The built-in memory store's `readFile` (BMO-157): reads a dependent's slice before rebuilding its replace-file. */
  readonly readFile: (file: WorkspacePath) => Promise<FileSlice>;
  /**
   * Records the batch's resolve outcome and its last code-tier write seq for `verify()` (U6c.2a); a
   * failed outcome, or one with a file that failed alone, of a batch that wrote no code at -1.
   */
  readonly recordResolve: (outcome: ResolvePassOutcome, throughSeq: number) => void;
}
