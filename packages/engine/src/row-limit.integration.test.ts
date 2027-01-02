// Issue 113 on a real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT picks): the cases of
// test/support/row-limit-cases.ts, and a file of more rows than the limit was before (40,000), which goes in
// whole under the default one. Only the open is injected, so the engine writes through the real FalkorStore.
import { rm } from 'node:fs/promises';
import type { GraphEdge, GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  type FalkorGraphClient,
  type OpenedCpgStore,
  type WriteOp,
} from '@cpg/store';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { canonicalLines } from '../test/support/index-removal-cases';
import { rowLimitCases, type RowLimitGraph } from '../test/support/row-limit-cases';
import { put, treeIn } from '../test/support/verify-cases';
import { createEngine, type EngineDeps } from './engine';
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

/** A new isolated, bootstrapped graph; its engines open it with the row limit their config gives. */
async function testGraph(label: string) {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const sent: WriteOp[] = [];
  const openFalkor: EngineDeps['openFalkor'] = async ({ queryTimeoutMs, maxRowsPerFile }) => {
    const store = createFalkorStore({
      client: sharedClient(graph.client),
      queryTimeoutMs,
      maxRowsPerStatement: maxRowsPerFile,
    });
    await store.open();
    const opened: OpenedCpgStore = {
      store: {
        ...store,
        async write(op) {
          const receipt = await store.write(op);
          sent.push(op);
          return receipt;
        },
      },
      bootstrapReport: undefined,
      endpoint: { host: TARGET.host, port: TARGET.port },
      close: () => store.close(),
    };
    return opened;
  };
  return { graph, sent, openFalkor };
}

rowLimitCases(
  'FalkorDB (cpg-test)',
  {
    target: TARGET,
    async graph(label): Promise<RowLimitGraph> {
      const { graph, sent, openFalkor } = await testGraph(label);
      return {
        engine: ({ maxRowsPerFile, watchBackend, extractor, createResolvers }) =>
          createEngine(
            {
              version: '0',
              consumers: { inspect: false, store: 'falkor', vscode: false },
              store: { mode: 'remote', queryTimeoutMs: 30_000, maxRowsPerFile },
            },
            {
              openFalkor,
              memoryStore: createMemoryStore({ id: 'memory' }),
              ...(watchBackend === undefined ? {} : { watchBackend }),
              ...(extractor === undefined ? {} : { extractor }),
              ...(createResolvers === undefined ? {} : { createResolvers }),
            },
          ),
        writes: () => sent,
        lines: async () => canonicalLines(await payloadOf(graph.client)),
      };
    },
  },
  { skip: !available },
);

/** `count` functions, each calling the one before it and `used`. */
const large = (count: number, name: string): string =>
  "import { used } from './used';\n" +
  Array.from(
    { length: count },
    (_, i) =>
      `export function ${name}${String(i)}() {\n  used();\n  return ${name}${String(Math.max(0, i - 1))}();\n}\n`,
  ).join('');

const errors = (lines: readonly string[]) => lines.filter((l) => l.includes('"status":"error"'));

describe.skipIf(!available)('a file of more than 40,000 rows, under the default limit', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });

  it('is written and then replaced whole: the nodes and edges are the memory store’s', async () => {
    const root = await treeIn(roots, {
      'large.ts': large(4000, 'f'),
      'used.ts': 'export function used() {}\n',
      'uses.ts': "import { f7 } from './large';\nexport const seven = f7();\n",
    });
    const { graph, sent, openFalkor } = await testGraph('large file');
    const reader = createFalkorStore({ client: sharedClient(graph.client) });
    await reader.open();
    /** One `cpg index` of the tree: what the memory store and FalkorDB hold after it. */
    const indexed = async () => {
      const memory = createMemoryStore({ id: 'memory' });
      const engine = createEngine(
        { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
        { openFalkor, memoryStore: memory },
      );
      const session = await engine.connect(TARGET, { readOnly: false });
      try {
        await engine.index(
          { config: { root }, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const op = sent.findLast((o) => o.kind === 'replace-file' && o.file === 'large.ts');
        return {
          rows: op?.kind === 'replace-file' ? op.nodes.length + op.edges.length : 0,
          inMemory: canonicalLines(await memory.readAll()),
          // The store's own read: its ids are the memory store's.
          inFalkor: canonicalLines(await reader.readAll()),
        };
      } finally {
        await session.close();
      }
    };

    const first = await indexed();
    expect(first.rows).toBeGreaterThan(40_000);
    expect(errors(first.inFalkor)).toEqual([]);
    expect(first.inFalkor).toEqual(first.inMemory);

    await put(root, { 'large.ts': large(4100, 'g') });
    const second = await indexed();
    expect(second.rows).toBeGreaterThan(40_000);
    expect(errors(second.inFalkor)).toEqual([]);
    expect(second.inFalkor).toEqual(second.inMemory);
    expect(second.inFalkor.some((line) => line.includes('"name":"f8"'))).toBe(false);
  }, 180_000);
});
