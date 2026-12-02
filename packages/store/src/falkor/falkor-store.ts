// FalkorStore (U5.1.2, store module): the C-STORE GraphStore over a FalkorGraphClient and the
// planner. The archive's FalkorGraphStore (27361a3 packages/engine/src/store/falkordb-store.ts) ran
// planDelta's ops one by one and computed its counts from the delta; this is rebuilt on today's seam
// with MemoryStore (packages/sink/src/memory-graph-store.ts, file-writes.ts) as the reference
// behaviour: one round trip per plan, counts from the server's reply.
// REAL: open/close, write (stale-seq, revision-unchanged, shape checks, execution, receipt, audit),
// fileStates, nodeKeys, stats, readFile, staleNodes, read, schemaVersion, auditLog, capabilities,
// readAll.
// SEAT: overlayWriter (U10).
// KNOWN GAP (U5.1.2 acceptance "ONE round trip for replace-file"): the stale-seq and
// revision-unchanged pre-read costs 1-3 RO_QUERY round trips before the one write statement. The
// statement re-checks the seq itself, so the pre-read is an optimisation, not the guard.

import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  NodeLabelSpec,
  WorkspacePath,
} from '@cpg/model';
import { EDGE_TYPES, isWorkspacePath, makeNodeId, NODE_LABELS, WORKSPACE_ROOT } from '@cpg/model';
import type {
  AuditEntry,
  EdgeRow,
  FileState,
  NodeRow,
  OverlayWriter,
  Properties,
  StaleNode,
  StoreCapabilities,
  WriteOp,
  WritePlanner,
  WriteReceipt,
} from '../contract';
import { storeError } from '../error';
import { readSchemaVersion } from './bootstrap';
import {
  createCypherPlanner,
  DEFAULT_MAX_ROWS_PER_STATEMENT,
  FILE_CODE_REVISION,
  FILE_CODE_SEQ,
  WHOLE_GRAPH_CONFIRM,
} from './cypher';
import { toStoreError } from './timeout';
import type { FalkorStore, FalkorStoreOptions, Timed } from './types';

const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
const DEFAULT_SOFT_LIMIT_NODES = 500_000;
const DEFAULT_READ_PAGE_SIZE = 5000;

const NODE_SPEC_BY_LABEL: ReadonlyMap<string, NodeLabelSpec> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabelSpec] => [spec.label, spec]),
);
const NODE_LABEL_BY_NAME: ReadonlyMap<string, NodeLabel> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabel] => [spec.label, spec.label]),
);
const EDGE_TYPE_BY_NAME: ReadonlyMap<string, EdgeType> = new Map(
  EDGE_TYPES.map((spec): [string, EdgeType] => [spec.type, spec.type]),
);
/** The resolve edges decision 138 compares. */
const RESOLVE_EDGE_TYPES: readonly string[] = ['CALLS', 'IMPORTS', 'INHERITS_FROM'];
/** The resolution carrier decision 148 compares. */
const RESOLVE_NODE_PROPERTIES: readonly string[] = [
  'resolution_status',
  'resolution_reason',
  'target_module',
];

// Every statement below is a constant: values reach Cypher only as parameters (INV-9). Two-MATCH
// statements carry a WITH barrier (INV-22). None writes except SEQ_ADVANCE, which only SETs.
// The code tier's record lives on FILE as two bookkeeping properties the planner writes
// (FILE_CODE_SEQ, FILE_CODE_REVISION); FileState.revision_id stays the walker's FILE.revision_id,
// as in MemoryStore. readFile hides the two (they are not schema properties).
const FILE_RECORD =
  `MATCH (f:FILE {path: $file}) RETURN f.${FILE_CODE_SEQ} AS seq, ` +
  `f.${FILE_CODE_REVISION} AS revision_id LIMIT 1`;
const STORED_RESOLVE_EDGES =
  'MATCH (n:CPG {file: $file})-[r]->(m) WHERE type(r) IN $types ' +
  'RETURN n.id AS fromKey, type(r) AS type, labels(m) AS toLabels, ' +
  'm.id AS toId, m.fqn AS toFqn, m.path AS toPath, m.name AS toName, properties(r) AS props';
const STORED_CARRIERS =
  'MATCH (n:CPG {file: $file}) RETURN n.id AS id, ' +
  'n.resolution_status AS resolution_status, n.resolution_reason AS resolution_reason, ' +
  'n.target_module AS target_module';
/**
 * Decision 98: a revision-unchanged write still advances FileState.seq. Guarded like the planner's
 * file statements (INV-13): a seq another writer passed since the pre-read advances nothing and
 * returns no row.
 */
const SEQ_ADVANCE =
  `MATCH (f:FILE {path: $file}) WHERE coalesce(f.${FILE_CODE_SEQ}, -1) < $seq ` +
  `SET f.${FILE_CODE_SEQ} = $seq RETURN f.${FILE_CODE_SEQ} AS seq`;
const FILE_STATES =
  'MATCH (f:FILE) OPTIONAL MATCH (n:CPG {file: f.path}) ' +
  `RETURN f.path AS file, f.${FILE_CODE_SEQ} AS seq, f.revision_id AS revision_id, ` +
  'count(n) AS nodeCount';
const STATS =
  'MATCH (n) WITH count(n) AS nodeCount OPTIONAL MATCH ()-[r]->() ' +
  'RETURN nodeCount, count(r) AS edgeCount';
const READ_FILE_NODES =
  'MATCH (n:FILE {path: $file}) RETURN labels(n) AS labels, properties(n) AS props ' +
  'UNION ALL MATCH (n:CPG {file: $file}) RETURN labels(n) AS labels, properties(n) AS props';
const EDGE_RETURN =
  'RETURN labels(n) AS fromLabels, n.id AS fromId, n.path AS fromPath, type(r) AS type, ' +
  'properties(r) AS props, labels(m) AS toLabels, m.id AS toId, m.fqn AS toFqn, ' +
  'm.path AS toPath, m.name AS toName';
const READ_FILE_EDGES =
  `MATCH (n:FILE {path: $file})-[r]->(m) WHERE type(r) <> 'HAS_ENTRY' ${EDGE_RETURN} ` +
  `UNION ALL MATCH (n:CPG {file: $file})-[r]->(m) WHERE type(r) <> 'HAS_ENTRY' ${EDGE_RETURN}`;
/** P-B: ONE statement, anchored on the FILE index, then the :CPG(file) index behind a WITH barrier. */
const STALE_NODES =
  'MATCH (f:FILE) WHERE f.revision_id IS NOT NULL WITH f ' +
  'MATCH (n:CPG {file: f.path}) WHERE n.revision_id IS NOT NULL AND n.revision_id <> f.revision_id ' +
  'RETURN n.id AS id, n.file AS file, n.revision_id AS node_revision, f.revision_id AS file_revision';
const READ_ALL_CEILING = 'MATCH (n) RETURN max(ID(n)) AS top';
const READ_ALL_NODES =
  'MATCH (n) WHERE ID(n) >= $from AND ID(n) < $to RETURN labels(n) AS labels, properties(n) AS props';
const READ_ALL_EDGES =
  'MATCH (n)-[r]->(m) WHERE ID(n) >= $from AND ID(n) < $to ' +
  'RETURN labels(n) AS fromLabels, n.id AS fromId, n.path AS fromPath, n.fqn AS fromFqn, ' +
  'n.name AS fromName, type(r) AS type, properties(r) AS props, ' +
  'labels(m) AS toLabels, m.id AS toId, m.path AS toPath, m.fqn AS toFqn, m.name AS toName';

type Row = Readonly<Record<string, unknown>>;
type FileOp = Extract<WriteOp, { readonly kind: 'replace-file' | 'delete-file' }>;
type ReplaceFileOp = Extract<WriteOp, { readonly kind: 'replace-file' }>;

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a);
    return (
      aKeys.length === Object.keys(b).length &&
      aKeys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]))
    );
  }
  return false;
}

function prune(properties: Properties): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) out[key] = value;
  }
  return out;
}

/** The node label among `labels` (never the :CPG co-label); undefined when none is a schema label. */
function labelOf(labels: unknown): NodeLabel | undefined {
  if (!Array.isArray(labels)) return undefined;
  for (const label of labels) {
    const known = typeof label === 'string' ? NODE_LABEL_BY_NAME.get(label) : undefined;
    if (known !== undefined) return known;
  }
  return undefined;
}

/** The value of `label`'s declared key among `columns` (id, fqn, path or name). */
function keyOf(label: NodeLabel, columns: Readonly<Record<string, unknown>>): string | undefined {
  const keyProp = NODE_SPEC_BY_LABEL.get(label)?.key[0];
  const value = keyProp === undefined ? undefined : columns[keyProp];
  return typeof value === 'string' ? value : undefined;
}

/** Node id in GraphPayload form: makeNodeId for FILE/DIRECTORY, else the label's declared key. */
function nodeIdOf(
  label: NodeLabel,
  columns: Readonly<Record<string, unknown>>,
): string | undefined {
  const key = keyOf(label, columns);
  if (key === undefined) return undefined;
  if (label === 'DIRECTORY' || label === 'FILE') {
    if (!isWorkspacePath(key) || (label === 'FILE' && key === WORKSPACE_ROOT)) {
      return undefined;
    }
    return makeNodeId({ form: label === 'DIRECTORY' ? 'directory' : 'file', path: key });
  }
  return key;
}

function describeNodeRow(labels: unknown, props: unknown): string {
  return `labels=${JSON.stringify(labels)} props=${JSON.stringify(props)}`;
}

function mapReadAllNode(row: Row): GraphNode | undefined {
  const label = labelOf(row['labels']);
  if (label === 'META_DATA') return undefined;
  const props = row['props'];
  if (label === undefined || !isRecord(props)) {
    throw storeError(
      'SCHEMA_INVALID',
      `readAll: invalid node row (${describeNodeRow(row['labels'], props)})`,
    );
  }
  const id = nodeIdOf(label, props);
  if (id === undefined) {
    throw storeError(
      'SCHEMA_INVALID',
      `readAll: invalid ${label} node key (${describeNodeRow(row['labels'], props)})`,
    );
  }
  const data: Record<string, unknown> = { ...props };
  if (NODE_SPEC_BY_LABEL.get(label)?.key[0] === 'id') delete data['id'];
  if (label === 'FILE') {
    delete data[FILE_CODE_SEQ];
    delete data[FILE_CODE_REVISION];
  }
  const name = data['name'];
  return typeof name === 'string' ? { id, type: label, name, data } : { id, type: label, data };
}

type ReadAllEdge = GraphEdge & { readonly type: EdgeType };

function mapReadAllEdge(row: Row): ReadAllEdge {
  const rawType = row['type'];
  const type = typeof rawType === 'string' ? EDGE_TYPE_BY_NAME.get(rawType) : undefined;
  if (type === undefined) {
    throw storeError('SCHEMA_INVALID', `readAll: unknown edge type ${JSON.stringify(rawType)}`);
  }
  const fromLabel = labelOf(row['fromLabels']);
  const toLabel = labelOf(row['toLabels']);
  const source =
    fromLabel === undefined
      ? undefined
      : nodeIdOf(fromLabel, {
          id: row['fromId'],
          path: row['fromPath'],
          fqn: row['fromFqn'],
          name: row['fromName'],
        });
  const target =
    toLabel === undefined
      ? undefined
      : nodeIdOf(toLabel, {
          id: row['toId'],
          path: row['toPath'],
          fqn: row['toFqn'],
          name: row['toName'],
        });
  if (source === undefined || target === undefined) {
    throw storeError(
      'SCHEMA_INVALID',
      `readAll: invalid endpoint on ${type} edge (from=${JSON.stringify(row['fromLabels'])}, to=${JSON.stringify(row['toLabels'])})`,
    );
  }
  const props = row['props'];
  return isRecord(props) && Object.keys(props).length > 0
    ? { source, target, type, data: { ...props } }
    : { source, target, type };
}

/** `name: N` from the reply metadata ("Nodes created: 3"); 0 when the line is absent. */
function metaCount(meta: readonly string[], name: string): number {
  for (const line of meta) {
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).trim() === name) {
      const value = Number.parseInt(line.slice(colon + 1).trim(), 10);
      return Number.isFinite(value) ? value : 0;
    }
  }
  return 0;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** A resolve edge as (fromKey, type, toLabel, toKey): the same space on the op and stored sides. */
function edgeKey(fromKey: string, type: string, toLabel: string, toKey: string): string {
  return JSON.stringify([fromKey, type, toLabel, toKey]);
}

function mergeInto(
  map: Map<string, Record<string, unknown>>,
  key: string,
  props: Properties,
): void {
  const pruned = prune(props);
  const existing = map.get(key);
  map.set(key, existing !== undefined ? { ...existing, ...pruned } : pruned);
}

function mapsEqual(
  a: ReadonlyMap<string, Record<string, unknown>>,
  b: ReadonlyMap<string, Record<string, unknown>>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other === undefined || !jsonEqual(value, other)) return false;
  }
  return true;
}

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

/** MemoryStore's not-applied receipt: statementCount 1, as INV-3 types every file write. */
function notAppliedReceipt(
  notApplied: NonNullable<WriteReceipt['notApplied']>,
  durationMs: number,
): WriteReceipt {
  return {
    applied: false,
    notApplied,
    nodesWritten: 0,
    edgesWritten: 0,
    nodesDeleted: 0,
    statementCount: 1,
    durationMs,
  };
}

/** The FILE's presence and the code tier's record on it (seq undefined: never code-written). */
interface FileRecord {
  readonly seq: number | undefined;
  readonly revision_id: string | undefined;
}

function contextOf(op: WriteOp): string {
  return op.kind === 'replace-file' || op.kind === 'delete-file'
    ? `${op.kind} ${op.file}`
    : op.kind;
}

function assertFileOpShape(op: FileOp): void {
  if (!Number.isSafeInteger(op.seq) || op.seq < 0) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
  }
  if (!isWorkspacePath(op.file) || op.file === WORKSPACE_ROOT) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid file path: ${op.file}`);
  }
}

function entryAuditRow(row: Row, at: () => number, calledBy: string): AuditEntry | undefined {
  const path = row['path'];
  const subtree = row['subtree'];
  const deleted = row['deleted'];
  if (
    typeof path !== 'string' ||
    !isWorkspacePath(path) ||
    typeof subtree !== 'boolean' ||
    typeof deleted !== 'number'
  ) {
    return undefined;
  }
  return {
    at: at(),
    scope: subtree ? { kind: 'subtree', directory: path } : { kind: 'file', file: path },
    nodesDeleted: deleted,
    calledBy,
  };
}

/**
 * write(op): STORE_NOT_OPEN before open(). A replace-file or delete-file is first validated (seq a
 * non-negative safe integer, file a WorkspacePath other than '.'; WRITE_SHAPE_VIOLATION) and checked
 * against its FILE's stored seq (seq <= stored: applied:false stale-seq, INV-13) and, for a
 * replace-file, revision-unchanged (decisions 138/148: revision AND resolve edges AND resolution
 * carrier equal; it still advances the stored seq, decision 98), all read through roQuery. That
 * pre-read is a fast path: the planned statement (and SEQ_ADVANCE) re-check the FILE and the seq
 * atomically, and a statement that returns no row wrote nothing: re-read, it is applied:false
 * stale-seq, or WRITE_SHAPE_VIOLATION when a replace-file's FILE is gone (never applied:true). Then
 * plan(op): replace-file/delete-file with statements.length !== 1 -> WRITE_SHAPE_VIOLATION, and a
 * whole-graph scope without allowDropGraph and the confirm token -> UNSAFE_DELETE_REFUSED (INV-7),
 * both before anything reaches the server. Each statement is one client call (query, or roQuery when
 * readOnly) with its own timeoutMs. Receipt counts come from the reply metadata (Nodes created, Nodes
 * deleted, Relationships created), never from the op; removedSymbolIds from a `removedSymbolIds`
 * column a statement returns, sorted and deduplicated, present only when non-empty. The counts are
 * net of the INV-25 sweep's transient scaffold, which the statement returns as `sweepScaffoldNodes`
 * and `sweepScaffoldEdges` (controller decision 196), so they equal MemoryStore's for the same op.
 * One AuditEntry per destructive write (INV-8), except a merge-filesystem's 'entries' scope
 * (controller decision 178): MemoryStore's audit, one entry per removal path, from each row a
 * statement returns with a string `path`, a boolean `subtree` and a number `deleted` (cypher.ts
 * REMOVED_ROWS): scope `{ kind: 'subtree', directory: path }` when subtree, else
 * `{ kind: 'file', file: path }`, nodesDeleted `deleted`, calledBy the op kind, appended in row
 * order as each statement lands, so a chunked op that fails later still audits what it removed. A
 * failure is mapped by toStoreError and thrown, never reported as applied (the server's one atomic
 * statement leaves the prior subgraph intact, INV-20).
 */
export function createFalkorStore(options: FalkorStoreOptions): FalkorStore {
  // REAL
  const { client } = options;
  const queryTimeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const maxRowsPerStatement = options.maxRowsPerStatement ?? DEFAULT_MAX_ROWS_PER_STATEMENT;
  const planner: WritePlanner =
    options.planner ?? createCypherPlanner({ timeoutMs: queryTimeoutMs, maxRowsPerStatement });
  const now = options.now ?? Date.now;
  const allowDropGraph = options.allowDropGraph ?? false;
  const softLimitNodes = options.softLimitNodes ?? DEFAULT_SOFT_LIMIT_NODES;
  const readPageSize = options.readPageSize ?? DEFAULT_READ_PAGE_SIZE;
  const audit: AuditEntry[] = [];
  let isOpen = false;
  let closed = false;

  const capabilities: StoreCapabilities = {
    tier: 'falkordb',
    dialect: 'cypher',
    allowDropGraph,
    softLimitNodes,
    maxRowsPerStatement,
  };

  function assertOpen(): void {
    if (!isOpen) throw storeError('STORE_NOT_OPEN', 'store is not open; call open() first');
  }

  async function ro(
    cypher: string,
    params: Readonly<Record<string, unknown>>,
    context: string,
  ): Promise<readonly Row[]> {
    try {
      return (await client.roQuery<Row>(cypher, params, { timeoutMs: queryTimeoutMs })).data;
    } catch (error) {
      throw toStoreError(error, context);
    }
  }

  async function fileRecord(file: WorkspacePath): Promise<FileRecord | undefined> {
    const [row] = await ro(FILE_RECORD, { file }, `read FILE ${file}`);
    if (row === undefined) return undefined;
    const seq = row['seq'];
    const revision = row['revision_id'];
    return {
      seq: typeof seq === 'number' ? seq : undefined,
      revision_id: typeof revision === 'string' ? revision : undefined,
    };
  }

  async function resolveOutputEqual(op: ReplaceFileOp): Promise<boolean> {
    const stored = new Map<string, Record<string, unknown>>();
    const edgeRows = await ro(
      STORED_RESOLVE_EDGES,
      { file: op.file, types: RESOLVE_EDGE_TYPES },
      `read resolve edges ${op.file}`,
    );
    for (const row of edgeRows) {
      const fromKey = row['fromKey'];
      const type = row['type'];
      const toLabel = labelOf(row['toLabels']);
      if (typeof fromKey !== 'string' || typeof type !== 'string' || toLabel === undefined)
        continue;
      const toKey = keyOf(toLabel, {
        id: row['toId'],
        fqn: row['toFqn'],
        path: row['toPath'],
        name: row['toName'],
      });
      if (toKey === undefined) continue;
      const props = row['props'];
      mergeInto(stored, edgeKey(fromKey, type, toLabel, toKey), isRecord(props) ? props : {});
    }
    const incoming = new Map<string, Record<string, unknown>>();
    for (const edge of op.edges) {
      if (!RESOLVE_EDGE_TYPES.includes(edge.type)) continue;
      mergeInto(
        incoming,
        edgeKey(edge.fromKey, edge.type, edge.toLabel, edge.toKey),
        edge.properties,
      );
    }
    if (!mapsEqual(stored, incoming)) return false;

    const storedCarrier = new Map<string, Record<string, unknown>>();
    for (const row of await ro(STORED_CARRIERS, { file: op.file }, `read carrier ${op.file}`)) {
      const id = row['id'];
      const carrier = carrierOf(row);
      if (typeof id === 'string' && carrier !== undefined) storedCarrier.set(id, carrier);
    }
    const incomingCarrier = new Map<string, Record<string, unknown>>();
    for (const row of op.nodes) {
      if (NODE_SPEC_BY_LABEL.get(row.label)?.ownership !== 'file-owned') continue;
      const carrier = carrierOf(row.properties);
      if (carrier !== undefined) incomingCarrier.set(row.key, carrier);
    }
    return mapsEqual(storedCarrier, incomingCarrier);
  }

  async function run(
    cypher: string,
    params: Readonly<Record<string, unknown>>,
    timeoutMs: number,
    readOnly: boolean,
    context: string,
  ): Promise<Timed<Row>> {
    try {
      return readOnly
        ? await client.roQuery<Row>(cypher, params, { timeoutMs })
        : await client.query<Row>(cypher, params, { timeoutMs });
    } catch (error) {
      throw toStoreError(error, context);
    }
  }

  /**
   * Runs plan(op). For a replace-file or delete-file the one statement carries its own seq guard
   * (cypher.ts) and RETURNs a row only when it wrote: writeFileOp passes `onNoRow`, and a reply
   * with no row returns its receipt instead (nothing written, no audit entry).
   */
  async function execute(
    op: WriteOp,
    start: number,
    onNoRow?: () => Promise<WriteReceipt>,
  ): Promise<WriteReceipt> {
    const plan = planner.plan(op);
    if ((op.kind === 'replace-file' || op.kind === 'delete-file') && plan.statements.length !== 1) {
      throw storeError(
        'WRITE_SHAPE_VIOLATION',
        `${contextOf(op)} planned ${plan.statements.length} statements; it must be exactly 1 (INV-3)`,
      );
    }
    const scope = plan.destructive;
    if (
      scope?.kind === 'whole-graph' &&
      (!allowDropGraph || scope.confirm !== WHOLE_GRAPH_CONFIRM)
    ) {
      throw storeError(
        'UNSAFE_DELETE_REFUSED',
        'a whole-graph delete needs allowDropGraph and the confirm token (INV-7)',
      );
    }

    let nodesWritten = 0;
    let edgesWritten = 0;
    let nodesDeleted = 0;
    let scaffoldNodes = 0;
    let scaffoldEdges = 0;
    const removed = new Set<string>();
    let rows = 0;
    // Sequential by design: merge-filesystem chunks land in order. A replace-file or delete-file
    // is one statement, so one round trip (INV-3).
    for (const statement of plan.statements) {
      const reply = await run(
        statement.cypher,
        statement.params,
        statement.timeoutMs,
        statement.readOnly,
        contextOf(op),
      );
      nodesWritten += metaCount(reply.meta, 'Nodes created');
      nodesDeleted += metaCount(reply.meta, 'Nodes deleted');
      edgesWritten += metaCount(reply.meta, 'Relationships created');
      rows += reply.data.length;
      for (const row of reply.data) {
        scaffoldNodes += nonNegativeInt(row['sweepScaffoldNodes']);
        scaffoldEdges += nonNegativeInt(row['sweepScaffoldEdges']);
        const ids = row['removedSymbolIds'];
        if (Array.isArray(ids)) {
          for (const id of ids) if (typeof id === 'string') removed.add(id);
        }
      }
      if (scope?.kind === 'entries') {
        for (const row of reply.data) {
          const entry = entryAuditRow(row, now, op.kind);
          if (entry !== undefined) audit.push(entry);
        }
      }
    }

    if (onNoRow !== undefined && rows === 0) return onNoRow();
    nodesWritten -= scaffoldNodes;
    nodesDeleted -= scaffoldNodes;
    edgesWritten -= scaffoldEdges;
    if (scope !== undefined && scope.kind !== 'entries') {
      audit.push({ at: now(), scope, nodesDeleted, calledBy: op.kind });
    }
    return {
      applied: true,
      nodesWritten,
      edgesWritten,
      nodesDeleted,
      statementCount: plan.statements.length,
      durationMs: Math.max(0, now() - start),
      ...(removed.size > 0 ? { removedSymbolIds: [...removed].toSorted(byCodeUnit) } : {}),
    };
  }

  async function writeFileOp(op: FileOp, start: number): Promise<WriteReceipt> {
    assertFileOpShape(op);
    const record = await fileRecord(op.file);
    if (record?.seq !== undefined && op.seq <= record.seq) {
      return notAppliedReceipt(
        { reason: 'stale-seq', current: record.seq },
        Math.max(0, now() - start),
      );
    }
    if (
      op.kind === 'replace-file' &&
      record?.seq !== undefined &&
      record.revision_id === op.revision_id &&
      (await resolveOutputEqual(op))
    ) {
      const advanced = await run(
        SEQ_ADVANCE,
        { file: op.file, seq: op.seq },
        queryTimeoutMs,
        false,
        `advance seq ${op.file}`,
      );
      if (advanced.data.length === 0) return notWritten(op, start);
      return notAppliedReceipt(
        { reason: 'revision-unchanged', revision_id: op.revision_id },
        Math.max(0, now() - start),
      );
    }
    // MemoryStore's order: a replace-file needs its FILE (the walker's) before anything is written.
    if (op.kind === 'replace-file' && record === undefined) {
      throw storeError('WRITE_SHAPE_VIOLATION', `no FILE node for ${op.file}`);
    }
    // The pre-read above is a fast path only: the statement re-checks the FILE and the seq itself,
    // atomically, so a writer that got in between is never overwritten (INV-13).
    return execute(op, start, () => notWritten(op, start));
  }

  /**
   * A guarded file statement that wrote nothing: re-read the FILE to say why. A replace-file whose
   * FILE is gone -> WRITE_SHAPE_VIOLATION (as the pre-read); else the stored seq passed op.seq ->
   * applied:false stale-seq. Never applied:true.
   */
  async function notWritten(op: FileOp, start: number): Promise<WriteReceipt> {
    const record = await fileRecord(op.file);
    if (op.kind === 'replace-file' && record === undefined) {
      throw storeError('WRITE_SHAPE_VIOLATION', `no FILE node for ${op.file}`);
    }
    return notAppliedReceipt(
      { reason: 'stale-seq', current: record?.seq ?? op.seq },
      Math.max(0, now() - start),
    );
  }

  return {
    graphName: client.graphName,
    capabilities,

    async open(): Promise<void> {
      isOpen = true;
    },

    /** Idempotent: the client (then onClose) closes once. */
    async close(): Promise<void> {
      isOpen = false;
      if (closed) return;
      closed = true;
      await client.close();
      if (options.onClose !== undefined) await options.onClose();
    },

    async write(op: WriteOp): Promise<WriteReceipt> {
      assertOpen();
      const start = now();
      if (op.kind === 'replace-file' || op.kind === 'delete-file') return writeFileOp(op, start);
      return execute(op, start);
    },

    overlayWriter(job: string): OverlayWriter {
      // SEAT: U10 (the overlay job and planOverlay land together)
      throw new Error(`not yet implemented (U10): overlayWriter(${job})`);
    },

    async fileStates(): Promise<readonly FileState[]> {
      assertOpen();
      const states: FileState[] = [];
      for (const row of await ro(FILE_STATES, {}, 'fileStates')) {
        const file = row['file'];
        if (typeof file !== 'string' || !isWorkspacePath(file)) continue;
        const revision = row['revision_id'];
        states.push({
          file,
          seq: asNumber(row['seq'], -1),
          revision_id: typeof revision === 'string' ? revision : '',
          nodeCount: asNumber(row['nodeCount'], 0),
        });
      }
      return states.toSorted((a, b) => byCodeUnit(a.file, b.file));
    },

    async nodeKeys(label: NodeLabel): Promise<readonly string[]> {
      assertOpen();
      const spec = NODE_SPEC_BY_LABEL.get(label);
      if (spec === undefined || !planner.allowedLabels.includes(label)) {
        throw storeError('STRUCTURAL_TOKEN_REJECTED', `unknown node label: ${label}`);
      }
      const keyProp = spec.key[0];
      // META_DATA declares no key: there is nothing to list.
      if (keyProp === undefined) return [];
      // Label and key property are structural tokens from the schema allowlist, never a caller value.
      const rows = await ro(
        `MATCH (n:${label}) RETURN n.${keyProp} AS key`,
        {},
        `nodeKeys ${label}`,
      );
      const keys: string[] = [];
      for (const row of rows) {
        const key = row['key'];
        if (typeof key === 'string') keys.push(key);
      }
      return keys;
    },

    async stats(): Promise<{ nodeCount: number; edgeCount: number; beyondMeasuredScale: boolean }> {
      assertOpen();
      const [row] = await ro(STATS, {}, 'stats');
      const nodeCount = asNumber(row?.['nodeCount'], 0);
      const edgeCount = asNumber(row?.['edgeCount'], 0);
      return { nodeCount, edgeCount, beyondMeasuredScale: nodeCount > softLimitNodes };
    },

    async readFile(
      file: WorkspacePath,
    ): Promise<{ nodes: readonly NodeRow[]; edges: readonly EdgeRow[] }> {
      assertOpen();
      const nodes: NodeRow[] = [];
      for (const row of await ro(READ_FILE_NODES, { file }, `readFile ${file}`)) {
        const label = labelOf(row['labels']);
        const props = row['props'];
        if (label === undefined || !isRecord(props)) continue;
        const key = keyOf(label, props);
        if (key === undefined) continue;
        const properties: Record<string, unknown> = { ...props };
        // A file-owned row's id travels in NodeRow.key, never in its properties (the planner's
        // CREATE sets n.id from row.key): give the row back as it was written, as MemoryStore does.
        if (NODE_SPEC_BY_LABEL.get(label)?.key[0] === 'id') delete properties['id'];
        if (label === 'FILE') {
          delete properties[FILE_CODE_SEQ];
          delete properties[FILE_CODE_REVISION];
        }
        nodes.push({ label, key, properties });
      }
      const edges: EdgeRow[] = [];
      for (const row of await ro(READ_FILE_EDGES, { file }, `readFile ${file}`)) {
        const fromLabel = labelOf(row['fromLabels']);
        const toLabel = labelOf(row['toLabels']);
        const rawType = row['type'];
        const type = typeof rawType === 'string' ? EDGE_TYPE_BY_NAME.get(rawType) : undefined;
        if (fromLabel === undefined || toLabel === undefined || type === undefined) continue;
        const fromKey = keyOf(fromLabel, { id: row['fromId'], path: row['fromPath'] });
        const toKey = keyOf(toLabel, {
          id: row['toId'],
          fqn: row['toFqn'],
          path: row['toPath'],
          name: row['toName'],
        });
        if (fromKey === undefined || toKey === undefined) continue;
        const props = row['props'];
        edges.push({
          type,
          fromLabel,
          fromKey,
          toLabel,
          toKey,
          properties: isRecord(props) ? { ...props } : {},
        });
      }
      // FalkorDB returns no insertion order (MemoryStore's readFile gives its own): nodes by
      // (label, key), edges by (fromKey, type, toLabel, toKey), code-unit order.
      return {
        nodes: nodes.toSorted((a, b) => byCodeUnit(a.label, b.label) || byCodeUnit(a.key, b.key)),
        edges: edges.toSorted((a, b) =>
          byCodeUnit(
            edgeKey(a.fromKey, a.type, a.toLabel, a.toKey),
            edgeKey(b.fromKey, b.type, b.toLabel, b.toKey),
          ),
        ),
      };
    },

    async staleNodes(): Promise<readonly StaleNode[]> {
      assertOpen();
      const stale: StaleNode[] = [];
      for (const row of await ro(STALE_NODES, {}, 'staleNodes')) {
        const { id, file, node_revision: nodeRevision, file_revision: fileRevision } = row;
        if (
          typeof id !== 'string' ||
          typeof file !== 'string' ||
          !isWorkspacePath(file) ||
          typeof nodeRevision !== 'string' ||
          typeof fileRevision !== 'string'
        ) {
          continue;
        }
        stale.push({ id, file, node_revision: nodeRevision, file_revision: fileRevision });
      }
      return stale.toSorted((a, b) => byCodeUnit(a.id, b.id));
    },

    auditLog(): readonly AuditEntry[] {
      return [...audit];
    },

    async read<T = Record<string, unknown>>(
      cypher: string,
      params: Readonly<Record<string, unknown>> = {},
      timeoutMs: number = queryTimeoutMs,
    ): Promise<Timed<T>> {
      assertOpen();
      try {
        return await client.roQuery<T>(cypher, params, { timeoutMs });
      } catch (error) {
        throw toStoreError(error, 'query');
      }
    },

    async schemaVersion(): Promise<number | undefined> {
      assertOpen();
      try {
        return await readSchemaVersion(client, queryTimeoutMs);
      } catch (error) {
        throw toStoreError(error, 'schema version');
      }
    },

    async readAll(): Promise<GraphPayload> {
      // REAL: sprint 81 (U5.1.2, controller decision 198a): the whole-graph read, paged by
      // internal node id windows of readPageSize (FalkorStore.readAll in types.ts).
      assertOpen();
      const [ceiling] = await ro(READ_ALL_CEILING, {}, 'readAll');
      const top = ceiling?.['top'];
      if (typeof top !== 'number' || !Number.isFinite(top)) {
        return { seq: -1, nodes: [], edges: [] };
      }
      const nodes: GraphNode[] = [];
      const edges: ReadAllEdge[] = [];
      for (let w = 0; w <= top; w += readPageSize) {
        const params = { from: w, to: w + readPageSize };
        for (const row of await ro(READ_ALL_NODES, params, 'readAll')) {
          const node = mapReadAllNode(row);
          if (node !== undefined) nodes.push(node);
        }
        for (const row of await ro(READ_ALL_EDGES, params, 'readAll')) {
          edges.push(mapReadAllEdge(row));
        }
      }
      return {
        seq: -1,
        nodes: nodes.toSorted((a, b) => byCodeUnit(a.id, b.id) || byCodeUnit(a.type, b.type)),
        edges: edges.toSorted(
          (a, b) =>
            byCodeUnit(a.source, b.source) ||
            byCodeUnit(a.type, b.type) ||
            byCodeUnit(a.target, b.target),
        ),
      };
    },
  };
}
