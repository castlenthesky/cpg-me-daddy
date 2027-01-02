// The engine's FalkorDB session (U5.2.1, the gate's `cpg watch . --store falkor` wiring): the
// CpgStoreConfig the engine opens from its config and a StoreTarget, the EngineError a front door
// reads (C-CLI I-18: StoreError TIMEOUT -> engine-timeout is decided HERE, never in the CLI), and the
// RO_QUERY read behind CpgEngine.read. REAL.

import { isServerError } from '@cpg/falkordb-service';
import { errorMessage } from '@cpg/model';
import {
  DEFAULT_MAX_ROWS_PER_STATEMENT,
  storeErrorCode,
  type CpgStoreConfig,
  type FalkorStore,
  type OpenCpgStoreOptions,
  type OpenedCpgStore,
} from '@cpg/store';
import type { EngineFailure, QueryResult, StoreTarget } from './port';

type Row = Readonly<Record<string, unknown>>;

/** openCpgStore's shape: EngineDeps.openFalkor substitutes it in tests (nothing dials a port). */
export type OpenFalkor = (
  config: CpgStoreConfig,
  options: OpenCpgStoreOptions,
) => Promise<OpenedCpgStore>;

/** The store settings a front door resolved beside the target (CpgConfigInput's store.mode, store.maxRowsPerFile, queryTimeoutMs). */
export interface EngineStoreSettings {
  readonly mode: 'remote' | 'docker';
  readonly queryTimeoutMs: number;
  /** The rows one file may have; a file of more is an error FILE (`./row-limit`). */
  readonly maxRowsPerFile: number;
}

/** Remote mode on a 30 s budget and the store's own row limit: what a front door that names no settings gets (03-architecture §12). */
export const DEFAULT_STORE_SETTINGS: EngineStoreSettings = {
  mode: 'remote',
  queryTimeoutMs: 30000,
  maxRowsPerFile: DEFAULT_MAX_ROWS_PER_STATEMENT,
};

export function falkorConfigOf(target: StoreTarget, settings: EngineStoreSettings): CpgStoreConfig {
  return {
    mode: settings.mode,
    host: target.host,
    port: target.port,
    graph: target.graph,
    queryTimeoutMs: settings.queryTimeoutMs,
    maxRowsPerFile: settings.maxRowsPerFile,
  };
}

const endpointOf = (target: StoreTarget): string => `${target.host}:${target.port}/${target.graph}`;

/** An engine call's classified failure; a front door reads it with engineFailureOf. */
export class EngineError extends Error {
  readonly failure: EngineFailure;

  constructor(failure: EngineFailure, options?: { readonly cause?: unknown }) {
    super(failure.message, options);
    this.name = 'EngineError';
    this.failure = failure;
  }
}

/** The EngineFailure an EngineError carries, or undefined for anything else (never a string match). */
export function engineFailureOf(error: unknown): EngineFailure | undefined {
  return error instanceof EngineError ? error.failure : undefined;
}

/**
 * connect's failure: always engine-unavailable for `target`, carrying a ServerError's remedy (the
 * server could not be reached or started) in the message and in `remedy`.
 */
export function unavailable(target: StoreTarget, error: unknown): EngineError {
  if (error instanceof EngineError) return error;
  const endpoint = endpointOf(target);
  const remedy = isServerError(error) ? error.remedy : undefined;
  const message = `cannot open FalkorDB at ${endpoint}: ${errorMessage(error)}${
    remedy !== undefined ? ` (${remedy})` : ''
  }`;
  return new EngineError(
    { kind: 'engine-unavailable', endpoint, message, ...(remedy !== undefined ? { remedy } : {}) },
    { cause: error },
  );
}

/**
 * A store call's failure, by StoreErrorCode: TIMEOUT -> engine-timeout (budget `timeoutMs`),
 * CONNECTION_LOST -> engine-unavailable, any other StoreError or error -> engine-rejected.
 */
export function storeFailure(
  error: unknown,
  context: {
    readonly target: StoreTarget;
    readonly timeoutMs: number;
    readonly elapsedMs: number;
    readonly query?: string;
  },
): EngineError {
  if (error instanceof EngineError) return error;
  const code = storeErrorCode(error);
  const message = errorMessage(error);
  if (code === 'TIMEOUT') {
    return new EngineError(
      {
        kind: 'engine-timeout',
        budgetMs: context.timeoutMs,
        elapsedMs: context.elapsedMs,
        message: `the query ran past its ${context.timeoutMs} ms budget: ${message}`,
      },
      { cause: error },
    );
  }
  if (code === 'CONNECTION_LOST') {
    const endpoint = endpointOf(context.target);
    return new EngineError(
      { kind: 'engine-unavailable', endpoint, message: `lost FalkorDB at ${endpoint}: ${message}` },
      { cause: error },
    );
  }
  return new EngineError(
    {
      kind: 'engine-rejected',
      message,
      ...(context.query !== undefined ? { query: context.query } : {}),
    },
    { cause: error },
  );
}

/** What META_DATA says of whether the graph is whole (its `unfinished`, set by the store's bootstrap). */
const GRAPH_MARK =
  'MATCH (m:META_DATA) RETURN m.created_at AS created_at, m.unfinished AS unfinished LIMIT 1';

/** What a session needs to look at its graph. */
export interface FalkorRead {
  readonly store: FalkorStore;
  readonly target: StoreTarget;
  readonly timeoutMs: number;
}

/** The graph a session looks at: when it was created, and whether no index has finished it since. */
interface GraphMark {
  readonly createdAt: unknown;
  readonly unfinished: boolean;
}

/** undefined: it has no META_DATA, so it was dropped, and bootstrap has not come to its end. */
export async function graphMark(
  store: FalkorStore,
  timeoutMs: number,
): Promise<GraphMark | undefined> {
  const [row] = (await store.read<Row>(GRAPH_MARK, {}, timeoutMs)).data;
  return row && { createdAt: row['created_at'], unfinished: row['unfinished'] === true };
}

const notWhole = (target: StoreTarget, why: string): EngineError =>
  new EngineError({
    kind: 'engine-rejected',
    message: `the graph at ${endpointOf(target)} is not whole: ${why}. An index may be running; if none is, run \`cpg index\` to finish it`,
    notWhole: true,
  });

/** Whether an engine call was refused because no index has finished the graph (EngineFailure.notWhole). */
export function isNotWhole(error: unknown): boolean {
  const failure = engineFailureOf(error);
  return failure?.kind === 'engine-rejected' && failure.notWhole === true;
}

/** The graph as it is now; refused when it was dropped, or is not the one created at `begun`'s time. */
async function lookAt(
  { store, target, timeoutMs }: FalkorRead,
  begun?: GraphMark,
): Promise<GraphMark> {
  const mark = await graphMark(store, timeoutMs);
  if (mark === undefined) throw notWhole(target, 'it was dropped, to be built again');
  if (begun !== undefined && mark.createdAt !== begun.createdAt)
    throw notWhole(target, 'it was rebuilt meanwhile');
  return mark;
}

/** What `read` answers from a graph that is whole, and that is the same whole graph after the read. */
export async function readWhole<T>(from: FalkorRead, read: () => Promise<T>): Promise<T> {
  const whole = async (begun?: GraphMark): Promise<GraphMark> => {
    const mark = await lookAt(from, begun);
    if (mark.unfinished)
      throw notWhole(from.target, 'no index has finished on it since it was created');
    return mark;
  };
  const begun = await whole();
  const answer = await read();
  await whole(begun);
  return answer;
}

/**
 * Runs `write`, which writes all of the graph, then takes off the mark that says it is not whole. When the
 * graph was dropped or rebuilt meanwhile, what was written is not all there: it is refused, and the mark
 * stays. `guarded` runs each look at the store, and classifies its failure.
 */
export async function writeWhole<T>(
  on: FalkorRead,
  guarded: <R>(run: () => Promise<R>) => Promise<R>,
  write: () => Promise<T>,
): Promise<T> {
  const begun = await guarded(() => lookAt(on));
  const answer = await write();
  await guarded(async () => {
    const { createdAt, unfinished } = await lookAt(on, begun);
    if (!unfinished) return;
    const { applied } = await on.store.write({
      kind: 'merge-singleton',
      metadata: { unfinished: false },
      createdAt: String(createdAt),
    });
    if (!applied) throw notWhole(on.target, 'it was rebuilt meanwhile');
  });
  return answer;
}

/**
 * CpgEngine.read over one FalkorStore: FalkorStore.read is GRAPH.RO_QUERY (INV-17), so a write
 * clause is refused by the server, never run. Only a whole graph is read (readWhole). `now` measures
 * elapsed time for a timeout's report.
 */
export async function readQuery(
  store: FalkorStore,
  target: StoreTarget,
  cypher: string,
  timeoutMs: number,
  now: () => number,
  params?: Readonly<Record<string, unknown>>,
): Promise<QueryResult> {
  const start = now();
  try {
    const timed = await readWhole({ store, target, timeoutMs }, () =>
      store.read(cypher, params, timeoutMs),
    );
    const rows = [...timed.data];
    // The server's header order (INV-28 sprint 89e), never the row keys: a column of an empty result still shows.
    return { columns: [...timed.columns], rows, rowCount: rows.length, elapsedMs: timed.wallMs };
  } catch (error: unknown) {
    throw storeFailure(error, {
      target,
      timeoutMs,
      elapsedMs: now() - start,
      query: cypher,
    });
  }
}
