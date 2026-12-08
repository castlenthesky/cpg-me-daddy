// The FalkorStore harness of verifyGraphStoreContract (U5.1.3) on any test graph: cpg-test's
// (src/falkor/falkor-store.integration.test.ts) or the small-cap server's
// (src/falkor/reply-cap.integration.test.ts, BMO-203), so the two runs are the same suite. REAL.
// Every test ends with schema conformance (indexes and constraints required, after bootstrapSchema)
// and the graph invariants.

import type { NodeLabel } from '@cpg/model';
import { nodeSpec } from '@cpg/model';
import type { Properties } from '../../src/contract';
import { bootstrapSchema } from '../../src/falkor/bootstrap';
import { createFalkorStore } from '../../src/falkor/falkor-store';
import type { TestGraph } from './falkordb';
import type { GraphStoreHarness } from './graph-store-contract';
import { assertGraphInvariants } from './invariants';
import { assertSchemaConformance } from './schema-conformance';

/** Bootstraps `graph`, then a FalkorStore over its client (default options) and its harness. */
export async function falkorStoreHarness(graph: TestGraph): Promise<GraphStoreHarness> {
  await bootstrapSchema(graph.client);
  const store = createFalkorStore({ client: graph.client });
  return {
    store,
    async readNode(label: NodeLabel, key: string): Promise<Properties | undefined> {
      const keyProp = nodeSpec(label)?.key[0] ?? 'id';
      const { data } = await graph.client.roQuery<{ p: Properties }>(
        `MATCH (n:\`${label}\`) WHERE n.\`${keyProp}\` = $key RETURN properties(n) AS p`,
        { key },
      );
      return data[0]?.p;
    },
    readAll: () => store.readAll(),
    // BMO-186 (INV-30): a FILE as a graph written before INV-30 holds it.
    async forgetBuild(path: string): Promise<void> {
      await graph.client.query('MATCH (f:FILE {path: $path}) SET f.extract_build = NULL', {
        path,
      });
    },
    async verify(): Promise<void> {
      await assertSchemaConformance(graph.client, { requireIndexes: true });
      await assertGraphInvariants(graph.client);
    },
    async teardown(): Promise<void> {
      // Drop while the client is open; FalkorStore.close() then closes the client.
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    },
  };
}
