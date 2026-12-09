// TEST-ONLY ORACLE (controller decision 167, BMO-153): a frozen copy of packages/sink/src/file-writes.ts at
// master 833e244, today's whole-graph MemoryStore. memory-store.differential.test.ts runs it beside
// the shipped store and expects the same results. Never edit it to make that test pass.
// Amended once, by contract (BMO-158, controller decision 196): sweepOrphanSymbols follows C-STORE
// INV-25 as amended, the greatest fixpoint, written naively from the contract and never from the
// store's linear form. Amended again, by contract (BMO-186, controller decisions 347a, 347b): C-STORE
// INV-30, written from its text: a replace-file's `build` must be a non-empty string (checked after
// stale-seq and no FILE), revision-unchanged also needs the FILE's stored `extract_build` to equal it
// (a FILE with none never does), and every applied replace-file sets `extract_build` to it.

// The code tier's two writes on MemoryStore (C-STORE; controller decisions 97 and 98): replace-file
// and delete-file, each one statement over the shared graph. memory-graph-store.ts owns the cell,
// the per-file records and the audit log; this file computes the next graph and says nothing else.

import type {
  EdgeTypeSpec,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  NodeLabelSpec,
} from '@cpg/model';
import { EDGE_TYPES, isWorkspacePath, makeNodeId, NODE_LABELS, WORKSPACE_ROOT } from '@cpg/model';
import type { AuditEntry, EdgeRow, NodeRow, Properties, WriteOp, WriteReceipt } from '@cpg/store';
import { storeError } from '@cpg/store';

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
  /** The next graph; the same object when the write was not applied. */
  readonly graph: GraphPayload;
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
  'IMPORTS',
  'LOADS',
  'INHERITS_FROM',
]);
/** The resolution carrier (controller decisions 148, 155): the node properties the resolve pass writes. */
const RESOLVE_NODE_PROPERTIES: readonly string[] = [
  'resolution_status',
  'resolution_reason',
  'target_module',
  // Sprint 89c (controller decisions 272, 273): the IMPORT's target_symbol and a TYPE_DECL's base lists.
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

function pruneAndClone(properties: Properties): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) {
      out[key] = structuredClone(value);
    }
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

function edgeTripleKey(source: string, type: string | undefined, target: string): string {
  return JSON.stringify([source, type, target]);
}

function isFileOwnedNode(node: GraphNode, file: string): boolean {
  if (node.data?.['file'] !== file) return false;
  const spec = NODE_SPEC_BY_LABEL.get(node.type);
  return spec === undefined || spec.ownership === 'file-owned';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  graph: GraphPayload,
  file: string,
  edgeRows: readonly EdgeRow[],
  nodeRows: readonly NodeRow[],
): boolean {
  const fileOwnedIds = new Set<string>();
  for (const node of graph.nodes) {
    if (isFileOwnedNode(node, file)) {
      fileOwnedIds.add(node.id);
    }
  }

  const stored = new Map<string, Record<string, unknown>>();
  for (const edge of graph.edges) {
    if (edge.type === undefined || !RESOLVE_EDGE_TYPES.has(edge.type)) continue;
    if (!fileOwnedIds.has(edge.source)) continue;
    const key = edgeTripleKey(edge.source, edge.type, edge.target);
    const pruned = edge.data !== undefined ? pruneAndClone(edge.data) : {};
    const existing = stored.get(key);
    stored.set(key, existing !== undefined ? { ...existing, ...pruned } : pruned);
  }

  const incoming = new Map<string, Record<string, unknown>>();
  for (const edgeRow of edgeRows) {
    if (!RESOLVE_EDGE_TYPES.has(edgeRow.type)) continue;
    const source = idOf(edgeRow.fromLabel, edgeRow.fromKey);
    const target = idOf(edgeRow.toLabel, edgeRow.toKey);
    const key = edgeTripleKey(source, edgeRow.type, target);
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
  for (const node of graph.nodes) {
    if (!fileOwnedIds.has(node.id) || node.data === undefined) continue;
    const carrier = carrierOf(node.data);
    if (carrier !== undefined) storedCarrier.set(node.id, carrier);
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

function removeFileOwnedSubgraph(
  graph: GraphPayload,
  file: string,
): {
  keptNodes: GraphNode[];
  keptEdges: GraphEdge[];
  nodesDeleted: number;
  /** Both ends of every edge this drop removed: the orphan sweep's candidates. */
  touched: string[];
} {
  const deletedIds = new Set<string>();
  const keptNodes: GraphNode[] = [];
  let nodesDeleted = 0;

  for (const node of graph.nodes) {
    if (isFileOwnedNode(node, file)) {
      deletedIds.add(node.id);
      nodesDeleted += 1;
    } else {
      keptNodes.push(node);
    }
  }

  const keptEdges: GraphEdge[] = [];
  const touched: string[] = [];
  for (const edge of graph.edges) {
    if (!deletedIds.has(edge.source) && !deletedIds.has(edge.target)) {
      keptEdges.push(edge);
    } else {
      touched.push(edge.source, edge.target);
    }
  }

  return { keptNodes, keptEdges, nodesDeleted, touched };
}

/** What sweepOrphanSymbols leaves and what it took. */
export interface OrphanSweep {
  /** The input nodes it kept, in their input order. */
  readonly nodes: readonly GraphNode[];
  /** The input edges it kept, in their input order. */
  readonly edges: readonly GraphEdge[];
  /** The ids it removed, sorted by code unit (`<`), each once. */
  readonly removed: readonly string[];
}

/**
 * The orphan sweep (owner decision 2026-11-29, BMO-147; C-STORE INV-25 as amended by BMO-158,
 * controller decision 196), over a graph a write has just produced and the ids that write touched.
 * - Only a node of type `SYMBOL` is ever removed. A candidate that is not the id of a SYMBOL in
 *   `nodes` (a file-owned id, a TAG, a FILE, an id no node has) is ignored.
 * - D is the candidate SYMBOLs and every SYMBOL an edge (of any type) from a SYMBOL of D targets.
 *   A SYMBOL of D is live when an edge from a node outside D targets it (a node that is no SYMBOL,
 *   a SYMBOL D does not hold, or an id no node has), or an edge from a live SYMBOL does. The rest of
 *   D goes, with every edge whose source or target it is: a chain, a diamond, a cycle or a self-loop
 *   that only the write's candidates reached goes whole.
 * - The result is a function of the inputs alone: the order of `candidates` plays no part.
 * Pure: neither input is changed and nothing of the result is shared with a caller's array.
 */
export function sweepOrphanSymbols(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  candidates: Iterable<string>,
): OrphanSweep {
  // REAL
  const symbols = new Set<string>();
  for (const node of nodes) {
    if (node.type === 'SYMBOL') symbols.add(node.id);
  }

  // D, to a fixpoint: naive on purpose, a pass over every edge until nothing joins.
  const reach = new Set<string>();
  for (const id of candidates) {
    if (symbols.has(id)) reach.add(id);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const edge of edges) {
      if (reach.has(edge.source) && symbols.has(edge.target) && !reach.has(edge.target)) {
        reach.add(edge.target);
        grew = true;
      }
    }
  }

  // Live, to a fixpoint: an edge in from outside D, or from a live SYMBOL.
  const live = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const edge of edges) {
      if (!reach.has(edge.target) || live.has(edge.target)) continue;
      if (!reach.has(edge.source) || live.has(edge.source)) {
        live.add(edge.target);
        grew = true;
      }
    }
  }

  const removed = new Set([...reach].filter((id) => !live.has(id)));
  return {
    nodes: nodes.filter((node) => !removed.has(node.id)),
    edges: edges.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)),
    removed: [...removed].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

/** `nodesDeleted` plus the sweep, and `removedSymbolIds` only when the sweep removed any. */
function sweptRemoval(
  fileOwnedDeleted: number,
  removed: readonly string[],
): { readonly nodesDeleted: number; readonly removedSymbolIds?: readonly string[] } {
  const nodesDeleted = fileOwnedDeleted + removed.length;
  if (removed.length === 0) return { nodesDeleted };
  return { nodesDeleted, removedSymbolIds: removed };
}

function notAppliedResult(
  graph: GraphPayload,
  file: CodeTierFile,
  notApplied: NonNullable<WriteReceipt['notApplied']>,
): FileWriteResult {
  return {
    graph,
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

function applyEdges(
  keptEdges: readonly GraphEdge[],
  edgeRows: readonly EdgeRow[],
  nodeMap: ReadonlyMap<string, GraphNode>,
  opRowIds: ReadonlySet<string>,
  fileNodeId: string,
): GraphEdge[] {
  // An edge merges onto the first edge with its (source, type, target); duplicates elsewhere in the
  // graph (the GraphSink half concatenates) stay as they are, since they are other files' (INV-12).
  const edges = [...keptEdges];
  const firstAt = new Map<string, number>();
  for (const [at, edge] of edges.entries()) {
    const key = edgeTripleKey(edge.source, edge.type, edge.target);
    if (!firstAt.has(key)) firstAt.set(key, at);
  }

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
    const fromNode = nodeMap.get(source);
    const toNode = nodeMap.get(target);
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

    const pruned = pruneAndClone(edgeRow.properties);
    const key = edgeTripleKey(source, edgeRow.type, target);
    const at = firstAt.get(key);
    const existing = at === undefined ? undefined : edges[at];
    const data = existing?.data !== undefined ? { ...existing.data, ...pruned } : pruned;
    const next: GraphEdge = {
      source,
      target,
      type: edgeRow.type,
      ...(Object.keys(data).length > 0 ? { data } : {}),
    };
    if (at === undefined) {
      firstAt.set(key, edges.length);
      edges.push(next);
    } else {
      edges[at] = next;
    }
  }

  return edges;
}

/**
 * One replace-file or delete-file against `graph`, given the file's record (`undefined`: the code
 * tier never wrote it, so its seq is -1). Pure: a throw is a StoreError and nothing changes (INV-20).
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
 *   of each of the op's SYMBOL rows. The graph returned is the swept one. When it removed any id,
 *   the receipt's `removedSymbolIds` is its `removed` (absent otherwise), and the receipt's and the
 *   audit entry's `nodesDeleted` count them on top of the subgraph's nodes: a SYMBOL row this op
 *   merged and the sweep removed counts too (the op wrote it and the statement deleted it). A write
 *   that is not applied, or that throws, sweeps nothing.
 *
 * replace-file:
 * - `revision_id` equal to the record's AND resolve output equal to the stored one is `applied:
 *   false`, `notApplied: { reason: 'revision-unchanged', revision_id }`; the record's seq still
 *   becomes `seq`. Checked after stale-seq. An op whose revision is unchanged but whose resolve
 *   output differs is written like any other (controller decision 138, amending C-STORE F-1). The
 *   resolve output is the resolve edges and the resolution carrier (decisions 148, 155). The resolve
 *   edges are the edges of type CALLS, IMPORTS, LOADS (BMO-204) and INHERITS_FROM: on the stored side every edge of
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
 * - C-STORE INV-30 (BMO-186): revision-unchanged also needs the FILE's `extract_build` to equal the
 *   op's `build`; a `build` that is not a non-empty string is WRITE_SHAPE_VIOLATION once the FILE is
 *   known to exist; the statement sets the FILE's `extract_build` to `build`, after its rows.
 *
 * delete-file deletes the file-owned subgraph, then sweeps (the FILE keeps every property; a SYMBOL
 * the file minted stays while another file's edge still targets it, so identity-invariants reports
 * that edge, BMO-50 line 3). It needs no FILE. Receipt: `nodesWritten` 0, `edgesWritten` 0. The
 * record becomes `{ seq, revision_id: undefined }`.
 */
export function writeFileOp(
  graph: GraphPayload,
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
    return notAppliedResult(graph, record, { reason: 'stale-seq', current: record.seq });
  }

  if (op.kind === 'delete-file') {
    const { keptNodes, keptEdges, nodesDeleted, touched } = removeFileOwnedSubgraph(graph, op.file);
    const swept = sweepOrphanSymbols(keptNodes, keptEdges, touched);
    const removal = sweptRemoval(nodesDeleted, swept.removed);
    return {
      graph: { seq: graph.seq, nodes: swept.nodes, edges: swept.edges },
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

  const buildValid = typeof op.build === 'string' && op.build !== '';
  const storedBuild = graph.nodes.find(
    (node) => node.id === makeNodeId({ form: 'file', path: op.file }) && node.type === 'FILE',
  )?.data?.['extract_build'];
  if (
    record !== undefined &&
    record.revision_id === op.revision_id &&
    buildValid &&
    storedBuild === op.build &&
    resolveOutputEqual(graph, op.file, op.edges, op.nodes)
  ) {
    return notAppliedResult(
      graph,
      { seq: op.seq, revision_id: record.revision_id },
      { reason: 'revision-unchanged', revision_id: op.revision_id },
    );
  }

  const fileNodeId = makeNodeId({ form: 'file', path: op.file });
  const existingFile = graph.nodes.find((node) => node.id === fileNodeId && node.type === 'FILE');
  if (existingFile === undefined) {
    throw storeError('WRITE_SHAPE_VIOLATION', `no FILE node for ${op.file}`);
  }
  if (!buildValid) {
    throw storeError(
      'WRITE_SHAPE_VIOLATION',
      `replace-file for ${op.file} needs a build: a non-empty string`,
    );
  }

  const validatedRows = validateRows(op.nodes, op.file, fileNodeId);
  const { keptNodes, keptEdges, nodesDeleted, touched } = removeFileOwnedSubgraph(graph, op.file);

  const nodeMap = new Map<string, GraphNode>();
  for (const node of keptNodes) {
    nodeMap.set(node.id, node);
  }

  for (const entry of validatedRows) {
    if (entry.kind === 'file-owned' && nodeMap.has(entry.id)) {
      throw storeError(
        'OWNERSHIP_VIOLATION',
        `file-owned row id collides with existing node: ${entry.id}`,
      );
    }
  }

  const priorVersion =
    typeof existingFile.data?.['version'] === 'number' ? existingFile.data['version'] : 0;
  let fileNode: GraphNode = existingFile;
  const opRowIds = new Set<string>();

  for (const { row, id, kind } of validatedRows) {
    opRowIds.add(id);
    const pruned = pruneAndClone(row.properties);
    const existing = kind === 'file-owned' ? undefined : nodeMap.get(id);
    const data = existing?.data !== undefined ? { ...existing.data, ...pruned } : pruned;
    const name = typeof pruned['name'] === 'string' ? pruned['name'] : existing?.name;
    const nextNode: GraphNode = {
      id,
      type: row.label,
      ...(name !== undefined ? { name } : {}),
      data,
    };
    nodeMap.set(id, nextNode);
    if (kind === 'file') fileNode = nextNode;
  }

  nodeMap.set(fileNodeId, {
    ...fileNode,
    data: {
      ...fileNode.data,
      status: 'ready',
      version: priorVersion + 1,
      extract_build: op.build,
    },
  });

  const edges = applyEdges(keptEdges, op.edges, nodeMap, opRowIds, fileNodeId);

  const candidates = [...touched];
  for (const row of op.nodes) {
    if (row.label === 'SYMBOL') candidates.push(row.key);
  }
  const swept = sweepOrphanSymbols([...nodeMap.values()], edges, candidates);
  const removal = sweptRemoval(nodesDeleted, swept.removed);
  return {
    graph: { seq: graph.seq, nodes: swept.nodes, edges: swept.edges },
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
