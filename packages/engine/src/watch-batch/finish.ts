// The batch phases after its last write: the deltas, the held state's advance, and the events. All
// synchronous, so no stop can begin between them but one an `onEvent` consumer raises.

import type { GraphDelta } from '@cpg/model';
import type { ChangeBatch } from '@cpg/watch';
import { failureWarnings } from '../code-tier';
import { compactFile } from '../held-files';
import { batchOrigins, type BatchContext, type BatchRun } from './context';
import { dropResolution, holdResolution } from './held';
import { tellViews } from './views';

/** The batch event's deltas and the cascade event's, with the graph seq each event ends on. */
export interface BatchDeltas {
  readonly deltas: readonly GraphDelta[];
  readonly ownGraphSeq: number;
  readonly cascadeDeltas: readonly GraphDelta[];
}

/** The deltas of every write no event has told of: the batch's, then its cascade's (step 7). */
export function buildDeltas(run: BatchRun, ctx: BatchContext): BatchDeltas {
  const { deps, state } = run;
  const writes = state.feed.untold.splice(0);
  const deltas = tellViews(deps, state, writes.slice(0, ctx.untoldAtCascade));
  const ownGraphSeq = state.graphSeq;
  const cascadeDeltas = tellViews(deps, state, writes.slice(ctx.untoldAtCascade));
  return { deltas, ownGraphSeq, cascadeDeltas };
}

/** The held ambient channels and configuration become the batch's, when it changed them. */
function advanceConfiguration(run: BatchRun, ctx: BatchContext): void {
  const { state } = run;
  if (ctx.changedAmbient) state.heldAmbient = new Map(ctx.nextAmbient);
  if (ctx.changedConfig) {
    state.heldConfigTexts = new Map(ctx.nextConfigTexts);
    state.heldConfigUnread = new Map(ctx.nextConfigUnread);
    state.heldExtends = new Set(ctx.nextExtends);
    state.heldTsProject = ctx.batchTsProject;
  }
}

/** The held resolution becomes the pass's, and the pass is recorded; nothing without one. */
function advanceResolution(run: BatchRun, ctx: BatchContext): void {
  const { deps, state } = run;
  const { resolveOutcome, lastCodeSeq } = ctx;
  if (resolveOutcome === undefined) return;
  const hasFailure = resolveOutcome.kind === 'failed' || resolveOutcome.failedFiles.length > 0;
  // A failure is on record whatever the batch wrote; nothing reads the seq of a record that has one.
  if (lastCodeSeq !== undefined || hasFailure)
    deps.recordResolve(resolveOutcome, lastCodeSeq ?? -1);
  if (resolveOutcome.kind === 'resolved') holdResolution(state, resolveOutcome, 'batch');
  else dropResolution(state);
}

/** Once every write of the batch has resolved: the held state becomes what the batch wrote. */
export function advanceHeld(run: BatchRun, ctx: BatchContext): void {
  const { state } = run;
  const { heldFiles, heldReads, staleOrigins, attempted } = state;
  // A mark-stale that was refused may have landed: the drain makes such a file ready again.
  for (const [path, origins] of attempted.marks) staleOrigins.set(path, origins);
  attempted.marks.clear();
  for (const file of [...ctx.deletedFiles, ...ctx.codeless]) {
    heldFiles.delete(file);
    heldReads.forget(file);
  }
  state.heldManifests = ctx.nextManifests;
  for (const path of state.heldDeclared.keys()) {
    if (!ctx.nextDeclared.has(path)) heldReads.forget(path);
  }
  state.heldDeclared = ctx.nextDeclared;
  state.heldPyprojectTexts = ctx.nextPyprojectTexts;
  for (const entry of ctx.extracted) {
    heldFiles.set(entry.path, compactFile(entry.file));
  }
  for (const file of [
    ...ctx.deletedFiles,
    ...ctx.codeless,
    ...ctx.extracted.map((entry) => entry.path),
    ...ctx.rewritten,
  ]) {
    staleOrigins.delete(file);
  }
  for (const file of ctx.written) attempted.code.delete(file);
  for (const [path, origins] of ctx.newStale) staleOrigins.set(path, origins);
  advanceConfiguration(run, ctx);
  advanceResolution(run, ctx);
}

/**
 * The `batch` event, then the cascade's when steps 7 or 7b wrote anything, both at `at`. `cause` is
 * the batch's: never `initial`, whose event is `ready`.
 */
export function emitBatch(
  run: BatchRun,
  ctx: BatchContext,
  cause: Exclude<ChangeBatch['cause'], 'initial'>,
  built: BatchDeltas,
  at: number,
): void {
  const { batch } = ctx;
  const t1_t2 = batch.clock.settledAt - batch.clock.firstEventAt;
  const t2_t3 = at - batch.clock.settledAt;
  run.emit(
    {
      kind: 'batch',
      cause,
      changes: batch.changes,
      write: { ...ctx.write },
      latencyMs: { t0_t1: null, t1_t2, t2_t3, total: t1_t2 + t2_t3 },
      deltas: built.deltas,
      graphSeq: built.ownGraphSeq,
    },
    at,
  );
  if (ctx.cascadeWrote) {
    run.emit(
      {
        kind: 'batch',
        cause: 'cascade',
        origins: batchOrigins(ctx),
        changes: [],
        write: { ...ctx.cascadeWrite },
        latencyMs: { t0_t1: null, t1_t2: 0, t2_t3, total: t2_t3 },
        deltas: built.cascadeDeltas,
        graphSeq: run.state.graphSeq,
      },
      at,
    );
  }
}

/** The batch's warnings, in the order runWatch's doc comment gives, then the rescan they promise. */
export function emitBatchWarnings(run: BatchRun, ctx: BatchContext, at: number): void {
  if (run.stopped()) return;
  const { state } = run;
  const loss = state.isLossTold || ctx.lossWarning === undefined ? [] : [ctx.lossWarning];
  if (loss.length > 0) state.isLossTold = true;
  for (const message of [
    ...failureWarnings(ctx.failures, run.state.reported),
    ...ctx.noModuleWarnings,
    ...ctx.configWarnings,
    ...ctx.validityWarnings,
    ...ctx.pyprojectWarnings,
    ...ctx.resolveWarnings,
    ...loss,
    ...ctx.redeliver,
  ]) {
    run.emit({ kind: 'warning', message }, at);
  }
  // Decision 197: a rescan re-delivers each such dependent as a changed file (the session still
  // holds its earlier revision: the batch that wrote part of it was degraded).
  if (ctx.redeliver.length > 0) run.rescan();
}
