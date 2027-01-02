// FalkorStore (U5.1.2, store module): the C-STORE GraphStore over a FalkorGraphClient and the
// planner. The archive's FalkorGraphStore (27361a3 packages/engine/src/store/falkordb-store.ts) ran
// planDelta's ops one by one and computed its counts from the delta; this is rebuilt on today's seam
// with MemoryStore (packages/sink/src/memory-graph-store.ts, file-writes.ts) as the reference
// behaviour: one command per file op in every outcome (controller decision 200), counts from the
// server's reply.
// REAL: open/close, write (one command per replace-file/delete-file in every outcome, decision 200;
// shape checks, execution, receipt, audit), fileStates, nodeKeys, stats, readFile, staleNodes,
// read, schemaVersion, auditLog, capabilities, readAll.
// BMO-203 (C-STORE INV-31): no read loses rows to FalkorDB's reply cap (reply-cap.ts).
// SEAT: overlayWriter (U10).

import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  NodeLabelSpec,
  WorkspacePath,
} from '@cpg/model';
import {
  compareCodeUnits,
  EDGE_TYPES,
  edgeSpec,
  isRecord,
  isWorkspacePath,
  makeNodeId,
  NODE_LABELS,
  WORKSPACE_ROOT,
} from '@cpg/model';
import type {
  AuditEntry,
  EdgeRow,
  FileState,
  NodeRow,
  OverlayWriter,
  StaleNode,
  StoreCapabilities,
  WriteOp,
  WritePlan,
  WritePlanner,
  WriteReceipt,
} from '../contract';
import { storeError } from '../error';
import { readSchemaVersion } from './bootstrap';
import {
  createCypherPlanner,
  DEFAULT_FILESYSTEM_CHUNK_ROWS,
  DEFAULT_MAX_ROWS_PER_STATEMENT,
  FILE_CODE_REVISION,
  FILE_CODE_SEQ,
  planFileOutcome,
  WHOLE_GRAPH_CONFIRM,
} from './cypher';
import { KEY_PROPS } from './key-props';
import {
  assertUnderCap,
  checkReadAll,
  collectedRows,
  graphCountsOf,
  META_STATS,
  readReplyCap,
} from './reply-cap';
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
// Every statement below is a constant: values reach Cypher only as parameters (INV-9). Two-MATCH
// statements carry a WITH barrier (INV-22). None writes.
// The code tier's record lives on FILE as two bookkeeping properties the planner writes
// (FILE_CODE_SEQ, FILE_CODE_REVISION); FileState.revision_id stays the walker's FILE.revision_id,
// as in MemoryStore. readFile hides the two (they are not schema properties).
const FILE_STATES =
  'MATCH (f:FILE) OPTIONAL MATCH (n:CPG {file: f.path}) WITH f, count(n) AS nodeCount ' +
  `RETURN collect({file: f.path, seq: f.${FILE_CODE_SEQ}, revision_id: f.revision_id, ` +
  'nodeCount: nodeCount}) AS rows ' +
  // INV-29: a path only code nodes hold (no FILE) is listed with seq -1 and revision ''. Counted
  // per file first, so the FILE lookup runs once per file, not once per node.
  'UNION ALL MATCH (c:CPG) WHERE c.file IS NOT NULL AND NOT c:FILE ' +
  'WITH c.file AS file, count(c) AS nodeCount ' +
  'OPTIONAL MATCH (g:FILE {path: file}) WITH file, nodeCount, g WHERE g IS NULL ' +
  "RETURN collect({file: file, seq: -1, revision_id: '', nodeCount: nodeCount}) AS rows";
const STATS =
  'MATCH (n) WITH count(n) AS nodeCount OPTIONAL MATCH ()-[r]->() ' +
  'RETURN nodeCount, count(r) AS edgeCount';
const READ_FILE_NODES =
  'MATCH (n:FILE {path: $file}) RETURN collect({labels: labels(n), props: properties(n)}) AS rows ' +
  'UNION ALL MATCH (n:CPG {file: $file}) RETURN collect({labels: labels(n), props: properties(n)}) AS rows';
type EdgeEnd = 'from' | 'to';
/** The column an edge read holds key property `prop` of one end in: fromId, toPurl. */
const endColumn = (end: EdgeEnd, prop: string): string =>
  `${end}${prop.charAt(0).toUpperCase()}${prop.slice(1)}`;
/** What an edge read returns of one end: its labels and whatever they may be keyed on (`endOf` reads it). */
const endColumns = (end: EdgeEnd, node: string): string =>
  [
    `${end}Labels: labels(${node})`,
    ...KEY_PROPS.map((prop) => `${endColumn(end, prop)}: ${node}.${prop}`),
  ].join(', ');
const EDGE_RETURN =
  `RETURN collect({${endColumns('from', 'n')}, type: type(r), props: properties(r), ` +
  `${endColumns('to', 'm')}}) AS rows`;
const READ_FILE_EDGES =
  `MATCH (n:FILE {path: $file})-[r]->(m) WHERE type(r) <> 'HAS_ENTRY' ${EDGE_RETURN} ` +
  `UNION ALL MATCH (n:CPG {file: $file})-[r]->(m) WHERE type(r) <> 'HAS_ENTRY' ${EDGE_RETURN}`;
/** P-B: ONE statement, anchored on the FILE index, then the :CPG(file) index behind a WITH barrier. */
const STALE_NODES =
  'MATCH (f:FILE) WHERE f.revision_id IS NOT NULL WITH f ' +
  'MATCH (n:CPG {file: f.path}) WHERE n.revision_id IS NOT NULL AND n.revision_id <> f.revision_id ' +
  'RETURN collect({id: n.id, file: n.file, node_revision: n.revision_id, file_revision: f.revision_id}) AS rows';
const READ_ALL_CEILING = 'MATCH (n) RETURN max(ID(n)) AS top';
const READ_ALL_NODES =
  'MATCH (n) WHERE ID(n) >= $from AND ID(n) < $to ' +
  'RETURN collect({labels: labels(n), props: properties(n)}) AS rows';
const READ_ALL_EDGES = `MATCH (n)-[r]->(m) WHERE ID(n) >= $from AND ID(n) < $to ${EDGE_RETURN}`;

type Row = Readonly<Record<string, unknown>>;
type FileOp = Extract<WriteOp, { readonly kind: 'replace-file' | 'delete-file' }>;

/** The node label among `labels` (never the :CPG co-label); undefined when none is a schema label. */
function labelOf(labels: unknown): NodeLabel | undefined {
  if (!Array.isArray(labels)) return undefined;
  for (const label of labels) {
    const known = typeof label === 'string' ? NODE_LABEL_BY_NAME.get(label) : undefined;
    if (known !== undefined) return known;
  }
  return undefined;
}

/** The value of `label`'s declared key among `props`. */
function keyOf(label: NodeLabel, props: Readonly<Record<string, unknown>>): string | undefined {
  const keyProp = NODE_SPEC_BY_LABEL.get(label)?.key[0];
  const value = keyProp === undefined ? undefined : props[keyProp];
  return typeof value === 'string' ? value : undefined;
}

/** One end of an edge read's row; undefined when it has no schema label or no key. */
function endOf(
  row: Row,
  end: EdgeEnd,
): { readonly label: NodeLabel; readonly key: string } | undefined {
  const label = labelOf(row[`${end}Labels`]);
  const keyProp = label === undefined ? undefined : NODE_SPEC_BY_LABEL.get(label)?.key[0];
  const key = keyProp === undefined ? undefined : row[endColumn(end, keyProp)];
  return label === undefined || typeof key !== 'string' ? undefined : { label, key };
}

/** Node id in GraphPayload form: makeNodeId for FILE/DIRECTORY, else the label's declared key. */
function nodeIdOf(label: NodeLabel, key: string): string | undefined {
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
  const key = keyOf(label, props);
  const id = key === undefined ? undefined : nodeIdOf(label, key);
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
  const [from, to] = [endOf(row, 'from'), endOf(row, 'to')];
  const source = from === undefined ? undefined : nodeIdOf(from.label, from.key);
  const target = to === undefined ? undefined : nodeIdOf(to.label, to.key);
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

/** An identity value as sort text: '' for none, a string as itself, anything else as JSON. */
function identityText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * The last edge-sort tie-break (controller decision 251): the two edges' identity property values,
 * in the type's declaration order, each in code-unit order. A type with none compares equal.
 */
function byIdentityValues(
  type: string,
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): number {
  for (const name of edgeSpec(type)?.identityProperties ?? []) {
    const order = compareCodeUnits(identityText(a?.[name]), identityText(b?.[name]));
    if (order !== 0) return order;
  }
  return 0;
}

/** One row of a whole-set read, or SCHEMA_INVALID when readAll's element is not a record. */
function readAllRow(element: unknown): Row {
  if (!isRecord(element)) {
    throw storeError(
      'SCHEMA_INVALID',
      `readAll: invalid row (${JSON.stringify(element) ?? String(element)})`,
    );
  }
  return element;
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
 * non-negative safe integer, file a WorkspacePath other than '.'; WRITE_SHAPE_VIOLATION), then
 * reaches FalkorDB as ONE command in every outcome (controller decision 200): the planner's one
 * statement, or `planFileOutcome(op, queryTimeoutMs)` when the planner throws, plans a whole-graph
 * scope without allowDropGraph and the confirm token (UNSAFE_DELETE_REFUSED, INV-7), or plans a
 * statement count other than 1 (WRITE_SHAPE_VIOLATION, INV-3). The one statement decides the
 * outcome atomically in MemoryStore's order and returns ONE row (`outcome`, `storedSeq`, `written`,
 * and sweep columns): `stale-seq` (number `storedSeq`) -> `applied:false` receipt (INV-13);
 * `revision-unchanged` (replace-file only; stored seq advanced inside the statement, decisions 98,
 * 138, 148) -> `applied:false` receipt; `no-file` (replace-file only) -> WRITE_SHAPE_VIOLATION;
 * `applied` with no plan -> throws the planner's refusal unchanged; `applied` with `written === 1`
 * -> applied receipt and audit; any other reply (not one record row, non-applied with `written`
 * other than 0, unknown outcome, `applied` with `written` other than 1) -> BACKEND, never a
 * receipt. A merge-singleton whose `createdAt` no META_DATA bears -> `applied:false`, `other-graph`.
 * A merge-filesystem or merge-singleton plans, refuses an unsafe whole-graph scope
 * (INV-7), and sends each statement as one client call (query, or roQuery when readOnly) with its
 * own timeoutMs. Receipt counts come from the reply metadata (Nodes created, Nodes deleted,
 * Relationships created), never from the op; removedSymbolIds from a `removedSymbolIds` column a
 * statement returns, sorted and deduplicated, present only when non-empty. The counts are net of
 * the INV-25 sweep's transient scaffold, which the statement returns as `sweepScaffoldNodes` and
 * `sweepScaffoldEdges` (controller decision 196), so they equal MemoryStore's for the same op. One
 * AuditEntry per destructive write (INV-8), except a merge-filesystem's 'entries' scope (controller
 * decision 178): MemoryStore's audit, one entry per removal path, from each row a statement returns
 * with a string `path`, a boolean `subtree` and a number `deleted` (cypher.ts REMOVED_ROWS): scope
 * `{ kind: 'subtree', directory: path }` when subtree, else `{ kind: 'file', file: path }`,
 * nodesDeleted `deleted`, calledBy the op kind, appended in row order as each statement lands, so a
 * chunked op that fails later still audits what it removed. A failure is mapped by toStoreError and
 * thrown, never reported as applied (the server's one atomic statement leaves the prior subgraph
 * intact, INV-20). BMO-203 (C-STORE INV-31): the planner is built at open() from the server's reply
 * cap (its filesystemChunkRows the smaller of 5000 and RESULTSET_SIZE) unless options.planner is
 * given; open() reads the cap and refuses 0, 1 or one it cannot read (readReplyCap); the whole-set reads are
 * collected (one row per UNION ALL branch); read() refuses an answer at the cap (CAPACITY); a
 * removal statement answering other than one row per path is BACKEND.
 */
export function createFalkorStore(options: FalkorStoreOptions): FalkorStore {
  // REAL
  const { client } = options;
  const queryTimeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const maxRowsPerStatement = options.maxRowsPerStatement ?? DEFAULT_MAX_ROWS_PER_STATEMENT;
  let builtPlanner: WritePlanner | undefined = options.planner;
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

  function plannerOf(): WritePlanner {
    if (builtPlanner === undefined) {
      throw storeError('STORE_NOT_OPEN', 'store is not open; call open() first');
    }
    return builtPlanner;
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

  /** UNSAFE_DELETE_REFUSED for a whole-graph scope without allowDropGraph and the token (INV-7). */
  function refuseUnsafe(plan: WritePlan): void {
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
  }

  /** Runs plan(op) for a merge-filesystem or merge-singleton, statement by statement. */
  async function execute(op: WriteOp, start: number): Promise<WriteReceipt> {
    const plan = plannerOf().plan(op);
    refuseUnsafe(plan);
    const replies: Timed<Row>[] = [];
    // Sequential by design: merge-filesystem chunks land in order.
    for (const statement of plan.statements) {
      const reply = await run(
        statement.cypher,
        statement.params,
        statement.timeoutMs,
        statement.readOnly,
        contextOf(op),
      );
      replies.push(reply);
      if (op.kind === 'merge-singleton' && op.createdAt !== undefined && reply.data.length === 0)
        return notAppliedReceipt({ reason: 'other-graph' }, now() - start);
      if (plan.destructive?.kind === 'entries') {
        for (const row of reply.data) {
          const entry = entryAuditRow(row, now, op.kind);
          if (entry !== undefined) audit.push(entry);
        }
        const paths = statement.params['paths'];
        if (Array.isArray(paths) && reply.data.length !== paths.length) {
          throw storeError(
            'BACKEND',
            `${contextOf(op)}: a removal statement answered ${String(reply.data.length)} row(s) for ${String(paths.length)} removal path(s); its removals landed, and the audit (INV-8) holds only the rows it answered (FalkorDB's reply cap may have cut the reply)`,
          );
        }
      }
    }
    return applied(op, plan, replies, start);
  }

  /** The applied receipt from the replies, and the audit entry of a destructive scope (INV-8). */
  function applied(
    op: WriteOp,
    plan: WritePlan,
    replies: readonly Timed<Row>[],
    start: number,
  ): WriteReceipt {
    let nodesWritten = 0;
    let edgesWritten = 0;
    let nodesDeleted = 0;
    const removed = new Set<string>();
    const removedPackages = new Set<string>();
    for (const reply of replies) {
      nodesWritten += metaCount(reply.meta, 'Nodes created');
      nodesDeleted += metaCount(reply.meta, 'Nodes deleted');
      edgesWritten += metaCount(reply.meta, 'Relationships created');
      for (const row of reply.data) {
        nodesWritten += nonNegativeInt(row['marked']);
        const scaffoldNodes = nonNegativeInt(row['sweepScaffoldNodes']);
        nodesWritten -= scaffoldNodes;
        nodesDeleted -= scaffoldNodes;
        edgesWritten -= nonNegativeInt(row['sweepScaffoldEdges']);
        const ids = row['removedSymbolIds'];
        if (Array.isArray(ids)) {
          for (const id of ids) if (typeof id === 'string') removed.add(id);
        }
        const purls = row['removedPackageIds'];
        if (Array.isArray(purls)) {
          for (const id of purls) if (typeof id === 'string') removedPackages.add(id);
        }
      }
    }
    const scope = plan.destructive;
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
      ...(removed.size > 0 ? { removedSymbolIds: [...removed].toSorted(compareCodeUnits) } : {}),
      ...(removedPackages.size > 0
        ? { removedPackageIds: [...removedPackages].toSorted(compareCodeUnits) }
        : {}),
    };
  }

  /** Executes a replace-file or delete-file as one command in every outcome (decision 200). */
  async function writeFileOp(op: FileOp, start: number): Promise<WriteReceipt> {
    assertFileOpShape(op);
    let plan: WritePlan | undefined;
    let refusal: unknown;
    try {
      plan = plannerOf().plan(op);
      refuseUnsafe(plan);
      if (plan.statements.length !== 1) {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `${contextOf(op)} planned ${plan.statements.length} statements; it must be exactly 1 (INV-3)`,
        );
      }
    } catch (error) {
      plan = undefined;
      refusal = error;
    }
    const statement = plan?.statements[0] ?? planFileOutcome(op, queryTimeoutMs);
    const reply = await run(
      statement.cypher,
      statement.params,
      statement.timeoutMs,
      statement.readOnly,
      contextOf(op),
    );
    const [first] = reply.data;
    const row = reply.data.length === 1 && isRecord(first) ? first : undefined;
    const outcome = row?.['outcome'];
    const storedSeq = row?.['storedSeq'];
    const wrote = row?.['written'];
    if (outcome !== 'applied' && wrote !== 0) {
      throw storeError('BACKEND', `${contextOf(op)}: ${String(outcome)} yet written`);
    }
    if (outcome === 'stale-seq' && typeof storedSeq === 'number') {
      return notAppliedReceipt(
        { reason: 'stale-seq', current: storedSeq },
        Math.max(0, now() - start),
      );
    }
    if (outcome === 'revision-unchanged' && op.kind === 'replace-file') {
      return notAppliedReceipt(
        { reason: 'revision-unchanged', revision_id: op.revision_id },
        Math.max(0, now() - start),
      );
    }
    if (outcome === 'no-file' && op.kind === 'replace-file') {
      throw storeError('WRITE_SHAPE_VIOLATION', `no FILE node for ${op.file}`);
    }
    if (outcome === 'applied' && plan === undefined) throw refusal;
    if (outcome !== 'applied' || plan === undefined || wrote !== 1) {
      throw storeError(
        'BACKEND',
        `${contextOf(op)}: the statement answered no outcome it could stand behind`,
      );
    }
    return applied(op, plan, [reply], start);
  }

  return {
    graphName: client.graphName,
    capabilities,

    async open(): Promise<void> {
      const cap = await readReplyCap(client);
      builtPlanner ??= createCypherPlanner({
        timeoutMs: queryTimeoutMs,
        maxRowsPerStatement,
        filesystemChunkRows: Math.min(DEFAULT_FILESYSTEM_CHUNK_ROWS, cap),
      });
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
      const fileRows = collectedRows(await ro(FILE_STATES, {}, 'fileStates'), 2, 'fileStates');
      for (const row of fileRows) {
        if (!isRecord(row)) continue;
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
      return states.toSorted((a, b) => compareCodeUnits(a.file, b.file));
    },

    async nodeKeys(label: NodeLabel): Promise<readonly string[]> {
      assertOpen();
      const spec = NODE_SPEC_BY_LABEL.get(label);
      if (spec === undefined || !plannerOf().allowedLabels.includes(label)) {
        throw storeError('STRUCTURAL_TOKEN_REJECTED', `unknown node label: ${label}`);
      }
      const keyProp = spec.key[0];
      // META_DATA declares no key: there is nothing to list.
      if (keyProp === undefined) return [];
      // Label and key property are structural tokens from the schema allowlist, never a caller value.
      const rows = collectedRows(
        await ro(
          `MATCH (n:${label}) RETURN collect(n.${keyProp}) AS rows`,
          {},
          `nodeKeys ${label}`,
        ),
        1,
        `nodeKeys ${label}`,
      );
      const keys: string[] = [];
      for (const key of rows) {
        if (typeof key === 'string') keys.push(key);
      }
      return keys;
    },

    async stats(): Promise<{ nodeCount: number; edgeCount: number; beyondMeasuredScale: boolean }> {
      assertOpen();
      const statsRows = await ro(STATS, {}, 'stats');
      if (statsRows.length !== 1) {
        throw storeError('BACKEND', `stats: expected 1 row; got ${String(statsRows.length)}`);
      }
      const [row] = statsRows;
      const nodeCount = asNumber(row?.['nodeCount'], 0);
      const edgeCount = asNumber(row?.['edgeCount'], 0);
      return { nodeCount, edgeCount, beyondMeasuredScale: nodeCount > softLimitNodes };
    },

    async readFile(
      file: WorkspacePath,
    ): Promise<{ nodes: readonly NodeRow[]; edges: readonly EdgeRow[] }> {
      assertOpen();
      const nodes: NodeRow[] = [];
      const nodeElements = collectedRows(
        await ro(READ_FILE_NODES, { file }, `readFile ${file}`),
        2,
        `readFile ${file}`,
      );
      for (const row of nodeElements) {
        if (!isRecord(row)) continue;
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
      const edgeElements = collectedRows(
        await ro(READ_FILE_EDGES, { file }, `readFile ${file}`),
        2,
        `readFile ${file}`,
      );
      for (const row of edgeElements) {
        if (!isRecord(row)) continue;
        const from = endOf(row, 'from');
        const to = endOf(row, 'to');
        const rawType = row['type'];
        const type = typeof rawType === 'string' ? EDGE_TYPE_BY_NAME.get(rawType) : undefined;
        if (from === undefined || to === undefined || type === undefined) continue;
        const props = row['props'];
        edges.push({
          type,
          fromLabel: from.label,
          fromKey: from.key,
          toLabel: to.label,
          toKey: to.key,
          properties: isRecord(props) ? { ...props } : {},
        });
      }
      // FalkorDB returns no insertion order (MemoryStore's readFile gives its own): nodes by
      // (label, key), edges by (fromKey, type, toLabel, toKey), then the identity values
      // (controller decision 251), code-unit order.
      return {
        nodes: nodes.toSorted(
          (a, b) => compareCodeUnits(a.label, b.label) || compareCodeUnits(a.key, b.key),
        ),
        edges: edges.toSorted(
          (a, b) =>
            compareCodeUnits(
              edgeKey(a.fromKey, a.type, a.toLabel, a.toKey),
              edgeKey(b.fromKey, b.type, b.toLabel, b.toKey),
            ) || byIdentityValues(a.type, a.properties, b.properties),
        ),
      };
    },

    async staleNodes(): Promise<readonly StaleNode[]> {
      assertOpen();
      const stale: StaleNode[] = [];
      const staleRows = collectedRows(await ro(STALE_NODES, {}, 'staleNodes'), 1, 'staleNodes');
      for (const row of staleRows) {
        if (!isRecord(row)) continue;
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
      return stale.toSorted((a, b) => compareCodeUnits(a.id, b.id));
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
      const cap = await readReplyCap(client);
      let reply: Timed<T>;
      try {
        reply = await client.roQuery<T>(cypher, params, { timeoutMs });
      } catch (error) {
        throw toStoreError(error, 'query');
      }
      assertUnderCap(reply.data.length, cap);
      return reply;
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
      const before = graphCountsOf(await ro(META_STATS, {}, 'readAll'));
      const ceilingRows = await ro(READ_ALL_CEILING, {}, 'readAll');
      if (ceilingRows.length !== 1) {
        throw storeError(
          'BACKEND',
          `readAll: max(ID(n)) answered ${String(ceilingRows.length)} rows; expected 1`,
        );
      }
      const top = ceilingRows[0]?.['top'];
      const nodes: GraphNode[] = [];
      const edges: ReadAllEdge[] = [];
      const labelCounts: Record<string, number> = {};
      const typeCounts: Record<string, number> = {};
      if (typeof top === 'number' && Number.isFinite(top)) {
        for (let w = 0; w <= top; w += readPageSize) {
          const params = { from: w, to: w + readPageSize };
          const nodeElements = collectedRows(
            await ro(READ_ALL_NODES, params, 'readAll'),
            1,
            'readAll',
          );
          for (const element of nodeElements) {
            const row = readAllRow(element);
            const label = labelOf(row['labels']);
            if (label !== undefined) labelCounts[label] = (labelCounts[label] ?? 0) + 1;
            const node = mapReadAllNode(row);
            if (node !== undefined) nodes.push(node);
          }
          const edgeElements = collectedRows(
            await ro(READ_ALL_EDGES, params, 'readAll'),
            1,
            'readAll',
          );
          for (const element of edgeElements) {
            const edge = mapReadAllEdge(readAllRow(element));
            typeCounts[edge.type] = (typeCounts[edge.type] ?? 0) + 1;
            edges.push(edge);
          }
        }
      }
      const after = graphCountsOf(await ro(META_STATS, {}, 'readAll'));
      checkReadAll(before, after, { labels: labelCounts, types: typeCounts });
      return {
        seq: -1,
        nodes: nodes.toSorted(
          (a, b) => compareCodeUnits(a.id, b.id) || compareCodeUnits(a.type, b.type),
        ),
        edges: edges.toSorted(
          (a, b) =>
            compareCodeUnits(a.source, b.source) ||
            compareCodeUnits(a.type, b.type) ||
            compareCodeUnits(a.target, b.target) ||
            // Then the identity values (controller decision 251).
            byIdentityValues(a.type ?? '', a.data, b.data),
        ),
      };
    },
  };
}
