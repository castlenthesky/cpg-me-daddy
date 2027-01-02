// MemoryStore against verifySchemaRoundTrip (issue 114): every edge type between every pair of labels the
// schema allows is written and read back. FalkorStore runs the identical suite on the cpg-test harness
// (packages/store/src/falkor/round-trip.integration.test.ts).

import { contractFixtures as f } from '../../store/test/support/graph-store-contract';
import { edgeOf, nodeOf, verifySchemaRoundTrip } from '../../store/test/support/schema-round-trip';
import { createMemoryStore } from './memory-store';

verifySchemaRoundTrip('MemoryStore', async () => {
  const store = createMemoryStore();
  return {
    store,
    readAll: () => store.readAll(),
    async writeOverlay(nodes, edges): Promise<void> {
      const [first, ...rest] = nodes.map(nodeOf);
      if (first === undefined) throw new Error('no overlay node');
      await store.onDelta(
        {
          seq: 0,
          file: f.wp('a.py'),
          revision_id: f.REV_A,
          producer: 'code',
          addedNodes: [first, ...rest],
          addedEdges: edges.map(edgeOf),
          removedNodeIds: [],
        },
        { seq: 0, cause: 'live' },
      );
    },
    async teardown(): Promise<void> {
      await store.close();
    },
  };
});
