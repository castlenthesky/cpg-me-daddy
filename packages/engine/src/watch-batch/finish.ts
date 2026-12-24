// The batch phases after its last write: the deltas, the held state's advance, and the events. All
// synchronous, so no stop can begin between them but one an `onEvent` consumer raises.

import type { GraphDelta } from '@cpg/model';
import type { ChangeBatch } from '@cpg/watch';
import { failureWarnings, type ReplaceFileOp } from '../code-tier';
import { compactFile } from '../held-files';
import { batchOrigins, type BatchContext, type BatchRun } from './context';
import { dropResolution, holdResolution } from './held';
import { toBatchDeltas, toCodeDelta, type DeleteFileOp } from './ops';

/** The batch event's deltas and the cascade event's, with the graph seq each event ends on. */
export interface BatchDeltas {
  readonly deltas: readonly GraphDelta[];
  readonly ownGraphSeq: number;
  readonly cascadeDeltas: readonly GraphDelta[];
}

/**
 * The batch's deltas, change by change, then its manifests', then the cascade's. Built before
 * `advanceHeld`: each reads the ids `heldCode` held before the batch. Advances the graph seq and
 * `held`.
 */
export function buildDeltas(run: BatchRun, ctx: BatchContext): BatchDeltas {
  const { deps, state } = run;
  const deltas: GraphDelta[] = [];
  const cascadeDeltas: GraphDelta[] = [];
  const pushCodeDelta = (into: GraphDelta[], op: ReplaceFileOp | DeleteFileOp): void => {
    const codeDelta = toCodeDelta(
      op,
      state.heldCode.idsOf(op.file),
      state.graphSeq + 1,
      ctx.sweptBy.get(op)?.removedSymbolIds,
      ctx.sweptBy.get(op)?.removedPackageIds,
    );
    if (codeDelta !== undefined) {
      into.push(codeDelta);
      state.graphSeq = codeDelta.seq;
    }
  };

  for (const [i, change] of ctx.batch.changes.entries()) {
    const fsDeltas = toBatchDeltas([change], deps.languageOf, state.held, state.graphSeq + 1);
    for (const delta of fsDeltas) {
      // A deletion of what only a refused batch held: no view was ever told of it (C-SINK INV-3).
      if (change.kind === 'deleted' && delta.removedNodeIds.length === 0) continue;
      deltas.push(delta);
      state.graphSeq = delta.seq;
    }
    for (const delOp of ctx.deleteOps.get(i) ?? []) pushCodeDelta(deltas, delOp);
    const replaceForChange = ctx.replaceOps.get(i);
    if (replaceForChange !== undefined) pushCodeDelta(deltas, replaceForChange.op);
  }
  for (const manOp of ctx.manifestOps) pushCodeDelta(deltas, manOp);
  const ownGraphSeq = state.graphSeq;
  for (const depOp of ctx.cascadeOps) pushCodeDelta(cascadeDeltas, depOp);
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
  const { heldCode, heldFiles, heldReads, staleOrigins, attempted } = state;
  // A mark-stale that was refused may have landed: the drain makes such a file ready again.
  for (const [path, origins] of attempted.marks) staleOrigins.set(path, origins);
  attempted.marks.clear();
  for (const file of [...ctx.deletedFiles, ...ctx.codeless]) {
    heldCode.forget(file);
    heldFiles.delete(file);
    heldReads.forget(file);
  }
  for (const { op: repOp, ids } of ctx.replaceOps.values()) {
    heldCode.hold(repOp.file, ids);
  }
  for (const manOp of ctx.manifestOps) {
    heldCode.hold(
      manOp.file,
      manOp.nodes.filter((node) => node.label === 'MANIFEST').map((node) => node.key),
    );
  }
  state.heldManifests = ctx.nextManifests;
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
  for (const { file } of ctx.sweptBy.keys()) attempted.code.delete(file);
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
  for (const message of [
    ...failureWarnings(ctx.failures, run.state.reported),
    ...ctx.noModuleWarnings,
    ...ctx.configWarnings,
    ...ctx.validityWarnings,
    ...ctx.pyprojectWarnings,
    ...ctx.resolveWarnings,
    ...ctx.redeliver,
  ]) {
    run.emit({ kind: 'warning', message }, at);
  }
  // Decision 197: a rescan re-delivers each such dependent as a changed file (the session still
  // holds its earlier revision: the batch that wrote part of it was degraded).
  if (ctx.redeliver.length > 0) run.rescan();
}
