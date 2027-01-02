// CpgEngine.watch (U4.2.1 part a, BMO-60; controller decisions 59-63): index, then a @cpg/watch
// session seeded from the walk, each batch written as one merge-filesystem op, and the C-CLI
// WatchEvent stream. The CLI verb is part b. Sprint 26 (decisions 81, 82): each batch event carries
// one GraphDelta per change, built from the op, and the watch's one graph seq (`./watch-batch/views.ts`:
// what the hosts are told, loop 14 decision 662). U6a.3-3 (BMO-43 part
// 3; controller decisions 102 and the reversal of 110): each batch also writes the code tier
// (delete-file, merge-filesystem, replace-file) and carries one `producer: 'code'` delta per code write.
// The batch itself is a sequence of phases, in `./watch-batch/`.

import { join } from 'node:path';
import { compareCodeUnits, errorMessage, WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';
import {
  createWatchSession,
  type EntryKind,
  type TimerApi,
  type WatchError,
  type WatchSession,
  type ChangeBatch,
  type WatchSink,
} from '@cpg/watch';
import { attachSourceFile } from './code-tier';
import { rebuildReplaceFile, sliceMismatch, type HeldFile } from './held-files';
import type { WatchEvent, WatchFailure, WatchRequest } from './port';
import { ReadIndex } from './cascade';
import { buildTsProject, type LinkerWalk } from './ts-project';
import { isNpmManifest } from './manifests';
import { attachPackageImports, packageScopeOf, type PackageScope } from './package-imports';
import { failureMarks, failedFileWarnings } from './resolve-pass';
import { ambientExclude } from './ambient';
import { createAdmission } from './walker/admission';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from './walker/defaults';
import { createWatchProbe } from './watch-probe';
import {
  extractFiles,
  judgePython,
  refuseOversized,
  resolveBatch,
  writeCascade,
  writeDeletes,
  writeExtracted,
  writeFilesystem,
} from './watch-batch/code';
import {
  readAmbientChannels,
  readConfiguration,
  readPythonProjects,
  writeNpmManifests,
  writePypiManifests,
} from './watch-batch/configuration';
import {
  addReceipt,
  startBatch,
  type BatchContext,
  type BatchRun,
  type CascadeRewrite,
  type ResolvedOutcome,
  type WatchEventBody,
} from './watch-batch/context';
import type { IndexRun, WatchDeps } from './watch-batch/deps';
import { advanceHeld, buildDeltas, emitBatch, emitBatchWarnings } from './watch-batch/finish';
import {
  codeFilesAt,
  dropResolution,
  heldAnswers,
  heldFailure,
  HeldCode,
  HeldPaths,
  holdResolution,
  type HeldFailure,
  type WatchState,
} from './watch-batch/held';
import { planCodeWrites, toBatchOp } from './watch-batch/ops';
import {
  createViewFeed,
  notedWrite,
  originsOf,
  tellViews,
  type Attempt,
} from './watch-batch/views';

export type { IndexRun, WatchDeps } from './watch-batch/deps';
export { HeldCode, HeldPaths } from './watch-batch/held';
export {
  planCodeWrites,
  toBatchDeltas,
  toBatchOp,
  toCodeDelta,
  type DeleteFileOp,
} from './watch-batch/ops';
/** @public planCodeWrites's result; no file imports it from here. */
export type { CodeWritePlan } from './watch-batch/ops';

function isWatchError(value: unknown): value is WatchError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'message' in value &&
    typeof value.message === 'string' &&
    'fatal' in value &&
    typeof value.fatal === 'boolean'
  );
}

function toFailure(error: unknown, root: string): WatchFailure {
  if (isWatchError(error)) {
    return {
      kind: 'workspace',
      path: typeof error.path === 'string' ? error.path : root,
      message: `${error.code}: ${error.message}`,
    };
  }
  return { kind: 'engine-rejected', message: errorMessage(error) };
}

type Stop =
  | { readonly reason: 'signal' }
  | { readonly reason: 'error'; readonly failure: WatchFailure };

const noop = (): void => {};

/**
 * CpgEngine.watch. Resolves after `closed`, never rejects, and emits nothing after `closed`.
 *
 * Start (decision 60):
 * 1. `runIndex({ config: req.config, session: req.session, resumeFrom: null }, ...)`. If it throws:
 *    `error { engine-rejected }`, then `closed { reason: 'error' }`. If `signal` has aborted by the
 *    time it returns: `closed { reason: 'signal' }`, and no session is created.
 * 2. `createWatchSession` over `req.config.root` with `deps.backend`, the node probe
 *    (`createWatchProbe`, entering only directories the admission admits), `admit` = the walker's
 *    `createAdmission(req.config).admits`, with a path the probe last saw as a symlink passed as
 *    `'symlink'`, `seed` = the walk's files (path -> revision_id, every walked file) and directories
 *    (every walked directory but `'.'`), `trailingMs`/`ceilingMs` when given, `now`, `timers`.
 * 3. A rejected `createWatchSession`: `error` (a WatchError-shaped rejection, such as root-missing,
 *    is `workspace`; anything else `engine-rejected`), then `closed { reason: 'error' }`.
 *
 * The sink (decisions 62, 63, 80, 102; U6c.2a, BMO-50; BMO-157). `heldCode` is a HeldCode of
 * `IndexRun.heldCode`; beside it sit a held file map of compact `HeldFile`s seeded from
 * `IndexRun.heldFiles` and held batches seeded from `IndexRun.resolved`. A batch with changes is
 * written through `deps.write`, each write awaited before the next:
 * 1. First, before any write: `plan = planCodeWrites(changes, held, deps.languageOf,
 *    deps.codeTier.covers)`, `held` being `heldCode` and the ATTEMPTED code files (below), and the
 *    merge-filesystem op `toBatchOp(changes, deps.languageOf)` (so a file change with no `revision_id`
 *    throws before anything is written).
 * 2. One `{ kind: 'delete-file', file, seq: deps.nextWriteSeq() }` per `plan.deletes` entry, in order.
 * 3. The merge-filesystem op.
 * 4. Per `plan.replaces` entry, in order: the file's bytes, read now (`readText`, as every read of a batch);
 *    then `deps.codeTier.run({ path, parent: its parent directory ('.' for a top-level path), language,
 *    sizeBytes: change.sizeBytes ?? 0, revision_id: the bytes' sha256 }, bytes)`. The bytes may be another
 *    text than the one the session digested (C-WATCH INV-26, loop 15 decision 711): the nodes carry their
 *    own hash, and `onBatch` resolves with the hash of each file the attempt read (`undefined`: it could
 *    not), so that the session takes up again by itself each one that differs. Each extracted file is
 *    collected in plan order (not written yet). A read that rejects is a failure
 *    `{ code: 'read-failed', message: the rejection's message }`. A failure (decisions 258, 259)
 *    writes, before the next planned file is read, `errorFileOp(path, the bytes' hash, or the change's
 *    when it was not read, deps.nextWriteSeq(), errorReason(code, message))`, held as the change's replace op with no
 *    ids; the file is then CODELESS for the batch: for the resolve pass it is as a deleted file is
 *    (dropped from the pass's files, its HeldFile before the batch in `before`, and enough on its
 *    own to run the pass), and after the batch it is forgotten from the held files and the held
 *    reads. Its code delta removes what HeldCode held (none when it held nothing).
 * 4b. Configuration (sprint 87 part 1, controller decision 214 (f)), from a copy of the held
 *    configuration texts (`IndexRun.configTexts` at the start): for each change in order, every
 *    held path equal to, or under, a deleted change's `path` or a moved change's `fromPath` is
 *    dropped; then a created, changed or moved change whose `entry` is `'file'` and whose path
 *    `isTsProjectFile` accepts is read now, `decodeConfigText` of its bytes, `undefined`
 *    when the read rejects, and set by its path. Then (sprint W1, controller decision 349b (a)), for
 *    every batch, `unread = await unreadLinkerFiles(those texts, look, walk)`, `look` through the
 *    session's probe and `walk` the watch's admission, as `runIndex` builds them; each path
 *    whose `unread` entry differs from the held configuration's (added, removed or another reason)
 *    counts as dropped or read. The texts keep a path `unread` holds: `buildTsProject` reads
 *    `unread` first, and a file the session refused (grown past the size limit, made a symlink) and
 *    then restored byte for byte brings no change of its own, so its held text is still its text. A
 *    refused change brings no batch of its own: the next batch sees it.
 *    When at least one path was dropped or read (the batch CHANGED CONFIGURATION), the batch's
 *    `tsProject` is `buildTsProject(those texts, req.config.root, unread)`, and its
 *    `tsProjectWarnings` are the batch's config warnings; else it is the held one. Sprint 11G
 *    (decisions 470 (e) and 473): the held configuration also holds the extends targets its texts
 *    name (the `wanted` set `buildTsProject` fills, `heldExtends`); a created, changed, moved or
 *    deleted held target is a configuration change as a tsconfig is, and it is re-read the same
 *    way. After a configuration change the batch builds with a fresh `wanted` set and reads each
 *    wanted path the texts lack that is a file the walk admits and does not ignore
 *    (`lookLinkerFile`, `linkerWalk.check` `'admitted'`, `ignored` false), repeating until none is
 *    new; then drops every text that is neither `isTsProjectFile` nor in the final wanted set. That
 *    final set is the batch's held extends, committed with the other held configuration. The held
 *    configuration (texts and unread, seeded from `IndexRun.configUnread`) advances with the batch,
 *    as the texts did.
 * 4c. The Python project texts (BMO-258, controller decisions 488 (f) and 489), from a copy of the held
 *    ones (`IndexRun.pyprojectTexts` at the start), by step 4b's rule for the changes but with
 *    `isPythonProjectFile`. A path whose text is another than the held one, or is there on one side
 *    alone, is a CHANGED PROJECT FILE. Both maps go to the pass as `projects`: `{ now: the batch's,
 *    before: the held }`, and a drain step's pass has `{ now: the held }`. With a changed project file the
 *    pass asks each refused file (issue 113) again: one that requires fewer packages has fewer rows.
 * 4d. The row limit (issue 113, `./row-limit`), with the batch's package scope: an extracted file of more rows
 *    than one FalkorDB write takes, its links apart, is a failure of step 4 too: its error replace-file is
 *    written now and it is CODELESS.
 * 5. When the batch wrote at least one delete-file, extracted at least one file, has a changed project
 *    file (BMO-258), changed configuration, or finds ATTEMPTED rewrites (below): `files` = the held
 *    file map (`HeldFile`s) without the paths of this batch's delete-files, then each extracted
 *    `ExtractedFile` set over it by path; `outcome = await deps.resolvePass([...files.values()], heldBatches, new Set(the extracted files' paths), the
 *    batch's tsProject, cascade)`. U7.1.1 (controller decisions 237, 239): `cascade` is `{ index:
 *    the held reads, before }`, where `before` maps each of this batch's delete-file paths, then
 *    each extracted file's path, to the HeldFile the held file map holds for it (undefined when
 *    none), unless the batch changed configuration or the held reads are INCOMPLETE; then it is
 *    undefined, and the pass resolves every held file whole. So a save re-resolves exactly the held
 *    files a changed answer reaches (none for a body-only edit), a configuration change every held
 *    file, and no stale edge survives either (step 7's dependents). A failed outcome adds `resolve
 *    pass failed: <message>` to the batch's code warnings (emitted after the no-MODULE warnings and
 *    the config warnings). U7.1.1 part 2 (controller decision 264): the call's sixth argument is
 *    `{ budget: { deadline: batch.clock.settledAt + BUDGET, now: deps.now, atLeast: 0 } }`, BUDGET
 *    being `req.config.cascadeBudgetMs ?? 1000`, so the pass starts no cascade file once the clock
 *    reads at least the deadline; the cascade files it leaves are `outcome.deferred`.
 * 6. For each collected extracted file, in plan order:
 *    `attachSourceFile(toWriteOp(r?.file ?? file, r?.resolved ?? [], deps.nextWriteSeq()))` is
 *    written with `r` from `outcome.files` when the pass resolved (no MODULE: the warning
 *    `code tier: <path>: no MODULE, so no SOURCE_FILE edge`, as index() gives).
 * 7. When the pass resolved, for each path of `outcome.cascade`, in order, that is in
 *    `outcome.dependents` or is STALE (see "Stale files and the drain" below; decision 264: a stale
 *    file the pass resolved whole is rewritten even when its answers did not change, so it is ready
 *    again), the CASCADE REWRITES (U6c.2b, BMO-157: none of them extracted now): `slice = await
 *    deps.readFile(path)` is read from the built-in memory store right before building that
 *    dependent's op (after the batch's earlier writes), with `heldFile = heldFiles.get(path)` and
 *    `parts = outcome.compact.get(path)` (the pass applied every file of `outcome.cascade`, so having no
 *    parts is an error of the pass: it fails the batch, or the drain step, as a refused write does). When `sliceMismatch(heldFile, slice)` gives a reason
 *    (controller decision 197: the store holds the file at another revision, or other counts, after
 *    a degraded batch), nothing is written for that file: the warning `<reason>; not rebuilt, a
 *    rescan re-delivers it` is emitted after the batch's resolve warnings, and the batch then calls
 *    `session.rescan()` (disarming the countdown, as a rescan command does). The batch itself is
 *    written, held and emitted as any other, never degraded by it. The rescan re-delivers the file as
 *    a changed file: the session still holds its earlier revision, since the batch that wrote part of
 *    it was degraded and advanced nothing (C-WATCH INV-22). It is the next batch unless a live window
 *    was already queued. Otherwise `attachSourceFile(rebuildReplaceFile(heldFile, slice, parts,
 *    deps.nextWriteSeq()))` is written (a throw from `readFile` rejects the batch, which the session
 *    retries then reports degraded). Its `revision_id` is the held one, so the store applies it only
 *    when its resolve edges or carrier differ from what it holds (controller decision 138) and
 *    answers `revision-unchanged` otherwise (never for a stale FILE: C-STORE INV-26 as amended by
 *    decision 264). No no-MODULE warning (that was said when the file was written).
 * 7b. Then, when `outcome.deferred` is not empty (decision 264): ONE write `{ kind: 'mark-stale',
 *    seq: deps.nextWriteSeq(), files }` (C-STORE INV-27), one entry per deferred path, in order,
 *    `{ file, stale_reason }`. Each deferred file's ORIGINS become the batch's ORIGINS united with
 *    the origins it was stale for (none when it was not stale), and its `stale_reason` is those
 *    origins as FILE ids (`makeNodeId({ form: 'file', path })`), code-unit order of the paths,
 *    joined by `, `. The batch's ORIGINS are the paths of its delete-files, its codeless files, its
 *    extracted files, the configuration paths step 4b dropped or read, the changed project files, and
 *    its ambient `.d.ts` files (decision 545 of loop 13: the path of each side change, a moved one's
 *    `fromPath` too, and each held one a deleted or moved directory took away), distinct, code-unit
 *    order. A deferred file with no origin at all is a bug: the pass counts as failed, with the warning
 *    `resolve pass failed: batch <seq> left <n> file(s) unresolved and names no origin to mark them
 *    stale for (<paths>); the next pass resolves every held file whole`, which is then its
 *    `stale_reason`. When the pass failed (loop 13 decisions 559, 560), the same one write marks its
 *    `outcome.unresolved` instead, each with the pass's warning, `resolve pass failed: <message>`, as
 *    its `stale_reason` and with its new ORIGINS as above; none when it left nothing unresolved.
 *    When it resolved, the same one write also marks each file of `outcome.failedFiles` the pass asked
 *    (loop 13 decision 562), before the deferred, `stale_reason` `resolve failed:
 *    <message>`, with its new ORIGINS as above (it may have none). One of them that the pass REFUSED (issue
 *    113: its links put it over the row limit) has had its replace-file by then, in step 6 or 7: its own
 *    code, no link, every site `unresolved`, `too-many-rows`.
 * Once a stop has begun, the job writes nothing more and emits nothing. The batch is acknowledged
 * only after every write resolved (C-SINK INV-19); a rejected write rejects the batch, which the
 * session retries whole, re-planned from the same held state (`heldCode`, held files, held
 * batches; the held configuration; the held reads). The held state then says what the store held before
 * the batch, and the store may hold any part of the batch, or all of it with a reply lost (C-WATCH INV-22, loop 14 decision 660). So each write is noted as
 * ATTEMPTED before it is made (`WatchState.attempted`), for the retry and for every batch after it:
 * - the file of a delete-file or a replace-file but the cascade's, until a written batch writes that file:
 *   step 1 takes it as held code, so deleting it sends its delete-file;
 * - the file of a cascade rewrite, until a pass is held: a pass, the drain's too, is given neither its held
 *   batch nor its failure, so it resolves the file whole and rewrites it (INV-27);
 * - the files of a mark-stale with their ORIGINS, until a batch is written: they are then held as stale, so
 *   the drain makes them ready, whether or not the mark had landed.
 * When every write has resolved and no stop has begun, the held state advances (the held configuration
 * texts and tsProject become the batch's when it changed configuration):
 * the held file map forgets the deleted files' paths and sets `compactFile` of each
 * extracted file (keeping no `ExtractedFile` after the batch); when a pass ran, held batches become
 * `outcome.batches` when it resolved else an empty map (so the next pass resolves every file), and
 * `deps.recordResolve(outcome, the seq of the batch's last delete-file or replace-file)` records
 * the pass, a failed one at -1 when the batch wrote neither (a mark-stale is neither;
 * resolution-health says stale while any FILE is stale, since it
 * reads their status: resolutionHealth's `stalePaths`, round two). The held
 * STALE files (decision 264) forget the batch's deleted, codeless and extracted files and its
 * cascade rewrites, then hold each file step 7b marked with its new origins; they start as
 * `IndexRun.unresolved`, the files a failed index left, with no origins. The held reads (U7.1.1, a ReadIndex seeded from `IndexRun.reads`, INCOMPLETE when that
 * is absent or undefined) forget each deleted file; when a pass ran, they hold each entry of
 * `outcome.reads` when it resolved, and are INCOMPLETE from then on exactly when the pass failed
 * or its `reads` is undefined. The held FAILURES (loop 13 decision 562), given to every pass as
 * `ResolvePassOptions.failed`, become the files of `outcome.failedFiles`: one the batch's pass asked
 * may be retried once by the drain, a refused one never, since the same links do not fit either, one it did
 * not ask is as it was; a failed pass empties them, and
 * they start as `IndexRun.failedFiles`, stale with no origins. The reads of a file that failed alone
 * are added to those held for it. Such a pass is recorded even when the batch wrote no code. An
 * empty batch writes nothing. Then, with `at = now()`:
 * - the initial batch emits `ready { root: req.config.root, report, graphSeq: 0 }`, the first event
 *   (seq 0), and carries no deltas (what it wrote is in the snapshot a host reads after ready);
 * - every other batch emits `batch { cause: batch.cause, changes, write: { nodesWritten,
 *   edgesWritten, statementCount }, each summed over every receipt the batch's writes returned but
 *   step 7's and 7b's, latencyMs: { t0_t1: null, t1_t2: settledAt - firstEventAt, t2_t3: at -
 *   settledAt, total: t1_t2 + t2_t3 }, deltas, graphSeq }`;
 * - then, at once and with the same `at`, when step 7 or 7b wrote anything (decision 264): `batch {
 *   cause: 'cascade', origins: the batch's ORIGINS, changes: [], write: summed over step 7's and
 *   7b's receipts, latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: the batch's, total: the same },
 *   deltas: the cascade deltas, graphSeq }`;
 * - then the batch's code-tier failures, as `failureWarnings(failures, reported)` in plan order, each
 *   a `warning` (`reported` starts as a copy of `IndexRun.reportedFailures`, so one group is said
 *   once per watch), then its no-MODULE warnings, then its config warnings (step 4b), then one
 *   per manifest over the row limit, then any
 *   resolve-pass failure warning, or one per message of the files that failed alone.
 * A throw from `onEvent` is contained: it never rejects the batch (that would rewrite it).
 *
 * Deltas (decisions 81, 82, 102): one graph seq counter per watch. `ready` carries `graphSeq: 0`. A
 * batch event's `deltas` tell of the writes the FOLLOWED STORE took and no event has told of (loop 14
 * decision 662, C-WATCH INV-35): the store the session's `inspect` reads, FalkorDB's in a session that writes
 * to it. Each write goes through `notedWrite`, which notes its receipt in `state.feed` as that store answers,
 * whichever attempt, batch or drain step made it and whatever a later sink then does. In the order the store
 * took them (`tellViews`): of a merge-filesystem op, which every attempt repeats and one tells of, each
 * change's filesystem delta (`toBatchDeltas` of that change alone, on `held`), before the code writes of its
 * batch; of a delete-file or a replace-file the store applied, `toCodeDelta(op, the ids heldCode holds for its
 * file)`, `swept` the `removedSymbolIds` of that receipt (none when absent; BMO-147), so the views drop the
 * SYMBOLs the store's orphan sweep removed. The CASCADE DELTAS (decision 264: the cascade event's, after the
 * batch event's last delta) are those of the writes from step 7 on. `held` (a HeldPaths of the walk's files and
 * directories) and `heldCode` advance as each write is told, so they are what the hosts hold; the initial batch
 * advances them too. Each delta takes the next graph seq; an undefined one takes none. The batch's `graphSeq` is
 * then its last delta's. A batch whose event is not emitted takes no graph seq. A deletion of paths `held` does
 * not have (only a refused batch had written them) has no filesystem delta: no view was ever told of them
 * (C-SINK INV-3).
 * A write the followed store did not answer may have landed. When its next answer about the same file, or the
 * filesystem op of a later batch that names the path, leaves that open (`noteAnswer`), the next delta skips a
 * graph seq, so that every host reads the store again.
 * A batch lost for good, or a drain step whose write is rejected, emits what the followed store took of it
 * before the warning (`tellKept`): `batch { cause: 'cascade', origins: the paths the batch named, or the
 * origins of the files the step wrote, changes: [], write: summed over the receipts of the writes it tells of,
 * latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: at - the first one's answer, total: the same }, deltas, graphSeq
 * }`; nothing when it has no delta. A step that ends between two attempts of a batch tells of that batch's
 * writes as well.
 *
 * Stale files and the drain (U7.1.1 part 2, controller decisions 237 (c), 264). While the watch holds
 * any STALE file and no stop has begun, a DRAIN STEP is scheduled with a 0 ms timeout on
 * `deps.timers ?? globalThis` after each batch (the initial one included) and after each step: one
 * step at a time, none while a batch runs. A step forgets the stale files no longer held, then,
 * when any remain: `start = deps.now()`; `outcome = await deps.resolvePass([...the held files],
 * heldBatches, new Set(), the held tsProject, { index: the held reads, before: new Map() }, {
 * stale: the stale paths, budget: { deadline: start + BUDGET, now: () => (a batch is waiting ?
 * Infinity : deps.now()), atLeast: 1 } })`, so it resolves whole at least one stale file, in path
 * order, and more until its budget or a waiting batch. When it resolved, each path of
 * `outcome.cascade`, in order, that is in `outcome.dependents` or is stale is rewritten as step 7
 * rewrites (the same slice check, warning and rescan; a file whose slice mismatches is no longer
 * stale either, but it is not a rewritten file: it adds no origins and, alone, no event). A
 * dependent that is not stale is a held file the held batches did not cover: after
 * a save's failed pass, every held file (INV-28), so the step rewrites what that pass left without
 * its resolve edges (round two, sprint 89b). Then the held batches become
 * `outcome.batches`, the held reads hold each entry of `outcome.reads` (INCOMPLETE exactly when it
 * is undefined), `deps.recordResolve(outcome, the last rewrite's seq)` when it wrote any, and each
 * rewritten file is no longer stale. Then, when it rewrote any file, with `at = now()`: `batch {
 * cause: 'cascade', origins: the union of the rewritten files' origins (distinct, code-unit order),
 * changes: [], write: summed over its receipts, latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: at -
 * start, total: the same }, deltas: the applied rewrites' code deltas, in order, graphSeq }`, then
 * its slice-mismatch warnings. A failed outcome or a rejected write emits the warning `cascade
 * drain failed: <message>; <n> file(s) stay stale until a save resolves them`, empties the held
 * batches, makes the held reads INCOMPLETE and schedules no further step until the next batch
 * (whose pass then resolves every held file whole). A batch that arrives while a step runs cancels
 * any scheduled step and waits for the running one only: from then on that step's `now` answers
 * Infinity, so it starts no further file. Readers never wait for the drain: it holds no lock on the
 * store, and a stale FILE says so (status 'stale', stale_reason) until its rewrite lands. A file
 * the code tier fails is not held, so it is never stale: its FILE stays 'error' (error wins). Once a
 * stop has begun, no step is scheduled and the running one writes and emits nothing more; the stop
 * does not wait for it (decision 51), and the files it had not rewritten stay stale in the store
 * until the next index or watch rewrites them.
 * A file that failed alone (loop 13 decision 562) is stale, so the drain asks it once more; when that
 * fails too it is RETRIED: no step is for it, and none is scheduled when only such files are stale. It
 * stays stale until a batch's pass asks it again. A file that first fails in a step is marked with one
 * mark-stale after the step's rewrites, as is one whose message is not the one its FILE gives; the
 * step then emits its event even when it rewrote nothing, and warns as a batch does, or, of a retry,
 * `resolve failed: <message>; <n> file(s) failed again and stay stale until they, or a file they read,
 * are saved: <paths>`.
 *
 * Drift crawl (decisions 78, 79; S25-1, S25-3): `interval = req.config.rescanIntervalMs ?? 0`.
 * `onRescanDone` re-arms a single countdown timer (`deps.timers ?? globalThis`) for `interval` ms
 * whenever `interval > 0` and no stop has begun; when it fires, it calls `session.rescan()`. After
 * `createWatchSession` resolves (and only if no stop has begun), the countdown is armed once and
 * `req.rescan` is subscribed: each command clears any armed timer and calls `session.rescan()`.
 *
 * Recovery (loop 14 decision 660). After `onDegraded`, the first batch written that is not a rescan's owes one
 * rescan, which is asked for, as a command does, once the drain has no file left: it finds what no event
 * names again. Any rescan written meanwhile is that one. When it has ended, its batch written or nothing
 * found: the warning `the store takes writes again: a rescan re-delivered <n> file(s)`, n its changes whose
 * entry is a file. One that reaches `onDegraded` itself says nothing more, and the next batch written owes
 * another.
 *
 * Warnings and errors (decision 63): `onDegraded(paths, error)` is a `warning` whose message names
 * every path; a non-fatal backend error is a `warning` whose message starts with its code. A
 * warning that arrives before `ready` is held and emitted right after it, so `ready` is seq 0. A
 * fatal backend error is `error { workspace }`, then `closed { reason: 'error' }`, once the session
 * has closed; its rejection of a start in progress is not reported twice.
 *
 * Stop: `signal` aborting clears any armed rescan timer and unsubscribes `req.rescan` before
 * closing the session, then `closed { reason: 'signal' }`. Once a stop has begun
 * (abort, or a fatal error), nothing is armed or fires, only `closed` follows: no `ready`, `batch`
 * or `warning`, and a write still in flight is not awaited (a hung sink must not hang the stop;
 * decision 51).
 */
export async function runWatch(
  deps: WatchDeps,
  req: WatchRequest,
  onEvent: (event: WatchEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  // REAL
  let seq = 0;
  let closed = false;
  let readyEmitted = false;
  const heldWarnings: string[] = [];

  function emit(body: WatchEventBody, at: number = deps.now()): void {
    if (closed) return;
    const event: WatchEvent = { ...body, seq, at };
    seq += 1;
    if (body.kind === 'closed') closed = true;
    try {
      onEvent(event);
    } catch {
      // A throwing consumer is contained: watch() never rejects and never retries a batch for it.
    }
  }

  function flushWarnings(): void {
    for (const message of heldWarnings.splice(0)) {
      emit({ kind: 'warning', message });
    }
  }

  function emitWarning(message: string): void {
    if (!readyEmitted) {
      heldWarnings.push(message);
      return;
    }
    emit({ kind: 'warning', message });
  }

  let stop: Stop | undefined;
  let resolveStop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });

  function requestStop(next: Stop): void {
    if (stop !== undefined) return;
    stop = next;
    resolveStop?.();
  }

  const onAbort = (): void => requestStop({ reason: 'signal' });
  if (signal.aborted) {
    requestStop({ reason: 'signal' });
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let session: WatchSession | undefined;
  const interval = req.config.rescanIntervalMs ?? 0;
  const timers: TimerApi = deps.timers ?? globalThis;
  /** The armed rescan countdown; a TimerApi handle is `unknown`, so it is boxed. */
  let countdown: { readonly handle: unknown } | undefined;
  let unsubscribe: (() => void) | undefined;
  // U7.1.1 part 2 (decision 264): the drain's state. A TimerApi handle is `unknown`, so it is boxed.
  const budgetMs = req.config.cascadeBudgetMs ?? 1000;
  let drainTimer: { handle: unknown } | undefined;
  let drainRunning: Promise<void> | undefined;
  let drainStepFn: (() => Promise<void>) | undefined;
  let batchWaiting = false;
  let batchRunning = false;
  let drainHalted = false;
  /**
   * After a save that was not written: 'lost' until a batch is written, then 'owed' a rescan until one is
   * 'asked' for, and 'none' once it has ended and said what it delivered.
   */
  let recovery: 'none' | 'lost' | 'owed' | 'asked' = 'none';
  let redelivered = 0;
  /** The held STALE files, each to its ORIGINS. */
  const staleOrigins = new Map<WorkspacePath, ReadonlySet<WorkspacePath>>();
  /** The held files that failed alone when last asked (loop 13 decision 562); each is stale too. */
  const failures = new Map<WorkspacePath, HeldFailure>();

  /** The stale files a drain step is for: all but those whose one retry failed too. */
  function drainable(): WorkspacePath[] {
    return [...staleOrigins.keys()].filter((path) => failures.get(path)?.isRetried !== true);
  }

  function cancelDrainTimer(): void {
    if (drainTimer !== undefined) timers.clearTimeout(drainTimer.handle);
    drainTimer = undefined;
  }

  function scheduleDrain(): void {
    if (
      stop !== undefined ||
      drainHalted ||
      drainable().length === 0 ||
      batchRunning ||
      batchWaiting ||
      drainTimer !== undefined ||
      drainRunning !== undefined ||
      drainStepFn === undefined
    ) {
      return;
    }
    const step = drainStepFn;
    const box: { handle: unknown } = { handle: undefined };
    drainTimer = box;
    box.handle = timers.setTimeout(() => {
      if (drainTimer === box) drainTimer = undefined;
      if (stop !== undefined || batchRunning || batchWaiting || drainRunning !== undefined) return;
      let running: Promise<void> | undefined;
      running = (async (): Promise<void> => {
        try {
          await step();
        } catch {
          // The step reports its own failures; nothing may reject out of the drain.
        } finally {
          if (drainRunning === running) drainRunning = undefined;
          scheduleDrain();
          recover();
        }
      })();
      drainRunning = running;
    }, 0);
  }

  function disarm(): void {
    if (countdown !== undefined) timers.clearTimeout(countdown.handle);
    countdown = undefined;
  }

  function rescan(): void {
    disarm();
    if (recovery === 'owed') recovery = 'asked';
    if (stop === undefined) session?.rescan();
  }

  /** Asks for the owed rescan once nothing is left to drain. */
  function recover(): void {
    if (recovery === 'owed' && !batchWaiting && drainable().length === 0) rescan();
  }

  /** A batch was written: the store takes writes again, and a rescan is owed unless this was one. */
  function noteWritten({ cause, changes }: ChangeBatch): void {
    if (recovery === 'none') return;
    if (cause === 'rescan') {
      recovery = 'asked';
      redelivered = changes.filter(({ entry }) => entry === 'file').length;
    } else if (recovery === 'lost') recovery = 'owed';
  }

  function onRescanDone(): void {
    if (stop !== undefined) return;
    if (recovery === 'asked') {
      emitWarning(`the store takes writes again: a rescan re-delivered ${redelivered} file(s)`);
      recovery = 'none';
      redelivered = 0;
    }
    arm();
  }

  function arm(): void {
    disarm();
    if (stop !== undefined || interval <= 0) return;
    countdown = { handle: timers.setTimeout(rescan, interval) };
  }

  try {
    if (stop === undefined) {
      let indexRun: IndexRun | undefined;
      try {
        indexRun = await deps.runIndex(
          { config: req.config, session: req.session, resumeFrom: null },
          noop,
          signal,
        );
      } catch (error) {
        requestStop({
          reason: 'error',
          failure: { kind: 'engine-rejected', message: errorMessage(error) },
        });
      }

      if (signal.aborted) {
        requestStop({ reason: 'signal' });
      }

      if (stop === undefined && indexRun !== undefined) {
        // The index's .gitignore rules, with what git tracked then, for as long as this watch lives: a changed
        // .gitignore, `git add -f` and `git rm --cached` apply to the next watch.
        const admission = createAdmission({ ...req.config, gitignore: indexRun.walk.gitignore });
        const linkerWalk: LinkerWalk = {
          check: (path, sizeBytes) => admission.check(path, 'file', sizeBytes),
          ignored: (path) => indexRun.walk.gitignore.ignores(path, false),
          maxFileSizeBytes: req.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
        };
        const probe = createWatchProbe(req.config.root, {
          enters: (dir) => admission.admits(dir, 'directory'),
        });
        // BMO-237 (decision 428): a source .d.ts is admitted to the session (not to the graph) when a
        // reduced admission, the exclude list without the default `.d.ts` exclude, admits it. Files only;
        // its size is not judged here (an oversize one is read as the damaged channel).
        const sideAdmission = createAdmission({
          ...req.config,
          exclude: ambientExclude(req.config.exclude),
          gitignore: indexRun.walk.gitignore,
        });
        const sideAdmits = (path: WorkspacePath, entry: EntryKind): boolean =>
          entry === 'file' &&
          path.endsWith('.d.ts') &&
          !probe.isSymlink(path) &&
          sideAdmission.admits(path, 'file');
        /** A path the watch reads for the augmentation channel alone: a `.d.ts` the graph does not admit. */
        const isSidePath = (path: WorkspacePath): boolean =>
          path.endsWith('.d.ts') && !admission.admits(path, 'file');
        const admit = (path: WorkspacePath, entry: EntryKind, sizeBytes?: number): boolean =>
          admission.admits(
            path,
            probe.isSymlink(path) ? 'symlink' : entry === 'directory' ? 'directory' : 'file',
            sizeBytes,
          ) || sideAdmits(path, entry);
        const seedFiles = new Map<WorkspacePath, string>();
        for (const file of indexRun.walk.files) {
          seedFiles.set(file.path, file.revision_id);
        }
        for (const [path, revision] of indexRun.ambientRevisions) seedFiles.set(path, revision);
        // Read by the index as two texts: known, at no revision, so that the first batch brings the file as it is,
        // or its deletion (C-WATCH INV-26, loop 15 decision 711).
        for (const path of indexRun.readOtherwise.keys()) seedFiles.set(path, '');
        const seedDirectories = new Set<WorkspacePath>();
        for (const dir of indexRun.walk.directories) {
          if (dir.path !== WORKSPACE_ROOT) seedDirectories.add(dir.path);
        }
        const heldConfigTexts = new Map(indexRun.configTexts);
        const heldConfigUnread = new Map(indexRun.configUnread);
        const heldExtends = new Set<WorkspacePath>();
        const heldManifests = new Map<WorkspacePath, string>();
        for (const file of indexRun.walk.files) {
          if (isNpmManifest(file.path)) heldManifests.set(file.path, file.revision_id);
        }
        const state: WatchState = {
          held: new HeldPaths(
            indexRun.walk.files.map((file) => file.path),
            indexRun.walk.directories.map((dir) => dir.path),
          ),
          heldCode: new HeldCode(indexRun.heldCode),
          heldFiles: new Map<WorkspacePath, HeldFile>(indexRun.heldFiles),
          heldBatches: new Map(indexRun.resolved),
          heldTallies: indexRun.tallies ?? new Map(),
          heldReads: new ReadIndex(indexRun.reads ?? new Map()),
          readsIncomplete: indexRun.reads === undefined,
          heldAmbient: new Map(indexRun.ambient),
          heldConfigTexts,
          heldConfigUnread,
          heldExtends,
          heldTsProject: buildTsProject(
            heldConfigTexts,
            req.config.root,
            heldConfigUnread,
            heldExtends,
          ),
          heldPyprojectTexts: new Map(indexRun.pyprojectTexts),
          heldManifests,
          heldPythonTargets: indexRun.pythonTargets,
          staleOrigins,
          failures,
          attempted: { code: new Set(), rewrites: new Set(), marks: new Map() },
          feed: createViewFeed(),
          reported: new Set<string>(indexRun.reportedFailures),
          graphSeq: 0,
        };
        const { report } = indexRun;
        // An index's failed pass (loop 13 decision 560): it has no origins.
        for (const path of indexRun.unresolved) staleOrigins.set(path, new Set());
        // And each file that failed alone in it (loop 13 decision 562).
        for (const file of indexRun.failedFiles) {
          staleOrigins.set(file.path, new Set());
          failures.set(file.path, heldFailure(file, false));
        }

        const write = notedWrite(deps, state.feed);

        /** One cascade rewrite (step 7, and the drain's): the slice check, then the written op. */
        const rewriteCascadeFile = async (
          path: WorkspacePath,
          outcome: ResolvedOutcome,
          scope: PackageScope,
          attempt?: Attempt,
        ): Promise<CascadeRewrite> => {
          const parts = outcome.compact.get(path);
          const heldFile = state.heldFiles.get(path);
          if (heldFile === undefined) return { kind: 'skipped' };
          if (parts === undefined) throw new Error(`${path}: the resolve pass did not apply it`);
          const slice = await deps.readFile(path);
          if (stop !== undefined) return { kind: 'skipped' };
          const mismatch = sliceMismatch(heldFile, slice);
          if (mismatch !== undefined) {
            return {
              kind: 'mismatch',
              message: `${mismatch}; not rebuilt, a rescan re-delivers it`,
            };
          }
          const build = await deps.extractBuild();
          if (stop !== undefined) return { kind: 'skipped' };
          const writeSeq = deps.nextWriteSeq();
          const op = attachPackageImports(
            attachSourceFile(rebuildReplaceFile(heldFile, slice, parts, writeSeq, build)).op,
            scope,
          );
          const receipt = await write(op, attempt);
          return { kind: 'written', op, receipt, writeSeq };
        };

        /**
         * What the store took of a batch, or of a drain step, that was then refused for good: the hosts are
         * told at once, in a cascade event (loop 14 decision 662).
         */
        const tellKept = (): void => {
          const writes = state.feed.untold.splice(0);
          const [first] = writes;
          if (first === undefined) return;
          const deltas = tellViews(deps, state, writes);
          if (deltas.length === 0) return;
          const totals = { nodesWritten: 0, edgesWritten: 0, statementCount: 0 };
          for (const { receipt } of writes) addReceipt(totals, receipt);
          const at = deps.now();
          const t2_t3 = at - first.at;
          emit(
            {
              kind: 'batch',
              cause: 'cascade',
              origins: [...originsOf(writes, staleOrigins)].toSorted(compareCodeUnits),
              changes: [],
              write: totals,
              latencyMs: { t0_t1: null, t1_t2: 0, t2_t3, total: t2_t3 },
              deltas,
              graphSeq: state.graphSeq,
            },
            at,
          );
        };

        /** One drain step (decision 264): resolves stale files, rewrites them, emits a cascade event. */
        drainStepFn = async (): Promise<void> => {
          for (const path of staleOrigins.keys()) {
            if (!state.heldFiles.has(path)) staleOrigins.delete(path);
          }
          const stale = new Set(drainable());
          if (stale.size === 0 || stop !== undefined) return;
          const start = deps.now();
          const failStep = (message: string): void => {
            emitWarning(
              `cascade drain failed: ${message}; ${String(staleOrigins.size)} file(s) stay stale until a save resolves them`,
            );
            dropResolution(state);
            drainHalted = true;
          };
          const { heldBatches, failed: heldFailures } = heldAnswers(state);
          const outcome = await deps.resolvePass(
            [...state.heldFiles.values()],
            heldBatches,
            new Set(),
            state.heldTsProject,
            { index: state.heldReads, before: new Map() },
            {
              ambient: state.heldAmbient,
              projects: { now: state.heldPyprojectTexts },
              stale,
              failed: heldFailures,
              tallies: state.heldTallies,
              budget: {
                deadline: start + budgetMs,
                now: () => (batchWaiting ? Infinity : deps.now()),
                atLeast: 1,
              },
            },
          );
          if (stop !== undefined) return;
          if (outcome.kind === 'failed') {
            failStep(outcome.message);
            return;
          }
          const dependents = new Set(outcome.dependents);
          const failed = outcome.failedFiles.filter(({ isAsked }) => isAsked);
          /** Those whose FILE does not already give this very failure as its reason; a rewrite (refused) makes it ready. */
          const unmarked = failed.filter(
            (f) => failures.get(f.path)?.message !== f.message || dependents.has(f.path),
          );
          const rewritten: WorkspacePath[] = [];
          const mismatched: WorkspacePath[] = [];
          const warnings: string[] = [];
          let nodesWritten = 0;
          let edgesWritten = 0;
          let statementCount = 0;
          let lastSeq: number | undefined;
          try {
            /* oxlint-disable no-await-in-loop */
            for (const path of outcome.cascade) {
              if (!dependents.has(path) && !staleOrigins.has(path)) continue;
              const result = await rewriteCascadeFile(
                path,
                outcome,
                packageScopeOf(state.heldTsProject, state.heldPyprojectTexts),
              );
              if (stop !== undefined) return;
              if (result.kind === 'skipped') continue;
              if (result.kind === 'mismatch') {
                mismatched.push(path);
                warnings.push(result.message);
                continue;
              }
              nodesWritten += result.receipt.nodesWritten;
              edgesWritten += result.receipt.edgesWritten;
              statementCount += result.receipt.statementCount;
              lastSeq = result.writeSeq;
              rewritten.push(path);
            }
            /* oxlint-enable no-await-in-loop */
            if (unmarked.length > 0) {
              const receipt = await write({
                kind: 'mark-stale',
                seq: deps.nextWriteSeq(),
                files: failureMarks(unmarked),
              });
              nodesWritten += receipt.nodesWritten;
              edgesWritten += receipt.edgesWritten;
              statementCount += receipt.statementCount;
            }
          } catch (error) {
            if (stop !== undefined) return;
            tellKept();
            failStep(errorMessage(error));
            return;
          }
          if (stop !== undefined) return;

          warnings.push(
            ...failedFileWarnings(failed.filter((f) => !failures.has(f.path))),
            ...failedFileWarnings(
              failed.filter((f) => failures.has(f.path)),
              'failed again and stay stale until they, or a file they read, are saved',
            ),
          );
          holdResolution(state, outcome, 'drain');
          if (lastSeq !== undefined || failures.size > 0) {
            deps.recordResolve(outcome, lastSeq ?? -1);
          }
          const touched = [...rewritten, ...unmarked.map((f) => f.path)];
          // With the origins of what a batch between two of its attempts wrote: this event tells of it first.
          const origins = originsOf(state.feed.untold, staleOrigins);
          for (const path of touched) {
            for (const origin of staleOrigins.get(path) ?? []) origins.add(origin);
          }
          for (const path of [...rewritten, ...mismatched]) staleOrigins.delete(path);
          for (const { path } of unmarked) {
            if (!staleOrigins.has(path)) staleOrigins.set(path, new Set());
          }

          if (touched.length > 0) {
            const at = deps.now();
            const deltas = tellViews(deps, state, state.feed.untold.splice(0));
            const t2_t3 = at - start;
            emit(
              {
                kind: 'batch',
                cause: 'cascade',
                origins: [...origins].toSorted(compareCodeUnits),
                changes: [],
                write: { nodesWritten, edgesWritten, statementCount },
                latencyMs: { t0_t1: null, t1_t2: 0, t2_t3, total: t2_t3 },
                deltas,
                graphSeq: state.graphSeq,
              },
              at,
            );
          }
          for (const message of warnings) emit({ kind: 'warning', message });
          if (mismatched.length > 0) rescan();
        };

        const run: BatchRun = {
          deps,
          config: req.config,
          state,
          probe,
          linkerWalk,
          budgetMs,
          stopped: () => stop !== undefined,
          write,
          rewriteCascadeFile,
          emit,
          rescan,
        };

        /** One batch, as the doc comment's steps: each phase awaited before the next. */
        const processBatch = async (ctx: BatchContext): Promise<void> => {
          if (stop !== undefined) return;
          const { batch } = ctx;
          const hasChanges = batch.changes.length > 0 || ctx.sideChanges.length > 0;

          if (hasChanges) {
            const plan = planCodeWrites(
              batch.changes,
              codeFilesAt(state),
              deps.languageOf,
              (language) => deps.codeTier.covers(language),
            );
            const fsOp = toBatchOp(batch.changes, deps.languageOf);
            await writeDeletes(run, ctx, plan.deletes);
            if (stop !== undefined) return;
            await writeFilesystem(run, ctx, fsOp);
            if ((await extractFiles(run, ctx, plan.replaces)) === 'stopped') return;
            if ((await judgePython(run, ctx)) === 'stopped') return;
            if ((await readPythonProjects(run, ctx)) === 'stopped') return;
            if ((await readConfiguration(run, ctx)) === 'stopped') return;
            await readAmbientChannels(run, ctx);
            if ((await refuseOversized(run, ctx)) === 'stopped') return;
            if ((await resolveBatch(run, ctx)) === 'stopped') return;
            if ((await writeExtracted(run, ctx)) === 'stopped') return;
            if ((await writeNpmManifests(run, ctx)) === 'stopped') return;
            if ((await writePypiManifests(run, ctx)) === 'stopped') return;
            if ((await writeCascade(run, ctx)) === 'stopped') return;
          }

          const at = deps.now();
          if (stop !== undefined) return;

          if (batch.cause === 'initial') {
            // What it wrote is in the snapshot a host reads after ready.
            buildDeltas(run, ctx);
            state.graphSeq = 0;
            advanceHeld(run, ctx);
            emit({ kind: 'ready', root: req.config.root, report, graphSeq: 0 }, at);
            readyEmitted = true;
            flushWarnings();
            emitBatchWarnings(run, ctx, at);
            return;
          }

          if (!hasChanges) return;
          const built = buildDeltas(run, ctx);
          advanceHeld(run, ctx);
          emitBatch(run, ctx, batch.cause, built, at);
          emitBatchWarnings(run, ctx, at);
        };

        const sink: WatchSink = {
          async onBatch(batch) {
            // The session is closing: it asks for nothing more.
            if (stop !== undefined) return new Map();
            batchRunning = true;
            batchWaiting = true;
            cancelDrainTimer();
            try {
              // Only the running step is awaited; it starts no further file once `batchWaiting` is set.
              if (drainRunning !== undefined) await drainRunning;
              batchWaiting = false;
              drainHalted = false;
              const ctx = startBatch(batch, state, isSidePath);
              await processBatch(ctx);
              noteWritten(batch);
              return ctx.read;
            } finally {
              batchRunning = false;
              batchWaiting = false;
              scheduleDrain();
              recover();
            }
          },
        };

        try {
          session = await createWatchSession({
            root: req.config.root,
            backend: deps.backend,
            // What the walk pruned is not watched: on Linux each watched directory costs one inotify
            // watch. A directory excluded only after this walk is watched, and `admit` drops it.
            ignore: indexRun.walk.skippedDirectories.map((dir) => join(req.config.root, dir)),
            sink,
            probe,
            admit,
            seed: { files: seedFiles, directories: seedDirectories },
            now: deps.now,
            ...(req.config.trailingMs !== undefined ? { trailingMs: req.config.trailingMs } : {}),
            ...(req.config.ceilingMs !== undefined ? { ceilingMs: req.config.ceilingMs } : {}),
            ...(deps.timers !== undefined ? { timers: deps.timers } : {}),
            onRescanDone,
            onError(error) {
              if (stop !== undefined) return;
              if (error.fatal) {
                requestStop({ reason: 'error', failure: toFailure(error, req.config.root) });
                return;
              }
              emitWarning(`${error.code}: ${error.message}`);
            },
            onDegraded(paths, error) {
              if (stop !== undefined) return;
              recovery = 'lost';
              tellKept();
              emitWarning(
                `${paths.length} path(s) not written (${paths.join(', ')}): ${errorMessage(error)}`,
              );
            },
          });
        } catch (error) {
          requestStop({ reason: 'error', failure: toFailure(error, req.config.root) });
        }

        if (session !== undefined && stop === undefined) {
          arm();
          unsubscribe = req.rescan?.subscribe(rescan);
        }

        if (session !== undefined) {
          await stopped;
        }
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    disarm();
    cancelDrainTimer();
    unsubscribe?.();
    if (session !== undefined) {
      try {
        await session.close();
      } catch {
        // Contain a failing close so `closed` is still emitted and watch() never rejects.
      }
    }
    flushWarnings();
    const finalStop: Stop = stop ?? { reason: 'signal' };
    if (finalStop.reason === 'error') {
      emit({ kind: 'error', error: finalStop.failure });
    }
    emit({ kind: 'closed', reason: finalStop.reason });
  }
}
