// MemoryStore against the C-STORE GraphStore contract (INV-24: MemoryStore and FalkorStore pass the
// identical suite; packages/store/test/support/graph-store-contract.ts, which FalkorStore runs on the
// cpg-test harness in packages/store/src/falkor/falkor-store.integration.test.ts). MemoryStore is the
// reference tier, so a case written from C-STORE that it fails is a wrong expected value, not a
// MemoryStore defect to fix here. Sprint 72 (U5 S2, controller decision 178c) made this run permanent.

import type { NodeLabel } from '@cpg/model';
import type { Properties } from '@cpg/store';
import { verifyGraphStoreContract } from '../../store/test/support/graph-store-contract';
import { createMemoryStore } from './memory-store';

/** A node's C-STORE key: its path (DIRECTORY, FILE), else its id (a SYMBOL's id is its fqn). */
const keyOf = (data: Properties | undefined, id: string): unknown => data?.['path'] ?? id;

verifyGraphStoreContract('MemoryStore', async () => {
  const store = createMemoryStore();
  return {
    store,
    async readNode(label: NodeLabel, key: string): Promise<Properties | undefined> {
      const { nodes } = await store.readAll();
      return nodes.findLast((node) => node.type === label && keyOf(node.data, node.id) === key)
        ?.data;
    },
    readAll: () => store.readAll(),
    async teardown(): Promise<void> {
      await store.close();
    },
  };
});
