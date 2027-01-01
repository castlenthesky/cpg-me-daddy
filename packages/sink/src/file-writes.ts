// The code tier's two writes on MemoryStore (C-STORE; controller decisions 97 and 98): replace-file
// and delete-file, each one statement over the shared graph. memory-graph-store.ts owns the cell,
// the per-file records and the audit log; this file makes the write to the graph and says nothing else.
// REAL (BMO-153 part 1, controller decision 167): writeFileOp and sweepOrphanSymbols over the indexed
// graph. The pure versions over a GraphPayload are the oracle in ../test/oracle/file-writes.ts.

import type {
  EdgeTypeSpec,
  GraphEdge,
  GraphNode,
  NodeLabel,
  NodeLabelSpec,
  WorkspacePath,
} from '@cpg/model';
import {
  EDGE_TYPES,
  isRecord,
  isWorkspacePath,
  makeNodeId,
  NODE_LABELS,
  WORKSPACE_ROOT,
} from '@cpg/model';
import type { AuditEntry, EdgeRow, NodeRow, Properties, WriteOp, WriteReceipt } from '@cpg/store';
import { storeError } from '@cpg/store';
import { fileOwnerOf, type EdgeSlot, type IndexedGraph } from './indexed-graph';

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

const NODE_SPEC_BY_LABEL: ReadonlyMap<string, NodeLabelSpec> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabelSpec] => [spec.label, spec]),
);
const EDGE_SPEC_BY_TYPE: ReadonlyMap<string, EdgeTypeSpec> = new Map(
  EDGE_TYPES.map((spec): [string, EdgeTypeSpec] => [spec.type, spec]),
);
const IDENTITY_LABELS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.ownership === 'identity').map((spec) => spec.label),
);
const FILE_CODE_OWNED_PROPS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.label === 'FILE').flatMap((spec) =>
    spec.properties.filter((prop) => prop.owner === 'code').map((prop) => prop.name),
  ),
);
const RESOLVE_EDGE_TYPES: ReadonlySet<string> = new Set([
  'CALLS',
  'REFERENCES',
  'USES_TYPE',
  'IMPORTS',
  'INHERITS_FROM',
  'LOADS',
  // Schema version 15 (ND-17): a manifest's edges change with the workspace (a REQUIRES link), and
  // IMPORTS_PACKAGE with the resolve pass, while the file's bytes stay the same.
  'DECLARES_PACKAGE',
  'REQUIRES',
  'IMPORTS_PACKAGE',
]);
/** The resolution carrier (controller decisions 148, 155): the node properties the resolve pass writes. */
const RESOLVE_NODE_PROPERTIES: readonly string[] = [
  'resolution_status',
  'resolution_reason',
  'target_module',
  'target_symbol',
  'base_resolution_status',
  'base_resolution_reason',
  'base_target_symbol',
  'base_target_module',
];

/** The carrier properties `properties` holds, null-pruned; undefined when it holds none. */
function carrierOf(properties: Properties): Record<string, unknown> | undefined {
  let out: Record<string, unknown> | undefined;
  for (const name of RESOLVE_NODE_PROPERTIES) {
    const value = properties[name];
    if (value === null || value === undefined) continue;
    out ??= {};
    out[name] = value;
  }
  return out;
}

interface ValidatedRow {
  readonly row: NodeRow;
  readonly id: string;
  readonly kind: 'file-owned' | 'identity' | 'file';
}

function isPrimitive(value: unknown): boolean {
  const kind = typeof value;
  return kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'bigint';
}

function pruneAndClone(properties: Properties): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === null || value === undefined) continue;
    // A primitive is its own copy, and a list of them needs a new list only; anything else (an object, a
    // symbol, a function) still goes through structuredClone, so INV-20's DataCloneError still fires.
    if (isPrimitive(value)) out[key] = value;
    else if (Array.isArray(value) && value.every(isPrimitive)) out[key] = [...value];
    else out[key] = structuredClone(value);
  }
  return out;
}

function idOf(label: NodeLabel, key: string): string {
  if (label !== 'DIRECTORY' && label !== 'FILE') return key;
  if (!isWorkspacePath(key) || (label === 'FILE' && key === WORKSPACE_ROOT)) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid ${label} key: ${key}`);
  }
  return makeNodeId({ form: label === 'DIRECTORY' ? 'directory' : 'file', path: key });
}

/**
 * An edge's store identity (controller decision 250): (source, type, target) plus the values of the
 * type's declared identity properties, read from `data`; a type that declares none keys exactly as
 * (source, type, target) always has.
 */
function edgeKey(
  source: string,
  type: string | undefined,
  target: string,
  data: Readonly<Record<string, unknown>> | undefined,
): string {
  const names =
    (type === undefined ? undefined : EDGE_SPEC_BY_TYPE.get(type))?.identityProperties ?? [];
  if (names.length === 0) return JSON.stringify([source, type, target]);
  return JSON.stringify([source, type, target, ...names.map((name) => data?.[name] ?? null)]);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!jsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.hasOwn(b, key) || !jsonEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function resolveOutputEqual(
  graph: IndexedGraph,
  file: string,
  edgeRows: readonly EdgeRow[],
  nodeRows: readonly NodeRow[],
): boolean {
  const ownedIds = new Set(graph.fileOwnedIds(file));

  const stored = new Map<string, Record<string, unknown>>();
  for (const id of ownedIds) {
    for (const { edge } of graph.outEdges(id)) {
      if (edge.type === undefined || !RESOLVE_EDGE_TYPES.has(edge.type)) continue;
      const key = edgeKey(edge.source, edge.type, edge.target, edge.data);
      const pruned = edge.data !== undefined ? pruneAndClone(edge.data) : {};
      const existing = stored.get(key);
      stored.set(key, existing !== undefined ? { ...existing, ...pruned } : pruned);
    }
  }

  const incoming = new Map<string, Record<string, unknown>>();
  for (const edgeRow of edgeRows) {
    if (!RESOLVE_EDGE_TYPES.has(edgeRow.type)) continue;
    const source = idOf(edgeRow.fromLabel, edgeRow.fromKey);
    const target = idOf(edgeRow.toLabel, edgeRow.toKey);
    const key = edgeKey(source, edgeRow.type, target, edgeRow.properties);
    const pruned = pruneAndClone(edgeRow.properties);
    const existing = incoming.get(key);
    incoming.set(key, existing !== undefined ? { ...existing, ...pruned } : pruned);
  }

  if (stored.size !== incoming.size) return false;
  for (const [key, storedData] of stored) {
    const incomingData = incoming.get(key);
    if (incomingData === undefined || !jsonEqual(storedData, incomingData)) return false;
  }

  const storedCarrier = new Map<string, Record<string, unknown>>();
  for (const id of ownedIds) {
    for (const node of graph.copies(id)) {
      if (node.data === undefined) continue;
      const carrier = carrierOf(node.data);
      if (carrier !== undefined) storedCarrier.set(id, carrier);
    }
  }
  const incomingCarrier = new Map<string, Record<string, unknown>>();
  for (const row of nodeRows) {
    if (NODE_SPEC_BY_LABEL.get(row.label)?.ownership !== 'file-owned') continue;
    const carrier = carrierOf(row.properties);
    if (carrier !== undefined) incomingCarrier.set(row.key, carrier);
  }
  if (storedCarrier.size !== incomingCarrier.size) return false;
  for (const [id, carrier] of storedCarrier) {
    const other = incomingCarrier.get(id);
    if (other === undefined || !jsonEqual(carrier, other)) return false;
  }
  return true;
}

/**
 * The orphan sweep (owner decision 2026-11-29, BMO-147; C-STORE INV-25 as amended by BMO-158,
 * controller decision 196), over `graph` as a write has just left it and the ids that write
 * touched.
 * - Only a SYMBOL (an id with a node copy of type `SYMBOL`) is ever removed. A candidate that is
 *   no SYMBOL in `graph` (a file-owned id, a TAG, a FILE, an id no node has) is ignored, and a
 *   SYMBOL outside the reach of the candidates is never looked at: the sweep is local to the
 *   write, never a scan of the graph and never reads an in-edge list.
 * - D is the candidate SYMBOLs and every SYMBOL targeted by an edge (of any type, untyped
 *   included) from a SYMBOL of D, to a fixpoint. A root is a SYMBOL of D with an edge in from
 *   outside D (a node that is no SYMBOL, a SYMBOL not in D, or an id no node has), detected by
 *   comparing `inDegree` against the edges from D into it. Live is the roots and every SYMBOL of D
 *   they reach over out-edges, to a fixpoint. R = D minus Live is removed (every copy of each id,
 *   with every edge whose source or target it is), so a dead cycle or self-loop goes whole while a
 *   cycle a live reference reaches stays.
 * - The result is a function of the graph and the candidates alone: their order plays no part.
 * Removes R from `graph` in place via `removeIds`, every other node and edge keeping its place,
 * and returns R sorted by code unit (`<`), each id once. Changes nothing of `candidates`. Linear
 * in D and the edges out of D: visits only the candidates, D, and their out-edges (controller
 * decision 167, BMO-153).
 */
export function sweepOrphanSymbols(graph: IndexedGraph, candidates: Iterable<string>): string[] {
  // REAL
  const isSymbol = (id: string): boolean => graph.copies(id).some((node) => node.type === 'SYMBOL');

  const reach = new Set<string>();
  for (const id of candidates) {
    if (!reach.has(id) && isSymbol(id)) reach.add(id);
  }

  const inside = new Map<string, number>();
  for (const id of reach) {
    for (const slot of graph.outEdges(id)) {
      const { target } = slot.edge;
      if (!reach.has(target)) {
        if (!isSymbol(target)) continue;
        reach.add(target);
      }
      inside.set(target, (inside.get(target) ?? 0) + 1);
    }
  }

  const live = new Set<string>();
  for (const id of reach) {
    if (graph.inDegree(id) > (inside.get(id) ?? 0)) live.add(id);
  }
  for (const id of live) {
    for (const slot of graph.outEdges(id)) {
      const { target } = slot.edge;
      if (reach.has(target)) live.add(target);
    }
  }

  const removed: string[] = [];
  for (const id of reach) {
    if (!live.has(id)) removed.push(id);
  }
  if (removed.length > 0) graph.removeIds(removed);
  return removed.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The PACKAGE sweep (schema version 15, ND-17; C-STORE INV-25 as amended): over `graph` as a write
 * has just left it, removes each candidate that is a PACKAGE (an id with a node copy of type
 * `PACKAGE`) with no incoming edge, every copy and every edge it starts (none in the schema), and
 * returns the removed ids sorted by code unit, each once. No edge leaves a PACKAGE, so no fixpoint:
 * a PACKAGE's liveness is its own in-degree. Visits only the candidates.
 */
function sweepOrphanPackages(graph: IndexedGraph, candidates: Iterable<string>): string[] {
  // REAL
  const removed = new Set<string>();
  for (const id of candidates) {
    if (removed.has(id) || graph.inDegree(id) > 0) continue;
    if (graph.copies(id).some((node) => node.type === 'PACKAGE')) removed.add(id);
  }
  if (removed.size > 0) graph.removeIds([...removed]);
  return [...removed].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** `nodesDeleted` plus both sweeps, and each sweep's list only when it removed any. */
function sweptRemoval(
  fileOwnedDeleted: number,
  removed: readonly string[],
  packages: readonly string[],
): {
  readonly nodesDeleted: number;
  readonly removedSymbolIds?: readonly string[];
  readonly removedPackageIds?: readonly string[];
} {
  return {
    nodesDeleted: fileOwnedDeleted + removed.length + packages.length,
    ...(removed.length > 0 ? { removedSymbolIds: removed } : {}),
    ...(packages.length > 0 ? { removedPackageIds: packages } : {}),
  };
}

function notAppliedResult(
  file: CodeTierFile,
  notApplied: NonNullable<WriteReceipt['notApplied']>,
): FileWriteResult {
  return {
    file,
    receipt: {
      applied: false,
      notApplied,
      nodesWritten: 0,
      edgesWritten: 0,
      nodesDeleted: 0,
      statementCount: 1,
    },
  };
}

function validateRows(
  rows: readonly NodeRow[],
  file: string,
  fileNodeId: string,
): readonly ValidatedRow[] {
  const prefix = `${fileNodeId}:`;
  const seen = new Set<string>();
  const validated: ValidatedRow[] = [];

  for (const row of rows) {
    const spec = NODE_SPEC_BY_LABEL.get(row.label);
    if (spec === undefined) {
      throw storeError('WRITE_SHAPE_VIOLATION', `unknown node label: ${row.label}`);
    }
    const rowKey = JSON.stringify([row.label, row.key]);
    if (seen.has(rowKey)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `duplicate node row: ${row.label} ${row.key}`);
    }
    seen.add(rowKey);

    if (spec.ownership === 'file-owned') {
      if (!row.key.startsWith(prefix) || row.properties['file'] !== file) {
        throw storeError(
          'OWNERSHIP_VIOLATION',
          `file-owned row ${row.label} ${row.key} does not belong to ${file}`,
        );
      }
      validated.push({ row, id: row.key, kind: 'file-owned' });
    } else if (spec.ownership === 'identity') {
      if (!spec.key.every((keyProp) => row.properties[keyProp] === row.key)) {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `identity row ${row.label} key mismatch: ${row.key}`,
        );
      }
      validated.push({ row, id: row.key, kind: 'identity' });
    } else if (spec.label === 'FILE') {
      if (row.key !== file) {
        throw storeError('OWNERSHIP_VIOLATION', `FILE row ${row.key} does not match ${file}`);
      }
      for (const prop of Object.keys(row.properties)) {
        if (!FILE_CODE_OWNED_PROPS.has(prop)) {
          throw storeError(
            'OWNERSHIP_VIOLATION',
            `FILE row may only name code-owned properties, got ${prop}`,
          );
        }
      }
      validated.push({ row, id: fileNodeId, kind: 'file' });
    } else {
      throw storeError('OWNERSHIP_VIOLATION', `disallowed row label in replace-file: ${row.label}`);
    }
  }

  return validated;
}

function isAllowedEndpoint(
  id: string,
  label: NodeLabel,
  opRowIds: ReadonlySet<string>,
  fileNodeId: string,
): boolean {
  return opRowIds.has(id) || id === fileNodeId || IDENTITY_LABELS.has(label);
}

interface PlannedEdge {
  readonly slot: EdgeSlot | undefined;
  readonly edge: GraphEdge;
}

function planEdges(
  graph: IndexedGraph,
  owned: ReadonlySet<string>,
  edgeRows: readonly EdgeRow[],
  held: (id: string) => GraphNode | undefined,
  opRowIds: ReadonlySet<string>,
  fileNodeId: string,
): ReadonlyMap<string, PlannedEdge> {
  // An edge merges onto the first edge with its identity: (source, type, target) and its type's
  // identity property values (controller decision 250). Duplicates elsewhere in the graph (the
  // GraphSink half concatenates) stay as they are, since they are other files' (INV-12).
  const planned = new Map<string, PlannedEdge>();
  const keptBySource = new Map<string, Map<string, EdgeSlot>>();
  const firstKeptSlot = (source: string, target: string, key: string): EdgeSlot | undefined => {
    if (owned.has(source) || owned.has(target)) return undefined;
    let byKey = keptBySource.get(source);
    if (byKey === undefined) {
      byKey = new Map<string, EdgeSlot>();
      for (const slot of graph.outEdges(source)) {
        const existingKey = edgeKey(
          slot.edge.source,
          slot.edge.type,
          slot.edge.target,
          slot.edge.data,
        );
        if (!byKey.has(existingKey)) byKey.set(existingKey, slot);
      }
      keptBySource.set(source, byKey);
    }
    return byKey.get(key);
  };

  for (const edgeRow of edgeRows) {
    const spec = EDGE_SPEC_BY_TYPE.get(edgeRow.type);
    if (spec === undefined) {
      throw storeError('WRITE_SHAPE_VIOLATION', `unknown edge type: ${edgeRow.type}`);
    }
    if (spec.ownership !== 'file-owned' && spec.ownership !== 'identity') {
      throw storeError(
        'OWNERSHIP_VIOLATION',
        `disallowed edge type in replace-file: ${edgeRow.type}`,
      );
    }

    const source = idOf(edgeRow.fromLabel, edgeRow.fromKey);
    const target = idOf(edgeRow.toLabel, edgeRow.toKey);
    const fromNode = held(source);
    const toNode = held(target);
    if (
      fromNode === undefined ||
      fromNode.type !== edgeRow.fromLabel ||
      toNode === undefined ||
      toNode.type !== edgeRow.toLabel
    ) {
      throw storeError(
        'WRITE_SHAPE_VIOLATION',
        `dangling edge ${edgeRow.fromLabel}(${edgeRow.fromKey}) -[${edgeRow.type}]-> ${edgeRow.toLabel}(${edgeRow.toKey})`,
      );
    }

    if (
      !isAllowedEndpoint(source, edgeRow.fromLabel, opRowIds, fileNodeId) ||
      !isAllowedEndpoint(target, edgeRow.toLabel, opRowIds, fileNodeId)
    ) {
      throw storeError(
        'OWNERSHIP_VIOLATION',
        `edge endpoint outside file scope: ${edgeRow.fromLabel}(${edgeRow.fromKey}) -[${edgeRow.type}]-> ${edgeRow.toLabel}(${edgeRow.toKey})`,
      );
    }

    for (const name of spec.identityProperties ?? []) {
      if (edgeRow.properties[name] === undefined || edgeRow.properties[name] === null) {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `edge ${edgeRow.fromLabel}(${edgeRow.fromKey}) -[${edgeRow.type}]-> ${edgeRow.toLabel}(${edgeRow.toKey}) has no ${name}`,
        );
      }
    }

    const pruned = pruneAndClone(edgeRow.properties);
    const key = edgeKey(source, edgeRow.type, target, edgeRow.properties);
    const prev = planned.get(key);
    const slot = prev !== undefined ? prev.slot : firstKeptSlot(source, target, key);
    const existing = prev !== undefined ? prev.edge : slot?.edge;
    const data = existing?.data !== undefined ? { ...existing.data, ...pruned } : pruned;
    const next: GraphEdge = {
      source,
      target,
      type: edgeRow.type,
      ...(Object.keys(data).length > 0 ? { data } : {}),
    };
    planned.set(key, { slot, edge: next });
  }

  return planned;
}

/**
 * Whether the stored FILE's status, error_reason and syntax_error are what the write would leave
 * (INV-26; syntax_error by L5f, decision 328b), and its extract_build is the op's (C-STORE INV-30:
 * a FILE with none, or an op whose build is not a non-empty string, never matches).
 */
function storedOutcomeMatches(
  graph: IndexedGraph,
  file: WorkspacePath,
  isErrorOp: boolean,
  opReason: string | undefined,
  opSyntaxError: string | undefined,
  opBuild: string,
): boolean {
  const stored = graph
    .copies(makeNodeId({ form: 'file', path: file }))
    .find((node) => node.type === 'FILE');
  if (typeof opBuild !== 'string' || opBuild === '') return false;
  if (stored?.data?.['extract_build'] !== opBuild) return false;
  if (stored?.data?.['status'] === 'stale') return false;
  if ((stored?.data?.['status'] === 'error') !== isErrorOp) return false;
  const storedReason = stored?.data?.['error_reason'];
  if (
    (storedReason === undefined || storedReason === null ? undefined : storedReason) !== opReason
  ) {
    return false;
  }
  const storedSyntax = stored?.data?.['syntax_error'];
  return (
    (storedSyntax === undefined || storedSyntax === null ? undefined : storedSyntax) ===
    opSyntaxError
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
 *   of each of the op's SYMBOL rows. Then `sweepOrphanPackages` over the same ends and the op's
 *   PACKAGE rows (schema version 15), its result the receipt's `removedPackageIds` likewise, counted
 *   in `nodesDeleted` too. When it removed any id, the receipt's `removedSymbolIds` is its
 *   result (absent otherwise), and the receipt's and the audit entry's `nodesDeleted` count them on
 *   top of the subgraph's nodes: a SYMBOL row this op merged and the sweep removed counts too (the
 *   op wrote it and the statement deleted it). A write that is not applied, or that throws, sweeps
 *   nothing.
 *
 * replace-file:
 * - `revision_id` equal to the record's AND resolve output equal to the stored one is `applied:
 *   false`, `notApplied: { reason: 'revision-unchanged', revision_id }`; the record's seq still
 *   becomes `seq`. Checked after stale-seq. It also needs the stored FILE to be as the write would
 *   leave it (C-STORE INV-26): status `'error'` exactly when the op is an error replace-file, and an
 *   error_reason equal to the op's FILE row's (absent on both sides counts as equal; a non-error
 *   op's is absent), and a syntax_error equal to the op's FILE row's (L5f, decision 328b: absent and
 *   null both count as absent; an error op's is absent), and an extract_build equal to the op's
 *   `build` (C-STORE INV-30: a FILE with none never matches, so a FILE another extraction build
 *   wrote is always written). A stored status of `'stale'` is never what a write leaves (C-STORE INV-26 as
 *   amended by controller decision 264), so a replace-file over a stale FILE is always written. An
 *   op whose revision is unchanged but whose resolve output differs is written like any other
 *   (controller decision 138, amending C-STORE F-1). The resolve output is the resolve edges and
 *   the resolution carrier (decisions 148, 155). The resolve edges are the edges of type CALLS,
 *   IMPORTS, LOADS (BMO-204) and INHERITS_FROM: on the stored side every edge of the graph of one
 *   of those types whose source is a node of `file`'s file-owned subgraph (an edge from another
 *   file's node into this file's SYMBOL is that file's, never this one's); on the op side every
 *   edge row of one of those types, its endpoints by key as the write takes them (a FILE or
 *   DIRECTORY key through its node id). Each side is a map from (source, type, target) to data,
 *   built in order, the data null-pruned (as INV-11 prunes) and merged over the data an earlier
 *   edge of that triple gave (as the write merges an edge). The two are equal when they hold the
 *   same triples and, per triple, the same data: the same keys with JSON-equal values, key order
 *   aside.
 *   The carrier is the properties `resolution_status`, `resolution_reason`, `target_module`,
 *   `target_symbol`, `base_resolution_status`, `base_resolution_reason`, `base_target_symbol` and
 *   `base_target_module` (decisions 148, 155, 272, 273): on
 *   the stored side, of each node of `file`'s file-owned subgraph; on the op side, of each row of a
 *   file-owned label, by its key. Each side is a map from node id to the null-pruned record of the
 *   carrier properties it holds, a node holding none left out; the two are equal when they hold the
 *   same ids and, per id, JSON-equal records. Every other node property, and edges of other types,
 *   play no part.
 * - WRITE_SHAPE_VIOLATION when the graph holds no FILE for `file` (merge-filesystem writes it first),
 *   then when the op's `build` is not a non-empty string (C-STORE INV-30, BMO-186).
 * - Rows. An unknown label, or two rows with one label and key, is WRITE_SHAPE_VIOLATION. A
 *   file-owned row is created: its key must start with the FILE's id and `:` and its `file` property
 *   must be `file`, else OWNERSHIP_VIOLATION; so is a key held by a node outside the file-owned
 *   subgraph. An identity row (SYMBOL, TAG) is merged on its key, whose property must equal the row
 *   key (else WRITE_SHAPE_VIOLATION). A FILE row must be `file`'s and name only FILE's code-owned
 *   properties (DQ-01), else OWNERSHIP_VIOLATION; it merges onto the FILE. Any other label
 *   (DIRECTORY, COMMUNITY, META_DATA) is OWNERSHIP_VIOLATION (INV-10).
 * - Merges prune null and undefined first and never remove a property (INV-11).
 * - The statement: delete the file-owned subgraph, create and merge the rows, then set the FILE's
 *   `status` to `'ready'` and its `version` to the prior version + 1 (1 when it had none), and
 *   remove its `error_reason` and its `stale_reason` whatever the FILE row names (INV-11's two
 *   exceptions; `stale_reason` by decision 264). Its `syntax_error` is left equal to the FILE row's
 *   and removed when the row names none (L5f, decision 328b: a fixed file is no longer damaged). Its
 *   `extract_build` is set to the op's `build`, an error replace-file's too (C-STORE INV-30).
 * - An ERROR replace-file (C-STORE INV-26, decisions 258, 259) is one whose FILE row names status
 *   `'error'`. Its rows must be that FILE row alone, naming only status and error_reason (a string
 *   or absent), and its edges none, else WRITE_SHAPE_VIOLATION, thrown where the other row checks
 *   throw. Applied, the statement deletes the file-owned subgraph and sweeps as above, then sets the
 *   FILE's `status` to `'error'`, its `error_reason` to the row's (removed when the row names none)
 *   and its `version` as above, and removes the FILE's other code-owned properties (interface_hash,
 *   indexed_at, loc, syntax_error (L5f), and stale_reason: an error FILE is never stale, decision
 *   264). Receipt and
 *   record as for any replace-file.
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
  // REAL
  if (!Number.isSafeInteger(op.seq) || op.seq < 0) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
  }
  if (!isWorkspacePath(op.file) || op.file === WORKSPACE_ROOT) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid file path: ${op.file}`);
  }

  if (record !== undefined && op.seq <= record.seq) {
    return notAppliedResult(record, { reason: 'stale-seq', current: record.seq });
  }

  if (op.kind === 'delete-file') {
    const { removed, ends } = graph.removeFileOwned(op.file);
    const removal = sweptRemoval(
      removed,
      sweepOrphanSymbols(graph, ends),
      sweepOrphanPackages(graph, ends),
    );
    return {
      file: { seq: op.seq, revision_id: undefined },
      receipt: {
        applied: true,
        nodesWritten: 0,
        edgesWritten: 0,
        statementCount: 1,
        ...removal,
      },
      audit: {
        scope: { kind: 'file', file: op.file },
        nodesDeleted: removal.nodesDeleted,
        calledBy: 'delete-file',
      },
    };
  }

  const errorRow = op.nodes.find(
    (row) => row.label === 'FILE' && row.key === op.file && row.properties['status'] === 'error',
  );
  const isErrorOp = errorRow !== undefined;
  const rawReason = errorRow?.properties['error_reason'];
  const opReason = typeof rawReason === 'string' ? rawReason : undefined;
  const readyRow = isErrorOp
    ? undefined
    : op.nodes.find((row) => row.label === 'FILE' && row.key === op.file);
  const rawSyntax = readyRow?.properties['syntax_error'];
  const opSyntaxError = typeof rawSyntax === 'string' ? rawSyntax : undefined;

  if (
    record !== undefined &&
    record.revision_id === op.revision_id &&
    storedOutcomeMatches(graph, op.file, isErrorOp, opReason, opSyntaxError, op.build) &&
    resolveOutputEqual(graph, op.file, op.edges, op.nodes)
  ) {
    return notAppliedResult(
      { seq: op.seq, revision_id: record.revision_id },
      { reason: 'revision-unchanged', revision_id: op.revision_id },
    );
  }

  const fileNodeId = makeNodeId({ form: 'file', path: op.file });
  const existingFile = graph.copies(fileNodeId).find((node) => node.type === 'FILE');
  if (existingFile === undefined) {
    throw storeError('WRITE_SHAPE_VIOLATION', `no FILE node for ${op.file}`);
  }
  if (typeof op.build !== 'string' || op.build === '') {
    throw storeError(
      'WRITE_SHAPE_VIOLATION',
      `replace-file for ${op.file} needs a build: a non-empty string`,
    );
  }

  if (errorRow !== undefined) {
    const extra = Object.keys(errorRow.properties).find(
      (name) => name !== 'status' && name !== 'error_reason',
    );
    if (
      op.nodes.length !== 1 ||
      op.edges.length !== 0 ||
      extra !== undefined ||
      (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string')
    ) {
      throw storeError(
        'WRITE_SHAPE_VIOLATION',
        `an error replace-file for ${op.file} must be its FILE row alone, naming only status and error_reason (a string), and no edges`,
      );
    }
  }

  const validatedRows = validateRows(op.nodes, op.file, fileNodeId);
  const owned = new Set(graph.fileOwnedIds(op.file));
  // The node an id holds once the file-owned subgraph is gone: its last copy owned elsewhere.
  const kept = (id: string): GraphNode | undefined =>
    graph.copies(id).findLast((node) => fileOwnerOf(node) !== op.file);

  for (const entry of validatedRows) {
    if (entry.kind === 'file-owned' && kept(entry.id) !== undefined) {
      throw storeError(
        'OWNERSHIP_VIOLATION',
        `file-owned row id collides with existing node: ${entry.id}`,
      );
    }
  }

  const staged = new Map<string, GraphNode>();
  const held = (id: string): GraphNode | undefined => {
    if (staged.has(id)) return staged.get(id);
    return kept(id);
  };

  const priorVersion =
    typeof existingFile.data?.['version'] === 'number' ? existingFile.data['version'] : 0;
  let fileNode: GraphNode = existingFile;
  const opRowIds = new Set<string>();

  for (const { row, id, kind } of validatedRows) {
    opRowIds.add(id);
    const pruned = pruneAndClone(row.properties);
    const existing = kind === 'file-owned' ? undefined : held(id);
    const data = existing?.data !== undefined ? { ...existing.data, ...pruned } : pruned;
    const name = typeof pruned['name'] === 'string' ? pruned['name'] : existing?.name;
    const nextNode: GraphNode = {
      id,
      type: row.label,
      ...(name !== undefined ? { name } : {}),
      data,
    };
    staged.set(id, nextNode);
    if (kind === 'file') fileNode = nextNode;
  }

  if (isErrorOp) {
    const {
      interface_hash: _interfaceHash,
      indexed_at: _indexedAt,
      loc: _loc,
      syntax_error: _syntaxError,
      unextracted: _unextracted,
      error_reason: _errorReason,
      stale_reason: _staleReason,
      ...rest
    } = existingFile.data ?? {};
    staged.set(fileNodeId, {
      ...fileNode,
      data: {
        ...rest,
        status: 'error',
        version: priorVersion + 1,
        ...(opReason !== undefined ? { error_reason: opReason } : {}),
        extract_build: op.build,
      },
    });
  } else {
    const {
      error_reason: _errorReason,
      stale_reason: _staleReason,
      syntax_error: _syntaxError,
      unextracted,
      ...rest
    } = fileNode.data ?? {};
    staged.set(fileNodeId, {
      ...fileNode,
      data: {
        ...rest,
        status: 'ready',
        version: priorVersion + 1,
        ...(opSyntaxError !== undefined ? { syntax_error: opSyntaxError } : {}),
        // The op's own, never what the write before it left.
        ...(readyRow?.properties['unextracted'] !== undefined ? { unextracted } : {}),
        extract_build: op.build,
      },
    });
  }

  const planned = planEdges(graph, owned, op.edges, held, opRowIds, fileNodeId);

  const { removed, ends } = graph.removeFileOwned(op.file);
  graph.collapseRepeated();
  for (const node of staged.values()) {
    graph.setNode(node);
  }
  for (const { slot, edge } of planned.values()) {
    if (slot !== undefined) {
      graph.replaceEdge(slot, edge);
    } else {
      graph.addEdge(edge);
    }
  }

  const candidates = [...ends];
  const packages = [...ends];
  for (const row of op.nodes) {
    if (row.label === 'SYMBOL') candidates.push(row.key);
    if (row.label === 'PACKAGE') packages.push(row.key);
  }
  const removal = sweptRemoval(
    removed,
    sweepOrphanSymbols(graph, candidates),
    sweepOrphanPackages(graph, packages),
  );
  return {
    file: { seq: op.seq, revision_id: op.revision_id },
    receipt: {
      applied: true,
      nodesWritten: op.nodes.length,
      edgesWritten: op.edges.length,
      statementCount: 1,
      ...removal,
    },
    audit: {
      scope: { kind: 'file', file: op.file },
      nodesDeleted: removal.nodesDeleted,
      calledBy: 'replace-file',
    },
  };
}

export type MarkStaleOp = Extract<WriteOp, { readonly kind: 'mark-stale' }>;

/**
 * One mark-stale (C-STORE INV-27, controller decision 264, U7.1.1 part 2) made to `graph` in place,
 * given each file's code tier record (`recordOf`; undefined: the code tier never wrote it). Returns
 * the files it marked, in `op.files` order. A throw is a StoreError and changes nothing: every check
 * runs before the graph changes.
 *
 * - WRITE_SHAPE_VIOLATION unless `op.seq` is a non-negative safe integer, and each entry's `file` a
 *   WorkspacePath other than `'.'`, named once in the op, with a `stale_reason` that is a non-empty
 *   string.
 * - An entry's FILE is MARKED when the graph holds a FILE for it, its record holds a revision (its
 *   code was written and not deleted since), the record's seq is below `op.seq`, and the FILE's
 *   `status` is `'ready'` or `'stale'`. Marked: its `status` becomes `'stale'` and its `stale_reason`
 *   the entry's; nothing else changes (no other property, `version` included; no node; no edge; no
 *   sweep).
 * - Every other entry is left as it is: an ERROR FILE keeps status `'error'` and its error_reason
 *   (error wins over stale), a FILE whose record's seq is at or above `op.seq` keeps what that later
 *   write left, and a FILE with no code (never written, or emptied by a delete-file) or no FILE at all
 *   is not touched.
 *
 * The store (MemoryStore's write) then sets each marked file's record seq to `op.seq`, its revision
 * kept (FileState.seq follows, so resolution-health sees the graph move past the last resolve pass),
 * raises its highest seq to at least `op.seq` when it marked any, and answers `{ applied: true,
 * nodesWritten: <files marked>, edgesWritten: 0, nodesDeleted: 0, statementCount: 1 }`, no
 * `notApplied` and no `removedSymbolIds`, with no audit entry (nothing is deleted).
 */
export function markStaleFiles(
  graph: IndexedGraph,
  op: MarkStaleOp,
  recordOf: (file: WorkspacePath) => CodeTierFile | undefined,
): readonly WorkspacePath[] {
  // REAL
  if (!Number.isSafeInteger(op.seq) || op.seq < 0) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
  }
  const named = new Set<WorkspacePath>();
  for (const entry of op.files) {
    if (!isWorkspacePath(entry.file) || entry.file === WORKSPACE_ROOT) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid file path: ${String(entry.file)}`);
    }
    if (named.has(entry.file)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `mark-stale names ${entry.file} twice`);
    }
    named.add(entry.file);
    if (typeof entry.stale_reason !== 'string' || entry.stale_reason === '') {
      throw storeError(
        'WRITE_SHAPE_VIOLATION',
        `mark-stale for ${entry.file} needs a non-empty stale_reason`,
      );
    }
  }

  const marked: WorkspacePath[] = [];
  for (const entry of op.files) {
    const stored = graph
      .copies(makeNodeId({ form: 'file', path: entry.file }))
      .find((node) => node.type === 'FILE');
    if (stored === undefined) continue;
    const record = recordOf(entry.file);
    if (record?.revision_id === undefined || record.seq >= op.seq) continue;
    const status = stored.data?.['status'];
    if (status !== 'ready' && status !== 'stale') continue;
    graph.setNode({
      ...stored,
      data: { ...stored.data, status: 'stale', stale_reason: entry.stale_reason },
    });
    marked.push(entry.file);
  }
  return marked;
}
