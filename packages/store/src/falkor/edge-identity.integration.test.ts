// FalkorStore against verifyEdgeIdentity on the cpg-test harness (L2c, controller decision 250): a
// parallel CFG pair and REACHING_DEF for two variables between one pair are written and read back
// as separate edges. Each test ends with schema conformance and the graph invariants. Skips,
// reporting skipped, when cpg-test is not up on 6381 (`bun run db:test:up` starts it). FalkorStore
// only: a parallel pair reads back in one order, by its identity values (controller decision 251).

import { describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { contractFixtures as f } from '../../test/support/graph-store-contract';
import {
  edgeIdentityFixtures as x,
  verifyEdgeIdentity,
} from '../../test/support/edge-identity-contract';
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

// FalkorDB returns no insertion order, and readAll and readFile sort edges by their ends and type
// only, so a parallel pair tied. The identity values are now the last sort key: written in either
// order, the pair reads back exception before next (code-unit order of kind), through both reads.
describe.skipIf(!harnessAvailable())(
  'FalkorStore: a parallel pair reads back in identity order (controller decision 251)',
  () => {
    it.each<[string, readonly string[]]>([
      ['next written first', ['next', 'exception']],
      ['exception written first', ['exception', 'next']],
    ])('%s', async (_name, kinds) => {
      const graph = await openTestGraph('edge identity order');
      await bootstrapSchema(graph.client);
      const store = createFalkorStore({ client: graph.client });
      try {
        await store.open();
        await store.write(f.TREE);
        await store.write(
          x.writeTier(
            1,
            f.REV_A,
            kinds.map((kind) => x.cfg(x.STATEMENT(x.S0), x.EXIT_END, kind)),
          ),
        );
        const all = (await store.readAll()).edges
          .filter((e) => e.type === 'CFG')
          .map((e) => e.data?.['kind']);
        const file = (await store.readFile(f.wp('a.py'))).edges
          .filter((e) => e.type === 'CFG')
          .map((e) => e.properties['kind']);
        expect({ all, file }).toEqual({
          all: ['exception', 'next'],
          file: ['exception', 'next'],
        });
      } finally {
        try {
          await graph.client.dropGraph();
        } finally {
          await store.close();
        }
      }
    });
  },
);
