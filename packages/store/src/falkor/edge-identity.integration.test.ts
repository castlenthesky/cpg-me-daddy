// FalkorStore against verifyEdgeIdentity on the cpg-test harness (L2c, controller decision 250): a
// parallel CFG pair and REACHING_DEF for two variables between one pair are written and read back
// as separate edges. Each test ends with schema conformance and the graph invariants. Skips,
// reporting skipped, when cpg-test is not up on 6381 (`bun run db:test:up` starts it).

import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { verifyEdgeIdentity } from '../../test/support/edge-identity-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import { bootstrapSchema } from './bootstrap';
import { createFalkorStore } from './falkor-store';

verifyEdgeIdentity(
  'FalkorStore',
  async () => {
    const graph = await openTestGraph('edge identity');
    await bootstrapSchema(graph.client);
    const store = createFalkorStore({ client: graph.client });
    return {
      store,
      readAll: () => store.readAll(),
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
  },
  { skip: !harnessAvailable() },
);
