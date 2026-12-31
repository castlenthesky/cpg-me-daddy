// What the phases of one watch batch share. BatchRun is what `runWatch` gives every phase, the same
// for each batch; BatchContext is one batch's accumulators, made by `startBatch` and dropped when
// the batch ends. The steps the phases cite are those of `runWatch`'s doc comment (`../watch`).

import type { DeclaredNames } from '../checker-answers';
import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, type WorkspacePath } from '@cpg/model';
import type { TsProjectConfig } from '@cpg/resolve';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import type { ChangeBatch, NormalizedChange } from '@cpg/watch';
import type { CodeTierFailure, ReplaceFileOp } from '../code-tier';
import type { PackageScope } from '../package-imports';
import type { WatchEvent, WatchRequest } from '../port';
import type { ResolvePassOutcome } from '../resolve-pass';
import type { LinkerWalk } from '../ts-project';
import { revisionOf, type NodeWatchProbe } from '../watch-probe';
import type { WatchDeps } from './deps';
import type { WatchState } from './held';
import type { DeleteFileOp } from './ops';
import type { Attempt } from './views';

/** A WatchEvent before the emitter stamps its `seq` and `at`. */
export type WatchEventBody = WatchEvent extends infer E
  ? E extends WatchEvent
    ? Omit<E, 'seq' | 'at'>
    : never
  : never;

export type ResolvedOutcome = Extract<ResolvePassOutcome, { readonly kind: 'resolved' }>;
export type FailedOutcome = Extract<ResolvePassOutcome, { readonly kind: 'failed' }>;

/** What one cascade rewrite did (step 7, and the drain's). */
export type CascadeRewrite =
  | { readonly kind: 'skipped' }
  | { readonly kind: 'mismatch'; readonly message: string }
  | {
      readonly kind: 'written';
      readonly op: ReplaceFileOp;
      readonly receipt: WriteReceipt;
      readonly writeSeq: number;
    };

/**
 * How a phase ended. `stopped`: it saw that a stop had begun and left the rest undone, so the batch
 * writes and emits nothing more. A stop that begins after a phase's last check still ends `done`.
 */
export type PhaseEnd = 'done' | 'stopped';

/** What `runWatch` gives each phase. */
export interface BatchRun {
  readonly deps: WatchDeps;
  readonly config: WatchRequest['config'];
  readonly state: WatchState;
  readonly probe: NodeWatchProbe;
  readonly linkerWalk: LinkerWalk;
  /** The cascade budget in ms (decision 264). */
  readonly budgetMs: number;
  /** True once a stop has begun. */
  readonly stopped: () => boolean;
  /** `notedWrite`: every write of a batch and of a drain step goes through it. */
  readonly write: (op: WriteOp, attempt?: Attempt) => Promise<WriteReceipt>;
  /** One cascade rewrite: the slice check, then the written op. The drain step calls it too. */
  readonly rewriteCascadeFile: (
    path: WorkspacePath,
    outcome: ResolvedOutcome,
    scope: PackageScope,
    attempt?: Attempt,
  ) => Promise<CascadeRewrite>;
  readonly emit: (body: WatchEventBody, at?: number) => void;
  /** Disarms the rescan countdown and rescans now, as a rescan command does. */
  readonly rescan: () => void;
}

/** Counts summed over write receipts. */
export interface WriteTotals {
  nodesWritten: number;
  edgesWritten: number;
  statementCount: number;
}

/** One batch's accumulators, in the order the phases fill them. */
export interface BatchContext {
  /** This attempt, for each of its writes. */
  readonly attempt: Attempt;
  /** The batch with the graph's changes alone. */
  readonly batch: ChangeBatch;
  /** BMO-237 (decision 428): the changes of ambient `.d.ts` files, which no graph write sees. */
  readonly sideChanges: readonly NormalizedChange[];
  /** What this attempt read from the disk, for the session: `readText` notes it. */
  readonly read: Map<WorkspacePath, string | undefined>;

  /** Every receipt of the batch but the cascade's. */
  readonly write: WriteTotals;
  /** The receipts of steps 7 and 7b. */
  readonly cascadeWrite: WriteTotals;
  cascadeWrote: boolean;
  /** How many writes were untold when step 7 began: the batch event tells of them, its cascade event of the rest. */
  untoldAtCascade: number;
  /** The files of the batch's delete-files and replace-files, the cascade's apart. */
  readonly written: Set<WorkspacePath>;
  /** The seq of the batch's last delete-file or replace-file. */
  lastCodeSeq: number | undefined;

  readonly deletedFiles: WorkspacePath[];
  /** Decisions 258, 259: the batch's covered files written as ERROR replace-files. */
  readonly codeless: WorkspacePath[];
  readonly failures: CodeTierFailure[];
  readonly extracted: {
    readonly path: WorkspacePath;
    readonly file: ExtractedFile;
  }[];
  /** PV1a: the bytes of each extracted Python file, by its path. */
  readonly pythonBytes: Map<WorkspacePath, Uint8Array>;
  readonly noModuleWarnings: string[];
  validityWarnings: readonly string[];
  readonly pyprojectWarnings: string[];

  /** The configuration paths, project files and ambient .d.ts files the batch changed: ORIGINS. */
  readonly configOrigins: Set<WorkspacePath>;
  changedProjects: boolean;
  nextPyprojectTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  changedConfig: boolean;
  nextConfigTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  nextConfigUnread: ReadonlyMap<WorkspacePath, string>;
  nextExtends: ReadonlySet<WorkspacePath>;
  batchTsProject: TsProjectConfig;
  configWarnings: readonly string[];
  changedAmbient: boolean;
  nextAmbient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  nextManifests: ReadonlyMap<WorkspacePath, string>;
  /** Every path the batch changed (`changedPaths`), with a type checker on (C-WATCH INV-36); else undefined. */
  changedForChecker: readonly WorkspacePath[] | undefined;
  nextDeclared: DeclaredNames;

  resolveOutcome: ResolvePassOutcome | undefined;
  readonly resolveWarnings: string[];
  /** What to say when this is the first batch that takes a checker's answers back (C-WATCH INV-36). */
  lossWarning: string | undefined;
  /** Every path step 7 wrote a rewrite for (applied or not). */
  readonly rewritten: WorkspacePath[];
  /** Decision 197: one warning per dependent its store slice could not rebuild. */
  readonly redeliver: string[];
  /** The deferred files' new ORIGINS (step 7b). */
  readonly newStale: Map<WorkspacePath, ReadonlySet<WorkspacePath>>;
}

/**
 * BMO-237 (decision 428): splits the changes into the graph's and the ambient .d.ts's; a moved
 * change across the two sets is a delete plus a create. No later step sees a side path.
 */
function splitChanges(
  changes: readonly NormalizedChange[],
  isSidePath: (path: WorkspacePath) => boolean,
): { readonly graphChanges: NormalizedChange[]; readonly sideChanges: NormalizedChange[] } {
  const graphChanges: NormalizedChange[] = [];
  const sideChanges: NormalizedChange[] = [];
  for (const change of changes) {
    const from = change.fromPath;
    if (change.kind === 'moved' && change.entry === 'file' && from !== undefined) {
      const fromSide = isSidePath(from);
      const toSide = isSidePath(change.path);
      if (fromSide === toSide) {
        (toSide ? sideChanges : graphChanges).push(change);
        continue;
      }
      const { fromPath: _from, ...moved } = change;
      const gone: NormalizedChange = { ...moved, kind: 'deleted', path: from };
      const made: NormalizedChange = { ...moved, kind: 'created' };
      const [goneTo, madeTo] = fromSide ? [sideChanges, graphChanges] : [graphChanges, sideChanges];
      goneTo.push(gone);
      madeTo.push(made);
      continue;
    }
    (change.entry === 'file' && isSidePath(change.path) ? sideChanges : graphChanges).push(change);
  }
  return { graphChanges, sideChanges };
}

/** One batch's context before its first write: its changes split, everything else as held. */
export function startBatch(
  rawBatch: ChangeBatch,
  state: WatchState,
  isSidePath: (path: WorkspacePath) => boolean,
): BatchContext {
  const { graphChanges, sideChanges } = splitChanges(rawBatch.changes, isSidePath);
  return {
    attempt: { delivered: rawBatch, changes: graphChanges },
    batch: { ...rawBatch, changes: graphChanges },
    sideChanges,
    read: new Map(),
    write: { nodesWritten: 0, edgesWritten: 0, statementCount: 0 },
    cascadeWrite: { nodesWritten: 0, edgesWritten: 0, statementCount: 0 },
    cascadeWrote: false,
    untoldAtCascade: 0,
    written: new Set(),
    lastCodeSeq: undefined,
    deletedFiles: [],
    codeless: [],
    failures: [],
    extracted: [],
    pythonBytes: new Map(),
    noModuleWarnings: [],
    validityWarnings: [],
    pyprojectWarnings: [],
    configOrigins: new Set(),
    changedProjects: false,
    nextPyprojectTexts: state.heldPyprojectTexts,
    changedConfig: false,
    nextConfigTexts: state.heldConfigTexts,
    nextConfigUnread: state.heldConfigUnread,
    nextExtends: state.heldExtends,
    batchTsProject: state.heldTsProject,
    configWarnings: [],
    changedAmbient: false,
    nextAmbient: state.heldAmbient,
    nextManifests: state.heldManifests,
    changedForChecker: undefined,
    nextDeclared: state.heldDeclared,
    resolveOutcome: undefined,
    resolveWarnings: [],
    lossWarning: undefined,
    rewritten: [],
    redeliver: [],
    newStale: new Map(),
  };
}

/**
 * REAL (C-WATCH INV-26, loop 15 decision 711): the file as it is now, with the revision its facts carry, noted in
 * `ctx.read`. A batch reads through this alone. Rejects as the probe does, the file then noted as unread; one
 * read twice as two texts is noted so too, for its facts are of neither.
 */
export async function readText(
  { probe }: Pick<BatchRun, 'probe'>,
  { read }: Pick<BatchContext, 'read'>,
  path: WorkspacePath,
): Promise<{ readonly bytes: Uint8Array; readonly revision: string }> {
  const isSecond = read.has(path);
  const first = read.get(path);
  read.set(path, undefined);
  const bytes = await probe.read(path);
  const revision = revisionOf(bytes);
  if (!isSecond || first === revision) read.set(path, revision);
  return { bytes, revision };
}

/** The path a change takes away: a deleted change's own, a moved one's `fromPath`; else none. */
export function removedPathOf(change: NormalizedChange): WorkspacePath | undefined {
  return change.kind === 'deleted'
    ? change.path
    : change.kind === 'moved'
      ? change.fromPath
      : undefined;
}

export function addReceipt(totals: WriteTotals, receipt: WriteReceipt): void {
  totals.nodesWritten += receipt.nodesWritten;
  totals.edgesWritten += receipt.edgesWritten;
  totals.statementCount += receipt.statementCount;
}

/** Records one delete-file or replace-file of the batch, the cascade's apart. */
export function recordCodeWrite(
  ctx: BatchContext,
  op: ReplaceFileOp | DeleteFileOp,
  receipt: WriteReceipt,
  writeSeq: number,
): void {
  addReceipt(ctx.write, receipt);
  ctx.written.add(op.file);
  ctx.lastCodeSeq = writeSeq;
}

/** The batch's ORIGINS: distinct, code-unit order. */
export function batchOrigins(ctx: BatchContext): WorkspacePath[] {
  return [
    ...new Set<WorkspacePath>([
      ...ctx.deletedFiles,
      ...ctx.codeless,
      ...ctx.extracted.map((entry) => entry.path),
      ...ctx.configOrigins,
    ]),
  ].toSorted(compareCodeUnits);
}
