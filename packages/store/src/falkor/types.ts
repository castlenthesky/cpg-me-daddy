// The shared surface of the FalkorDB tier inside @cpg/store (U5 skeleton). Types only. Every module
// of the U5 build codes against these: the planner (cypher.ts) implements WritePlanner from
// ../contract; bootstrap.ts, falkor-store.ts and open.ts talk to FalkorDB ONLY through
// FalkorGraphClient, which @cpg/falkordb-service's FalkorClient satisfies structurally and a unit
// test fakes with a plain object.

import type { FalkorServiceDeps, QueryOptions, Timed } from '@cpg/falkordb-service';
import type { GraphPayload } from '@cpg/model';
import type { GraphStore, WritePlanner } from '../contract';

export type { QueryOptions, Timed };

/**
 * What the store tier needs from a connection. `query` is GRAPH.QUERY (writes; and the RETURN 1
 * that materialises a key), `roQuery` GRAPH.RO_QUERY (every read, INV-17). Both send
 * `opts.timeoutMs` as the trailing TIMEOUT argument (INV-18). Errors propagate raw: the store maps
 * them with toStoreError (timeout.ts), the one place 'Query timed out' is matched.
 */
export interface FalkorGraphClient {
  readonly graphName: string;
  query<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>>;
  roQuery<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>>;
  /** GRAPH.CONSTRAINT and other commands the client does not model. */
  raw<T = unknown>(args: readonly string[]): Promise<T>;
  /** GRAPH.LIST. */
  listGraphs(): Promise<string[]>;
  /** GRAPH.DELETE of this key (the schema_version rebuild path); tolerates absence. */
  dropGraph(): Promise<void>;
  close(): Promise<void>;
}

/** createCypherPlanner's options. */
export interface CypherPlannerOptions {
  /** timeoutMs on every statement. Default 30000 (03-architecture §12). */
  readonly timeoutMs?: number;
  /**
   * Rows one statement may carry. Above it a replace-file/delete-file throws StoreError CAPACITY,
   * never chunks (INV-4). Default 400000.
   */
  readonly maxRowsPerStatement?: number;
  /** merge-filesystem only: rows per chunk (the one op that may chunk). Default 5000. */
  readonly filesystemChunkRows?: number;
}

/** META_DATA.schema_version against CPG_SCHEMA.version. */
export interface SchemaVersionResult {
  readonly expected: number;
  /** undefined when no META_DATA node existed. */
  readonly found: number | undefined;
  /** 'rebuilt': found !== expected, so the graph key was dropped and recreated (U5.1.1). */
  readonly action: 'created' | 'matched' | 'rebuilt';
}

export interface BootstrapReport {
  /** `LABEL(prop, ...)`, in SCHEMA_INDEXES order. SYMBOL(fqn) is created before the constraint. */
  readonly indexesCreated: readonly string[];
  readonly indexesExisting: readonly string[];
  /** `UNIQUE SYMBOL(fqn)`. */
  readonly constraintsCreated: readonly string[];
  readonly constraintsExisting: readonly string[];
  readonly schemaVersion: SchemaVersionResult;
  /**
   * META_DATA.tiers (controller decision 256): `expected`, the writer's tiers sorted; `found`, the
   * record read, undefined when there was no META_DATA node or it held no tiers list.
   */
  readonly tiers: {
    readonly expected: readonly string[];
    readonly found: readonly string[] | undefined;
  };
}

export interface BootstrapOptions {
  /** Bound on polling a PENDING constraint to OPERATIONAL/FAILED. Default 5000. */
  readonly constraintTimeoutMs?: number;
  /** Default 100. */
  readonly constraintPollIntervalMs?: number;
  /** Injected in tests. Default a setTimeout promise. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Written to META_DATA.engine_version when META_DATA is created. */
  readonly engineVersion?: string;
  /** timeoutMs on bootstrap's own statements. Default 30000. */
  readonly timeoutMs?: number;
  /**
   * The optional tiers the writer's graph holds (controller decision 256; C-EXTRACT's tier names),
   * recorded sorted in META_DATA.tiers. Read in the one META_DATA read with schema_version: a record
   * that differs, or none on a graph that has META_DATA (every pre-L2d graph), drops and rebuilds
   * as a version mismatch does. Default ['cfg'] (an absent tiers.cfg is the statement tier on).
   */
  readonly tiers?: readonly string[];
  /** Drop and recreate the graph key whatever it holds (`cpg index --rebuild`). Default false. */
  readonly rebuild?: boolean;
}

/**
 * cpg's store settings, exactly the CLI's resolved `store.*` keys plus queryTimeoutMs
 * (CpgConfigInput['store'] & { queryTimeoutMs }). No env, no file read below this point.
 */
export interface CpgStoreConfig {
  readonly mode: 'remote' | 'docker';
  readonly host: string;
  readonly port: number;
  readonly graph: string;
  readonly queryTimeoutMs: number;
  /** The store's maxRowsPerStatement: a file's replacement is one statement (INV-3, INV-4). */
  readonly maxRowsPerFile: number;
  readonly password?: string;
}

/**
 * FalkorStore = the C-STORE GraphStore over FalkorDB, plus the read path cpg query and doctor use.
 *
 * FalkorDB's reply cap (BMO-203, C-STORE INV-31; controller decisions 353, 353a): FalkorDB cuts
 * every reply, a write's included, at its RESULTSET_SIZE rows and says nothing. open() reads the cap
 * once (reply-cap.ts readReplyCap; a refusal leaves the store closed and builds no planner) and
 * sends no query. Every whole-set read (fileStates, nodeKeys, readFile, staleNodes, readAll's
 * windows) answers one row per UNION ALL branch holding its rows as one list (reply-cap.ts
 * collectedRows: fileStates and readFile's node and edge reads 2 branches, the rest 1; named
 * 'fileStates', `nodeKeys <label>`, `readFile <file>`, 'staleNodes' and 'readAll'). stats() answers
 * exactly one row, else BACKEND `stats: expected 1 row; got <n>`. A merge-filesystem removal
 * statement (DeleteScope 'entries', binding `$paths`) must answer one row per path it binds: any
 * other count is StoreError BACKEND `<op>: a removal statement answered <rows> row(s) for <paths>
 * removal path(s); its removals landed, and the audit (INV-8) holds only the rows it answered
 * (FalkorDB's reply cap may have cut the reply)`, thrown after the rows it did answer are audited;
 * the statements after it are not sent.
 */
export interface FalkorStore extends GraphStore {
  readonly graphName: string;
  /**
   * GRAPH.RO_QUERY of caller Cypher (cpg query, U5.2.1): never creates a key, write clauses refused
   * server-side. Errors are StoreErrors (TIMEOUT for 'Query timed out', BACKEND for a refused write).
   *
   * INV-31 (decision 353a Q2): it reads the cap (readReplyCap) after the open check and before the
   * query, every call (the cap can change while the server runs); a refusal there is thrown and the
   * query is not sent. An answer of at least the cap's rows is StoreError CAPACITY (assertUnderCap),
   * never rows.
   */
  read<T = Record<string, unknown>>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    timeoutMs?: number,
  ): Promise<Timed<T>>;
  /** META_DATA.schema_version, or undefined when absent (cpg doctor). */
  schemaVersion(): Promise<number | undefined>;
  /**
   * The whole graph, as MemoryStore's readAll gives it for the same writes (controller decision
   * 198a; the twin verify and inspect read when the falkor consumer is on). Isolated: every object
   * is built from the replies. STORE_NOT_OPEN before open() or after close().
   *
   * Reads, each GRAPH.RO_QUERY with queryTimeoutMs, failures through toStoreError: db.meta.stats()
   * (META_STATS), the highest internal node id, then per window [w, w + readPageSize) of internal ids
   * from 0 through it, the window's nodes and the window's nodes' outgoing edges (NodeByIdSeek), each
   * as ONE row holding them as one list (INV-31: collectedRows, named 'readAll'), then
   * db.meta.stats() again. The ceiling answering other than one row is StoreError BACKEND
   * `readAll: max(ID(n)) answered <n> rows; expected 1`; a ceiling that is no number (an empty
   * graph) reads no window.
   *
   * Completeness (INV-31, decision 353a Q1, Q4): the two db.meta.stats() replies (graphCountsOf) and
   * what the windows read, each node row counted by its schema label (META_DATA's included) and each
   * edge by its type, go to checkReadAll, the empty graph's included; a refusal there is thrown and
   * nothing is returned. No retry.
   *
   * Shape: seq -1 (no snapshot or delta reaches this sink). A node is `{ id, type, name?, data }`:
   * type its schema label (never CPG); id makeNodeId's file or directory form of a FILE's or
   * DIRECTORY's path, else the label's declared key (NodeLabelSpec.key); data its properties less the
   * store's bookkeeping (the `id` property of a label keyed on id, FILE's code_seq and
   * code_revision_id); name data.name when that is a string. The keyless META_DATA singleton is not
   * a node of the payload. An edge is `{ source, target, type, data? }`, endpoints as node ids, data
   * only when its properties are not empty.
   *
   * Order: nodes by (id, type), edges by (source, type, target), code-unit order.
   *
   * Refusal (never a silent drop): a node with no schema label, or whose declared key is not a
   * string (a FILE or DIRECTORY path that is not a WorkspacePath, a FILE at '.'), and an edge whose
   * type is not a schema edge type or whose endpoint is such a node or META_DATA (it would dangle),
   * throw StoreError SCHEMA_INVALID naming it.
   */
  readAll(): Promise<GraphPayload>;
}

export interface FalkorStoreOptions {
  readonly client: FalkorGraphClient;
  /**
   * Default: built at open(), createCypherPlanner({ timeoutMs: queryTimeoutMs, maxRowsPerStatement,
   * filesystemChunkRows }), filesystemChunkRows the smaller of 5000 (DEFAULT_FILESYSTEM_CHUNK_ROWS)
   * and the server's RESULTSET_SIZE (INV-31: a removal statement answers a row per path).
   */
  readonly planner?: WritePlanner;
  /**
   * Reported as capabilities.maxRowsPerStatement and passed to the default planner. Default 400000.
   * With an injected planner, pass the value that planner was built with.
   */
  readonly maxRowsPerStatement?: number;
  /** Default 30000. */
  readonly queryTimeoutMs?: number;
  /** readAll's window: internal node ids per page read. Default 5000. */
  readonly readPageSize?: number;
  /** Stamps audit entries and durationMs. Default Date.now. */
  readonly now?: () => number;
  /** Default false (INV-7). */
  readonly allowDropGraph?: boolean;
  /** Default 500_000 (INV-21). */
  readonly softLimitNodes?: number;
  /** Runs after the client closes on close() (e.g. stopping a docker server). */
  readonly onClose?: () => Promise<void>;
}

export interface OpenCpgStoreOptions {
  /**
   * true (cpg query, doctor, verify): no RETURN 1, no bootstrap; a missing graph key is an error
   * (StoreError BACKEND naming the key and endpoint), never created (C-CLI I-17). Default false.
   */
  readonly readOnly?: boolean;
  /** Runs bootstrapSchema before returning. Default !readOnly. */
  readonly bootstrap?: boolean;
  readonly bootstrapOptions?: BootstrapOptions;
  /** Injected in tests (a fake connect). */
  readonly deps?: FalkorServiceDeps;
}

export interface OpenedCpgStore {
  readonly store: FalkorStore;
  readonly bootstrapReport: BootstrapReport | undefined;
  /** The endpoint actually connected (docker mode binds an OS-chosen port). */
  readonly endpoint: { readonly host: string; readonly port: number };
  /** Closes the store, the connection, and a docker server this open started. */
  close(): Promise<void>;
}
