// What the watch tells its hosts (loop 14 decision 662). A host folds the deltas into a snapshot of the
// session's own store: FalkorDB's in a session that writes to it, the built-in memory store's otherwise. So
// the deltas follow that store's answers, write by write, whichever attempt, batch or drain step wrote.

import { isDeepStrictEqual } from 'node:util';
import { nodeSpec, type GraphDelta, type WorkspacePath } from '@cpg/model';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import type { ChangeBatch, NormalizedChange } from '@cpg/watch';
import type { ReplaceFileOp } from '../code-tier';
import { RESOLUTION_CARRIER, RESOLVED_EDGE_TYPES } from '../held-files';
import type { WatchDeps } from './deps';
import type { WatchState } from './held';
import { toBatchDeltas, toCodeDelta, type DeleteFileOp } from './ops';

type CodeOp = ReplaceFileOp | DeleteFileOp;

/** One attempt of a batch, as each of its writes is noted. */
export interface Attempt {
  /** The batch as the session delivers it: one object for all its attempts. */
  readonly delivered: ChangeBatch;
  /** Its graph changes, which its filesystem op is built from. */
  readonly changes: readonly NormalizedChange[];
}

/** A write the store answered. */
export type AnsweredWrite = {
  readonly receipt: WriteReceipt;
  /** When the store answered. */
  readonly at: number;
  /** The batch it is of; none for a drain step's. */
  readonly delivered: ChangeBatch | undefined;
} & (
  | { readonly kind: 'filesystem'; readonly changes: readonly NormalizedChange[] }
  | { readonly kind: 'code'; readonly op: CodeOp }
);

/**
 * REAL (loop 14 decision 662): what the hosts are still to be told. A write the store never answered may have
 * landed or not, and only its next answer about the same file can tell.
 */
export interface ViewFeed {
  /** The writes no event has told of, in the order the store took them. */
  untold: AnsweredWrite[];
  /** Per file, the code op the store did not answer; undefined when no answer can tell of it (`loseProof`). */
  readonly silentCode: Map<WorkspacePath, CodeOp | undefined>;
  /** Per path, the batch whose filesystem op the store did not answer. */
  readonly silentPaths: Map<WorkspacePath, ChangeBatch>;
  /** The batches whose filesystem op is noted: that of a later attempt changes nothing. */
  readonly noted: WeakSet<ChangeBatch>;
  /** The store took a write nothing described: the next delta skips a seq, so that every host reads again. */
  owesReread: boolean;
}

export function createViewFeed(): ViewFeed {
  return {
    untold: [],
    silentCode: new Map(),
    silentPaths: new Map(),
    noted: new WeakSet(),
    owesReread: false,
  };
}

/** Each path `changes` names, a move's old one too. */
function pathsOf(changes: readonly NormalizedChange[]): WorkspacePath[] {
  return changes.flatMap((change) =>
    change.fromPath === undefined ? [change.path] : [change.path, change.fromPath],
  );
}

/** The file-owned ids of a replace-file's rows, in their order. */
function fileOwnedIds(op: ReplaceFileOp): string[] {
  return op.nodes
    .filter(({ label }) => nodeSpec(label)?.ownership === 'file-owned')
    .map(({ key }) => key);
}

/** Whether two code ops of one file leave the store the same. */
function isSameWrite(a: CodeOp | undefined, b: CodeOp): boolean {
  if (a?.kind !== 'replace-file' || b.kind !== 'replace-file') return a?.kind === b.kind;
  return (
    a.revision_id === b.revision_id && isDeepStrictEqual([a.nodes, a.edges], [b.nodes, b.edges])
  );
}

/**
 * What a resolve pass gave a file: the ends of its edges, and its nodes' carrier. Two that differ, differ for
 * the store too, which also compares the edges' properties to answer `revision-unchanged`.
 */
function resolvedOf({ nodes, edges }: ReplaceFileOp): Set<string> {
  const lines = new Set<string>();
  for (const { type, fromLabel, fromKey, toLabel, toKey } of edges) {
    if (RESOLVED_EDGE_TYPES.has(type)) {
      lines.add(JSON.stringify([type, fromLabel, fromKey, toLabel, toKey]));
    }
  }
  for (const { key, properties } of nodes) {
    for (const name of RESOLUTION_CARRIER) {
      const value = properties[name] ?? null;
      if (value !== null) lines.add(JSON.stringify([key, name, value]));
    }
  }
  return lines;
}

/**
 * Whether the store's answer to `op` proves that `silent`, the last write of its file, never landed.
 * - A delete-file finds nodes, so no delete was there; or none, so no replace-file that has any was.
 * - A replace-file is applied though `silent` has the same rows. Or it is `revision-unchanged`: the store holds
 *   its revision and what its resolve pass gave (C-STORE INV-26), and `silent` has another of either. Its other
 *   rows say nothing: when the text changed between two attempts, both have the revision the batch names.
 */
function neverLanded(silent: CodeOp | undefined, op: CodeOp, receipt: WriteReceipt): boolean {
  if (silent === undefined) return false;
  if (op.kind === 'delete-file') {
    return silent.kind === 'delete-file'
      ? receipt.nodesDeleted > 0
      : receipt.nodesDeleted === 0 && fileOwnedIds(silent).length > 0;
  }
  if (receipt.applied) return isSameWrite(silent, op);
  return (
    silent.kind === 'delete-file' ||
    silent.revision_id !== op.revision_id ||
    !isDeepStrictEqual(resolvedOf(silent), resolvedOf(op))
  );
}

/** After a second, differing silent write of a file, or a mark-stale, "applied" and "unchanged" prove nothing. */
function loseProof({ silentCode }: ViewFeed, file: WorkspacePath): void {
  if (silentCode.has(file)) silentCode.set(file, undefined);
}

/**
 * The store answered `op`. A code op is noted when it was applied; a filesystem op once for all the attempts
 * of its batch, a second one changing nothing. When an earlier write of the same file got no answer and may
 * have landed, the hosts read again: no receipt says what that write swept. "Unchanged" then means that the
 * store has that write's rows, not those of `op`; where several may have landed, the file's next write has the
 * hosts read once more, for no one knows which rows it replaces.
 */
export function noteAnswer(
  feed: ViewFeed,
  op: WriteOp,
  receipt: WriteReceipt,
  at: number,
  attempt?: Attempt,
): void {
  const delivered = attempt?.delivered;
  if (op.kind === 'delete-file' || op.kind === 'replace-file') {
    const { silentCode } = feed;
    const silent = silentCode.get(op.file);
    const mayHaveLanded = silentCode.has(op.file) && !neverLanded(silent, op, receipt);
    if (mayHaveLanded) feed.owesReread = true;
    if (receipt.applied || !mayHaveLanded || silent !== undefined) silentCode.delete(op.file);
    if (receipt.applied || mayHaveLanded) {
      const landed = receipt.applied ? op : (silent ?? op);
      feed.untold.push({ kind: 'code', op: landed, receipt, at, delivered });
    }
    return;
  }
  if (op.kind === 'mark-stale') {
    for (const { file } of op.files) loseProof(feed, file);
    return;
  }
  if (attempt === undefined || delivered === undefined) return;
  const { changes } = attempt;
  for (const path of pathsOf(changes)) {
    const silent = feed.silentPaths.get(path);
    if (silent !== undefined && silent !== delivered) feed.owesReread = true;
    feed.silentPaths.delete(path);
  }
  if (!feed.noted.has(delivered)) {
    feed.noted.add(delivered);
    // Before its batch's code writes, all that can be untold: only those sweep, so the order is as good.
    feed.untold.unshift({ kind: 'filesystem', delivered, changes, receipt, at });
  }
}

/** The store did not answer `op`: it may hold it or not. */
export function noteSilence(feed: ViewFeed, op: WriteOp, attempt?: Attempt): void {
  if (op.kind === 'delete-file' || op.kind === 'replace-file') {
    const { silentCode } = feed;
    if (!silentCode.has(op.file)) silentCode.set(op.file, op);
    else if (!isSameWrite(silentCode.get(op.file), op)) loseProof(feed, op.file);
  } else if (op.kind === 'mark-stale') {
    for (const { file } of op.files) loseProof(feed, file);
  } else if (attempt !== undefined) {
    for (const path of pathsOf(attempt.changes)) feed.silentPaths.set(path, attempt.delivered);
  }
}

/** `deps.write`, each op's answer, or that none came, noted in `feed`. */
export function notedWrite(
  deps: Pick<WatchDeps, 'write' | 'now'>,
  feed: ViewFeed,
): (op: WriteOp, attempt?: Attempt) => Promise<WriteReceipt> {
  return async (op, attempt) => {
    let isAnswered = false;
    try {
      return await deps.write(op, (receipt) => {
        isAnswered = true;
        noteAnswer(feed, op, receipt, deps.now(), attempt);
      });
    } catch (error) {
      if (!isAnswered) noteSilence(feed, op, attempt);
      throw error;
    }
  };
}

/**
 * The saved paths `writes` came of: those a batch names, and for a drain step's write the origins of its stale
 * file.
 */
export function originsOf(
  writes: readonly AnsweredWrite[],
  staleOrigins: WatchState['staleOrigins'],
): Set<WorkspacePath> {
  return new Set(
    writes.flatMap((write) => {
      if (write.delivered !== undefined) return pathsOf(write.delivered.changes);
      return write.kind === 'code' ? [...(staleOrigins.get(write.op.file) ?? [])] : [];
    }),
  );
}

/**
 * The deltas of `writes`, in order, so that a host that folds them holds what the store holds. A filesystem
 * op gives one per change, in `changes` order, but none for a deletion of what no host was told of (C-SINK
 * INV-3); a code op one, with what its own receipt swept. Advances the graph seq, and `held` and `heldCode`
 * to what the hosts then hold.
 */
export function tellViews(
  { languageOf }: Pick<WatchDeps, 'languageOf'>,
  state: WatchState,
  writes: readonly AnsweredWrite[],
): GraphDelta[] {
  const { feed, held, heldCode } = state;
  const deltas: GraphDelta[] = [];
  const nextSeq = (): number => state.graphSeq + (feed.owesReread ? 2 : 1);
  const push = (delta: GraphDelta): void => {
    deltas.push(delta);
    state.graphSeq = delta.seq;
    feed.owesReread = false;
  };
  for (const write of writes) {
    if (write.kind === 'filesystem') {
      for (const change of write.changes) {
        for (const delta of toBatchDeltas([change], languageOf, held, nextSeq())) {
          if (change.kind !== 'deleted' || delta.removedNodeIds.length > 0) push(delta);
        }
      }
      continue;
    }
    const { op, receipt } = write;
    const { removedSymbolIds, removedPackageIds } = receipt;
    const removed = heldCode.idsOf(op.file);
    const delta = toCodeDelta(op, removed, nextSeq(), removedSymbolIds, removedPackageIds);
    if (delta !== undefined) push(delta);
    if (op.kind === 'delete-file') heldCode.forget(op.file);
    // "Unchanged": the rows before `op` may be there still, if they had its revision. To remove both is safe.
    else
      heldCode.hold(op.file, [
        ...new Set([...(receipt.applied ? [] : removed), ...fileOwnedIds(op)]),
      ]);
  }
  return deltas;
}
