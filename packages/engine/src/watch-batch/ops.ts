// One batch's store ops and the GraphDeltas built from them: pure functions of the batch's changes
// and of what the watch holds. `../watch` re-exports the public ones.

import {
  isWorkspacePath,
  makeNodeId,
  WORKSPACE_ROOT,
  type GraphDelta,
  type GraphEdge,
  type GraphNode,
  type WorkspacePath,
} from '@cpg/model';
import type { EdgeRow, NodeRow, WriteOp, WriteReceipt } from '@cpg/store';
import type { NormalizedChange } from '@cpg/watch';
import type { ReplaceFileOp } from '../code-tier';
import { filesystemTier } from '../walker/filesystem-tier';
import type { WalkedDirectory, WalkedFile } from '../walker/walker';
import type { HeldCode, HeldPaths } from './held';

/** The DIRECTORY a path sits in; `'.'` for a top-level one. */
export function parentOf(path: WorkspacePath): WorkspacePath {
  const slash = path.lastIndexOf('/');
  if (slash === -1) return WORKSPACE_ROOT;
  const parent = path.slice(0, slash);
  return isWorkspacePath(parent) ? parent : WORKSPACE_ROOT;
}

/**
 * One batch's changes as ONE merge-filesystem op (decision 62), with filesystemTier's row shapes:
 * - a created or changed file: a FILE row `{ path, name, language, content_hash, revision_id }`
 *   (`language` from `languageOf`, else null; both hashes the change's `revision_id`), plus a
 *   HAS_ENTRY link from its parent DIRECTORY (`'.'` for a top-level path);
 * - a created or changed directory: a DIRECTORY row `{ path, name, status: 'ready' }` plus its link;
 * - a deleted path: a removal of `path` (a directory removes its subtree in the store);
 * - a moved: a removal of `fromPath`, plus the row and link at `path` for its entry.
 * Node ids derive from the path, so a move is a remove and an add (C-WATCH OQ-8); `moves` is
 * always `[]`. Order within the op carries no meaning: the store applies removals first. A file
 * change with no `revision_id` throws (C-WATCH INV-26: the session mints one for every file it
 * delivers).
 */
export function toBatchOp(
  changes: readonly NormalizedChange[],
  languageOf: (path: string) => string | undefined,
): WriteOp {
  // REAL
  const walkedFiles: WalkedFile[] = [];
  const walkedDirs: WalkedDirectory[] = [];
  const links: EdgeRow[] = [];
  const removals: WorkspacePath[] = [];

  for (const change of changes) {
    if (change.kind === 'deleted') {
      removals.push(change.path);
      continue;
    }
    if (change.kind === 'moved' && change.fromPath !== undefined) {
      removals.push(change.fromPath);
    }
    const parent = parentOf(change.path);
    const isDirectory = change.entry === 'directory';
    links.push({
      type: 'HAS_ENTRY',
      fromLabel: 'DIRECTORY',
      fromKey: parent,
      toLabel: isDirectory ? 'DIRECTORY' : 'FILE',
      toKey: change.path,
      properties: {},
    });
    if (isDirectory) {
      walkedDirs.push({ path: change.path, parent });
    } else {
      if (change.revision_id === undefined) {
        throw new Error(`file change missing revision_id: ${change.path}`);
      }
      walkedFiles.push({
        path: change.path,
        parent,
        language: languageOf(change.path) ?? null,
        sizeBytes: change.sizeBytes ?? 0,
        revision_id: change.revision_id,
      });
    }
  }

  const tier = filesystemTier({ files: walkedFiles, directories: walkedDirs });
  const directories: NodeRow[] = [];
  const files: NodeRow[] = [];
  for (const node of tier.nodes) {
    const path = node.data?.['path'];
    if (typeof path !== 'string') continue;
    if (node.type === 'DIRECTORY') {
      directories.push({ label: 'DIRECTORY', key: path, properties: { ...node.data } });
    } else if (node.type === 'FILE') {
      files.push({ label: 'FILE', key: path, properties: { ...node.data } });
    }
  }

  return { kind: 'merge-filesystem', directories, files, links, moves: [], removals };
}

function nodeIdFor(label: NodeRow['label'], key: string): string {
  if (!isWorkspacePath(key)) {
    throw new Error(`invalid ${label} key: ${key}`);
  }
  return makeNodeId({ form: label === 'DIRECTORY' ? 'directory' : 'file', path: key });
}

function cloneProperty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneProperty);
  if (typeof value === 'object' && value !== null) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneProperty(entry);
    }
    return copy;
  }
  return value;
}

function pruneProperties(properties: NodeRow['properties']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) {
      out[key] = cloneProperty(value);
    }
  }
  return out;
}

function endpointId(label: NodeRow['label'], key: string): string {
  return label === 'FILE' || label === 'DIRECTORY' ? nodeIdFor(label, key) : key;
}

function rowToNode(row: NodeRow): GraphNode {
  const data = pruneProperties(row.properties);
  const name = typeof data['name'] === 'string' ? data['name'] : undefined;
  return {
    id: nodeIdFor(row.label, row.key),
    type: row.label,
    ...(name !== undefined ? { name } : {}),
    data,
  };
}

/**
 * One GraphDelta per change, in `changes` order (controller decisions 81, 82), each from
 * `toBatchOp([change], languageOf)`, the op's rows for that change alone, so a delta is exactly what
 * the batch op writes for its path:
 * - `seq`: `firstSeq`, then one more for each later delta;
 * - `file`: the change's `path` (a move's delta belongs to the new path); `producer: 'filesystem'`;
 * - `revision_id`: the change's, or `''` when it has none (a deletion, a directory);
 * - `addedNodes`: the op's DIRECTORY and FILE rows as the store holds them: `{ id: makeNodeId(the
 *   row's form and key), type: the label, name: properties.name, data: the properties without the
 *   null or undefined ones }` (the store prunes them);
 * - `addedEdges`: the op's HAS_ENTRY link as `{ source, target, type: 'HAS_ENTRY' }` (no `data`),
 *   so a new file or folder arrives attached to its parent; none for a `changed` file, whose link
 *   the store already holds (S26-1: applyGraphDelta concatenates edges, stop-list 50, so re-sending
 *   it would add one duplicate per save to every host's payload);
 * - `removedNodeIds`: `held.removedBy` of the op's removal (`path` for a deleted, `fromPath` for a
 *   moved), read before the change advances `held`; none otherwise.
 * `held` is advanced by each change once its delta is built, so a later change in the same batch
 * sees the earlier ones. A file change with no `revision_id` throws, as toBatchOp does.
 */
export function toBatchDeltas(
  changes: readonly NormalizedChange[],
  languageOf: (path: string) => string | undefined,
  held: HeldPaths,
  firstSeq: number,
): readonly GraphDelta[] {
  // REAL
  const deltas: GraphDelta[] = [];
  let seq = firstSeq;
  for (const change of changes) {
    const op = toBatchOp([change], languageOf);
    if (op.kind !== 'merge-filesystem') continue;
    const addedNodes: GraphNode[] = [...op.directories.map(rowToNode), ...op.files.map(rowToNode)];
    const addedEdges: GraphEdge[] =
      change.kind === 'changed'
        ? []
        : op.links.map((link) => ({
            source: nodeIdFor(link.fromLabel, link.fromKey),
            target: nodeIdFor(link.toLabel, link.toKey),
            type: 'HAS_ENTRY',
          }));
    const removal = op.removals[0];
    const removedNodeIds = removal !== undefined ? held.removedBy(removal) : [];
    deltas.push({
      seq,
      file: change.path,
      revision_id: change.revision_id ?? '',
      producer: 'filesystem',
      addedNodes,
      addedEdges,
      removedNodeIds,
    });
    held.advance(change);
    seq += 1;
  }
  return deltas;
}

/** The delete-file arm of WriteOp. */
export type DeleteFileOp = Extract<WriteOp, { readonly kind: 'delete-file' }>;

/** One batch's code-tier writes (decision 102), as planCodeWrites lists them. */
export interface CodeWritePlan {
  /**
   * The delete-files: for each deleted change (its `path`) and each moved change (its `fromPath`),
   * in `changes` order, every file `held.filesAt` that path, in that order. A file is listed once per
   * batch: the first change that names it takes it. `change` is that change's index in `changes`.
   */
  readonly deletes: readonly { readonly change: number; readonly file: WorkspacePath }[];
  /**
   * The replace-files, in `changes` order: each created, changed or moved change whose `entry` is
   * `'file'`, which carries a `revision_id`, and whose `languageOf(path)` is a language `covers`
   * accepts. `change` is its index in `changes`; `language` is that language.
   */
  readonly replaces: readonly { readonly change: number; readonly language: string }[];
}

/** Lists one batch's code-tier writes (decision 102). Pure: `held` is read, never changed. */
export function planCodeWrites(
  changes: readonly NormalizedChange[],
  held: Pick<HeldCode, 'filesAt'>,
  languageOf: (path: string) => string | undefined,
  covers: (language: string | null) => boolean,
): CodeWritePlan {
  // REAL
  const deletes: { readonly change: number; readonly file: WorkspacePath }[] = [];
  const replaces: { readonly change: number; readonly language: string }[] = [];
  const seenDeletes = new Set<WorkspacePath>();

  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i];
    if (change === undefined) continue;
    const removePath =
      change.kind === 'deleted'
        ? change.path
        : change.kind === 'moved'
          ? change.fromPath
          : undefined;
    if (removePath !== undefined) {
      for (const file of held.filesAt(removePath)) {
        if (seenDeletes.has(file)) continue;
        seenDeletes.add(file);
        deletes.push({ change: i, file });
      }
    }
    if (
      (change.kind === 'created' || change.kind === 'changed' || change.kind === 'moved') &&
      change.entry === 'file' &&
      change.revision_id !== undefined
    ) {
      const language = languageOf(change.path);
      if (language !== undefined && covers(language)) {
        replaces.push({ change: i, language });
      }
    }
  }

  return { deletes, replaces };
}

/** What a code write's sweeps removed: its receipt's two lists (BMO-147; schema version 15). */
export type SweptIds = Pick<WriteReceipt, 'removedSymbolIds' | 'removedPackageIds'>;

/**
 * The code tier's GraphDelta for one code op the batch wrote (decision 102): `seq`, `file` = the
 * op's file, `producer: 'code'`, and
 * - `revision_id`: a replace-file's `revision_id`; `''` for a delete-file;
 * - `addedNodes` (replace-file only; `[]` for a delete-file): every node row of the op except the
 *   FILE row, in op order, as the store holds a node it creates: `{ id: the row's key, type: the
 *   label, name: properties.name when it is a string, data: the properties without the null or
 *   undefined ones }`. The FILE's code-owned half is not sent (S34-1: its `version` is the store's
 *   read-modify-write);
 * - `addedEdges` (replace-file only): every edge row, in op order, as `{ source, target, type, data }`:
 *   an endpoint is `makeNodeId` of its key for a FILE or DIRECTORY and its key otherwise; `data` is
 *   the properties without the null or undefined ones, left out when that is empty;
 * - `removedNodeIds`: `removed` as given (the ids HeldCode held for the file before the op; never a
 *   SYMBOL, C-MODEL I-15).
 * - `removedSymbolIds` (owner decision 2026-11-29, BMO-147): `swept` as given (the op's receipt's
 *   `removedSymbolIds`: the SYMBOLs the store's orphan sweep removed), present only when it is not
 *   empty. The store did not keep them, so `addedNodes` leaves out every node row whose key is in
 *   `swept`, and `addedEdges` every edge row with an endpoint id in `swept`.
 * - `removedPackageIds` (schema version 15, ND-17): `sweptPackages` (the receipt's
 *   `removedPackageIds`) by the same rule: present only when not empty, its rows and the edges
 *   ending on one left out.
 * Undefined when all four lists are empty (C-SINK INV-3: the all-empty delta is unrepresentable).
 * Pure: the op is not changed and the delta shares no array with it or with `swept`.
 */
export function toCodeDelta(
  op: ReplaceFileOp | DeleteFileOp,
  removed: readonly string[],
  seq: number,
  swept: readonly string[] = [],
  sweptPackages: readonly string[] = [],
): GraphDelta | undefined {
  // REAL
  const removedNodeIds = [...removed];
  const removedSymbolIds = swept.length > 0 ? [...swept] : undefined;
  const removedPackageIds = sweptPackages.length > 0 ? [...sweptPackages] : undefined;
  const sweptLists = {
    ...(removedSymbolIds === undefined ? {} : { removedSymbolIds }),
    ...(removedPackageIds === undefined ? {} : { removedPackageIds }),
  };
  const sweptNone = removedSymbolIds === undefined && removedPackageIds === undefined;
  if (op.kind === 'delete-file') {
    if (removedNodeIds.length === 0 && sweptNone) return undefined;
    return {
      seq,
      file: op.file,
      revision_id: '',
      producer: 'code',
      addedNodes: [],
      addedEdges: [],
      removedNodeIds,
      ...sweptLists,
    };
  }

  const sweptIds = new Set([...swept, ...sweptPackages]);
  const addedNodes: GraphNode[] = [];
  for (const row of op.nodes) {
    if (row.label === 'FILE' || sweptIds.has(row.key)) continue;
    const data = pruneProperties(row.properties);
    const name = typeof data['name'] === 'string' ? data['name'] : undefined;
    addedNodes.push({
      id: row.key,
      type: row.label,
      ...(name !== undefined ? { name } : {}),
      data,
    });
  }

  const addedEdges: GraphEdge[] = [];
  for (const edge of op.edges) {
    const source = endpointId(edge.fromLabel, edge.fromKey);
    const target = endpointId(edge.toLabel, edge.toKey);
    if (sweptIds.has(source) || sweptIds.has(target)) continue;
    const data = pruneProperties(edge.properties);
    addedEdges.push({
      source,
      target,
      type: edge.type,
      ...(Object.keys(data).length > 0 ? { data } : {}),
    });
  }

  if (
    addedNodes.length === 0 &&
    addedEdges.length === 0 &&
    removedNodeIds.length === 0 &&
    sweptNone
  ) {
    return undefined;
  }

  return {
    seq,
    file: op.file,
    revision_id: op.revision_id,
    producer: 'code',
    addedNodes,
    addedEdges,
    removedNodeIds,
    ...sweptLists,
  };
}
