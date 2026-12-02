// FalkorClient: one connection, one graph handle, the timing of everything that crosses it (U5.1.2;
// ported from 27361a3 client.ts). It speaks RESP and measures; the meaning of a query lives elsewhere.
// The `falkordb` driver is imported here and nowhere else. REAL: every export.

import { FalkorDB, type Graph } from 'falkordb';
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
  close(): Promise<void>;
}

const EXEC_RE = /Query internal execution time:\s*([\d.]+)\s*milliseconds/;

function driverOver(db: FalkorDB, graph: Graph): FalkorDriver {
  // The driver types params as its own QueryParams union (scalars, arrays, plain objects); a value
  // outside it is refused by the driver's serializer at call time, the same TypeError as ours.
  type GraphOpts = Parameters<Graph['query']>[1];
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- driver boundary, see above.
    query: (cypher, options) => graph.query(cypher, options as GraphOpts),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- driver boundary, see above.
    roQuery: (cypher, options) => graph.roQuery(cypher, options as GraphOpts),
    explain: (cypher) => graph.explain(cypher),
    deleteGraph: () => graph.delete(),
    sendCommand: async (args) => (await db.connection).sendCommand([...args]),
    list: () => db.list(),
    close: () => db.close(),
  };
}

export class FalkorClient {
  /** The graph key every query is scoped to. */
  readonly graphName: string;
  private closed = false;

  protected constructor(
    graphName: string,
    private readonly driver: FalkorDriver,
    private readonly queryTimeoutMs: number,
  ) {
    // REAL
    this.graphName = graphName;
  }

  /**
   * Opens a connection to `config.host:config.port` (the endpoint the server actually bound).
   * The socket timeout is writeSocketTimeoutMs (C-STORE INV-19), set through node-redis's
   * `socket.socketTimeout`, the only driver option that bounds the wait for a reply (its per-command
   * `timeout` covers only the wait to be SENT). It is connection-wide and an IDLE timeout: reads get
   * the same ceiling, and a connection silent for that long is dropped and re-dialled by node-redis.
   */
  static async connect(config: FalkorConnectionConfig): Promise<FalkorClient> {
    // REAL
    const socket = {
      host: config.host,
      port: config.port,
      socketTimeout: config.writeSocketTimeoutMs,
    };
    // A variable, not a literal: socketTimeout is a node-redis socket option the falkordb typings
    // omit, and the driver passes `socket` through to node-redis unchanged.
    const options = {
      socket,
      ...(config.password === undefined ? {} : { password: config.password }),
    };
    const db = await FalkorDB.connect(options);
    // node-redis emits 'error' on a dropped socket; an EventEmitter with no listener would throw it
    // out of the process. The in-flight command rejects with the same failure, so the caller sees it.
    db.on('error', () => undefined);
    return new FalkorClient(
      config.graph,
      driverOver(db, db.selectGraph(config.graph)),
      config.queryTimeoutMs,
    );
  }

  /** Attaches both timings to a raw driver reply. */
  private timed<T>(reply: DriverReply, t0: number): Timed<T> {
    const wallMs = now() - t0;
    let serverMs = Number.NaN;
    for (const line of reply.metadata) {
      const m = EXEC_RE.exec(line);
      if (m?.[1] !== undefined) serverMs = Number.parseFloat(m[1]);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T is the caller's declared row shape; the wire carries no type.
    return { data: (reply.data ?? []) as readonly T[], wallMs, serverMs, meta: reply.metadata };
  }

  private options(
    params: Readonly<Record<string, unknown>> | undefined,
    opts: QueryOptions | undefined,
  ): DriverQueryOptions {
    const TIMEOUT = opts?.timeoutMs ?? this.queryTimeoutMs;
    return params === undefined ? { TIMEOUT } : { params, TIMEOUT };
  }

  /** GRAPH.QUERY: the write path. TIMEOUT trailing; socket timeout writeSocketTimeoutMs. */
  async query<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    const t0 = now();
    return this.timed<T>(await this.driver.query(cypher, this.options(params, opts)), t0);
  }

  /** GRAPH.RO_QUERY: the read path; write clauses are refused server-side. */
  async roQuery<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    const t0 = now();
    return this.timed<T>(await this.driver.roQuery(cypher, this.options(params, opts)), t0);
  }

  /** GRAPH.EXPLAIN with params as a `CYPHER k=v` prefix (queryParamsToString). Never executes. */
  async explain(cypher: string, params?: Readonly<Record<string, unknown>>): Promise<string[]> {
    // REAL
    const text = params === undefined ? cypher : `CYPHER ${queryParamsToString(params)} ${cypher}`;
    const plan = await this.driver.explain(text);
    return Array.isArray(plan) ? plan.map(String) : [String(plan)];
  }

  /** Escape hatch for server commands the client does not model (GRAPH.CONSTRAINT, GRAPH.CONFIG). */
  async raw<T = unknown>(args: readonly string[]): Promise<T> {
    // REAL
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T is the caller's declared reply shape.
    return (await this.driver.sendCommand(args)) as T;
  }

  /** GRAPH.LIST: every graph key on the instance. */
  async listGraphs(): Promise<string[]> {
    // REAL
    return this.driver.list();
  }

  /**
   * GRAPH.DELETE of this client's key; tolerates the key not existing. Absence is checked with
   * GRAPH.LIST first rather than by swallowing the delete's error, so a real failure still surfaces.
   */
  async dropGraph(): Promise<void> {
    // REAL
    if (!(await this.driver.list()).includes(this.graphName)) return;
    await this.driver.deleteGraph();
  }

  /** Idempotent. */
  async close(): Promise<void> {
    // REAL
    if (this.closed) return;
    this.closed = true;
    await this.driver.close();
  }
}
