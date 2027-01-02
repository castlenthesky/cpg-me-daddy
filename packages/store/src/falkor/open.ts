// openCpgStore (U5.1.2, store module): the one wiring from a CpgStoreConfig to an opened FalkorStore
// (ported from 27361a3 packages/engine/src/store/open.ts). `cpg index`, `cpg query`, `cpg doctor`
// and the extension all go through it, so the wiring exists exactly once. REAL: both functions.

import { startFalkorService, type FalkorService } from '@cpg/falkordb-service';
import { storeError } from '../error';
import { bootstrapSchema } from './bootstrap';
import { createFalkorStore } from './falkor-store';
import {
  CPG_DEV_ENDPOINT,
  defineCpgFalkorConfig,
  TEST_HARNESS_GRAPH_PREFIX,
  TEST_HARNESS_PORTS,
} from './falkordb.config';
import type {
  BootstrapReport,
  CpgStoreConfig,
  FalkorGraphClient,
  OpenCpgStoreOptions,
  OpenedCpgStore,
  QueryOptions,
} from './types';

/**
 * Throws an Error (the archive's wording: it names the harness and points at the cpg-dev instance on
 * 6382) for every port in TEST_HARNESS_PORTS (6381, 6383, 6384, 6385; sprint 89h) and for any graph
 * key starting TEST_HARNESS_GRAPH_PREFIX. The port message names the refused port:
 *   Refusing to open a store on port <port>: that is the integration test harness
 *   (docker/falkordb.yml), not a database for real data. Use the cpg-owned dev instance instead
 *   (`bun run db:dev:up`, port 6382).
 * No env escape hatch, on purpose: integration tests build FalkorStore with createFalkorStore over
 * the harness client instead, so they never pass through here.
 */
export function assertNotTestHarness(config: CpgStoreConfig): void {
  // REAL
  if (TEST_HARNESS_PORTS.includes(config.port)) {
    throw new Error(
      `Refusing to open a store on port ${config.port}: that is the integration test ` +
        'harness (docker/falkordb.yml), not a database for real data. Use the cpg-owned dev ' +
        `instance instead (\`bun run db:dev:up\`, port ${CPG_DEV_ENDPOINT.port}).`,
    );
  }
  if (config.graph.startsWith(TEST_HARNESS_GRAPH_PREFIX)) {
    throw new Error(
      `Refusing to open a store on graph "${config.graph}": the ` +
        `"${TEST_HARNESS_GRAPH_PREFIX}" prefix is reserved for the integration test harness.`,
    );
  }
}

/**
 * The service's client as the store sees it, with close() closing the whole service (the
 * connection, then a docker server this open started), so FalkorStore.close() is the one close.
 */
function serviceClient(service: FalkorService): FalkorGraphClient {
  const { client } = service;
  return {
    graphName: client.graphName,
    query: <T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) =>
      client.query<T>(cypher, params, opts),
    roQuery: <T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) =>
      client.roQuery<T>(cypher, params, opts),
    raw: <T>(args: readonly string[]) => client.raw<T>(args),
    listGraphs: () => client.listGraphs(),
    dropGraph: () => client.dropGraph(),
    close: () => service.close(),
  };
}

/**
 * assertNotTestHarness, startFalkorService(defineCpgFalkorConfig(config)), then (unless readOnly)
 * `RETURN 1` through query() so the key exists before bootstrap reads it (a read on a missing key
 * fails with "Invalid graph operation on empty key"), then bootstrapSchema (default !readOnly).
 * readOnly: no RETURN 1 and no bootstrap; listGraphs() must hold the key, else StoreError BACKEND
 * naming the key and the endpoint (a read never creates a key, C-CLI I-17). Anything that fails after
 * the connection opened closes the service before rethrowing (a half-wired connection is a leak).
 * The returned store is already open().
 */
export async function openCpgStore(
  config: CpgStoreConfig,
  options: OpenCpgStoreOptions = {},
): Promise<OpenedCpgStore> {
  // REAL
  assertNotTestHarness(config);
  const readOnly = options.readOnly ?? false;
  const service = await startFalkorService(defineCpgFalkorConfig(config), options.deps);
  const endpoint = { host: service.endpoint.host, port: service.endpoint.port };
  try {
    const client = serviceClient(service);
    if (readOnly) {
      const graphs = await client.listGraphs();
      if (!graphs.includes(config.graph)) {
        throw storeError(
          'BACKEND',
          `graph "${config.graph}" does not exist on ${endpoint.host}:${endpoint.port}; ` +
            'run `cpg index` first (a read-only open never creates it)',
        );
      }
    } else {
      await client.query('RETURN 1', {}, { timeoutMs: config.queryTimeoutMs });
    }
    let bootstrapReport: BootstrapReport | undefined;
    if (options.bootstrap ?? !readOnly) {
      bootstrapReport = await bootstrapSchema(client, {
        timeoutMs: config.queryTimeoutMs,
        ...options.bootstrapOptions,
      });
    }
    const store = createFalkorStore({
      client,
      queryTimeoutMs: config.queryTimeoutMs,
      maxRowsPerStatement: config.maxRowsPerFile,
    });
    await store.open();
    return { store, bootstrapReport, endpoint, close: () => store.close() };
  } catch (error) {
    await service.close();
    throw error;
  }
}
