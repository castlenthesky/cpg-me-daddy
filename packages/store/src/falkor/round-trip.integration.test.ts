// FalkorStore against verifySchemaRoundTrip on the cpg-test harness (issue 114): every edge type between
// every pair of labels the schema allows is written and read back. Each test ends with schema conformance
// and the graph invariants. Skips, reporting skipped, when cpg-test is not up (`bun run db:test:up`).

import { nodeSpec } from '@cpg/model';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { falkorStoreHarness } from '../../test/support/falkor-store-harness';
import { verifySchemaRoundTrip } from '../../test/support/schema-round-trip';

const keyOf = (label: string): string => nodeSpec(label)?.key[0] ?? '';

verifySchemaRoundTrip(
  'FalkorStore',
  async () => {
    const graph = await openTestGraph('schema round trip');
    return {
      ...(await falkorStoreHarness(graph)),
      // Labels, types and key names here are the schema's own; values travel as parameters.
      async writeOverlay(nodes, edges): Promise<void> {
        for (const { label, key, properties } of nodes) {
          await graph.client.query(
            `CREATE (n:${label} {${keyOf(label)}: $key}) SET n += $properties`,
            {
              key,
              properties,
            },
          );
        }
        for (const { type, fromLabel, fromKey, toLabel, toKey, properties } of edges) {
          await graph.client.query(
            `MATCH (s:${fromLabel} {${keyOf(fromLabel)}: $fromKey}) WITH s ` +
              `MATCH (t:${toLabel} {${keyOf(toLabel)}: $toKey}) ` +
              `CREATE (s)-[r:${type}]->(t) SET r = $properties`,
            { fromKey, toKey, properties },
          );
        }
      },
    };
  },
  { skip: !harnessAvailable() },
);
