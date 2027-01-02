// The batch phases that write the code tier: the delete-files, the filesystem op, each saved file's
// extraction, the resolve pass, the replace-files, and the cascade's rewrites (steps 2 to 7b).

import type { ExtractedFile } from '@cpg/extract';
import { compareCodeUnits, errorMessage, makeNodeId, type WorkspacePath } from '@cpg/model';
import { toWriteOp, type WriteOp } from '@cpg/store';
import { attachSourceFile, errorFileOp, errorReason, type CodeTierFailure } from '../code-tier';
import type { HeldFile } from '../held-files';
import { attachPackageImports, packageScopeOf } from '../package-imports';
import { isPyprojectFile } from '../python-versions';
import {
  failureMarks,
  failedFileWarnings,
  passFailure,
  type FailedFile,
  type ResolvePassOutcome,
} from '../resolve-pass';
import {
  addReceipt,
  batchOrigins,
  readText,
  recordCodeWrite,
  type BatchContext,
  type BatchRun,
  type FailedOutcome,
  type PhaseEnd,
  type ResolvedOutcome,
} from './context';
import { heldAnswers, type HeldFailure } from './held';
import { parentOf, type CodeWritePlan, type DeleteFileOp } from './ops';

/* oxlint-disable no-await-in-loop -- each write is awaited before the next (step order) */

/** Step 2: the planned delete-files, in order, until a stop begins. */
export async function writeDeletes(
  run: BatchRun,
  ctx: BatchContext,
  deletes: CodeWritePlan['deletes'],
): Promise<void> {
  const { deps } = run;
  for (const entry of deletes) {
    if (run.stopped()) return;
    const writeSeq = deps.nextWriteSeq();
    const delOp: DeleteFileOp = {
      kind: 'delete-file',
      file: entry.file,
      seq: writeSeq,
    };
    run.state.attempted.code.add(entry.file);
    const delReceipt = await run.write(delOp, ctx.attempt);
    recordCodeWrite(ctx, delOp, delReceipt, writeSeq);
    ctx.deletedFiles.push(entry.file);
  }
}

/** Step 3: the batch's one merge-filesystem op; none for a batch of side changes alone. */
export async function writeFilesystem(
  run: BatchRun,
  ctx: BatchContext,
  fsOp: WriteOp,
): Promise<void> {
  if (ctx.batch.changes.length > 0) addReceipt(ctx.write, await run.write(fsOp, ctx.attempt));
}

/** Writes the failed file's error replace-file at once, recorded as an extracted write is. */
async function writeCodeless(
  run: BatchRun,
  ctx: BatchContext,
  revisionId: string,
  failure: CodeTierFailure,
): Promise<void> {
  const { deps } = run;
  const { path } = failure;
  ctx.failures.push(failure);
  const build = await deps.extractBuild();
  if (run.stopped()) return;
  const writeSeq = deps.nextWriteSeq();
  const reason = errorReason(failure.code, failure.message);
  const errOp = errorFileOp(path, revisionId, writeSeq, reason, build);
  run.state.attempted.code.add(path);
  const receipt = await run.write(errOp, ctx.attempt);
  recordCodeWrite(ctx, errOp, receipt, writeSeq);
  ctx.codeless.push(path);
}

/**
 * Step 4: reads and extracts each planned replace; a failed one is written now, codeless. The facts carry the
 * revision of the bytes read (C-WATCH INV-26), those of a file that could not be read the change's own.
 */
export async function extractFiles(
  run: BatchRun,
  ctx: BatchContext,
  replaces: CodeWritePlan['replaces'],
): Promise<PhaseEnd> {
  const { deps } = run;
  for (const entry of replaces) {
    if (run.stopped()) return 'stopped';
    const change = ctx.batch.changes[entry.change];
    if (change === undefined || change.revision_id === undefined) continue;
    let text: Awaited<ReturnType<typeof readText>>;
    try {
      text = await readText(run, ctx, change.path);
    } catch (error) {
      await writeCodeless(run, ctx, change.revision_id, {
        path: change.path,
        language: entry.language,
        code: 'read-failed',
        message: errorMessage(error),
      });
      continue;
    }
    if (run.stopped()) return 'stopped';
    const { bytes, revision } = text;
    const result = await deps.codeTier.run(
      {
        path: change.path,
        parent: parentOf(change.path),
        language: entry.language,
        sizeBytes: change.sizeBytes ?? 0,
        revision_id: revision,
      },
      bytes,
    );
    if (run.stopped()) return 'stopped';
    if (result.kind === 'failed') {
      await writeCodeless(run, ctx, revision, {
        path: change.path,
        language: entry.language,
        code: result.code,
        message: result.message,
      });
      continue;
    }
    ctx.extracted.push({ path: change.path, file: result.file });
    if (entry.language === 'python') ctx.pythonBytes.set(change.path, bytes);
  }
  return 'done';
}

/** REAL (PV1a): CPython judges the batch's Python files before anything reads them. */
export async function judgePython(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { deps } = run;
  if (deps.validatePython === undefined) return 'done';
  const { extracted } = ctx;
  const toJudge = extracted.flatMap((entry) => {
    const bytes = ctx.pythonBytes.get(entry.path);
    return bytes === undefined ? [] : [{ file: entry.file, bytes }];
  });
  if (toJudge.length > 0) {
    const judged = await deps.validatePython(run.state.heldPythonTargets, toJudge);
    if (run.stopped()) return 'stopped';
    const byFile = new Map(judged.files.map((file) => [file.path, file]));
    for (const [i, entry] of extracted.entries()) {
      const file = byFile.get(entry.path);
      if (file !== undefined) extracted[i] = { ...entry, file };
    }
    ctx.validityWarnings = judged.warnings;
  }
  for (const change of ctx.batch.changes) {
    const pyproject = [change.path, change.fromPath].find(
      (path) => path !== undefined && isPyprojectFile(path),
    );
    if (pyproject !== undefined) {
      ctx.pyprojectWarnings.push(
        `${pyproject} changed: the watch judges Python files against the ranges read when it started, until the next index`,
      );
    }
  }
  return 'done';
}

/** Step 4d (issue 113): an extracted file over the row limit is written now, codeless, as a failed one is. */
export async function refuseOversized(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  if (ctx.extracted.length === 0) return 'done';
  const scope = packageScopeOf(ctx.batchTsProject, ctx.nextPyprojectTexts);
  for (const entry of ctx.extracted.splice(0)) {
    const { path, file } = entry;
    const failure = run.deps.rowLimit.failureOf(file, scope);
    if (failure === undefined) {
      ctx.extracted.push(entry);
      continue;
    }
    if (run.stopped()) return 'stopped';
    const { code, message } = failure;
    const language = file.grammarId;
    await writeCodeless(run, ctx, file.revision_id, { path, language, code, message });
  }
  return run.stopped() ? 'stopped' : 'done';
}

/** The batch's pass counts as failed: the warning, and the held state a failed pass leaves. */
function failPass(ctx: BatchContext, outcome: FailedOutcome): void {
  ctx.resolveOutcome = outcome;
  ctx.resolveWarnings.push(passFailure(outcome.message));
}

/** The files that failed alone as the pass asked its links (loop 13 decision 562). */
function askedFailures({ failedFiles }: ResolvedOutcome): FailedFile[] {
  return failedFiles.filter(({ isAsked }) => isAsked);
}

/** Issue 113: the files refused for their rows. A Python one's are fewer once its project requires fewer. */
function refusedFiles(failed: ReadonlyMap<WorkspacePath, HeldFailure>): Set<WorkspacePath> {
  return new Set([...failed].flatMap(([path, { isRefused }]) => (isRefused ? [path] : [])));
}

/** Step 5: the resolve pass, when the batch changed anything it reads. */
export async function resolveBatch(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { deps, state } = run;
  const { deletedFiles, codeless, extracted } = ctx;
  if (
    state.attempted.rewrites.size === 0 &&
    deletedFiles.length === 0 &&
    codeless.length === 0 &&
    extracted.length === 0 &&
    !ctx.changedConfig &&
    !ctx.changedProjects &&
    !ctx.changedAmbient
  ) {
    return 'done';
  }
  const files = new Map<WorkspacePath, ExtractedFile | HeldFile>(state.heldFiles);
  for (const file of [...deletedFiles, ...codeless]) {
    files.delete(file);
  }
  const toResolve = new Set<WorkspacePath>();
  for (const entry of extracted) {
    files.set(entry.path, entry.file);
    toResolve.add(entry.path);
  }
  // U7.1.1: the HeldFile each deleted, then each extracted, path had before the batch.
  const before = new Map<WorkspacePath, HeldFile | undefined>();
  for (const file of [...deletedFiles, ...codeless]) {
    before.set(file, state.heldFiles.get(file));
  }
  for (const entry of extracted) {
    before.set(entry.path, state.heldFiles.get(entry.path));
  }
  const { heldBatches, failed } = heldAnswers(state);
  const outcome = await deps.resolvePass(
    [...files.values()],
    heldBatches,
    toResolve,
    ctx.batchTsProject,
    ctx.changedConfig || ctx.changedAmbient || state.readsIncomplete
      ? undefined
      : { index: state.heldReads, before },
    {
      ambient: ctx.nextAmbient,
      projects: { now: ctx.nextPyprojectTexts, before: state.heldPyprojectTexts },
      failed,
      ...(ctx.changedProjects ? { stale: refusedFiles(failed) } : {}),
      tallies: state.heldTallies,
      budget: {
        deadline: ctx.batch.clock.settledAt + run.budgetMs,
        now: deps.now,
        atLeast: 0,
      },
    },
  );
  ctx.resolveOutcome = outcome;
  if (run.stopped()) return 'stopped';
  if (outcome.kind === 'failed') failPass(ctx, outcome);
  else ctx.resolveWarnings.push(...failedFileWarnings(askedFailures(outcome)));
  return 'done';
}

/** Step 6: each extracted file's replace-file, in plan order. */
export async function writeExtracted(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { deps } = run;
  for (const entry of ctx.extracted) {
    if (run.stopped()) return 'stopped';
    const resolved =
      ctx.resolveOutcome?.kind === 'resolved'
        ? ctx.resolveOutcome.files.get(entry.path)
        : undefined;
    const build = await deps.extractBuild();
    if (run.stopped()) return 'stopped';
    const writeSeq = deps.nextWriteSeq();
    const sourced = attachSourceFile(
      toWriteOp(resolved?.file ?? entry.file, resolved?.resolved ?? [], writeSeq, build),
    );
    const { attached } = sourced;
    const repOp = attachPackageImports(
      sourced.op,
      packageScopeOf(ctx.batchTsProject, ctx.nextPyprojectTexts),
    );
    if (!attached) {
      ctx.noModuleWarnings.push(`code tier: ${entry.path}: no MODULE, so no SOURCE_FILE edge`);
    }
    run.state.attempted.code.add(entry.path);
    const repReceipt = await run.write(repOp, ctx.attempt);
    recordCodeWrite(ctx, repOp, repReceipt, writeSeq);
  }
  return 'done';
}

/** A stale_reason's FILE ids: `origins` in code-unit order, joined by `, `. */
function originIds(origins: ReadonlySet<WorkspacePath>): string {
  return [...origins]
    .toSorted(compareCodeUnits)
    .map((origin) => makeNodeId({ form: 'file', path: origin }))
    .join(', ');
}

/** The files a failure left unresolved, each to its stale_reason: the failed pass's, or its own. */
function failureReasons(outcome: ResolvePassOutcome): Map<WorkspacePath, string> {
  if (outcome.kind === 'failed') {
    return new Map(outcome.unresolved.map((path) => [path, passFailure(outcome.message)]));
  }
  return new Map(
    failureMarks(askedFailures(outcome)).map((mark) => [mark.file, mark.stale_reason]),
  );
}

/**
 * Step 7b: one mark-stale for the files a failure left unresolved, then those the pass deferred, each
 * held with its new ORIGINS; none for none. The reason is the failure, else the origins. A deferred file
 * with no origin is a bug in the batch's ORIGINS (decision 545b of loop 13): its pass counts as failed.
 */
async function markStale(
  run: BatchRun,
  ctx: BatchContext,
  outcome: ResolvePassOutcome,
): Promise<void> {
  const { deps, state } = run;
  const reasons = failureReasons(outcome);
  const deferred = outcome.kind === 'resolved' ? outcome.deferred : [];
  const left = [...reasons.keys(), ...deferred];
  if (left.length === 0) return;
  const batch = batchOrigins(ctx);
  for (const path of left) {
    ctx.newStale.set(path, new Set([...batch, ...(state.staleOrigins.get(path) ?? [])]));
  }
  const unnamed = deferred.filter((path) => ctx.newStale.get(path)?.size === 0);
  if (unnamed.length > 0) {
    const message = `batch ${String(ctx.batch.seq)} left ${String(unnamed.length)} file(s) unresolved and names no origin to mark them stale for (${unnamed.join(', ')}); the next pass resolves every held file whole`;
    failPass(ctx, { kind: 'failed', message, unresolved: unnamed });
    for (const path of unnamed) reasons.set(path, passFailure(message));
  }
  const files = [...ctx.newStale].map(([file, origins]) => ({
    file,
    stale_reason: reasons.get(file) ?? originIds(origins),
  }));
  for (const [path, origins] of ctx.newStale) state.attempted.marks.set(path, origins);
  const receipt = await run.write({ kind: 'mark-stale', seq: deps.nextWriteSeq(), files });
  ctx.cascadeWrote = true;
  addReceipt(ctx.cascadeWrite, receipt);
}

/** Step 7: the cascade's rewrites. */
async function rewriteDependents(
  run: BatchRun,
  ctx: BatchContext,
  outcome: ResolvedOutcome,
): Promise<PhaseEnd> {
  const dependentSet = new Set(outcome.dependents);
  for (const path of outcome.cascade) {
    if (run.stopped()) return 'stopped';
    if (!dependentSet.has(path) && !run.state.staleOrigins.has(path)) continue;
    run.state.attempted.rewrites.add(path);
    const result = await run.rewriteCascadeFile(
      path,
      outcome,
      packageScopeOf(ctx.batchTsProject, ctx.nextPyprojectTexts),
      ctx.attempt,
    );
    if (run.stopped()) return 'stopped';
    if (result.kind === 'skipped') continue;
    if (result.kind === 'mismatch') {
      ctx.redeliver.push(result.message);
      continue;
    }
    ctx.cascadeWrote = true;
    addReceipt(ctx.cascadeWrite, result.receipt);
    ctx.lastCodeSeq = result.writeSeq;
    ctx.rewritten.push(path);
  }
  return 'done';
}

/** Steps 7 and 7b: the cascade's rewrites, then the mark-stale of what the budget or a failure left. */
export async function writeCascade(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const outcome = ctx.resolveOutcome;
  ctx.untoldAtCascade = run.state.feed.untold.length;
  if (outcome === undefined) return 'done';
  if (outcome.kind === 'resolved' && (await rewriteDependents(run, ctx, outcome)) === 'stopped') {
    return 'stopped';
  }
  if (run.stopped()) return 'stopped';
  await markStale(run, ctx, outcome);
  return 'done';
}
