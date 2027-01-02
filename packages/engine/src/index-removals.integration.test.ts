// A fresh index removes what the store holds that the walk did not find (sprint 89g; owner decision
// 290, controller decision 291), against a real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT
// picks). Every engine is a fresh `cpg` process on one isolated graph key; only the open is injected,
// so the engine writes through the real FalkorStore and falkor sink. The cases and expected values
// are test/support/index-removal-cases.ts (shared with the durable-fake suite). Here also: an index
// of an unchanged tree keeps C-STORE INV-28 statement by statement, by FalkorDB's own statistics.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { GraphEdge, GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  storeError,
  type CpgStoreConfig,
  type FalkorGraphClient,
  type OpenedCpgStore,
  type WriteOp,
} from '@cpg/store';
import type { WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { auditWriteSeq, inv28Breaches } from '../../store/test/support/write-seq-audit';
import { canonicalLines, indexRemovalCases } from '../test/support/index-removal-cases';
import { indexWith, treeIn } from '../test/support/verify-cases';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws, so the suite fails
// rather than skips (tools/prove-gates.mjs).
const available = harnessAvailable();

const TARGET: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: 'cpg-test' };

/** The graph's client, except close: sessions come and go, the test graph closes it once. */
function sharedClient(client: FalkorGraphClient): FalkorGraphClient {
  return {
    graphName: client.graphName,
    query: (cypher, params, opts) => client.query(cypher, params, opts),
    roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
    raw: (args) => client.raw(args),
    listGraphs: () => client.listGraphs(),
    dropGraph: () => client.dropGraph(),
    close: () => Promise.resolve(),
  };
}

/** Every node and edge FalkorDB holds, as a payload: a node's id is its `id`, else its `path`. */
async function payloadOf(
  client: FalkorGraphClient,
): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const nodes = (
    await client.roQuery<{ labels: string[]; p: Record<string, unknown> }>(
      'MATCH (n) RETURN labels(n) AS labels, properties(n) AS p',
    )
  ).data.map(({ labels, p }) => ({
    // A node's key (CPG_SCHEMA): id, path (DIRECTORY, FILE), fqn (SYMBOL), purl (PACKAGE) or name (TAG).
    id: String(p['id'] ?? p['path'] ?? p['fqn'] ?? p['purl'] ?? p['name']),
    type: labels.find((l) => l !== 'CPG') ?? labels[0] ?? '',
    data: p,
  }));
  const edges = (
    await client.roQuery<{ t: string; p: Record<string, unknown>; s: unknown; d: unknown }>(
      'MATCH (a)-[r]->(b) RETURN type(r) AS t, properties(r) AS p, ' +
        'coalesce(a.id, a.path, a.fqn, a.purl, a.name) AS s, ' +
        'coalesce(b.id, b.path, b.fqn, b.purl, b.name) AS d',
    )
  ).data.map(({ t, p, s, d }) => ({ type: t, source: String(s), target: String(d), data: p }));
  return { nodes, edges };
}

/** A new isolated, bootstrapped graph; `client` wrapped by `wrap` for every engine's store. */
async function testGraph(
  label: string,
  wrap: (c: FalkorGraphClient) => FalkorGraphClient = (c) => c,
) {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const client = wrap(sharedClient(graph.client));
  let lost = 0;
  const sent: WriteOp[] = [];
  let losing: WriteOp['kind'] | undefined;
  const engine = (
    opts: {
      watchBackend?: WatchBackend;
      onWrite?: (op: WriteOp) => void;
    } = {},
  ) => {
    const openFalkor = async (config: CpgStoreConfig): Promise<OpenedCpgStore> => {
      const store = createFalkorStore({ client, queryTimeoutMs: config.queryTimeoutMs });
      await store.open();
      const lossy: typeof store = {
        ...store,
        write(op) {
          opts.onWrite?.(op);
          sent.push(op);
          if (op.kind === losing) {
            lost += 1;
            return Promise.reject(storeError('CONNECTION_LOST', `lost at ${op.kind}`));
          }
          return store.write(op);
        },
      };
      return {
        store: lossy,
        bootstrapReport: undefined,
        endpoint: { host: TARGET.host, port: TARGET.port },
        close: () => store.close(),
      };
    };
    return createEngine(
      { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
      {
        openFalkor,
        memoryStore: createMemoryStore({ id: 'memory' }),
        ...(opts.watchBackend !== undefined && { watchBackend: opts.watchBackend }),
      },
    );
  };
  return {
    graph,
    engine,
    loseAt(kind: WriteOp['kind'] | undefined) {
      losing = kind;
    },
    lost: () => lost,
    writes: () => sent,
    lines: async () => canonicalLines(await payloadOf(graph.client)),
  };
}

indexRemovalCases(
  'FalkorDB (cpg-test)',
  { target: TARGET, graph: (label) => testGraph(label) },
  { skip: !available },
);

describe.skipIf(!available)('an index of an unchanged tree keeps INV-28 (sprint 89g)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });

  it('every statement advances write_seq only with a write, or as INV-28 allows', async () => {
    const root = await treeIn(roots, {
      'a.py': 'def f():\n    return 1\n',
      'b.py': 'import a\n\n\ndef g():\n    return a.f()\n',
    });
    let audit: ReturnType<typeof auditWriteSeq> | undefined;
    const fx = await testGraph('removals inv28', (c) => {
      audit = auditWriteSeq(c);
      return audit.client;
    });
    if (audit === undefined) throw new Error('no audit');
    const tagged = audit;
    const engine = () => fx.engine({ onWrite: (op) => tagged.tag(op.kind) });
    await indexWith(engine(), TARGET, root);
    const before = await fx.lines();
    const from = tagged.log.length;
    await indexWith(engine(), TARGET, root);
    expect(await fx.lines()).toEqual(before);
    const second = tagged.log.slice(from);
    // A removal is a merge-filesystem with removals; an unchanged tree sends none, and no delete-file.
    expect(second.filter((s) => s.tag === 'delete-file')).toEqual([]);
    expect(inv28Breaches(second)).toEqual([]);
  });

  it('a run that removes a directory and an orphaned file keeps it too, statement by statement', async () => {
    const root = await treeIn(roots, {
      'a.py': 'def f():\n    return 1\n',
      'b.py': 'import a\n\n\ndef g():\n    return a.f()\n',
      'pkg/__init__.py': '',
      'pkg/c.py': 'def c():\n    return 3\n',
    });
    let audit: ReturnType<typeof auditWriteSeq> | undefined;
    const fx = await testGraph('removals inv28 removing', (c) => {
      audit = auditWriteSeq(c);
      return audit.client;
    });
    if (audit === undefined) throw new Error('no audit');
    const tagged = audit;
    const engine = () => fx.engine({ onWrite: (op) => tagged.tag(op.kind) });
    // a.py's code is orphaned the way a lost run leaves it: its removal landed, its delete-file not.
    const first = engine();
    await indexWith(first, TARGET, root);
    await rm(join(root, 'a.py'));
    fx.loseAt('delete-file');
    await expect(indexWith(first, TARGET, root)).rejects.toThrow(/lost at delete-file/);
    fx.loseAt(undefined);
    await rm(join(root, 'pkg'), { recursive: true });
    const from = tagged.log.length;
    await indexWith(engine(), TARGET, root);
    const run = tagged.log.slice(from);
    expect(run.filter((s) => s.tag === 'delete-file').length).toBeGreaterThan(0);
    expect(run.filter((s) => s.tag === 'merge-filesystem').length).toBeGreaterThan(0);
    expect(inv28Breaches(run)).toEqual([]);
  });
});
