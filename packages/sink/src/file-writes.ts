// The code tier's two writes on MemoryStore (C-STORE; controller decisions 97 and 98): replace-file
// and delete-file, each one statement over the shared graph. memory-graph-store.ts owns the cell,
// the per-file records and the audit log; this file makes the write to the graph and says nothing else.
// SEAT (BMO-153 part 1, controller decision 167): writeFileOp and sweepOrphanSymbols over the indexed
// graph. Today's pure versions over a GraphPayload are the oracle in ../test/oracle/file-writes.ts.

import type { AuditEntry, WriteOp, WriteReceipt } from '@cpg/store';
import type { IndexedGraph } from './indexed-graph';

export type FileWriteOp = Extract<WriteOp, { readonly kind: 'replace-file' | 'delete-file' }>;

/**
 * The code tier's record of one file. `seq` is the last replace-file / delete-file seq
 * (FileState.seq); `revision_id` is the revision the file's code nodes were written at, undefined
 * before the first replace-file and after a delete-file.
 */
export interface CodeTierFile {
  readonly seq: number;
  readonly revision_id: string | undefined;
}

export interface FileWriteResult {
  readonly file: CodeTierFile;
  readonly receipt: Omit<WriteReceipt, 'durationMs'>;
  /** Present when the write was applied (C-STORE INV-8); the store stamps `at`. */
  readonly audit?: Omit<AuditEntry, 'at'>;
}

/**
 * The orphan sweep (owner decision 2026-11-29, BMO-147; C-STORE INV-25), over `graph` as a write
 * has just left it and the ids that write touched.
 * - Only a node of type `SYMBOL` is ever removed. A candidate that is not the id of a SYMBOL in
 *   `graph` (a file-owned id, a TAG, a FILE, an id no node has) is ignored, and a SYMBOL that is not
 *   a candidate is never looked at: the sweep is local to the write, never a scan of the graph.
 * - A candidate SYMBOL that no edge of `graph` targets (an edge of any type, DEFINES included) is
 *   removed, with every edge whose source or target it is. Each SYMBOL that one of those edges
 *   targeted becomes a candidate in turn, so a chain of SYMBOL -> SYMBOL edges (ALIAS_OF) that only
 *   the removed SYMBOL reached goes whole. A SYMBOL that any surviving edge targets stays.
 * - The result is a function of the graph and the candidates alone: their order plays no part.
 * Removes what it takes from `graph`, every other node and edge keeping its place, and returns the
 * ids it removed sorted by code unit (`<`), each once. Changes nothing of `candidates`. It visits
 * the candidates, the SYMBOLs it removes and their edges (controller decision 167, BMO-153).
 */
export function sweepOrphanSymbols(graph: IndexedGraph, candidates: Iterable<string>): string[] {
  // SEAT (BMO-153 part 1)
  throw new Error(
    `SEAT: sweepOrphanSymbols(${String(graph.seq)}, ${typeof candidates}) lands with BMO-153 part 1`,
  );
}

/**
 * One replace-file or delete-file made to `graph` in place, given the file's record (`undefined`:
 * the code tier never wrote it, so its seq is -1). A throw is a StoreError, or the DataCloneError of
 * a property value `structuredClone` refuses, and changes nothing (INV-20): every check and every
 * clone runs before the graph changes, in the order below, so the first failing check names the
 * error.
 *
 * Cost (controller decision 167, BMO-153): the write visits `file`'s file-owned subgraph and the
 * edges incident to it, the op's rows and edge rows with the nodes they name, the outgoing edges of
 * each node outside that subgraph an edge row starts at, and the sweep's candidates and what it
 * removes; never every node or every edge of the graph.
 *
 * Order: `graph.payload()` then reads back what the pure write over a GraphPayload gave (master
 * 833e244, ../test/oracle/file-writes.ts). The deleted subgraph's nodes and edges leave their
 * places; a row whose id the graph still holds merges in that place (the FILE's included); every
 * other row's node goes to the end, in row order (a file-owned row is always one of them); an edge
 * row merges in place onto the first edge of its (source, type, target) the write keeps or has
 * added, else it goes to the end, in edge-row order; the sweep takes nodes and edges from their
 * places.
 *
 * Both ops:
 * - WRITE_SHAPE_VIOLATION unless `seq` is a non-negative safe integer and `file` a WorkspacePath
 *   other than `'.'`.
 * - `seq <= record.seq` is `applied: false`, `notApplied: { reason: 'stale-seq', current }` (INV-13).
 * - Not applied: every count 0, `statementCount` 1 (INV-3), no audit entry, the graph unchanged.
 * - The file-owned subgraph of `file` is every node whose `data.file` is `file` and whose label is a
 *   file-owned one (or not in the schema), with every edge incident to one of them. FILE, SYMBOL,
 *   TAG, DIRECTORY, COMMUNITY and META_DATA nodes are never in it (INV-12, C-MODEL I-15).
 * - Applied: `statementCount` 1 and one audit entry `{ scope: { kind: 'file', file }, nodesDeleted,
 *   calledBy: op.kind }`. The graph's `seq` (the GraphSink half's) is never moved.
 * - The orphan sweep (owner decision 2026-11-29, BMO-147, superseding decision 104; C-STORE INV-25)
 *   ends every applied write, inside the same statement: `sweepOrphanSymbols` over the graph the
 *   write produced, its candidates every endpoint of an edge the write removed (the edges incident
 *   to the deleted file-owned subgraph, whichever end is the file's) and, for a replace-file, the key
 *   of each of the op's SYMBOL rows. When it removed any id, the receipt's `removedSymbolIds` is its
 *   result (absent otherwise), and the receipt's and the audit entry's `nodesDeleted` count them on
 *   top of the subgraph's nodes: a SYMBOL row this op merged and the sweep removed counts too (the
 *   op wrote it and the statement deleted it). A write that is not applied, or that throws, sweeps
 *   nothing.
 *
 * replace-file:
 * - `revision_id` equal to the record's AND resolve output equal to the stored one is `applied:
 *   false`, `notApplied: { reason: 'revision-unchanged', revision_id }`; the record's seq still
 *   becomes `seq`. Checked after stale-seq. An op whose revision is unchanged but whose resolve
 *   output differs is written like any other (controller decision 138, amending C-STORE F-1). The
 *   resolve output is the resolve edges and the resolution carrier (decisions 148, 155). The resolve
 *   edges are the edges of type CALLS, IMPORTS and INHERITS_FROM: on the stored side every edge of
 *   the graph of one of those types whose source is a node of `file`'s file-owned subgraph (an edge
 *   from another file's node into this file's SYMBOL is that file's, never this one's); on the op
 *   side every edge row of one of those types, its endpoints by key as the write takes them (a FILE
 *   or DIRECTORY key through its node id). Each side is a map from (source, type, target) to data,
 *   built in order, the data null-pruned (as INV-11 prunes) and merged over the data an earlier edge
 *   of that triple gave (as the write merges an edge). The two are equal when they hold the same
 *   triples and, per triple, the same data: the same keys with JSON-equal values, key order aside.
 *   The carrier is the properties `resolution_status`, `resolution_reason` and `target_module`: on
 *   the stored side, of each node of `file`'s file-owned subgraph; on the op side, of each row of a
 *   file-owned label, by its key. Each side is a map from node id to the null-pruned record of the
 *   carrier properties it holds, a node holding none left out; the two are equal when they hold the
 *   same ids and, per id, JSON-equal records. Every other node property, and edges of other types,
 *   play no part.
 * - WRITE_SHAPE_VIOLATION when the graph holds no FILE for `file` (merge-filesystem writes it first).
 * - Rows. An unknown label, or two rows with one label and key, is WRITE_SHAPE_VIOLATION. A
 *   file-owned row is created: its key must start with the FILE's id and `:` and its `file` property
 *   must be `file`, else OWNERSHIP_VIOLATION; so is a key held by a node outside the file-owned
 *   subgraph. An identity row (SYMBOL, TAG) is merged on its key, whose property must equal the row
 *   key (else WRITE_SHAPE_VIOLATION). A FILE row must be `file`'s and name only FILE's code-owned
 *   properties (DQ-01), else OWNERSHIP_VIOLATION; it merges onto the FILE. Any other label
 *   (DIRECTORY, COMMUNITY, META_DATA) is OWNERSHIP_VIOLATION (INV-10).
 * - Merges prune null and undefined first and never remove a property (INV-11).
 * - The statement: delete the file-owned subgraph, create and merge the rows, then set the FILE's
 *   `status` to `'ready'` and its `version` to the prior version + 1 (1 when it had none).
 * - Edges. An unknown type is WRITE_SHAPE_VIOLATION; an overlay type is OWNERSHIP_VIOLATION
 *   (INV-10). Each endpoint must be a node of that label and key after the rows are
 *   written (else WRITE_SHAPE_VIOLATION, dangling) and must be a row of this op, an identity node,
 *   or `file`'s FILE (else OWNERSHIP_VIOLATION: cross-file travels through SYMBOL only, L-03). Each
 *   edge is merged on (source, type, target), its properties null-pruned.
 * - Receipt: `nodesWritten` = rows, `edgesWritten` = edge rows, `nodesDeleted` = the subgraph's
 *   nodes. The record becomes `{ seq, revision_id }`.
 *
 * delete-file deletes the file-owned subgraph, then sweeps (the FILE keeps every property; a SYMBOL
 * the file minted stays while another file's edge still targets it, so identity-invariants reports
 * that edge, BMO-50 line 3). It needs no FILE. Receipt: `nodesWritten` 0, `edgesWritten` 0. The
 * record becomes `{ seq, revision_id: undefined }`.
 */
export function writeFileOp(
  graph: IndexedGraph,
  op: FileWriteOp,
  record: CodeTierFile | undefined,
): FileWriteResult {
  // SEAT (BMO-153 part 1)
  throw new Error(
    `SEAT: writeFileOp(${String(graph.seq)}, ${op.kind}, ${String(record?.seq)}) lands with BMO-153 part 1`,
  );
}
