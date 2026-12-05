// L2d (controller decision 256) on cpg-test (6381): META_DATA.tiers round-trips through FalkorDB, and a
// writer whose tiers differ from the record (or a graph with no record: every pre-L2d graph) drops the
// graph and rebuilds it, exactly as a schema-version change does; the same tiers leave it untouched. A
// planted node and a planted META_DATA property show what survives. Expected values: the decision's
// record (the optional tiers on, sorted: ['cfg'] or []) and C-STORE's rebuild (drop, then bootstrap).

import { CPG_SCHEMA } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { bootstrapSchema } from './bootstrap';
import type { FalkorGraphClient } from './types';

const available = harnessAvailable();

async function recorded(client: FalkorGraphClient): Promise<unknown[]> {
  const { data } = await client.roQuery<{ tiers: unknown }>(
    'MATCH (m:META_DATA) RETURN m.tiers AS tiers',
  );
  return data.map((row) => row.tiers);
}

/** A node and a META_DATA property only a drop removes. */
async function plant(client: FalkorGraphClient): Promise<void> {
  await client.query("CREATE (:TAG {name: 'l2d-planted'})");
  await client.query('MATCH (m:META_DATA) SET m.l2d_marker = 1');
}

async function planted(client: FalkorGraphClient): Promise<[number, number]> {
  const tags = await client.roQuery<{ n: number }>(
    "MATCH (t:TAG {name: 'l2d-planted'}) RETURN count(t) AS n",
  );
  const marks = await client.roQuery<{ n: number }>(
    'MATCH (m:META_DATA) WHERE m.l2d_marker = 1 RETURN count(m) AS n',
  );
  return [tags.data[0]?.n ?? -1, marks.data[0]?.n ?? -1];
}

describe.skipIf(!available)('META_DATA.tiers on cpg-test (L2d, decision 256)', () => {
  it('[] round-trips; the same tiers keep the graph; other tiers drop and rebuild it', async () => {
    const graph = await openTestGraph('l2d bootstrap tiers');
    try {
      const created = await bootstrapSchema(graph.client, { tiers: [] });
      expect(created.schemaVersion.action).toBe('created');
      expect(await recorded(graph.client)).toEqual([[]]);

      await plant(graph.client);
      const kept = await bootstrapSchema(graph.client, { tiers: [] });
      expect(kept.schemaVersion.action).toBe('matched');
      expect(kept.tiers).toEqual({ expected: [], found: [] });
      expect(await planted(graph.client)).toEqual([1, 1]);

      const rebuilt = await bootstrapSchema(graph.client, { tiers: ['cfg'] });
      expect(rebuilt.schemaVersion.action).toBe('rebuilt');
      expect(rebuilt.tiers).toEqual({ expected: ['cfg'], found: [] });
      expect(await planted(graph.client)).toEqual([0, 0]);
      expect(await recorded(graph.client)).toEqual([['cfg']]);

      await plant(graph.client);
      const again = await bootstrapSchema(graph.client);
      expect(again.schemaVersion.action).toBe('matched');
      expect(await planted(graph.client)).toEqual([1, 1]);
    } finally {
      await graph.close();
    }
  });

  it('a graph at the current version with no tiers record (an L2c graph) is dropped and rebuilt', async () => {
    const graph = await openTestGraph('l2d bootstrap no record');
    try {
      await graph.client.query('CREATE (:META_DATA {schema_version: $version, overlays: []})', {
        version: CPG_SCHEMA.version,
      });
      await plant(graph.client);
      const report = await bootstrapSchema(graph.client);
      expect(report.schemaVersion).toEqual({
        expected: CPG_SCHEMA.version,
        found: CPG_SCHEMA.version,
        action: 'rebuilt',
      });
      expect(report.tiers).toEqual({ expected: ['cfg'], found: undefined });
      expect(await planted(graph.client)).toEqual([0, 0]);
      expect(await recorded(graph.client)).toEqual([['cfg']]);
    } finally {
      await graph.close();
    }
  });
});
