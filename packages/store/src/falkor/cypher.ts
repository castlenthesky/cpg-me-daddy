// The Cypher planner (U5.1.1, planner module): WriteOp -> parameterized statements. Ported from
// 27361a3 packages/engine/src/store/cypher.ts (planDelta/planFilesystem) and adapted to today's
// WriteOp (NodeRow/EdgeRow, WorkspacePath, seq, revision_id, merge-filesystem, merge-singleton).
// Pure: no client, no I/O.
// INV-28 (sprint 89e): every statement that writes also advances META_DATA.write_seq inside itself.
//
// REAL: createCypherPlanner: plan() for replace-file, delete-file (both decide their own outcome
//   before writing — no-file, stale-seq, revision-unchanged as decisions 138 and 148 compare the
//   resolve output, or applied — with the INV-25 orphan sweep, RETURNING one row: `outcome`,
//   `storedSeq`, `written`, `removedSymbolIds`, `sweepScaffoldNodes`, `sweepScaffoldEdges`,
//   controller decision 200), merge-filesystem (directories, files, HAS_ENTRY links, removals) and
//   merge-singleton; planFileOutcome (U5 S3, BMO-67, controller decision 200: the outcome head
//   alone for an op the planner refuses); planScopeDelete (file, subtree, whole-graph,
//   orphan-symbols, entries); allowedLabels/allowedEdgeTypes.
// SEAT (each throws `not yet implemented (<story>)`):
//   - planOverlay (U10): the overlay job's own plan.
//   - merge-filesystem moves (U5.1.1 follow-up): MemoryStore's moves are a SEAT too (U4).

import type { EdgeType, EdgeTypeSpec, NodeLabel, NodeLabelSpec } from '@cpg/model';
import {
  EDGE_TYPES,
  edgeSpec,
  isWorkspacePath,
  makeNodeId,
  NODE_LABELS,
  nodeSpec,
  WORKSPACE_ROOT,
} from '@cpg/model';
import type {
  CypherStatement,
  DeleteScope,
  EdgeRow,
  NodeRow,
  OverlayBatch,
  Properties,
  WriteOp,
  WritePlan,
  WritePlanner,
} from '../contract';
import { storeError } from '../error';
import { notImplemented } from './not-implemented';
import type { CypherPlannerOptions } from './types';

const DEFAULT_PLANNER_TIMEOUT_MS = 30_000;
/**
 * The rows (nodes + edges) one replace-file may carry (INV-4), cpg.config.yaml's
 * `store.falkor.max_rows_per_file`. Measured (issue 113; FalkorDB v4.20.4, one file through FalkorStore,
 * wall time and server peak memory): time and memory grow with the rows, and at about 400,000 the
 * slowest write, the compare and replacement of a file at its stored revision, took 7.0 s of the 30 s
 * TIMEOUT and the server 1.5 to 1.7 GB; 605,070 rows took 8.3 s and 2.0 GB. The table is
 * 06-measurements M-STORE-row-cap.
 */
export const DEFAULT_MAX_ROWS_PER_STATEMENT = 400_000;
/** The planner's default filesystemChunkRows. */
export const DEFAULT_FILESYSTEM_CHUNK_ROWS = 5000;
export const WHOLE_GRAPH_CONFIRM = 'I_AM_DROPPING_THE_ENTIRE_GRAPH';

/**
 * The FILE properties holding the code tier's record (MemoryStore keeps it beside the graph):
 * FileState.seq is FILE[FILE_CODE_SEQ] (-1 when absent); the revision the code nodes were written at
 * is FILE[FILE_CODE_REVISION] (removed by delete-file). Distinct from the walker's FILE.revision_id,
 * which FileState.revision_id reads and delete-file keeps.
 */
export const FILE_CODE_SEQ = 'code_seq';
export const FILE_CODE_REVISION = 'code_revision_id';

const FILE_CODE_OWNED_PROPS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.label === 'FILE').flatMap((spec) =>
    spec.properties.filter((prop) => prop.owner === 'code').map((prop) => prop.name),
  ),
);

type ReplaceFileOp = Extract<WriteOp, { kind: 'replace-file' }>;
type DeleteFileOp = Extract<WriteOp, { kind: 'delete-file' }>;
type MergeFilesystemOp = Extract<WriteOp, { kind: 'merge-filesystem' }>;

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(
      `createCypherPlanner: ${name} must be a positive integer, got ${String(value)}`,
    );
  }
  return value;
}

/** Drops null/undefined values and the key properties (they live in the MERGE pattern). INV-11. */
function prune(properties: Properties, drop: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === null || value === undefined || drop.includes(key)) continue;
    out[key] = value;
  }
  return out;
}

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/** Buckets in first-appearance order; never an empty bucket. */
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): [T, ...T[]][] {
  const groups = new Map<string, [T, ...T[]]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [item]);
    else bucket.push(item);
  }
  return [...groups.values()];
}

/** The schema's spec for `label`, or STRUCTURAL_TOKEN_REJECTED (the allowlist, L-09). */
function requireNodeSpec(label: unknown): NodeLabelSpec {
  const spec = typeof label === 'string' ? nodeSpec(label) : undefined;
  if (spec === undefined) {
    throw storeError('STRUCTURAL_TOKEN_REJECTED', `not a schema node label: ${String(label)}`);
  }
  return spec;
}

function requireEdgeSpec(type: unknown): EdgeTypeSpec {
  const spec = typeof type === 'string' ? edgeSpec(type) : undefined;
  if (spec === undefined) {
    throw storeError('STRUCTURAL_TOKEN_REJECTED', `not a schema edge type: ${String(type)}`);
  }
  return spec;
}

/** The single property a label is keyed on (META_DATA has none and is never a row or endpoint). */
function singleKey(spec: NodeLabelSpec): string {
  const [key] = spec.key;
  if (key === undefined || spec.key.length !== 1) {
    throw storeError('WRITE_SHAPE_VIOLATION', `${spec.label} has no single-property key`);
  }
  return key;
}

interface EndpointShape {
  readonly matchLabel: string;
  readonly keyProp: string;
}

/** `:CPG {id}` when co-labelled, else the label's own declared key; never a bare kind label (INV-22). */
function endpointShape(spec: NodeLabelSpec): EndpointShape {
  if (spec.cpgCoLabel) return { matchLabel: 'CPG', keyProp: 'id' };
  return { matchLabel: spec.label, keyProp: singleKey(spec) };
}

/** A WorkspacePath other than the root. */
function validFile(file: unknown): file is string {
  return typeof file === 'string' && isWorkspacePath(file) && file !== WORKSPACE_ROOT;
}

function validSeq(seq: unknown): boolean {
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0;
}

function validSymbols(symbols: unknown): symbols is readonly string[] {
  if (!Array.isArray(symbols)) return false;
  for (let i = 0; i < symbols.length; i += 1) {
    if (typeof symbols[i] !== 'string') return false;
  }
  return true;
}

function validEntryPaths(paths: unknown): paths is readonly string[] {
  if (!Array.isArray(paths) || paths.length === 0) return false;
  for (let i = 0; i < paths.length; i += 1) {
    if (!validFile(paths[i])) return false;
  }
  return true;
}

function fsNodeParamRows(rows: readonly NodeRow[]): unknown[] {
  return rows.map((row) => ({ key: row.key, props: prune(row.properties, ['path']) }));
}

interface NodeGroup {
  readonly spec: NodeLabelSpec;
  readonly rows: readonly NodeRow[];
}

interface EdgeGroup {
  readonly spec: EdgeTypeSpec;
  readonly from: EndpointShape;
  readonly to: EndpointShape;
  readonly rows: readonly EdgeRow[];
}

/** One UNWIND clause for a node group: CREATE for delete-create, MERGE on the key for merge-on-key. */
function nodeClause(spec: NodeLabelSpec, param: string): string {
  const keyProp = singleKey(spec);
  const labels = spec.cpgCoLabel ? `CPG:${spec.label}` : spec.label;
  const verb = spec.write === 'delete-create' ? 'CREATE' : 'MERGE';
  return `UNWIND $${param} AS row ${verb} (n:${labels} {${keyProp}: row.key}) SET n += row.props`;
}

function nodeParamRows(spec: NodeLabelSpec, rows: readonly NodeRow[]): unknown[] {
  const keyProp = singleKey(spec);
  return rows.map((row) => ({ key: row.key, props: prune(row.properties, [keyProp]) }));
}

/**
 * One UNWIND clause for an edge group, endpoints matched on their indexed key with the `WITH s, row`
 * barrier between the two MATCHes (INV-22; `carried` variables, e.g. merge-filesystem's `removed`,
 * ride the barrier). Every edge MERGEs on (source, type, target) and its type's identity
 * properties (controller decision 250) with a null-pruned `SET r +=`, as MemoryStore merges an
 * edge row (INV-24): rows repeating the whole identity merge, and a parallel row (another kind or
 * variable) MERGEs its own edge.
 * The endpoints are OPTIONAL MATCHes on purpose: a missing endpoint binds null and the MERGE fails
 * the whole statement with "Failed to create relationship; endpoint was not found", which FalkorDB
 * rolls back (checked on cpg-test, falkordb v4.20.4) and toStoreError maps to WRITE_SHAPE_VIOLATION,
 * as MemoryStore rejects a dangling edge. A plain MATCH would drop the row silently (applied:true
 * with the edge missing).
 */
function edgeClause(group: EdgeGroup, param: string, carried: readonly string[] = []): string {
  const { from, to, spec } = group;
  const names = spec.identityProperties ?? [];
  const pattern =
    names.length === 0 ? '' : ` {${names.map((name) => `${name}: row.props.${name}`).join(', ')}}`;
  return (
    `UNWIND $${param} AS row ` +
    `OPTIONAL MATCH (s:${from.matchLabel} {${from.keyProp}: row.from}) ` +
    `WITH ${[...carried, 's', 'row'].join(', ')} ` +
    `OPTIONAL MATCH (t:${to.matchLabel} {${to.keyProp}: row.to}) ` +
    `MERGE (s)-[r:${spec.type}${pattern}]->(t) SET r += row.props`
  );
}

/**
 * The code tier's seq guard (INV-13) inside the write statement itself, so the check and the write
 * are one atomic statement (no read-then-write race between two writers). replace-file: the FILE
 * must exist and hold a lower code_seq, else no row flows and nothing is written. delete-file: as
 * replace-file, except that a missing FILE passes (a delete-file needs no FILE, as in MemoryStore).
 * The delete guard filters by UNWINDing a one-or-zero-element list, never `WITH f WHERE f IS NULL
 * OR ...`: on falkordb v4.20.4 that WHERE after an OPTIONAL MATCH did NOT stop the delete behind it
 * (checked on cpg-test: a stale delete-file still deleted the file's nodes).
 *
 * INV-25 sweep framing: the touched SYMBOLs (`TOUCHED`) must be read before the file scope deletes
 * the edges to them, and wait on the guard's one row until the sweep. `_touched` is as long as the
 * old file's symbol list, and FalkorDB copies it into every row that carries it, so the delete and
 * each row clause run in a CALL that imports only `f` (`perRow`): one row in, one row out, whatever
 * they match or write, and none when the guard let none through. Carried on the rows instead, a
 * replace cost rows x touched symbols (issue 113; v4.20.4, a file of 160,789 rows: 30.4 s and
 * 5.7 GB, against 1.8 s and 0.8 GB). `ORPHAN_SWEEP` deletes each swept SYMBOL's and
 * its transient anchor's outgoing edges, then the nodes (never DETACH DELETE, INV-5), and ends in
 * an ungrouped aggregate (one row even when nothing was swept, binding `SWEPT`), so the guard is
 * re-checked after it and a statement that returns no row still means nothing was written.
 */
const REPLACE_GUARD = `MATCH (f:FILE {path: $file}) WHERE coalesce(f.${FILE_CODE_SEQ}, -1) < $seq WITH f`;
// Schema version 15 (ND-17): `_touched` is a pair, the SYMBOL fqns and the PACKAGE purls the
// file's nodes touch, so one variable rides every barrier for both sweeps.
const TOUCHED =
  'OPTIONAL MATCH (:CPG {file: $file})--(_t:SYMBOL) WITH f, collect(DISTINCT _t.fqn) AS _ts ' +
  'OPTIONAL MATCH (:CPG {file: $file})--(_tp:PACKAGE) ' +
  'WITH f, _ts, collect(DISTINCT _tp.purl) AS _tps WITH f, [_ts, _tps] AS _touched';
/** A clause that yields a row per node or edge, run without `_touched` on them (see above). */
const perRow = (clause: string, name: string): string =>
  `CALL { WITH f ${clause} RETURN count(*) AS _${name} } WITH f, _touched`;
const SWEPT = ', removedSymbolIds, removedPackageIds, sweepScaffoldNodes, sweepScaffoldEdges';
const deleteGuard = (carry = ''): string =>
  `OPTIONAL MATCH (f:FILE {path: $file}) WITH f${carry} ` +
  `UNWIND CASE WHEN f IS NULL OR coalesce(f.${FILE_CODE_SEQ}, -1) < $seq THEN [1] ELSE [] END AS _ok`;

/** The resolve edge types decision 138 compares on a same-revision replace-file. */
const RESOLVE_EDGE_TYPES: readonly string[] = [
  'CALLS',
  'REFERENCES',
  'USES_TYPE',
  'IMPORTS',
  'INHERITS_FROM',
  'LOADS',
  // Schema version 15 (ND-17): a manifest's edges change with the workspace (a REQUIRES link) and
  // IMPORTS_PACKAGE with the resolve pass, while the file's bytes stay the same.
  'DECLARES_PACKAGE',
  'REQUIRES',
  'IMPORTS_PACKAGE',
];

/** The node properties the resolution carrier (decisions 148, 272, 273) compares on file-owned nodes. */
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

/** The distinct single-property key names declared across all schema node labels. */
const KEY_PROPS: readonly string[] = [
  ...new Set(NODE_LABELS.flatMap((spec) => spec.key.slice(0, 1))),
];

/** Cypher expression reading a matched target node `_m`'s key property named by `_e.keyProp`. */
const TARGET_KEY = `CASE _e.keyProp ${KEY_PROPS.map((p) => `WHEN '${p}' THEN _m.${p}`).join(' ')} END`;

/** Null-aware equality predicate between stored node `_c` and op carrier `_k` for property `p`. */
const sameCarrier = (p: string): string =>
  `(_c.${p} = _k.${p} OR (_c.${p} IS NULL AND _k.${p} IS NULL))`;

/** An op of more edges than this has its resolve edges compared type by type (issue 113). */
const COMPARED_AT_ONCE = 1000;

/**
 * How many of the op's resolve edges the file holds, bound as `as`: those of `type`, or of every type. Once
 * per edge it reads the edges of the source, and a big file's MODULE has one per declaration, so there the
 * pattern names the type and reads that type alone (issue 113; v4.20.4, a file of 605,070 rows: 3.0 s
 * against 8.8 s). It never names several: FalkorDB then looks for each of them at every edge, 0.12 ms an edge
 * against 0.016 ms.
 */
function resolveEdgesHeld(as: string, type?: string): string {
  const [ofType, pattern, sameType] =
    type === undefined
      ? ['', '_r', 'type(_r) = _e.type AND ']
      : [`WITH _e WHERE _e.type = '${type}' `, `_r:${type}`, ''];
  return (
    `CALL { UNWIND $resolveEdges AS _e ${ofType}` +
    `OPTIONAL MATCH (_n:CPG {id: _e.from})-[${pattern}]->(_m) ` +
    `WHERE _n.file = $file AND ${sameType}_e.label IN labels(_m) AND ${TARGET_KEY} = _e.key ` +
    'AND properties(_r) = _e.props WITH _e.i AS _i, count(_r) AS _hits ' +
    `RETURN count(CASE WHEN _hits > 0 THEN 1 END) AS ${as} } `
  );
}

/**
 * Subquery deciding whether the file's stored resolve output equals `$resolveEdges`, `edges`' own, and
 * `$carriers` (decisions 138, 148, 155); runs only when `_cand` is true and binds `_same`.
 */
function resolveOutputSame(edges: readonly EdgeRow[]): string {
  const present = new Set<string>(edges.map(({ type }) => type));
  const apart =
    edges.length > COMPARED_AT_ONCE ? RESOLVE_EDGE_TYPES.filter((type) => present.has(type)) : [];
  const held = apart.length === 0 ? ['_me'] : apart.map((type) => `_me_${type}`);
  return (
    'CALL { WITH _cand UNWIND CASE WHEN _cand THEN [1] ELSE [] END AS _go ' +
    `CALL { OPTIONAL MATCH (:CPG {file: $file})-[_r]->() WHERE type(_r) IN [${RESOLVE_EDGE_TYPES.map((t) => `'${t}'`).join(', ')}] ` +
    'RETURN count(_r) AS _se } ' +
    `CALL { OPTIONAL MATCH (_c:CPG {file: $file}) WHERE ${RESOLVE_NODE_PROPERTIES.map((p) => `_c.${p} IS NOT NULL`).join(' OR ')} ` +
    'RETURN count(_c) AS _sc } ' +
    held.map((as, i) => resolveEdgesHeld(as, apart[i])).join('') +
    'CALL { UNWIND $carriers AS _k OPTIONAL MATCH (_c:CPG {id: _k.id}) ' +
    `WHERE _c.file = $file AND ${RESOLVE_NODE_PROPERTIES.map(sameCarrier).join(' AND ')} ` +
    'WITH _k.id AS _i, count(_c) AS _hits RETURN count(CASE WHEN _hits > 0 THEN 1 END) AS _mc } ' +
    `RETURN count(CASE WHEN _se = size($resolveEdges) AND ${held.join(' + ')} = _se AND _sc = size($carriers) ` +
    'AND _mc = _sc THEN 1 END) > 0 AS _same }'
  );
}

/**
 * Outcome head for `op`, a replace-file: reads the FILE, decides no-file | stale-seq | revision-unchanged |
 * applied in MemoryStore's order, and advances code_seq on revision-unchanged (decision 98).
 * revision-unchanged also needs the stored extract_build to equal `$build` (C-STORE INV-30): a FILE
 * with none, or a `$build` of null, never matches (null is never equal).
 */
function replaceOutcome(op: ReplaceFileOp): string {
  return (
    'OPTIONAL MATCH (f:FILE {path: $file}) ' +
    `WITH f, f.${FILE_CODE_SEQ} AS _cur, f.${FILE_CODE_SEQ} IS NOT NULL AND f.${FILE_CODE_SEQ} < $seq ` +
    `AND f.${FILE_CODE_REVISION} = $revision_id ` +
    "AND (coalesce(f.status, '') = 'error') = ($status = 'error') " +
    "AND coalesce(f.status, '') <> 'stale' " +
    'AND (f.error_reason = $error_reason OR (f.error_reason IS NULL AND $error_reason IS NULL)) ' +
    'AND (f.syntax_error = $syntax_error OR (f.syntax_error IS NULL AND $syntax_error IS NULL)) ' +
    'AND f.extract_build = $build ' +
    `AS _cand ${resolveOutputSame(op.edges)} ` +
    "WITH f, _cur, CASE WHEN f IS NULL THEN 'no-file' WHEN _cur >= $seq THEN 'stale-seq' " +
    "WHEN _same THEN 'revision-unchanged' ELSE 'applied' END AS outcome " +
    `FOREACH (_x IN CASE WHEN outcome = 'revision-unchanged' THEN [f] ELSE [] END | SET _x.${FILE_CODE_SEQ} = $seq) ` +
    'WITH outcome, _cur'
  );
}

/** Outcome head for delete-file: reads the FILE and decides stale-seq | applied (no FILE applies). */
const DELETE_OUTCOME =
  'OPTIONAL MATCH (f:FILE {path: $file}) ' +
  `WITH f.${FILE_CODE_SEQ} AS _cur, CASE WHEN f.${FILE_CODE_SEQ} >= $seq THEN 'stale-seq' ELSE 'applied' END AS outcome`;

/** Opening of the CALL subquery that runs the write-and-sweep chain only when outcome is applied. */
const APPLY =
  "CALL { WITH outcome UNWIND CASE WHEN outcome = 'applied' THEN [1] ELSE [] END AS _go";

/** Closing aggregation of APPLY: one row with written (0 or 1) and the sweep columns. */
const TALLY =
  'RETURN count(*) AS written, head(collect(removedSymbolIds)) AS removedSymbolIds, ' +
  'head(collect(removedPackageIds)) AS removedPackageIds, ' +
  'max(sweepScaffoldNodes) AS sweepScaffoldNodes, max(sweepScaffoldEdges) AS sweepScaffoldEdges }';

/**
 * INV-28: the clause that advances META_DATA.write_seq by 1 inside a statement when `cond` holds.
 * The singleton is matched by its label (it has no key); the advance is skipped when there is none.
 */
const advance = (cond: string): string =>
  'OPTIONAL MATCH (_meta:META_DATA) ' +
  `FOREACH (_m IN CASE WHEN _meta IS NOT NULL AND (${cond}) THEN [_meta] ELSE [] END | ` +
  'SET _m.write_seq = coalesce(_m.write_seq, 0) + 1)';
/** INV-28: a merge-filesystem add chunk's tail; it advances when its UNWIND had a row. */
const CHUNK_ADVANCE = `WITH count(*) AS _n ${advance('_n > 0')}`;
/** INV-28: the outcome head's advance (revision-unchanged wrote code_seq) and the planned statement's. */
const OUTCOME_ADVANCE = advance("outcome = 'revision-unchanged'");
const STATEMENT_ADVANCE = advance("written = 1 OR outcome = 'revision-unchanged'");

/** Final RETURN clause for planned replace-file and delete-file statements (one row, decision 200). */
const OUTCOME_RETURN = `RETURN outcome, _cur AS storedSeq, written${SWEPT}`;

/** Type guard for a non-null, non-array object record. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Decision 138's op side: resolve edge rows merged per (fromKey, type, toLabel, toKey) and the
 * type's identity property values (decision 250: REQUIRES is one edge per group), null-pruned.
 */
function resolveEdgeParams(edges: readonly EdgeRow[]): unknown[] {
  const merged = new Map<
    string,
    { from: unknown; type: string; label: unknown; key: unknown; props: Record<string, unknown> }
  >();
  for (const edge of edges) {
    if (!RESOLVE_EDGE_TYPES.includes(edge.type)) continue;
    const identity = (edgeSpec(edge.type)?.identityProperties ?? []).map((name) =>
      isPlainRecord(edge.properties) ? (edge.properties[name] ?? null) : null,
    );
    const id = JSON.stringify([edge.fromKey, edge.type, edge.toLabel, edge.toKey, ...identity]);
    const props = isPlainRecord(edge.properties) ? prune(edge.properties) : {};
    const prior = merged.get(id);
    merged.set(id, {
      from: edge.fromKey,
      type: edge.type,
      label: edge.toLabel,
      key: edge.toKey,
      props: prior === undefined ? props : { ...prior.props, ...props },
    });
  }
  return [...merged.values()].map((entry, i) => ({
    i,
    ...entry,
    keyProp: (typeof entry.label === 'string' ? nodeSpec(entry.label) : undefined)?.key[0] ?? null,
  }));
}

/** Decision 148's op side: each file-owned row's non-null carrier properties by key, the later row winning. */
function carrierParams(nodes: readonly NodeRow[]): unknown[] {
  const byKey = new Map<unknown, Record<string, unknown>>();
  for (const row of nodes) {
    const spec = typeof row.label === 'string' ? nodeSpec(row.label) : undefined;
    if (spec?.ownership !== 'file-owned' || !isPlainRecord(row.properties)) continue;
    let carrier: Record<string, unknown> | undefined;
    for (const name of RESOLVE_NODE_PROPERTIES) {
      const value = row.properties[name];
      if (value === null || value === undefined) continue;
      carrier ??= {};
      carrier[name] = value;
    }
    if (carrier !== undefined) byKey.set(row.key, carrier);
  }
  return [...byKey].map(([id, carrier]) => ({ id, ...carrier }));
}

/** The FILE row of an ERROR replace-file (C-STORE INV-26): label FILE, key the file, status 'error'. */
function errorRowOf(op: ReplaceFileOp): NodeRow | undefined {
  return op.nodes.find(
    (row) =>
      row.label === 'FILE' &&
      row.key === op.file &&
      isPlainRecord(row.properties) &&
      row.properties['status'] === 'error',
  );
}

/** The error row's error_reason when it is a string, else null. */
function errorReasonOf(row: NodeRow | undefined): string | null {
  const reason = row?.properties['error_reason'];
  return typeof reason === 'string' ? reason : null;
}

/** The ready row's syntax_error when it is a string, else null (null for an error op). */
function rowSyntaxErrorOf(op: ReplaceFileOp, errorRow: NodeRow | undefined): string | null {
  if (errorRow !== undefined) return null;
  const row = op.nodes.find((r) => r.label === 'FILE' && r.key === op.file);
  const value =
    row !== undefined && isPlainRecord(row.properties) ? row.properties['syntax_error'] : undefined;
  return typeof value === 'string' ? value : null;
}

/** Parameter bag bound by the outcome head for a replace-file or delete-file op. */
function outcomeParams(op: ReplaceFileOp | DeleteFileOp): Record<string, unknown> {
  return op.kind === 'replace-file'
    ? {
        file: op.file,
        seq: op.seq,
        revision_id: op.revision_id,
        resolveEdges: resolveEdgeParams(op.edges),
        carriers: carrierParams(op.nodes),
        status: errorRowOf(op) === undefined ? 'ready' : 'error',
        error_reason: errorReasonOf(errorRowOf(op)),
        syntax_error: rowSyntaxErrorOf(op, errorRowOf(op)),
        build: typeof op.build === 'string' && op.build !== '' ? op.build : null,
      }
    : { file: op.file, seq: op.seq };
}

/**
 * REAL (U5 refinement S3, BMO-67; controller decision 200): the outcome statement alone, for a
 * replace-file or delete-file the planner refuses. FalkorStore sends it in place of the plan, so
 * such an op is still answered stale-seq, revision-unchanged or no FILE before its refusal, as
 * MemoryStore answers those before it validates rows; the store throws the refusal only when this
 * statement answers applied.
 *
 * One statement, readOnly false (a revision-unchanged answer advances the FILE's code seq,
 * decision 98), carrying `timeoutMs`. It reads the op only into parameters, so it never throws on
 * rows the planner refuses. Parameters: file and seq; for a replace-file also revision_id,
 * resolveEdges, carriers, status, error_reason, syntax_error and build, the values plan() binds for
 * the same op:
 * - status: 'error' when the op is an error replace-file (its FILE row names status 'error'), else
 *   'ready'; error_reason: that row's error_reason when it is a string, else null (INV-26);
 * - syntax_error (L5f, decision 328b): the op's FILE row's syntax_error when it is a string, else
 *   null; null for an error replace-file;
 * - build (C-STORE INV-30, BMO-186): the op's build when it is a non-empty string, else null (so an
 *   op the planner refuses for its build is answered stale-seq or no FILE first, never matched);
 * - resolveEdges: the op's CALLS, IMPORTS, LOADS (BMO-204) and INHERITS_FROM rows merged per
 *   (fromKey, type, toLabel, toKey) in first-seen order, each { i (its index), from, type, label,
 *   key, keyProp (the label's declared key property, null for a label the schema lacks), props (the
 *   rows' properties null-pruned, a later row's value winning) } (decision 138);
 * - carriers: per file-owned row key in first-seen order, the later row winning, { id, and each of
 *   resolution_status, resolution_reason, target_module, target_symbol, base_resolution_status,
 *   base_resolution_reason, base_target_symbol, base_target_module the row holds non-null }, a row holding
 *   none left out (decisions 148, 155).
 * It returns ONE row: outcome ('no-file' | 'stale-seq' | 'revision-unchanged' | 'applied'; a
 * delete-file only 'stale-seq' | 'applied'), storedSeq (the code seq it read on the FILE, null
 * when none) and written 0. It contains no DELETE (INV-6) and no value of the op (INV-9).
 */
export function planFileOutcome(
  op: ReplaceFileOp | DeleteFileOp,
  timeoutMs: number,
): CypherStatement {
  // REAL: U5 S3 (controller decision 200)
  const head = op.kind === 'replace-file' ? replaceOutcome(op) : DELETE_OUTCOME;
  return {
    cypher: `${head} ${OUTCOME_ADVANCE} RETURN outcome, _cur AS storedSeq, 0 AS written`,
    params: outcomeParams(op),
    timeoutMs,
    readOnly: false,
  };
}
const ORPHAN_SWEEP =
  'WITH _touched[0] + $symbols AS _cands, _touched[1] + $packages AS _pcands ' +
  'CALL { WITH _pcands UNWIND _pcands AS _purl MATCH (_p:PACKAGE {purl: _purl}) ' +
  'WHERE indegree(_p) = 0 WITH DISTINCT _p, _p.purl AS _pp DELETE _p RETURN collect(_pp) AS _P } ' +
  'CREATE (_a) WITH _a, _cands, _P ' +
  'CALL { WITH _cands UNWIND _cands AS _fqn MATCH (_c:SYMBOL {fqn: _fqn}) ' +
  'RETURN collect(DISTINCT _c) AS _C } ' +
  "WITH _a, _P, [_x IN _C WHERE indegree(_x) = indegree(_x, 'ALIAS_OF')] AS _S " +
  'FOREACH (_x IN _S | CREATE (_a)-[:ALIAS_OF]->(_x)) WITH _a, _P, _S ' +
  'CALL { WITH _a, _S UNWIND CASE WHEN size(_S) = 0 THEN [] ELSE [_a] END AS _from ' +
  "CALL algo.BFS(_from, 2147483647, 'ALIAS_OF') YIELD nodes UNWIND nodes AS _n " +
  'RETURN collect(_n) AS _D } ' +
  'CALL { WITH _a, _D UNWIND [_a] + _D AS _y MATCH (_y)-[_e]->(_s) ' +
  "WHERE type(_e) = 'ALIAS_OF' WITH _s, count(_e) AS _inside WHERE indegree(_s) > _inside " +
  'RETURN collect(_s) AS _roots } ' +
  'CALL { WITH _a MATCH (_a)-[_seed]->() DELETE _seed RETURN count(*) AS _unseeded } ' +
  'FOREACH (_x IN _roots | CREATE (_a)-[:ALIAS_OF]->(_x)) ' +
  'WITH _a, _P, _D, _roots, size(_S) + size(_roots) AS _scaffoldEdges ' +
  'CALL { WITH _a, _roots UNWIND CASE WHEN size(_roots) = 0 THEN [] ELSE [_a] END AS _from ' +
  "CALL algo.BFS(_from, 2147483647, 'ALIAS_OF') YIELD nodes UNWIND nodes AS _n " +
  'RETURN collect(_n) AS _L } ' +
  'WITH _a, _P, _scaffoldEdges, list.dedup(_L + _D)[size(_L)..] AS _R ' +
  'UNWIND [_a] + _R AS _z ' +
  'WITH _z, _P, _scaffoldEdges, _z.fqn AS _gone, CASE WHEN _z = _a THEN 1 END AS _anchor ' +
  'OPTIONAL MATCH (_z)-[_r]->() DELETE _r ' +
  'WITH DISTINCT _z, _P, _gone, _anchor, _scaffoldEdges DELETE _z ' +
  'WITH collect(_gone) AS removedSymbolIds, head(collect(_P)) AS removedPackageIds, ' +
  'count(_anchor) AS sweepScaffoldNodes, max(_scaffoldEdges) AS sweepScaffoldEdges';
const ENTRIES_DELETE =
  'UNWIND range(0, size($paths) - 1) AS _i WITH _i, $paths[_i] AS _p ' +
  'OPTIONAL MATCH (_d:DIRECTORY {path: _p}) WITH _i, _p, _d ' +
  "OPTIONAL MATCH (_f:FILE {path: _p}) WITH _i, _d, _f, _p + '/' AS _lo " +
  'OPTIONAL MATCH (_ud:DIRECTORY) WHERE _d IS NOT NULL AND _ud.path STARTS WITH _lo ' +
  'WITH _i, _d, _f, _lo, collect(_ud) AS _uds ' +
  'OPTIONAL MATCH (_uf:FILE) WHERE _d IS NOT NULL AND _uf.path STARTS WITH _lo ' +
  'WITH _i, _d, _f, _uds, collect(_uf) AS _ufs ' +
  'WITH _i, _ufs + _uds + [_x IN [_d, _f] WHERE _x IS NOT NULL] AS _cover ' +
  'UNWIND CASE WHEN size(_cover) = 0 THEN [null] ELSE _cover END AS _n ' +
  'WITH _n, min(_i) AS _first, collect(_i) AS _is ' +
  'WITH _n, _first, _is, CASE WHEN _n IS NULL THEN 0 ELSE 1 END AS _took, ' +
  "CASE WHEN _n IS NOT NULL AND 'DIRECTORY' IN labels(_n) AND _n.path = $paths[_first] " +
  'THEN 1 ELSE 0 END AS _own ' +
  'OPTIONAL MATCH (_n)-[_e]-() DELETE _e WITH DISTINCT _n, _first, _is, _took, _own DELETE _n ' +
  'WITH _first, _is, _took, _own UNWIND _is AS _i ' +
  'WITH _i, sum(CASE WHEN _first = _i THEN _took ELSE 0 END) AS _deleted, ' +
  'max(CASE WHEN _first = _i THEN _own ELSE 0 END) AS _subtree ' +
  'WITH collect({i: _i, path: $paths[_i], subtree: _subtree = 1, deleted: _deleted}) AS removed';
const REMOVED_ROWS =
  'UNWIND removed AS _r RETURN _r.i AS removal, _r.path AS path, _r.subtree AS subtree, ' +
  '_r.deleted AS deleted ORDER BY removal';
/** INV-28: a removal statement's tail: advances when it removed an entry, or always when it also adds. */
const removedRows = (adds: boolean): string =>
  'WITH removed, reduce(_s = 0, _r IN removed | _s + _r.deleted) AS _rm ' +
  `${advance(adds ? 'true' : '_rm > 0')} WITH removed ${REMOVED_ROWS}`;

function edgeParamRows(spec: EdgeTypeSpec, rows: readonly EdgeRow[]): unknown[] {
  const names = spec.identityProperties ?? [];
  const held = new Map<string, { from: string; to: string; props: Record<string, unknown> }>();
  for (const row of rows) {
    for (const name of names) {
      if (row.properties[name] === undefined || row.properties[name] === null) {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `edge ${row.fromLabel}(${row.fromKey}) -[${row.type}]-> ${row.toLabel}(${row.toKey}) has no ${name}`,
        );
      }
    }
    const key = JSON.stringify([row.fromKey, row.toKey, ...names.map((n) => row.properties[n])]);
    const prior = held.get(key);
    if (prior === undefined) {
      held.set(key, { from: row.fromKey, to: row.toKey, props: prune(row.properties) });
    } else {
      prior.props = { ...prior.props, ...prune(row.properties) };
    }
  }
  return [...held.values()];
}

/** Groups edge rows by (type, resolved endpoint shapes); checks tokens and declared endpoints. */
function groupEdges(
  edges: readonly EdgeRow[],
  check: (row: EdgeRow, spec: EdgeTypeSpec) => void,
): EdgeGroup[] {
  const keyed = edges.map((row) => {
    const spec = requireEdgeSpec(row.type);
    const fromSpec = requireNodeSpec(row.fromLabel);
    const toSpec = requireNodeSpec(row.toLabel);
    if (typeof row.fromKey !== 'string' || typeof row.toKey !== 'string') {
      throw storeError('WRITE_SHAPE_VIOLATION', `${spec.type} edge row without endpoint keys`);
    }
    check(row, spec);
    if (!spec.from.includes(fromSpec.label) || !spec.to.includes(toSpec.label)) {
      throw storeError(
        'WRITE_SHAPE_VIOLATION',
        `${spec.type} may not run ${fromSpec.label} -> ${toSpec.label}`,
      );
    }
    const from = endpointShape(fromSpec);
    const to = endpointShape(toSpec);
    const key = `${spec.type}|${from.matchLabel}.${from.keyProp}|${to.matchLabel}.${to.keyProp}`;
    return { key, spec, from, to, row };
  });
  return groupBy(keyed, (item) => item.key).map((items) => {
    const [head] = items;
    return { spec: head.spec, from: head.from, to: head.to, rows: items.map((i) => i.row) };
  });
}

function rejectOverlay(spec: NodeLabelSpec | EdgeTypeSpec, what: string): void {
  if (spec.ownership === 'overlay') {
    throw storeError(
      'OWNERSHIP_VIOLATION',
      `${what} is overlay-owned: only planOverlay writes it (INV-10)`,
    );
  }
}

/**
 * The C-STORE WritePlanner over FalkorDB Cypher. Defaults: timeoutMs 30000, maxRowsPerStatement
 * 400000, filesystemChunkRows 5000; a non-positive or non-integer option is a RangeError.
 *
 * - replace-file: EXACTLY one statement (INV-3, decision 200): the outcome head (`replaceOutcome`,
 *   reading the FILE, comparing the resolve output via `resolveOutputSame` when code_seq < $seq
 *   and code_revision_id = $revision_id, deciding no-file | stale-seq | revision-unchanged |
 *   applied, and advancing code_seq on revision-unchanged; revision-unchanged also needs the stored
 *   FILE's status to be 'error' exactly when the op is an error replace-file and its error_reason to
 *   equal the row's, absent equal to absent: C-STORE INV-26; its syntax_error to equal
 *   `$syntax_error`, null equal to null: L5f, decision 328b; its extract_build to equal `$build`,
 *   none never matching: C-STORE INV-30; and never to be 'stale': decision 264),
 *   then inside `APPLY` (only when
 *   applied): the seq guard (FILE exists, code_seq < $seq), the SYMBOLs the file's `:CPG` nodes
 *   reach (`_touched`, read before the file scope deletes their edges), planScopeDelete's
 *   file-scope delete, then one UNWIND clause
 *   per node label (CREATE for delete-create, MERGE on the declared key for merge-on-key; the key
 *   out of and null/undefined pruned from the SET map, INV-11), then one per edge group (type +
 *   resolved endpoint shapes, `WITH s, row` barrier, INV-22), the delete and each clause in its own
 *   CALL without `_touched` (`perRow`), then planScopeDelete's `'orphan-symbols'` sweep (INV-25,
 *   decision 196; binding the op's SYMBOL keys in row order; linear greatest fixpoint via transient
 *   anchor and algo.BFS, never DETACH), the guard again carrying `removedSymbolIds`,
 *   `sweepScaffoldNodes` and `sweepScaffoldEdges`, then the FILE: code-owned row properties, status
 *   'ready', error_reason and stale_reason removed, `f.syntax_error = $syntax_error` (the row's
 *   string, or null: L5f, decision 328b) (C-STORE INV-26: for an error replace-file, status 'error',
 *   error_reason the row's or removed, and interface_hash, indexed_at, loc, syntax_error and
 *   stale_reason removed; stale_reason by decision 264), `f.extract_build = $build` (the op's, for
 *   an error replace-file too: C-STORE INV-30), `version = coalesce(f.version, 0) + 1`, FILE_CODE_SEQ and FILE_CODE_REVISION, closed
 *   by `TALLY` and `OUTCOME_RETURN` so the statement always returns ONE row: outcome, storedSeq,
 *   written (1 only when applied), removedSymbolIds, sweepScaffoldNodes and sweepScaffoldEdges. A
 *   missing edge endpoint fails the statement (see edgeClause). Rows (nodes + edges) above
 *   maxRowsPerStatement -> CAPACITY (INV-4). destructive = the file scope.
 * - delete-file: one statement (decision 200): the outcome head (`DELETE_OUTCOME`, deciding
 *   stale-seq | applied; no FILE still applies), then inside `APPLY` (only when applied): the seq
 *   guard (no FILE, or code_seq < $seq), the touched SYMBOLs, the file-scope delete in its CALL
 *   (`perRow`), planScopeDelete's `'orphan-symbols'`
 *   sweep (`$symbols = []`, INV-25, decision 196), the guard again carrying `removedSymbolIds`,
 *   `sweepScaffoldNodes` and `sweepScaffoldEdges`, then FILE_CODE_SEQ set and FILE_CODE_REVISION
 *   removed when a FILE exists, closed by `TALLY` and `OUTCOME_RETURN` so the statement always
 *   returns ONE row: outcome, storedSeq, written, removedSymbolIds, sweepScaffoldNodes and
 *   sweepScaffoldEdges. destructive = the file scope.
 * - merge-filesystem: DIRECTORY then FILE MERGE-on-path statements, then HAS_ENTRY links grouped by
 *   endpoint shape; each chunked at filesystemChunkRows. Removing '.' -> UNSAFE_DELETE_REFUSED;
 *   moves are a SEAT. With removals (controller decision 178) the plan is destructive, scope
 *   `{ kind: 'entries', paths: op.removals }` (order and repeats kept), and the removals run before
 *   every add, as MemoryStore applies them. When the op's rows (removals, directories, files and
 *   links together) fit in filesystemChunkRows it is ONE statement, so a rejected op (a link to an
 *   entry that is gone and not added again fails its MERGE) changes nothing (INV-20): the scope,
 *   then `UNWIND $directories AS row MERGE (n:DIRECTORY {path: row.key}) SET n += row.props`, the
 *   same for `$files` and FILE, then each HAS_ENTRY group as edgeClause over `$links<i>` carrying
 *   `removed`, each clause present only for a non-empty list and closed by
 *   `WITH removed, count(*) AS _<param>`, then REMOVED_ROWS: one row per removal path (removal,
 *   path, subtree, deleted), in path order. Above the limit: one statement per chunk of
 *   filesystemChunkRows removal paths (the scope then REMOVED_ROWS) first, then the add statements
 *   above. A removal path is never split across statements, so no reader sees half a subtree gone;
 *   between statements a reader can see the earlier removals applied and the later ones or the adds
 *   not yet (U5.1.1: filesystem ops may chunk at 5000 rows).
 * - merge-singleton: `MERGE (m:META_DATA) SET m += $metadata`, metadata pruned; with `createdAt`, a MATCH
 *   on it in the MERGE's place, which returns a row when it matched.
 * - mark-stale (C-STORE INV-27, controller decision 264): EXACTLY one statement, `UNWIND $files AS
 *   _row MATCH (f:FILE {path: _row.file}) WHERE f.<FILE_CODE_REVISION> IS NOT NULL AND
 *   f.<FILE_CODE_SEQ> < $seq AND f.status IN ['ready', 'stale'] SET f.status = 'stale',
 *   f.stale_reason = _row.stale_reason, f.<FILE_CODE_SEQ> = $seq RETURN count(f) AS marked`,
 *   binding `seq` and `files` (one `{ file, stale_reason }` per entry, in op order); FalkorStore's
 *   receipt takes `marked` as nodesWritten (edgesWritten 0, nodesDeleted 0, statementCount 1,
 *   applied true). Not destructive (no scope delete). A seq that is not a non-negative safe integer, a file that is not a WorkspacePath
 *   or is '.', a file named twice, or a stale_reason that is not a non-empty string ->
 *   WRITE_SHAPE_VIOLATION, thrown by plan() before any statement.
 * - Unknown label/type -> STRUCTURAL_TOKEN_REJECTED; overlay -> OWNERSHIP_VIOLATION (INV-10);
 *   DIRECTORY/META_DATA rows, HAS_ENTRY edges, a foreign file-owned row, a FILE row naming another
 *   file or a filesystem-owned property, or an edge endpoint that is not this op's row, an identity
 *   node or this file's FILE -> OWNERSHIP_VIOLATION (INV-12, L-03); duplicate rows, identity key
 *   mismatch, undeclared endpoints, bad path/seq, a replace-file whose build is not a non-empty
 *   string (C-STORE INV-30), and an error replace-file (its FILE row names status 'error') with
 *   another row, an edge, or a FILE row property besides status and error_reason ->
 *   WRITE_SHAPE_VIOLATION (C-STORE INV-26).
 * - Every value is a parameter (INV-9); labels/types come from the schema spec, never the row.
 *   No DETACH DELETE (INV-5); only planScopeDelete writes DELETE (INV-6). Every statement carries
 *   timeoutMs and readOnly false. The op is never mutated.
 */
export function createCypherPlanner(opts: CypherPlannerOptions = {}): WritePlanner {
  // REAL (planOverlay and merge-filesystem moves are SEATs; see header)
  const timeoutMs = positiveInt(opts.timeoutMs, DEFAULT_PLANNER_TIMEOUT_MS, 'timeoutMs');
  const maxRows = positiveInt(
    opts.maxRowsPerStatement,
    DEFAULT_MAX_ROWS_PER_STATEMENT,
    'maxRowsPerStatement',
  );
  const chunkRows = positiveInt(
    opts.filesystemChunkRows,
    DEFAULT_FILESYSTEM_CHUNK_ROWS,
    'filesystemChunkRows',
  );

  const statement = (cypher: string, params: Record<string, unknown>): CypherStatement => ({
    cypher,
    params,
    timeoutMs,
    readOnly: false,
  });

  /**
   * The ONLY emitter of the token DELETE (INV-6). Every scope binds its parameter.
   * 'orphan-symbols' (INV-25, controller decisions 176, 196) is composed into replace-file and
   * delete-file; it binds `$symbols` and reads `_touched`. Rule: D is the candidates and what they
   * reach over ALIAS_OF; roots are D with an edge in from outside D; Live is what roots reach;
   * R = D \ Live goes (dead cycles and self-loops included). Steps: CREATE one transient anchor
   * first (no label, no property: no reader can match it, no index holds it; deleted in-statement,
   * never committed, rolled back whole on TIMEOUT); link it to suspects (candidates with no edge in
   * from a non-SYMBOL) and algo.BFS for D; find roots by counting per-target edges from D and the
   * anchor against in-degree; re-point the anchor at roots and algo.BFS for Live; R via list.dedup;
   * delete R's and the anchor's outgoing edges then the nodes (never DETACH, INV-5). Ends on one
   * row binding `removedSymbolIds`, `sweepScaffoldNodes` (the anchor: 1) and `sweepScaffoldEdges`
   * (one per suspect plus one per root). Malformed `symbols` (not a list of strings) ->
   * UNSAFE_DELETE_REFUSED.
   * 'entries' (controller decision 178) is merge-filesystem's removals, a statement of its own or
   * the head of one. It binds `$paths` and removes what MemoryStore's merge-filesystem removes, in
   * the same order: for each path i, on what paths 0..i-1 left, a DIRECTORY at the path takes it,
   * the FILE at the path and every DIRECTORY and FILE whose path starts with `<path>/`; else the
   * FILE at the path. Computed in one pass: each covered node goes to the first path that covers it
   * on the graph as the statement found it, which is the sequential answer (when an earlier path
   * took the DIRECTORY at path i, it took everything at and under path i too). Each taken node's
   * edges go first, then the node (never DETACH, INV-5); no :CPG node, no SYMBOL. It ends on one row
   * binding `removed`: per path, `{i, path, subtree, deleted}` (subtree: the path took the DIRECTORY
   * at it; deleted: the nodes the path took). '.', a path that is no WorkspacePath, or an empty or
   * non-list `paths` -> UNSAFE_DELETE_REFUSED (the root is whole-graph's, INV-7).
   */
  function planScopeDelete(scope: DeleteScope): CypherStatement {
    // A JS caller can pass anything; the union is checked at runtime too.
    const loose = scope as Partial<Record<string, unknown>> | null | undefined;
    switch (loose?.['kind']) {
      case 'file': {
        const file = loose['file'];
        if (!validFile(file)) {
          throw storeError('UNSAFE_DELETE_REFUSED', `invalid file scope: ${String(file)}`);
        }
        return statement('MATCH (n:CPG {file: $file}) DELETE n', { file });
      }
      case 'subtree': {
        // Segment boundary: the prefix ends in '/', so `app` never matches `application/...`.
        const directory = loose['directory'];
        if (!validFile(directory)) {
          throw storeError(
            'UNSAFE_DELETE_REFUSED',
            `invalid subtree scope: ${String(directory)} (the root is whole-graph)`,
          );
        }
        return statement('MATCH (n:CPG) WHERE n.file STARTS WITH $prefix DELETE n', {
          prefix: `${directory}/`,
        });
      }
      case 'whole-graph': {
        // allowDropGraph is the store's check (INV-7); the confirm token is checked here too.
        const reason = loose['reason'];
        if (
          loose['confirm'] !== WHOLE_GRAPH_CONFIRM ||
          typeof reason !== 'string' ||
          reason.length === 0
        ) {
          throw storeError(
            'UNSAFE_DELETE_REFUSED',
            'whole-graph needs the confirm token and a reason',
          );
        }
        return statement('MATCH (n) DELETE n', {});
      }
      case 'orphan-symbols': {
        const symbols = loose['symbols'];
        if (!validSymbols(symbols)) {
          throw storeError('UNSAFE_DELETE_REFUSED', 'orphan-symbols needs a list of symbol fqns');
        }
        const packages = loose['packages'] ?? [];
        if (!validSymbols(packages)) {
          throw storeError('UNSAFE_DELETE_REFUSED', 'orphan-symbols needs a list of package purls');
        }
        return statement(ORPHAN_SWEEP, { symbols: [...symbols], packages: [...packages] });
      }
      case 'entries': {
        const paths = loose['paths'];
        if (!validEntryPaths(paths)) {
          throw storeError(
            'UNSAFE_DELETE_REFUSED',
            'entries scope needs a non-empty list of non-root workspace paths',
          );
        }
        return statement(ENTRIES_DELETE, { paths: [...paths] });
      }
      default:
        throw storeError('UNSAFE_DELETE_REFUSED', 'unknown delete scope');
    }
  }

  function planReplaceFile(op: ReplaceFileOp): WritePlan {
    if (!validFile(op.file)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid file path: ${String(op.file)}`);
    }
    if (!validSeq(op.seq)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
    }
    if (typeof op.revision_id !== 'string') {
      throw storeError('WRITE_SHAPE_VIOLATION', 'replace-file needs a revision_id');
    }
    if (typeof op.build !== 'string' || op.build === '') {
      throw storeError('WRITE_SHAPE_VIOLATION', 'replace-file needs a build: a non-empty string');
    }
    const file = op.file;
    const prefix = `${makeNodeId({ form: 'file', path: op.file })}:`;
    const errorRow = errorRowOf(op);
    if (errorRow !== undefined) {
      const reason = errorRow.properties['error_reason'];
      const extra = Object.keys(errorRow.properties).find(
        (name) => name !== 'status' && name !== 'error_reason',
      );
      if (
        op.nodes.length !== 1 ||
        op.edges.length !== 0 ||
        extra !== undefined ||
        (reason !== undefined && reason !== null && typeof reason !== 'string')
      ) {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `an error replace-file for ${file} must be its FILE row alone, naming only status and error_reason (a string), and no edges`,
        );
      }
    }

    // Rows: tokens, ownership (INV-10, INV-12, L-03), duplicates. FILE rows fold into the FILE SET.
    const seen = new Set<string>();
    const ownRowKeys = new Set<string>();
    const symbolKeys: string[] = [];
    const packageKeys: string[] = [];
    const nodeRows: { readonly spec: NodeLabelSpec; readonly row: NodeRow }[] = [];
    let fileProps: Record<string, unknown> = {};
    for (const row of op.nodes) {
      const spec = requireNodeSpec(row.label);
      rejectOverlay(spec, `node label ${spec.label}`);
      const rowKey = JSON.stringify([spec.label, row.key]);
      if (seen.has(rowKey)) {
        throw storeError('WRITE_SHAPE_VIOLATION', `duplicate node row: ${spec.label} ${row.key}`);
      }
      seen.add(rowKey);
      if (spec.ownership === 'file-owned') {
        if (
          typeof row.key !== 'string' ||
          !row.key.startsWith(prefix) ||
          row.properties['file'] !== file
        ) {
          throw storeError(
            'OWNERSHIP_VIOLATION',
            `file-owned row ${spec.label} ${row.key} does not belong to ${file}`,
          );
        }
        ownRowKeys.add(row.key);
        nodeRows.push({ spec, row });
      } else if (spec.ownership === 'identity') {
        if (typeof row.key !== 'string' || row.properties[singleKey(spec)] !== row.key) {
          throw storeError(
            'WRITE_SHAPE_VIOLATION',
            `identity row ${spec.label} key mismatch: ${row.key}`,
          );
        }
        if (spec.label === 'SYMBOL') symbolKeys.push(row.key);
        if (spec.label === 'PACKAGE') packageKeys.push(row.key);
        nodeRows.push({ spec, row });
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
        // status and version are the statement's own (a row's version would pin the bump).
        fileProps = {
          ...fileProps,
          ...prune(row.properties, [
            'status',
            'version',
            'error_reason',
            'stale_reason',
            'extract_build',
          ]),
        };
      } else {
        throw storeError(
          'OWNERSHIP_VIOLATION',
          `disallowed row label in replace-file: ${spec.label}`,
        );
      }
    }

    const edgeGroups = groupEdges(op.edges, (row, spec) => {
      rejectOverlay(spec, `edge type ${spec.type}`);
      if (spec.ownership !== 'file-owned' && spec.ownership !== 'identity') {
        throw storeError(
          'OWNERSHIP_VIOLATION',
          `disallowed edge type in replace-file: ${spec.type}`,
        );
      }
      // Cross-file travels through SYMBOL only (L-03): each endpoint is a row of this op, an
      // identity node, or this file's FILE.
      const ends: readonly (readonly [string, string])[] = [
        [row.fromLabel, row.fromKey],
        [row.toLabel, row.toKey],
      ];
      for (const [label, key] of ends) {
        const endSpec = requireNodeSpec(label);
        const allowed =
          endSpec.ownership === 'identity' ||
          (endSpec.label === 'FILE' && key === file) ||
          (endSpec.ownership === 'file-owned' && ownRowKeys.has(key));
        if (!allowed) {
          throw storeError(
            'OWNERSHIP_VIOLATION',
            `edge endpoint outside file scope: ${label}(${key}) on ${spec.type}`,
          );
        }
      }
    });

    const rowCount = op.nodes.length + op.edges.length;
    if (rowCount > maxRows) {
      throw storeError(
        'CAPACITY',
        `${file}: ${String(rowCount)} rows exceed maxRowsPerStatement ${String(maxRows)} (INV-4: never chunked)`,
      );
    }

    const scope: DeleteScope = { kind: 'file', file: op.file };
    const scopeDelete = planScopeDelete(scope);
    const sweepDelete = planScopeDelete({
      kind: 'orphan-symbols',
      symbols: symbolKeys,
      packages: packageKeys,
    });
    const params: Record<string, unknown> = {
      ...scopeDelete.params,
      ...sweepDelete.params,
      ...outcomeParams(op),
    };
    const parts: string[] = [
      replaceOutcome(op),
      APPLY,
      REPLACE_GUARD,
      TOUCHED,
      perRow(scopeDelete.cypher, 'deleted'),
    ];

    const nodeGroups: NodeGroup[] = groupBy(nodeRows, (entry) => entry.spec.label).map(
      (entries) => ({
        spec: entries[0].spec,
        rows: entries.map((entry) => entry.row),
      }),
    );
    nodeGroups.forEach((group, index) => {
      const name = `nodes${String(index)}`;
      params[name] = nodeParamRows(group.spec, group.rows);
      parts.push(perRow(nodeClause(group.spec, name), name));
    });
    edgeGroups.forEach((group, index) => {
      const name = `edges${String(index)}`;
      params[name] = edgeParamRows(group.spec, group.rows);
      parts.push(perRow(edgeClause(group, name), name));
    });

    parts.push(sweepDelete.cypher, `${REPLACE_GUARD}${SWEPT}`);

    // FILE: the code-owned half, status, a read-modify-write version bump (never MERGE+SET pinned
    // at 1), and the code tier's record.
    params['fileProps'] = fileProps;
    params['revision_id'] = op.revision_id;
    parts.push(
      'SET f += $fileProps, f.status = $status, f.error_reason = $error_reason, f.stale_reason = null, ' +
        (errorRow === undefined
          ? // `+=` keeps a property its map does not hold.
            `f.syntax_error = $syntax_error, ${'unextracted' in fileProps ? '' : 'f.unextracted = null, '}`
          : [...FILE_CODE_OWNED_PROPS]
              .filter(
                (p) =>
                  p !== 'status' &&
                  p !== 'version' &&
                  p !== 'error_reason' &&
                  p !== 'stale_reason' &&
                  p !== 'extract_build',
              )
              .map((p) => `f.${p} = null, `)
              .join('')) +
        'f.extract_build = $build, f.version = coalesce(f.version, 0) + 1, ' +
        `f.${FILE_CODE_SEQ} = $seq, f.${FILE_CODE_REVISION} = $revision_id ` +
        `WITH f.version AS version${SWEPT} ${TALLY} ${STATEMENT_ADVANCE} ${OUTCOME_RETURN}`,
    );

    return { statements: [statement(parts.join(' '), params)], destructive: scope };
  }

  function planDeleteFile(op: DeleteFileOp): WritePlan {
    if (!validFile(op.file)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid file path: ${String(op.file)}`);
    }
    if (!validSeq(op.seq)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
    }
    const scope: DeleteScope = { kind: 'file', file: op.file };
    const scopeDelete = planScopeDelete(scope);
    const sweepDelete = planScopeDelete({ kind: 'orphan-symbols', symbols: [] });
    const cypher =
      `${DELETE_OUTCOME} ${APPLY} ` +
      `${deleteGuard()} ${TOUCHED} ${perRow(scopeDelete.cypher, 'deleted')} ` +
      `${sweepDelete.cypher} ${deleteGuard(SWEPT)} ` +
      // FOREACH: SET on a null f (no FILE) is an error on FalkorDB, not a no-op.
      `FOREACH (x IN CASE WHEN f IS NULL THEN [] ELSE [f] END | ` +
      `SET x.${FILE_CODE_SEQ} = $seq, x.${FILE_CODE_REVISION} = null) ` +
      `WITH removedSymbolIds, removedPackageIds, sweepScaffoldNodes, sweepScaffoldEdges ${TALLY} ${STATEMENT_ADVANCE} ${OUTCOME_RETURN}`;
    return {
      statements: [
        statement(cypher, { ...scopeDelete.params, ...sweepDelete.params, seq: op.seq }),
      ],
      destructive: scope,
    };
  }

  function planMergeFilesystem(op: MergeFilesystemOp): WritePlan {
    if (op.removals.includes(WORKSPACE_ROOT)) {
      throw storeError('UNSAFE_DELETE_REFUSED', "merge-filesystem may not remove the root '.'");
    }
    if (op.moves.length > 0) {
      // SEAT: U5.1.1 merge-filesystem moves
      throw notImplemented('U5.1.1', 'merge-filesystem moves');
    }

    const nodeSets: readonly {
      readonly label: string;
      readonly param: string;
      readonly rows: readonly NodeRow[];
    }[] = [
      { label: 'DIRECTORY', param: 'directories', rows: op.directories },
      { label: 'FILE', param: 'files', rows: op.files },
    ];
    for (const { label, rows } of nodeSets) {
      for (const row of rows) {
        requireNodeSpec(row.label);
        if (
          row.label !== label ||
          typeof row.key !== 'string' ||
          !isWorkspacePath(row.key) ||
          row.properties['path'] !== row.key
        ) {
          throw storeError(
            'WRITE_SHAPE_VIOLATION',
            `invalid ${label} row: label=${row.label} key=${row.key}`,
          );
        }
      }
    }

    const linkGroups = groupEdges(op.links, (_row, spec) => {
      if (spec.type !== 'HAS_ENTRY') {
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `merge-filesystem links must be HAS_ENTRY, got ${spec.type}`,
        );
      }
    });

    const destructive: DeleteScope | undefined =
      op.removals.length > 0 ? { kind: 'entries', paths: [...op.removals] } : undefined;
    const totalRows =
      op.removals.length + op.directories.length + op.files.length + op.links.length;

    if (destructive !== undefined && totalRows <= chunkRows) {
      const scope = planScopeDelete(destructive);
      const parts: string[] = [scope.cypher];
      const params: Record<string, unknown> = { ...scope.params };
      for (const { label, param, rows } of nodeSets) {
        if (rows.length === 0) continue;
        params[param] = fsNodeParamRows(rows);
        parts.push(
          `UNWIND $${param} AS row MERGE (n:${label} {path: row.key}) SET n += row.props`,
          `WITH removed, count(*) AS _${param}`,
        );
      }
      linkGroups.forEach((group, index) => {
        const param = `links${String(index)}`;
        params[param] = edgeParamRows(group.spec, group.rows);
        parts.push(edgeClause(group, param, ['removed']), `WITH removed, count(*) AS _${param}`);
      });
      const adds = nodeSets.some(({ rows }) => rows.length > 0) || linkGroups.length > 0;
      parts.push(removedRows(adds));
      return { statements: [statement(parts.join(' '), params)], destructive };
    }

    const statements: CypherStatement[] = [];
    if (destructive !== undefined) {
      for (const part of chunk(op.removals, chunkRows)) {
        const scope = planScopeDelete({ kind: 'entries', paths: part });
        statements.push(statement(`${scope.cypher} ${removedRows(false)}`, scope.params));
      }
    }
    for (const { label, rows } of nodeSets) {
      const cypher = `UNWIND $rows AS row MERGE (n:${label} {path: row.key}) SET n += row.props ${CHUNK_ADVANCE}`;
      for (const part of chunk(rows, chunkRows)) {
        statements.push(statement(cypher, { rows: fsNodeParamRows(part) }));
      }
    }
    for (const group of linkGroups) {
      const cypher = `${edgeClause(group, 'rows')} ${CHUNK_ADVANCE}`;
      for (const part of chunk(group.rows, chunkRows)) {
        statements.push(statement(cypher, { rows: edgeParamRows(group.spec, part) }));
      }
    }
    return { statements, destructive };
  }

  function planMergeSingleton(metadata: Properties, createdAt: string | undefined): WritePlan {
    if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
      throw storeError('WRITE_SHAPE_VIOLATION', 'merge-singleton needs a metadata object');
    }
    // INV-28: write_seq belongs to the statement; no caller sets or rewinds it (null included).
    if (Object.hasOwn(metadata, 'write_seq')) {
      throw storeError('WRITE_SHAPE_VIOLATION', 'merge-singleton may not carry write_seq (INV-28)');
    }
    const set = 'SET m += $metadata, m.write_seq = coalesce(m.write_seq, 0) + 1';
    const only =
      createdAt === undefined
        ? statement(`MERGE (m:META_DATA) ${set}`, { metadata: prune(metadata) })
        : statement(`MATCH (m:META_DATA {created_at: $createdAt}) ${set} RETURN m.write_seq`, {
            metadata: prune(metadata),
            createdAt,
          });
    return { statements: [only], destructive: undefined };
  }

  function planMarkStale(op: Extract<WriteOp, { readonly kind: 'mark-stale' }>): WritePlan {
    if (!validSeq(op.seq)) {
      throw storeError('WRITE_SHAPE_VIOLATION', `invalid seq: ${String(op.seq)}`);
    }
    const named = new Set<string>();
    for (const entry of op.files) {
      if (!validFile(entry.file)) {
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
    const cypher =
      'UNWIND $files AS _row MATCH (f:FILE {path: _row.file}) ' +
      `WHERE f.${FILE_CODE_REVISION} IS NOT NULL AND f.${FILE_CODE_SEQ} < $seq ` +
      "AND f.status IN ['ready', 'stale'] " +
      `SET f.status = 'stale', f.stale_reason = _row.stale_reason, f.${FILE_CODE_SEQ} = $seq ` +
      `WITH count(f) AS marked ${advance('marked > 0')} RETURN marked`;
    return {
      statements: [
        statement(cypher, {
          seq: op.seq,
          files: op.files.map((entry) => ({ file: entry.file, stale_reason: entry.stale_reason })),
        }),
      ],
      destructive: undefined,
    };
  }

  return {
    plan(op: WriteOp): WritePlan {
      switch (op.kind) {
        case 'replace-file':
          return planReplaceFile(op);
        case 'delete-file':
          return planDeleteFile(op);
        case 'merge-filesystem':
          return planMergeFilesystem(op);
        case 'merge-singleton':
          return planMergeSingleton(op.metadata, op.createdAt);
        case 'mark-stale':
          // REAL
          return planMarkStale(op);
        default: {
          const kind: unknown = (op as { readonly kind?: unknown }).kind;
          throw storeError('WRITE_SHAPE_VIOLATION', `unknown write op kind: ${String(kind)}`);
        }
      }
    },
    planOverlay(_batch: OverlayBatch): WritePlan {
      // SEAT: U10 (overlay job)
      throw notImplemented('U10', 'planOverlay');
    },
    planScopeDelete,
    allowedLabels: NODE_LABELS.map((spec): NodeLabel => spec.label),
    allowedEdgeTypes: EDGE_TYPES.map((spec): EdgeType => spec.type),
  };
}
