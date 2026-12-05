// FalkorClient: one connection at a time, one graph handle, the timing of everything that crosses it
// (U5.1.2; ported from 27361a3 client.ts). It speaks RESP and measures; the meaning of a query lives
// elsewhere. It re-dials a connection the server dropped and bounds every reply wait (decision 181).
// The `falkordb` driver is imported here and nowhere else. REAL: every export.

import { FalkorDB, Graph } from 'falkordb';
import type { FalkorConnectionConfig } from './config';

/** A result set plus the two timings every query reports. */
export interface Timed<T = unknown> {
  readonly data: readonly T[];
  /** Client-observed wall time, ms. */
  readonly wallMs: number;
  /** Server-reported "Query internal execution time", ms (NaN if absent). */
  readonly serverMs: number;
  /** Raw metadata lines as FalkorDB returned them (e.g. "Nodes created: 3"). */
  readonly meta: readonly string[];
  /**
   * The result set's column names in the server's header order (sprint 89e, controller decision
   * 285): an alias that reads as an array index keeps its place, and a result with no rows still
   * names its columns. [] when the reply carries no result set (a write without RETURN).
   */
  readonly columns: readonly string[];
}

/** Per-call options. `timeoutMs` is sent as the trailing `TIMEOUT <ms>` argument. */
export interface QueryOptions {
  /** Default: the connection's queryTimeoutMs. */
  readonly timeoutMs?: number;
}

/** Monotonic clock in fractional milliseconds. */
export function now(): number {
  // REAL
  return Number(process.hrtime.bigint()) / 1e6;
}

/**
 * The `CYPHER k1=v1 k2=v2` prefix GRAPH.EXPLAIN needs (it has no parameter channel), in the exact
 * format the falkordb driver builds internally: strings double-quoted with `"` and `\` escaped,
 * numbers and booleans as-is, null as `null`, arrays `[a,b]`, plain objects `{k:v,...}`; anything
 * else throws TypeError. Only `explain` uses it: values on query/roQuery go as driver params.
 */
export function queryParamsToString(params: Readonly<Record<string, unknown>>): string {
  // REAL (mirrors falkordb@6.8.0 dist/src/commands/index.js queryParamsToString, which is unexported)
  return Object.entries(params)
    .map(([key, value]) => `${key}=${queryParamToString(value)}`)
    .join(' ');
}

function queryParamToString(param: unknown): string {
  if (param === null) return 'null';
  switch (typeof param) {
    case 'string':
      return `"${param.replace(/["\\]/g, '\\$&')}"`;
    case 'number':
    case 'boolean':
      return String(param);
    default:
      break;
  }
  if (Array.isArray(param)) return `[${param.map(queryParamToString).join(',')}]`;
  if (typeof param === 'object') {
    const body = Object.entries(param).map(([k, v]) => `${k}:${queryParamToString(v)}`);
    return `{${body.join(',')}}`;
  }
  throw new TypeError(`Unexpected param type ${typeof param}`);
}

/** The driver reply every query path returns. */
interface DriverReply {
  readonly data?: readonly unknown[];
  readonly metadata: readonly string[];
  /** The reply's header names in order; absent when it carries no result set. */
  readonly columns?: readonly string[];
}

interface DriverQueryOptions {
  readonly params?: Readonly<Record<string, unknown>>;
  readonly TIMEOUT: number;
}

/**
 * The slice of the falkordb driver FalkorClient drives. Exists so a subclass can run the client
 * against a fake in a unit test; `connect` builds the real one.
 */
export interface FalkorDriver {
  query(cypher: string, options: DriverQueryOptions): Promise<DriverReply>;
  roQuery(cypher: string, options: DriverQueryOptions): Promise<DriverReply>;
  explain(cypher: string): Promise<unknown>;
  /** GRAPH.DELETE of the selected graph. */
  deleteGraph(): Promise<void>;
  sendCommand(args: readonly string[]): Promise<unknown>;
  list(): Promise<string[]>;
  /**
   * node-redis's `isOpen`: true until the connection closed (the server dropped it, a socket error,
   * or close()). node-redis never reopens it (reconnectStrategy false), so false means: dial anew.
   */
  isOpen(): boolean;
  close(): Promise<void>;
}

const EXEC_RE = /Query internal execution time:\s*([\d.]+)\s*milliseconds/;

/**
 * Dials one connection to `config.host:config.port` and wraps it as a FalkorDriver. node-redis
 * socket options (@redis/client 5.12.4):
 * - no `socketTimeout`: it is Node's socket idle timer (socket.js:236-243), so it cannot bound a
 *   reply wait without also killing an idle connection, and node-redis never re-dials after it
 *   (defaultReconnectStrategy, socket.js:330-334). FalkorClient bounds the reply wait instead.
 * - `reconnectStrategy: false`: a dropped socket closes this driver and rejects every command queued
 *   on it (socket.d.ts:18-23); FalkorClient dials the next one, so node-redis never sends a queued
 *   command after its caller was told it failed.
 * - `keepAlive` left at node-redis's default: TCP keep-alive on, 5000 ms initial delay
 *   (socket.js:122-124). Kernel probes are invisible to an idle timer.
 * The driver swallows node-redis 'error' events: the in-flight command rejects with the same error.
 */
async function openDriver(config: FalkorConnectionConfig): Promise<FalkorDriver> {
  // REAL
  // A variable, not a literal: the falkordb typings omit reconnectStrategy, and the driver passes
  // `socket` through to node-redis unchanged.
  const socket = { host: config.host, port: config.port, reconnectStrategy: false };
  const options = {
    socket,
    ...(config.password === undefined ? {} : { password: config.password }),
  };
  const db = await FalkorDB.connect(options);
  // An EventEmitter with no 'error' listener would throw the event out of the process.
  db.on('error', ignore);
  const redis = await db.connection;
  const headers = new WeakMap<object, readonly string[]>();
  return driverOver(db, new Graph(headerKeeper(redis, headers), config.graph), redis, headers);
}

/**
 * The driver's own Single client over the node-redis connection (falkordb@6.8.0
 * dist/src/clients/single.js, for the methods Graph calls), except that query and roQuery record the
 * reply's header names first. The driver drops `reply.headers` when it parses rows into objects
 * (Graph.#parseReply), and a result's column order lives only there (sprint 89e, decision 285).
 * The record is keyed by the reply's `metadata` array, which #parseReply carries over by
 * reference: the parsed reply finds its own headers, and two replies on one connection never mix.
 * A reply with no result set has no headers and records nothing.
 */
function headerKeeper(
  redis: RedisConnection,
  headers: WeakMap<object, readonly string[]>,
): ConstructorParameters<typeof Graph>[0] {
  const record = (reply: {
    // The typings say string[]; on the wire each header is [type, name] (Graph.#parseReply reads [1]).
    readonly headers?: readonly unknown[] | undefined;
    readonly metadata: object;
  }): void => {
    if (reply.headers !== undefined) {
      headers.set(
        reply.metadata,
        reply.headers.map((header) => (Array.isArray(header) ? String(header[1]) : String(header))),
      );
    }
  };
  const client = {
    query: async (graph: string, query: string, options: GraphOpts, compact = true) => {
      const reply = await redis.falkordb.query(graph, query, options, compact);
      record(reply);
      return reply;
    },
    roQuery: async (graph: string, query: string, options: GraphOpts, compact = true) => {
      const reply = await redis.falkordb.roQuery(graph, query, options, compact);
      record(reply);
      return reply;
    },
    delete: async (graph: string) => {
      await redis.falkordb.delete(graph);
    },
    explain: (graph: string, query: string) => redis.falkordb.explain(graph, query),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Graph calls only these four methods.
  return client as unknown as ConstructorParameters<typeof Graph>[0];
}

/** The driver types params as its own QueryParams union (scalars, arrays, plain objects). */
type GraphOpts = Parameters<Graph['query']>[1];

/** Swallows a failure nobody waits on: the caller it concerns was already answered. */
function ignore(): undefined {
  return undefined;
}

/** The node-redis client under a FalkorDB handle. */
type RedisConnection = Awaited<FalkorDB['connection']>;

function driverOver(
  db: FalkorDB,
  graph: Graph,
  redis: RedisConnection,
  headers: WeakMap<object, readonly string[]>,
): FalkorDriver {
  // REAL
  // A value outside the driver's params union is refused by its serializer at call time, the same
  // TypeError as ours. The parsed reply reuses the raw reply's `metadata`, which keys the headers.
  const withColumns = (reply: DriverReply): DriverReply => {
    const columns = headers.get(reply.metadata);
    return columns === undefined ? reply : { ...reply, columns };
  };
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- driver boundary, see above.
    query: async (cypher, options) => withColumns(await graph.query(cypher, options as GraphOpts)),
    roQuery: async (cypher, options) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- driver boundary, see above.
      withColumns(await graph.roQuery(cypher, options as GraphOpts)),
    explain: (cypher) => graph.explain(cypher),
    deleteGraph: () => graph.delete(),
    sendCommand: (args) => redis.sendCommand([...args]),
    list: () => db.list(),
    isOpen: () => redis.isOpen,
    close: () => db.close(),
  };
}

export class FalkorClient {
  /** The graph key every query is scoped to. */
  readonly graphName: string;
  private closed = false;

  /**
   * `driver` is the first connection; `dial` opens the next one when it has closed. `replyWaitMs`
   * (writeSocketTimeoutMs) is the floor of every command's reply-wait bound (C-STORE INV-19).
   */
  protected constructor(
    graphName: string,
    private driver: FalkorDriver,
    private readonly queryTimeoutMs: number,
    private readonly replyWaitMs: number,
    private readonly dial: () => Promise<FalkorDriver>,
  ) {
    // REAL
    this.graphName = graphName;
  }

  /**
   * Opens a connection to `config.host:config.port` (the endpoint the server actually bound) and
   * keeps the way to open another: an idle connection is never dropped by this side, and one the
   * server dropped is re-dialled by the next command. Every command's wait for its reply is bounded
   * by `send` (writeSocketTimeoutMs, at least twice the statement's TIMEOUT: C-STORE INV-19).
   */
  static async connect(config: FalkorConnectionConfig): Promise<FalkorClient> {
    // REAL
    const dial = (): Promise<FalkorDriver> => openDriver(config);
    return new FalkorClient(
      config.graph,
      await dial(),
      config.queryTimeoutMs,
      config.writeSocketTimeoutMs,
      dial,
    );
  }

  /**
   * Runs `op` on an open driver with its reply wait bounded (C-STORE INV-19; decision 181).
   * - Driver: the current one while it is open. Once it has closed (the server dropped an idle
   *   connection, a socket error), ONE dial, shared by every caller waiting on it, replaces it
   *   before `op` runs; a dial that fails rejects its callers with the dial's error, unchanged, and
   *   the next command dials again. After close() nothing dials: `op` runs on the closed driver.
   * - Bound: max(replyWaitMs, 2 * statementTimeoutMs) ms from the call, covering dial, send and
   *   reply; replyWaitMs alone for a command without a TIMEOUT. On expiry the call rejects with an
   *   Error whose message says "timeout" (never FalkorDB's own 'Query timed out', which promises a
   *   rollback), the driver `op` ran on is closed (every command still queued on it is rejected and
   *   none is sent later) and the next command dials. A command whose bound expires while its dial
   *   is pending is never sent.
   * - Never resends: a command handed to a driver that then dies rejects with the driver's error.
   */
  private async send<R>(
    statementTimeoutMs: number | undefined,
    op: (driver: FalkorDriver) => Promise<R>,
  ): Promise<R> {
    // REAL
    const boundMs = Math.max(this.replyWaitMs, 2 * (statementTimeoutMs ?? 0));
    let expired = false;
    let handedTo: FalkorDriver | undefined;
    const run = async (): Promise<R> => {
      const driver = await this.driverNow();
      if (expired) throw new Error('the reply-wait bound expired before the connection opened');
      handedTo = driver;
      return op(driver);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        expired = true;
        void handedTo?.close().catch(ignore);
        reject(
          new Error(
            `no reply from FalkorDB within ${boundMs} ms (the client's reply-wait timeout, C-STORE INV-19)`,
          ),
        );
      }, boundMs);
    });
    try {
      return await Promise.race([run(), expiry]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The re-dial in flight, shared by every command waiting on it. */
  private dialing: Promise<FalkorDriver> | undefined;

  /** The current driver while it is open (or once the client is closed), else one shared re-dial. */
  private driverNow(): FalkorDriver | Promise<FalkorDriver> {
    if (this.closed || this.driver.isOpen()) return this.driver;
    this.dialing ??= this.redial().finally(() => {
      this.dialing = undefined;
    });
    return this.dialing;
  }

  /** Dials the next driver; one that lands after close() is closed and handed to nobody. */
  private async redial(): Promise<FalkorDriver> {
    const driver = await this.dial();
    if (this.closed) {
      await driver.close().catch(ignore);
      throw new Error(`the FalkorDB client of ${this.graphName} closed while it re-dialled`);
    }
    this.driver = driver;
    return driver;
  }

  /** Attaches both timings to a raw driver reply. */
  private timed<T>(reply: DriverReply, t0: number): Timed<T> {
    const wallMs = now() - t0;
    let serverMs = Number.NaN;
    for (const line of reply.metadata) {
      const m = EXEC_RE.exec(line);
      if (m?.[1] !== undefined) serverMs = Number.parseFloat(m[1]);
    }
    return {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T is the caller's declared row shape; the wire carries no type.
      data: (reply.data ?? []) as readonly T[],
      wallMs,
      serverMs,
      meta: reply.metadata,
      columns: reply.columns ?? [],
    };
  }

  private options(
    params: Readonly<Record<string, unknown>> | undefined,
    opts: QueryOptions | undefined,
  ): DriverQueryOptions {
    const TIMEOUT = opts?.timeoutMs ?? this.queryTimeoutMs;
    return params === undefined ? { TIMEOUT } : { params, TIMEOUT };
  }

  /** GRAPH.QUERY: the write path. TIMEOUT trailing; reply wait bounded by `send` (INV-19). */
  async query<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    const options = this.options(params, opts);
    const t0 = now();
    return this.timed<T>(await this.send(options.TIMEOUT, (d) => d.query(cypher, options)), t0);
  }

  /** GRAPH.RO_QUERY: the read path; write clauses are refused server-side. */
  async roQuery<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    const options = this.options(params, opts);
    const t0 = now();
    return this.timed<T>(await this.send(options.TIMEOUT, (d) => d.roQuery(cypher, options)), t0);
  }

  /** GRAPH.EXPLAIN with params as a `CYPHER k=v` prefix (queryParamsToString). Never executes. */
  async explain(cypher: string, params?: Readonly<Record<string, unknown>>): Promise<string[]> {
    // REAL
    const text = params === undefined ? cypher : `CYPHER ${queryParamsToString(params)} ${cypher}`;
    const plan = await this.send(undefined, (d) => d.explain(text));
    return Array.isArray(plan) ? plan.map(String) : [String(plan)];
  }

  /** Escape hatch for server commands the client does not model (GRAPH.CONSTRAINT, GRAPH.CONFIG). */
  async raw<T = unknown>(args: readonly string[]): Promise<T> {
    // REAL
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T is the caller's declared reply shape.
    return (await this.send(undefined, (d) => d.sendCommand(args))) as T;
  }

  /** GRAPH.LIST: every graph key on the instance. */
  async listGraphs(): Promise<string[]> {
    // REAL
    return this.send(undefined, (d) => d.list());
  }

  /**
   * GRAPH.DELETE of this client's key; tolerates the key not existing. Absence is checked with
   * GRAPH.LIST first rather than by swallowing the delete's error, so a real failure still surfaces.
   */
  async dropGraph(): Promise<void> {
    // REAL
    if (!(await this.send(undefined, (d) => d.list())).includes(this.graphName)) return;
    await this.send(undefined, (d) => d.deleteGraph());
  }

  /**
   * Idempotent. Closes the current driver only while it is open (node-redis throws closing a closed
   * one: client destroy(), socket.js:298-300). After close() nothing dials, and a dial still pending
   * when close() runs is closed when it lands.
   */
  async close(): Promise<void> {
    // REAL
    if (this.closed) return;
    this.closed = true;
    if (this.driver.isOpen()) await this.driver.close();
  }
}
