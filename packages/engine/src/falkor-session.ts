// The engine's FalkorDB session (U5.2.1, the gate's `cpg watch . --store falkor` wiring): the
// CpgStoreConfig the engine opens from its config and a StoreTarget, the EngineError a front door
// reads (C-CLI I-18: StoreError TIMEOUT -> engine-timeout is decided HERE, never in the CLI), and the
// RO_QUERY read behind CpgEngine.read. REAL.

import { isServerError } from '@cpg/falkordb-service';
import {
  storeErrorCode,
  type CpgStoreConfig,
  type FalkorStore,
  type OpenCpgStoreOptions,
  type OpenedCpgStore,
} from '@cpg/store';
import type { EngineFailure, QueryResult, StoreTarget } from './port';

/** openCpgStore's shape: EngineDeps.openFalkor substitutes it in tests (nothing dials a port). */
export type OpenFalkor = (
  config: CpgStoreConfig,
  options: OpenCpgStoreOptions,
) => Promise<OpenedCpgStore>;

/** The store settings a front door resolved beside the target (CpgConfigInput's store.mode, queryTimeoutMs). */
export interface EngineStoreSettings {
  readonly mode: 'remote' | 'docker';
  readonly queryTimeoutMs: number;
}

/** Remote mode on a 30 s budget: what a front door that names no settings gets (03-architecture §12). */
export const DEFAULT_STORE_SETTINGS: EngineStoreSettings = {
  mode: 'remote',
  queryTimeoutMs: 30000,
};

export function falkorConfigOf(target: StoreTarget, settings: EngineStoreSettings): CpgStoreConfig {
  return {
    mode: settings.mode,
    host: target.host,
    port: target.port,
    graph: target.graph,
    queryTimeoutMs: settings.queryTimeoutMs,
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

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * connect's failure: always engine-unavailable for `target`, carrying a ServerError's remedy (the
 * server could not be reached or started) in the message and in `remedy`.
 */
export function unavailable(target: StoreTarget, error: unknown): EngineError {
  if (error instanceof EngineError) return error;
  const endpoint = endpointOf(target);
  const remedy = isServerError(error) ? error.remedy : undefined;
  const message = `cannot open FalkorDB at ${endpoint}: ${messageOf(error)}${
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
  const message = messageOf(error);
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

/** Row keys in first-seen order across every row. */
function columnsOf(rows: readonly Readonly<Record<string, unknown>>[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) seen.add(key);
  }
  return [...seen];
}

/**
 * CpgEngine.read over one FalkorStore: FalkorStore.read is GRAPH.RO_QUERY (INV-17), so a write
 * clause is refused by the server, never run. `now` measures elapsed time for a timeout's report.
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
    const timed = await store.read(cypher, params, timeoutMs);
    const rows = [...timed.data];
    return { columns: columnsOf(rows), rows, rowCount: rows.length, elapsedMs: timed.wallMs };
  } catch (error: unknown) {
    throw storeFailure(error, {
      target,
      timeoutMs,
      elapsedMs: now() - start,
      query: cypher,
    });
  }
}
