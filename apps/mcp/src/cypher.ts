// query_cypher (U10.1 part 2c, sprint 90j, C-MCP I-32; owner decision 279, controller decision 280):
// one read-only Cypher query on the FalkorDB graph, through GraphSource.query and CpgEngine.read alone
// (GRAPH.RO_QUERY: FalkorDB refuses a write, never our own parsing), with how far the graph can be
// trusted stated on every answer: the rows are whatever the query returns, so the answer says how
// many code files are not ready and whether the graph changed while it ran.

import { engineFailureOf, fileNotReady, isNotWhole } from '@cpg/engine';
import { CPG_SCHEMA, WORKSPACE_ROOT, errorMessage, isWorkspacePath, makeNodeId } from '@cpg/model';
import type { NodeLabel } from '@cpg/model';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope, EnvelopeErrorCode } from './envelope';
import type { GraphSource } from './graph-source';
import { DEFAULT_BUDGET_TOKENS, tokensOf } from './page';
import { graphUnavailable } from './symbols';
import {
  UNLINKED_CALLS_BY_NAME,
  UNLINKED_CALLS_NOTE,
  UNLINKED_CALLS_QUERY,
  readsCallEdges,
  unlinkedCallsIn,
} from './unlinked';
import type { UnlinkedCalls } from './unlinked';

/** The longest query text, in UTF-16 code units. */
export const CYPHER_MAX_QUERY = 16_384;
/** timeout_ms when absent; the most it may be (C-CLI queryTimeoutMs's default, the CLI's ceiling). */
const CYPHER_DEFAULT_TIMEOUT_MS = 5000;
export const CYPHER_MAX_TIMEOUT_MS = 30_000;
/** At most this many params, each name CYPHER_PARAM_NAME, a list at most CYPHER_MAX_LIST long. */
export const CYPHER_MAX_PARAMS = 64;
export const CYPHER_MAX_LIST = 1000;
/** The driver writes names unescaped into its `CYPHER k=v` prefix, so a name is an identifier. */
export const CYPHER_PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Each FILE count read's TIMEOUT, whatever timeout_ms the query has. */
const TRUST_COUNT_TIMEOUT_MS = 5000;

const FILE_LABEL: NodeLabel = 'FILE';
/**
 * The FILE count read, before and after the query: one row per (status, language) pair with its
 * count and the sum of its FILE versions (FILE.version: bumped by every replace of the file's code,
 * on both stores), so a file rewritten in place moves its row. The label is a NodeLabel, so the
 * compiler checks it against CPG_SCHEMA.
 */
const TRUST_COUNT_QUERY = `MATCH (f:${FILE_LABEL}) RETURN f.status AS status, f.language AS language, f.syntax_error IS NOT NULL OR f.unextracted IS NOT NULL AS damaged, count(f) AS n, sum(coalesce(f.version, 0)) AS versions`;

const META_LABEL: NodeLabel = 'META_DATA';
/**
 * The write counter read, first and last (sprint 90l; C-STORE INV-28, controller decision 284):
 * META_DATA's write_seq, which every applied write statement advances inside itself, with created_at,
 * which a GRAPH.DELETE and a fresh bootstrap renew while write_seq restarts at 0.
 */
export const TRUST_COUNTER_QUERY = `MATCH (m:${META_LABEL}) RETURN m.write_seq AS write_seq, m.created_at AS created_at LIMIT 1`;

type CypherScalar = string | number | boolean | null;
export type CypherParam = CypherScalar | readonly CypherScalar[];

export interface QueryCypherArgs {
  readonly query: string;
  readonly params?: Readonly<Record<string, CypherParam>> | undefined;
  readonly timeout_ms?: number | undefined;
}

/**
 * query_cypher's answer, under source.status() read first: its state is the envelope's status and
 * trust.state, and its error graphUnavailable's, whatever a later status() says.
 *
 * 1. A source whose status().store is 'memory' answers `cypher-needs-falkor` (CYPHER_NEEDS_FALKOR)
 *    and calls nothing else: never a Cypher subset over the memory graph. Only 'memory' is refused:
 *    a store still null (the config not loaded yet) goes on to the reads, which give null.
 * 2. Five reads through source.query, in order, each awaited before the next:
 *    a. TRUST_COUNTER_QUERY with TRUST_COUNT_TIMEOUT_MS and params undefined (the counter before);
 *    b. TRUST_COUNT_QUERY with TRUST_COUNT_TIMEOUT_MS and params undefined (the "before" counts);
 *    c. args.query unchanged, with args.timeout_ms ?? CYPHER_DEFAULT_TIMEOUT_MS and args.params as
 *       given (undefined when absent): never rewritten, never interpolated;
 *    d. TRUST_COUNT_QUERY again (the "after" counts);
 *    e. TRUST_COUNTER_QUERY again (the counter after).
 *    source.status().generation is read just before (a) and just after (e).
 *    Any of them giving null (no session) answers graphUnavailable(state, the first status' error)
 *    at once, with no further read. The query (c) rejecting answers an error envelope at once:
 *    code `query-timeout` for an engine-timeout EngineError (engineFailureOf), `query-rejected` for
 *    engine-rejected (FalkorDB or its driver refused the query: a write, a syntax error, a value it
 *    cannot take), `read-failed` for anything else, a graph that is not whole (isNotWhole) included;
 *    message the error's message (String() of a
 *    non-Error), verbatim. A count read (a or c) rejecting fails the answer too, never rows without
 *    trust, and never in the query's name: always `read-failed`, message "the FILE count read before
 *    the query failed: " (b) or "the FILE count read after the query failed: " (d) and the error's
 *    message as above. A counter read (a or e) rejecting is `read-failed`, "the write counter read
 *    before the query failed: " (a) or "the write counter read after the query failed: " (e) and the
 *    error's message.
 *    When args.query may read CALLS or REFERENCES edges (readsCallEdges), one read more, between (c)
 *    and (d): UNLINKED_CALLS_QUERY with TRUST_COUNT_TIMEOUT_MS and params undefined (issue 127, I-37).
 *    Null is graphUnavailable too. Rejecting, it is `read-failed`, "the unlinked call count read
 *    failed: " and the error's message; a row without a count is `read-failed`, "the unlinked call
 *    count read gave a row without a count".
 * 3. The counts of one count read, summed over its rows: each row's status and language are its
 *    `status` and `language` when strings, else null; its `n` must be a non-negative integer and its
 *    `versions` a finite number (else the answer is `read-failed`, "the FILE count read gave a row without a count", as soon as that
 *    read answers, with no further read). L5f (decision 328b): TRUST_COUNT_QUERY also returns
 *    `f.syntax_error IS NOT NULL OR f.unextracted IS NOT NULL AS damaged`, and a row's `damaged` is true only when the value is
 *    exactly true. code_files_not_ready
 *    sums n over rows with fileNotReady(status, language, damaged) (graph-index.ts: error, stale and
 *    indexing files, unparsed ones, damaged ones, and ones not read whole); stale_files over status 'stale'; error_files
 *    over status 'error'.
 * 4. A counter reading is valid when its first row's write_seq is a non-negative integer and its
 *    created_at a string; else (no row: a graph no bootstrap made; or another value) it is not.
 *    The query changed under us when the generation moved, or the two count reads' rows differ,
 *    compared as multisets of (status, language, damaged, n, versions) after step 3's normalising (their
 *    order never counts), or both counter readings are valid and differ in write_seq or in
 *    created_at (C-STORE INV-28: every applied write statement advances write_seq, the resolver's
 *    edges between files included; an outside GRAPH.DELETE and a fresh bootstrap restart it with a
 *    new created_at). The counter may move with no change (a MERGE of identical rows), so it may
 *    over-report, never miss. `trust` is { state, generation (the later read), counted, write_seq:
 *    { before, after } (each a valid reading's write_seq, else null), created_at (the after
 *    reading's when valid, else null), code_files_not_ready, stale_files, error_files (the after
 *    counts) }, and after that read unlinked_calls: { its counts (UnlinkedCalls), note:
 *    UNLINKED_CALLS_NOTE, list_by_name: UNLINKED_CALLS_BY_NAME }, no key without it. It never makes the
 *    answer partial: partial says that files are missing or moving and that waiting or a repair helps,
 *    while nearly every graph has such calls. counted is 'changed-during-query' when it changed, else
 *    'before-and-after' when both counter readings are valid, else 'no-write-counter' (INV-28: a reading with either value
 *    missing proves nothing unchanged).
 * 5. Rows: QueryResult's rows, each turned into an array in `columns` order (a key a row lacks is
 *    null), each value by renderValue with the node ids of the WHOLE result (every row, nested
 *    values included: one RO_QUERY is one snapshot). Rows are taken in order while the tokensOf sum
 *    of the rendered rows taken stays at or under DEFAULT_BUDGET_TOKENS; the first row over is not
 *    taken, and nothing after it, even a first row alone over the budget. No cursor: a re-run is not
 *    the same answer; ORDER BY with SKIP and LIMIT pages.
 *    columns are QueryResult.columns as readQuery gives them: the reply's header names in the
 *    server's order (Timed.columns, sprint 89e), so an alias that reads as an array index keeps its
 *    place and a query with no rows still names its columns.
 * 6. result { columns, rows (the taken ones), row_count (QueryResult.rowCount: the rows FalkorDB
 *    returned, every row the query gives: an answer at the server's RESULTSET_SIZE never arrives,
 *    the store refuses it with CAPACITY, C-STORE INV-31, so the query is query-rejected), returned
 *    (rows.length), elapsed_ms (QueryResult.elapsedMs), trust } in pagedEnvelope(state, result, [],
 *    { truncated: returned < row_count, cursor: null }, code_files_not_ready after), then partial
 *    forced true when counted is not 'before-and-after'. So partial is true when the state is not
 *    ready, any code FILE is not ready (stale and error ones included), the graph changed, or the
 *    write counter could not show that it did not.
 *
 * renderValue (deterministic JSON for one reply; every object's keys in the order written here), by
 * the first rule that applies:
 * - null and undefined: null. A string or boolean: itself. A finite number: itself; NaN, Infinity
 *   and -Infinity: their String().
 * - An array: each element rendered.
 * - A node, a plain object (prototype Object.prototype or null) whose own keys are exactly id,
 *   labels and properties, id a number, labels an array of strings, properties a plain object:
 *   { kind: 'node', id: cpgIdOf(labels, properties), labels: sorted in code-unit order, properties:
 *   rendered as a map }.
 * - An edge, a plain object whose own keys are exactly id, relationshipType, sourceId,
 *   destinationId and properties (type a string, the ids numbers, properties a plain object):
 *   { kind: 'edge', type, from, to, falkor_internal_from, falkor_internal_to, properties: as a map }.
 *   from is the CPG id of the node with FalkorDB id sourceId in the same result, when one is there
 *   and its CPG id is not null, else null; falkor_internal_from is sourceId exactly when from is
 *   null, else null. to and falkor_internal_to likewise from destinationId. FalkorDB reuses an
 *   internal id after a delete: it is never a stable id, and is never looked up with a second query.
 * - A path, a plain object whose own keys are exactly nodes and edges, arrays of nodes and of edges
 *   as above: { kind: 'path', nodes, edges }, each rendered as above.
 * - Any other plain object, a map: its own keys in code-unit order, each value rendered.
 * - Anything else (a temporal value, say): its String().
 * A map literal built with exactly a node's, an edge's or a path's keys and types is rendered as one:
 * the driver gives all of them as plain objects, so nothing else can tell them apart.
 *
 * cpgIdOf(labels, properties) is the id FalkorStore.readAll gives the node, the one every other tool
 * shows: the first of labels that names a CPG_SCHEMA node label decides; its key is that label's
 * first key property; the key's value must be a string. FILE and DIRECTORY: makeNodeId({ form 'file'
 * or 'directory', path }) when the path isWorkspacePath, and for FILE is not WORKSPACE_ROOT; every
 * other label: the key's value. Null when no label is known, the label has no key (META_DATA), the
 * value is not a string, or the path test fails. Never guessed.
 */
// REAL
export async function queryCypher(source: GraphSource, args: QueryCypherArgs): Promise<Envelope> {
  const status = source.status();
  const state = status.state;
  if (status.store === 'memory') {
    return errorEnvelope(state, 'cypher-needs-falkor', CYPHER_NEEDS_FALKOR);
  }
  const unavailable = (): Envelope => graphUnavailable(state, status.error);
  const failed = (code: EnvelopeErrorCode, message: string): Envelope =>
    errorEnvelope(state, code, message);

  const generationBefore = source.status().generation;
  let counterBefore: CounterRead | null;
  try {
    counterBefore = await counterRead(source);
  } catch (error: unknown) {
    return failed(
      'read-failed',
      `the write counter read before the query failed: ${errorMessage(error)}`,
    );
  }
  if (counterBefore === null) return unavailable();
  let before: CountRead | 'bad' | null;
  try {
    before = await countRead(source);
  } catch (error: unknown) {
    return failed(
      'read-failed',
      `the FILE count read before the query failed: ${errorMessage(error)}`,
    );
  }
  if (before === null) return unavailable();
  if (before === 'bad') return failed('read-failed', BAD_COUNT);

  let found;
  try {
    found = await source.query(
      args.query,
      args.timeout_ms ?? CYPHER_DEFAULT_TIMEOUT_MS,
      args.params,
    );
  } catch (error: unknown) {
    const kind = engineFailureOf(error)?.kind;
    const code: EnvelopeErrorCode =
      kind === 'engine-timeout'
        ? 'query-timeout'
        : kind === 'engine-rejected' && !isNotWhole(error)
          ? 'query-rejected'
          : 'read-failed';
    return failed(code, errorMessage(error));
  }
  if (found === null) return unavailable();

  let unlinked: UnlinkedCalls | null | undefined;
  if (readsCallEdges(args.query)) {
    try {
      const counted = await source.query(UNLINKED_CALLS_QUERY, TRUST_COUNT_TIMEOUT_MS, undefined);
      if (counted === null) return unavailable();
      unlinked = unlinkedCallsIn(counted.rows);
    } catch (error: unknown) {
      return failed('read-failed', `the unlinked call count read failed: ${errorMessage(error)}`);
    }
    if (unlinked === null) {
      return failed('read-failed', 'the unlinked call count read gave a row without a count');
    }
  }

  let after: CountRead | 'bad' | null;
  try {
    after = await countRead(source);
  } catch (error: unknown) {
    return failed(
      'read-failed',
      `the FILE count read after the query failed: ${errorMessage(error)}`,
    );
  }
  if (after === null) return unavailable();
  if (after === 'bad') return failed('read-failed', BAD_COUNT);
  let counterAfter: CounterRead | null;
  try {
    counterAfter = await counterRead(source);
  } catch (error: unknown) {
    return failed(
      'read-failed',
      `the write counter read after the query failed: ${errorMessage(error)}`,
    );
  }
  if (counterAfter === null) return unavailable();
  const generation = source.status().generation;

  const validBefore = counterBefore.valid;
  const validAfter = counterAfter.valid;
  const bothValid = validBefore !== null && validAfter !== null;
  const changed =
    generation !== generationBefore ||
    rowsKey(before.rows) !== rowsKey(after.rows) ||
    (bothValid &&
      (validBefore.write_seq !== validAfter.write_seq ||
        validBefore.created_at !== validAfter.created_at));
  const counted = changed
    ? 'changed-during-query'
    : bothValid
      ? 'before-and-after'
      : 'no-write-counter';

  const ids = new Map<number, string>();
  for (const row of found.rows) for (const value of Object.values(row)) collectIds(value, ids);
  const taken: unknown[][] = [];
  let used = 0;
  for (const row of found.rows) {
    const rendered = found.columns.map((c) => renderValue(row[c], ids));
    used += tokensOf(rendered);
    if (used > DEFAULT_BUDGET_TOKENS) break;
    taken.push(rendered);
  }
  const result = {
    columns: found.columns,
    rows: taken,
    row_count: found.rowCount,
    returned: taken.length,
    elapsed_ms: found.elapsedMs,
    trust: {
      state,
      generation,
      counted,
      write_seq: { before: validBefore?.write_seq ?? null, after: validAfter?.write_seq ?? null },
      created_at: validAfter?.created_at ?? null,
      code_files_not_ready: after.notReady,
      stale_files: after.stale,
      error_files: after.error,
      ...(unlinked === undefined
        ? {}
        : {
            unlinked_calls: {
              ...unlinked,
              note: UNLINKED_CALLS_NOTE,
              list_by_name: UNLINKED_CALLS_BY_NAME,
            },
          }),
    },
  };
  const envelope = pagedEnvelope(
    state,
    result,
    [],
    { truncated: taken.length < found.rowCount, cursor: null },
    after.notReady,
  );
  return counted === 'before-and-after' ? envelope : { ...envelope, partial: true };
}

interface CounterValue {
  readonly write_seq: number;
  readonly created_at: string;
}
interface CounterRead {
  readonly valid: CounterValue | null;
}

// REAL: one write counter read; null when no session, valid null when the first row is no reading.
async function counterRead(source: GraphSource): Promise<CounterRead | null> {
  const found = await source.query(TRUST_COUNTER_QUERY, TRUST_COUNT_TIMEOUT_MS, undefined);
  if (found === null) return null;
  const row = found.rows[0];
  const seq = row?.['write_seq'];
  const created = row?.['created_at'];
  if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0 && typeof created === 'string') {
    return { valid: { write_seq: seq, created_at: created } };
  }
  return { valid: null };
}

const BAD_COUNT = 'the FILE count read gave a row without a count';

interface CountRow {
  readonly status: string | null;
  readonly language: string | null;
  readonly damaged: boolean;
  readonly n: number;
  readonly versions: number;
}
interface CountRead {
  readonly rows: readonly CountRow[];
  readonly notReady: number;
  readonly stale: number;
  readonly error: number;
}

// REAL: one FILE count read; null when no session, 'bad' when a row has no usable count.
async function countRead(source: GraphSource): Promise<CountRead | 'bad' | null> {
  const found = await source.query(TRUST_COUNT_QUERY, TRUST_COUNT_TIMEOUT_MS, undefined);
  if (found === null) return null;
  const rows: CountRow[] = [];
  let notReady = 0;
  let stale = 0;
  let error = 0;
  for (const row of found.rows) {
    const n = row['n'];
    const versions = row['versions'];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return 'bad';
    if (typeof versions !== 'number' || !Number.isFinite(versions)) return 'bad';
    const status = typeof row['status'] === 'string' ? row['status'] : null;
    const language = typeof row['language'] === 'string' ? row['language'] : null;
    const damaged = row['damaged'] === true;
    rows.push({ status, language, damaged, n, versions });
    if (fileNotReady(status, language, damaged)) notReady += n;
    if (status === 'stale') stale += n;
    if (status === 'error') error += n;
  }
  return { rows, notReady, stale, error };
}

// REAL: the rows as a sorted multiset key.
function rowsKey(rows: readonly CountRow[]): string {
  return JSON.stringify(
    rows.map((r) => JSON.stringify([r.status, r.language, r.damaged, r.n, r.versions])).toSorted(),
  );
}

type Plain = Readonly<Record<string, unknown>>;

// REAL
function isPlain(v: unknown): v is Plain {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function hasKeys(v: Plain, keys: readonly string[]): boolean {
  const own = Object.keys(v).toSorted();
  return own.length === keys.length && keys.toSorted().every((k, i) => k === own[i]);
}

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

interface FalkorNode {
  readonly id: number;
  readonly labels: string[];
  readonly properties: Plain;
}
interface FalkorEdge {
  readonly relationshipType: string;
  readonly sourceId: number;
  readonly destinationId: number;
  readonly properties: Plain;
}

// REAL
function asNode(v: unknown): FalkorNode | null {
  if (!isPlain(v) || !hasKeys(v, ['id', 'labels', 'properties'])) return null;
  const { id, labels, properties } = v;
  if (typeof id !== 'number' || !isStrings(labels) || !isPlain(properties)) return null;
  return { id, labels, properties };
}

// REAL
function asEdge(v: unknown): FalkorEdge | null {
  if (
    !isPlain(v) ||
    !hasKeys(v, ['id', 'relationshipType', 'sourceId', 'destinationId', 'properties'])
  ) {
    return null;
  }
  const { id, relationshipType, sourceId, destinationId, properties } = v;
  if (
    typeof id !== 'number' ||
    typeof relationshipType !== 'string' ||
    typeof sourceId !== 'number' ||
    typeof destinationId !== 'number' ||
    !isPlain(properties)
  ) {
    return null;
  }
  return { relationshipType, sourceId, destinationId, properties };
}

// REAL
function asPath(v: unknown): { nodes: FalkorNode[]; edges: FalkorEdge[] } | null {
  if (!isPlain(v) || !hasKeys(v, ['nodes', 'edges'])) return null;
  const { nodes, edges } = v;
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return null;
  const ns: FalkorNode[] = [];
  const es: FalkorEdge[] = [];
  for (const n of nodes) {
    const node = asNode(n);
    if (node === null) return null;
    ns.push(node);
  }
  for (const e of edges) {
    const edge = asEdge(e);
    if (edge === null) return null;
    es.push(edge);
  }
  return { nodes: ns, edges: es };
}

const LABELS = new Map<string, (typeof CPG_SCHEMA.nodes)[number]>(
  CPG_SCHEMA.nodes.map((n) => [n.label, n]),
);

// REAL: FalkorStore.readAll's id for a node; null when it has none. Never guessed.
function cpgIdOf(labels: readonly string[], properties: Plain): string | null {
  const label = labels.find((l) => LABELS.has(l));
  if (label === undefined) return null;
  const key = LABELS.get(label)?.key[0];
  if (key === undefined) return null;
  const value = properties[key];
  if (typeof value !== 'string') return null;
  if (label === 'FILE' || label === 'DIRECTORY') {
    if (!isWorkspacePath(value) || (label === 'FILE' && value === WORKSPACE_ROOT)) return null;
    return makeNodeId({ form: label === 'FILE' ? 'file' : 'directory', path: value });
  }
  return value;
}

// REAL: FalkorDB id -> CPG id for every node anywhere in a value.
function collectIds(v: unknown, ids: Map<number, string>): void {
  if (Array.isArray(v)) {
    for (const x of v) collectIds(x, ids);
    return;
  }
  if (!isPlain(v)) return;
  const node = asNode(v);
  if (node !== null) {
    const id = cpgIdOf(node.labels, node.properties);
    if (id !== null) ids.set(node.id, id);
    return;
  }
  for (const x of Object.values(v)) collectIds(x, ids);
}

// REAL: a plain object's keys in code-unit order, values rendered.
function renderMap(v: Plain, ids: ReadonlyMap<number, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[k] = renderValue(v[k], ids);
  }
  return out;
}

// REAL
function renderNode(n: FalkorNode, ids: ReadonlyMap<number, string>): Record<string, unknown> {
  return {
    kind: 'node',
    id: cpgIdOf(n.labels, n.properties),
    labels: n.labels.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    properties: renderMap(n.properties, ids),
  };
}

// REAL
function renderEdge(e: FalkorEdge, ids: ReadonlyMap<number, string>): Record<string, unknown> {
  const from = ids.get(e.sourceId) ?? null;
  const to = ids.get(e.destinationId) ?? null;
  return {
    kind: 'edge',
    type: e.relationshipType,
    from,
    to,
    falkor_internal_from: from === null ? e.sourceId : null,
    falkor_internal_to: to === null ? e.destinationId : null,
    properties: renderMap(e.properties, ids),
  };
}

// REAL
function renderValue(v: unknown, ids: ReadonlyMap<number, string>): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (Array.isArray(v)) return v.map((x) => renderValue(x, ids));
  if (isPlain(v)) {
    const node = asNode(v);
    if (node !== null) return renderNode(node, ids);
    const edge = asEdge(v);
    if (edge !== null) return renderEdge(edge, ids);
    const path = asPath(v);
    if (path !== null) {
      return {
        kind: 'path',
        nodes: path.nodes.map((n) => renderNode(n, ids)),
        edges: path.edges.map((e) => renderEdge(e, ids)),
      };
    }
    return renderMap(v, ids);
  }
  return stringOf(v);
}

/** Anything else (a temporal value, say) is its String(): its own toString when it has one. */
function stringOf(value: unknown): string {
  return String(value);
}

/** query_cypher's refusal on the memory store (C-MCP I-32), with how to configure falkor. */
const CYPHER_NEEDS_FALKOR =
  "query_cypher runs Cypher on FalkorDB, and this server's store is memory. Set consumers.store: falkor (with store.falkor host, port and graph) in cpg.config.yaml, run cpg index to fill that graph, and restart the server.";

/**
 * The description's example queries, over edges the graph writes now (controller decision 280): each
 * runs on the integration fixture with a non-empty answer (cypher.integration.test.ts), with `params`.
 */
export const QUERY_CYPHER_EXAMPLES: readonly {
  readonly what: string;
  readonly query: string;
  readonly params: Readonly<Record<string, CypherParam>>;
}[] = [
  {
    what: 'the resolved call sites of methods named $name, through re-exports (ALIAS_OF), as paths',
    query:
      'MATCH p = (c:CALL)-[:CALLS {status: "resolved"}]->(:SYMBOL)-[:ALIAS_OF*0..5]->(:SYMBOL)<-[:DEFINES]-(m:METHOD {name: $name}) RETURN p ORDER BY c.id LIMIT 20',
    params: { name: 'helper' },
  },
  {
    what: "what a method's control flow reaches from its entry within 50 steps",
    query:
      'MATCH (m:METHOD {id: $id})-[:CFG*1..50]->(s) RETURN DISTINCT s.id AS id, [l IN labels(s) WHERE l <> "CPG"][0] AS label, s.range AS range ORDER BY id',
    params: { id: 'm-main' },
  },
  {
    what: 'pairs of files that import declarations from each other by resolved IMPORTS edges',
    query:
      'MATCH (a:IMPORT)-[:IMPORTS {status: "resolved"}]->(:SYMBOL)-[:ALIAS_OF*0..5]->(:SYMBOL)<-[:DEFINES]-(x), (b:IMPORT)-[:IMPORTS {status: "resolved"}]->(:SYMBOL)-[:ALIAS_OF*0..5]->(:SYMBOL)<-[:DEFINES]-(y) WHERE x.file = b.file AND y.file = a.file AND a.file < b.file RETURN DISTINCT a.file AS a, b.file AS b ORDER BY a, b',
    params: {},
  },
];

/**
 * The tool's description, built once from CPG_SCHEMA (never typed by hand): every node label with
 * its key, every edge type, the cpg://schema resource, the result shapes, the trust fields, the
 * paging rule, and three example queries over edges the graph writes now (each run on the
 * integration fixture with a non-empty answer).
 */
// REAL
export function queryCypherDescription(): string {
  const labels = CPG_SCHEMA.nodes
    .map((n) => (n.key.length > 0 ? `${n.label} (key ${n.key[0] ?? ''})` : n.label))
    .join(', ');
  const edges = CPG_SCHEMA.edges.map((e) => e.type).join(', ');
  return [
    'Run one read-only Cypher query on the FalkorDB graph and get its columns and rows. It needs the falkor store (consumers.store: falkor); with the memory store it refuses with how to configure falkor. FalkorDB refuses any write (GRAPH.RO_QUERY): CREATE, MERGE, SET and DELETE come back as query-rejected, as does anything else FalkorDB or its driver refuses (a syntax error, say), and a query past timeout_ms (default 5000, at most 30000) as query-timeout, each with the message as given.',
    `Node labels: ${labels}. Edge types: ${edges}. The cpg://schema resource lists every property, index and edge endpoint.`,
    "A node is { kind: 'node', id, labels, properties }, id the CPG id the other tools use. An edge is { kind: 'edge', type, from, to, falkor_internal_from, falkor_internal_to, properties }: from and to are CPG ids when that endpoint node is also in the result; otherwise they are null and falkor_internal_from or falkor_internal_to holds FalkorDB's internal id, which is not stable (FalkorDB reuses it after a delete). Return the endpoints too (RETURN a, r, b) to get their ids. A path is { kind: 'path', nodes, edges }. columns are the reply's header names in the query's order, also when no row comes back.",
    'Pass values as params ($name), each a string, number, boolean, null or a list of those; never paste them into the query. A whole number (2.0 included) arrives as an integer.',
    'Rows past the token budget are cut: truncated is true and there is no cursor; page with ORDER BY plus SKIP and LIMIT.',
    "An answer that reaches the FalkorDB server's reply cap (RESULTSET_SIZE, 10000 by default) comes back as query-rejected, never cut short: page it below the cap the same way, or return an aggregate (count(), collect()).",
    "Every CPG node carries its own status property (a stale node is marked there). Every answer has trust: the state, the generation, the graph's write counter before and after (write_seq, with created_at), and the counts of not-ready, stale and error code files, from FILE counts read before and after the query. partial is true when the graph is not ready, any of those counts is above zero, or the graph changed during the query: trust.counted says changed-during-query when any write was applied meanwhile (the counter moved, created_at changed, or a FILE was added, removed, rewritten or changed status; the counter may move with no change, never miss one), and no-write-counter when the graph holds no counter to show it did not.",
    'No CALLS or REFERENCES edge does not mean no call or use: the resolver links only what it can prove. An answer whose query may read those edges (by name, or through an edge with no type) has trust.unlinked_calls: how many calls have no CALLS edge (total, by_reason), those known to call outside code apart (external), and list_by_name, a query that lists them for a $name: check them before you say that nothing else calls it. partial does not count them: it is about files.',
    'Edges carry a status: filter on status "resolved" for what the resolver answered, as the examples do. The importers and callers_of tools also read import sites with no edge, and list what they cannot attribute.',
    'Examples:',
    ...QUERY_CYPHER_EXAMPLES.map((e) => `${e.what}: ${e.query}`),
  ].join(' ');
}
