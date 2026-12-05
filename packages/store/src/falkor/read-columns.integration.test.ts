// A result's columns as FalkorDB names them (sprint 89e, controller decisions 284, 285), against a
// real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT picks). The falkordb driver builds each row
// as an object keyed by header and drops the headers, so the order of an alias that reads as an
// array index was lost (JS puts integer-like keys first) and a result with no rows had no columns.
// Timed.columns carries the reply's header names in the server's order. Expected values are the
// RETURN clauses' own aliases, in the order written.
import { describe, expect, it, onTestFinished } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { createFalkorStore } from './falkor-store';

const available = harnessAvailable();

async function opened(label: string) {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  const c = graph.client;
  // The test graph owns the connection: the store's close leaves it for graph.close.
  const store = createFalkorStore({
    client: {
      graphName: c.graphName,
      query: (cypher, params, opts) => c.query(cypher, params, opts),
      roQuery: (cypher, params, opts) => c.roQuery(cypher, params, opts),
      raw: (args) => c.raw(args),
      listGraphs: () => c.listGraphs(),
      dropGraph: () => c.dropGraph(),
      close: () => Promise.resolve(),
    },
  });
  await store.open();
  onTestFinished(() => store.close());
  return { graph, store };
}

describe.skipIf(!available)('Timed.columns: the reply header order (decision 285)', () => {
  it('a result with no rows still names its columns, in order', async () => {
    const { graph, store } = await opened('columns empty');
    const cypher = 'MATCH (n:FILE) RETURN n.path AS b, 1 AS `1`, n AS a';
    const read = await store.read(cypher);
    expect(read.data).toEqual([]);
    expect(read.columns).toEqual(['b', '1', 'a']);
    expect((await graph.client.roQuery(cypher)).columns).toEqual(['b', '1', 'a']);
  });

  it('integer-like aliases keep their place, where the row keys reorder them', async () => {
    const { store } = await opened('columns integers');
    const read = await store.read('RETURN 1 AS b, 2 AS `1`, 3 AS a, 4 AS `0`');
    expect(read.data).toEqual([{ b: 1, '1': 2, a: 3, '0': 4 }]);
    expect(Object.keys(read.data[0] ?? {})).toEqual(['0', '1', 'b', 'a']);
    expect(read.columns).toEqual(['b', '1', 'a', '0']);
  });

  it('rows keep the order and the values the driver parses: a node, an edge, a path, a list', async () => {
    const { graph, store } = await opened('columns values');
    await graph.client.query("CREATE (:FILE {path: 'a.py'})-[:HAS_ENTRY]->(:FILE {path: 'b.py'})");
    const read = await store.read(
      'MATCH p = (x:FILE)-[r:HAS_ENTRY]->(y:FILE) ' +
        'RETURN y.path AS z, x AS `2`, r AS e, p AS path, [x.path, y.path] AS l',
    );
    expect(read.columns).toEqual(['z', '2', 'e', 'path', 'l']);
    const [row] = read.data;
    expect(row?.['z']).toBe('b.py');
    expect(row?.['2']).toMatchObject({ labels: ['FILE'], properties: { path: 'a.py' } });
    expect(row?.['e']).toMatchObject({ relationshipType: 'HAS_ENTRY' });
    expect(row?.['l']).toEqual(['a.py', 'b.py']);
  });

  it('a write without RETURN has no columns; a write with RETURN names them', async () => {
    const { graph } = await opened('columns write');
    expect((await graph.client.query("CREATE (:FILE {path: 'a.py'})")).columns).toEqual([]);
    const counted = await graph.client.query(
      'MATCH (f:FILE) SET f.x = 1 RETURN count(f) AS `7`, 1 AS a',
    );
    expect(counted.columns).toEqual(['7', 'a']);
  });

  it('two replies on one connection each keep their own columns', async () => {
    const { graph } = await opened('columns concurrent');
    const [first, second] = await Promise.all([
      graph.client.roQuery('RETURN 1 AS x, 2 AS `9`'),
      graph.client.roQuery('UNWIND [] AS i RETURN i AS q, i AS `3`'),
    ]);
    expect(first.columns).toEqual(['x', '9']);
    expect(second.columns).toEqual(['q', '3']);
  });
});
