// query_cypher (U10.1 part 2c, sprint 90j, C-MCP I-32; owner decision 279, controller decision 280):
// one read-only Cypher query on the FalkorDB graph, through GraphSource.query and CpgEngine.read alone
// (GRAPH.RO_QUERY: FalkorDB refuses a write, never our own parsing), with how far the graph can be
// trusted stated on every answer: the rows are whatever the query returns, so the answer says how
// many code files are not ready and whether the graph changed while it ran.

import { CPG_SCHEMA } from '@cpg/model';
import type { NodeLabel } from '@cpg/model';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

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
const TRUST_COUNT_QUERY = `MATCH (f:${FILE_LABEL}) RETURN f.status AS status, f.language AS language, count(f) AS n, sum(coalesce(f.version, 0)) AS versions`;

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
 * 2. Three reads through source.query, in order, each awaited before the next:
 *    a. TRUST_COUNT_QUERY with TRUST_COUNT_TIMEOUT_MS and params undefined (the "before" counts);
 *    b. args.query unchanged, with args.timeout_ms ?? CYPHER_DEFAULT_TIMEOUT_MS and args.params as
 *       given (undefined when absent): never rewritten, never interpolated;
 *    c. TRUST_COUNT_QUERY again (the "after" counts).
 *    source.status().generation is read just before (a) and just after (c).
 *    Any of them giving null (no session) answers graphUnavailable(state, the first status' error)
 *    at once, with no further read. The query (b) rejecting answers an error envelope at once:
 *    code `query-timeout` for an engine-timeout EngineError (engineFailureOf), `query-rejected` for
 *    engine-rejected (FalkorDB or its driver refused the query: a write, a syntax error, a value it
 *    cannot take), `read-failed` for anything else; message the error's message (String() of a
 *    non-Error), verbatim. A count read (a or c) rejecting fails the answer too, never rows without
 *    trust, and never in the query's name: always `read-failed`, message "the FILE count read before
 *    the query failed: " (a) or "the FILE count read after the query failed: " (c) and the error's
 *    message as above.
 * 3. The counts of one count read, summed over its rows: each row's status and language are its
 *    `status` and `language` when strings, else null; its `n` must be a non-negative integer and its
 *    `versions` a finite number (else the answer is `read-failed`, "the FILE count read gave a row without a count", as soon as that
 *    read answers, with no further read). code_files_not_ready
 *    sums n over rows with fileNotReady(status, language) (graph-index.ts: error, stale and indexing
 *    files, and unparsed ones); stale_files over status 'stale'; error_files over status 'error'.
 * 4. The query changed under us when the two count reads' rows differ, compared as multisets of
 *    (status, language, n, versions) after step 3's normalising (their order never counts), or the
 *    generation moved. So a file added, removed or rewritten, or two files trading statuses, is seen
 *    even when the three sums stay equal. Not seen: a change that keeps every row's count and
 *    version sum (the resolver's edges between files are written without a FILE version bump). On
 *    falkor the generation is set once when the session opens: an outside cpg index or cpg watch
 *    is seen through the FILE rows alone. `trust` is { state, generation (the later read), counted:
 *    'changed-during-query' when it changed, else 'before-and-after', code_files_not_ready,
 *    stale_files, error_files (the after counts) }.
 * 5. Rows: QueryResult's rows, each turned into an array in `columns` order (a key a row lacks is
 *    null), each value by renderValue with the node ids of the WHOLE result (every row, nested
 *    values included: one RO_QUERY is one snapshot). Rows are taken in order while the tokensOf sum
 *    of the rendered rows taken stays at or under DEFAULT_BUDGET_TOKENS; the first row over is not
 *    taken, and nothing after it, even a first row alone over the budget. No cursor: a re-run is not
 *    the same answer; ORDER BY with SKIP and LIMIT pages.
 *    columns are QueryResult.columns as readQuery gives them: the driver hands rows as objects, so an
 *    alias that reads as an array index (`1`) comes before the others, and a query with no rows has
 *    no columns.
 * 6. result { columns, rows (the taken ones), row_count (QueryResult.rowCount: the rows FalkorDB returned; a
 *    RESULTSET_SIZE set on the server cuts before us, unseen), returned
 *    (rows.length), elapsed_ms (QueryResult.elapsedMs), trust } in pagedEnvelope(state, result, [],
 *    { truncated: returned < row_count, cursor: null }, code_files_not_ready after), then partial
 *    forced true when counted is 'changed-during-query'. So partial is true when the state is not
 *    ready, any code FILE is not ready (stale and error ones included), or the graph changed.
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
// SEAT
export function queryCypher(_source: GraphSource, _args: QueryCypherArgs): Promise<Envelope> {
  return Promise.reject(
    new Error(
      `SEAT: queryCypher is not implemented (${TRUST_COUNT_QUERY}; ${String(TRUST_COUNT_TIMEOUT_MS)}; ${String(CYPHER_DEFAULT_TIMEOUT_MS)}; ${CYPHER_NEEDS_FALKOR})`,
    ),
  );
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
    "A node is { kind: 'node', id, labels, properties }, id the CPG id the other tools use. An edge is { kind: 'edge', type, from, to, falkor_internal_from, falkor_internal_to, properties }: from and to are CPG ids when that endpoint node is also in the result; otherwise they are null and falkor_internal_from or falkor_internal_to holds FalkorDB's internal id, which is not stable (FalkorDB reuses it after a delete). Return the endpoints too (RETURN a, r, b) to get their ids. A path is { kind: 'path', nodes, edges }. Name columns with aliases that start with a letter: an alias that reads as a number (`1`) comes back first.",
    'Pass values as params ($name), each a string, number, boolean, null or a list of those; never paste them into the query. A whole number (2.0 included) arrives as an integer.',
    'Rows past the token budget are cut: truncated is true and there is no cursor; page with ORDER BY plus SKIP and LIMIT.',
    "Every CPG node carries its own status property (a stale node is marked there). Every answer has trust: the state, the generation, and the counts of not-ready, stale and error code files, from FILE counts read before and after the query. partial is true when the graph is not ready, any of those counts is above zero, or the graph changed during the query (trust.counted says changed-during-query when a file was added, removed, rewritten or changed status; the resolver's edges between files are not counted).",
    'Edges carry a status: filter on status "resolved" for what the resolver answered, as the examples do. The importers and callers_of tools also read import sites with no edge, and list what they cannot attribute.',
    'Examples:',
    ...QUERY_CYPHER_EXAMPLES.map((e) => `${e.what}: ${e.query}`),
  ].join(' ');
}
