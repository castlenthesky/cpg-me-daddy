// MemoryStore against verifyEdgeIdentity (L2c, controller decision 250): parallel edges between one
// pair stay apart by their identity properties (CFG's kind, REACHING_DEF's variable). FalkorStore
// runs the identical suite on the cpg-test harness (packages/store/src/falkor/
// edge-identity.integration.test.ts).

import { verifyEdgeIdentity } from '../../store/test/support/edge-identity-contract';
import { createMemoryStore } from './memory-store';

verifyEdgeIdentity('MemoryStore', async () => {
  const store = createMemoryStore();
  return {
    store,
    readAll: () => store.readAll(),
    async teardown(): Promise<void> {
      await store.close();
    },
  };
});
