// verify and inspect against a real FalkorDB (cpg-test, 6381; controller decision 198c). The engine
// writes through the real FalkorStore and falkor sink; only the open is injected, so every session
// shares one isolated graph key on the harness. verify's disk-driven cases (test/support/
// verify-cases.ts) run here with the memory suite's expected values; then drift planted in FalkorDB
// behind the engine's back fails verify while the engine's own memory store still holds the graph.
// Expected values: the shared cases' (BMO-80, C-CLI), identityInvariants' contract (an undefined
// target is the CALLS edge's source) and decision 198a (inspect gives MemoryStore's payload).

import { rm } from 'node:fs/promises';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  type CpgStoreConfig,
  type FalkorGraphClient,
  type OpenedCpgStore,
} from '@cpg/store';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { canonicalLines } from '../test/support/index-removal-cases';
import {
  checkOf,
  indexWith,
  put,
  treeIn,
  VERIFY_FILES,
  verifyDiskCases,
  verifyWith,
} from '../test/support/verify-cases';
import { createEngine } from './engine';
import type { CpgEngine, StoreTarget } from './port';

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

/** A fresh isolated graph on cpg-test, bootstrapped; dropped when the test finishes. */
async function testGraph(label: string) {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const client = sharedClient(graph.client);
  const openFalkor = async (config: CpgStoreConfig): Promise<OpenedCpgStore> => {
    const store = createFalkorStore({ client, queryTimeoutMs: config.queryTimeoutMs });
    await store.open();
    return {
      store,
      bootstrapReport: undefined,
      endpoint: { host: TARGET.host, port: TARGET.port },
      close: () => store.close(),
    };
  };
  return {
    graph,
    /** A fresh engine (a fresh `cpg` process) on this graph; `memory` its built-in store. */
    engine(memory: MemoryStore = createMemoryStore({ id: 'memory' })): CpgEngine {
      return createEngine(
        { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
        { openFalkor, memoryStore: memory },
      );
    },
  };
}

verifyDiskCases(
  'FalkorDB (cpg-test)',
  {
    engine: async () => (await testGraph('verify cases')).engine(),
    consumers: ['falkor'],
    target: TARGET,
  },
  { skip: !available },
);

const units = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ordered = (p: GraphPayload): GraphPayload => ({
  seq: p.seq,
  nodes: p.nodes.toSorted(
    (a: GraphNode, b: GraphNode) => units(a.id, b.id) || units(a.type, b.type),
  ),
  edges: p.edges.toSorted(
    (a: GraphEdge, b: GraphEdge) =>
      units(a.source, b.source) || units(a.type ?? '', b.type ?? '') || units(a.target, b.target),
  ),
});

/** A package.json. */
const manifest = (name: string, dependencies: Record<string, string>): string =>
  JSON.stringify({ name, version: '1.0.0', main: 'index.ts', dependencies });
/** The packages the IMPORTs of `payload` reach. */
const importsOf = (payload: GraphPayload): string[] =>
  payload.edges
    .filter((edge) => edge.type === 'IMPORTS_PACKAGE')
    .map((edge) => edge.target)
    .toSorted();

describe.skipIf(!available)('verify and inspect read FalkorDB, not memory (decision 198b)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });

  it('inspect on a falkor session is the payload the memory store holds for the same index', async () => {
    const root = await treeIn(roots, {
      'app/__init__.py': '',
      'app/a.py': 'from app.b import g\n\n\ndef f(x: int = 1, *rest):\n    return g()\n',
      'app/b.py':
        'from .a import f\n\n\nclass K:\n    """Doc."""\n\n    y = 2.5\n\n    def g(self):\n        return f()\n',
      'notes.txt': 'notes\n',
    });
    const falkor = await testGraph('verify inspect');
    const memory = createMemoryStore({ id: 'memory' });
    const engine = falkor.engine(memory);
    await indexWith(engine, TARGET, root);
    const session = await engine.connect(TARGET, { readOnly: true });
    try {
      const payload = await engine.inspect(session, { root });
      expect(payload.nodes.length).toBeGreaterThan(10);
      expect(payload).toStrictEqual(ordered(payload));
      expect(payload).toStrictEqual(ordered(await memory.readAll()));
    } finally {
      await session.close();
    }
  });

  // Issue 114: a PACKAGE is keyed on its purl, which the whole-graph read did not return for an edge's ends.
  it('a workspace with packages reads back as the memory store holds it, also after an edit and a re-index', async () => {
    const root = await treeIn(roots, {
      'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
      'packages/lib/package.json': manifest('@acme/lib', { zod: '^3.0.0' }),
      'packages/lib/index.ts': "import { z } from 'zod';\nexport const one = z.number();\n",
      'packages/app/package.json': manifest('@acme/app', { '@acme/lib': '*', yaml: '^2.0.0' }),
      'packages/app/index.ts':
        "import { one } from '@acme/lib';\nimport { parse } from 'yaml';\nparse(String(one));\n",
    });
    const falkor = await testGraph('verify packages');
    /** One `cpg` process: indexes the tree, then reads FalkorDB and its own memory store. */
    const indexed = async () => {
      const memory = createMemoryStore({ id: 'memory' });
      const engine = falkor.engine(memory);
      await indexWith(engine, TARGET, root);
      const session = await engine.connect(TARGET, { readOnly: true });
      try {
        return { falkor: await engine.inspect(session, { root }), memory: await memory.readAll() };
      } finally {
        await session.close();
      }
    };

    const first = await indexed();
    expect(importsOf(first.falkor)).toEqual(['pkg:npm/%40acme/lib', 'pkg:npm/yaml', 'pkg:npm/zod']);
    expect(first.falkor).toStrictEqual(ordered(first.memory));

    await put(root, {
      'packages/app/package.json': manifest('@acme/app', { yaml: '^2.0.0', zod: '^3.0.0' }),
      'packages/app/index.ts': "import { z } from 'zod';\nexport const two = z.string();\n",
    });
    const second = await indexed();
    expect(importsOf(second.falkor)).toEqual(['pkg:npm/zod', 'pkg:npm/zod']);
    expect(canonicalLines(second.falkor)).toEqual(canonicalLines(second.memory));
  });

  it('a FILE deleted in FalkorDB behind the engine fails filesystem-reconciliation (planted)', async () => {
    const root = await treeIn(roots, VERIFY_FILES);
    const falkor = await testGraph('verify planted file');
    const memory = createMemoryStore({ id: 'memory' });
    const engine = falkor.engine(memory);
    await indexWith(engine, TARGET, root);
    expect(checkOf(await verifyWith(engine, TARGET, root), 'filesystem-reconciliation').state).toBe(
      'pass',
    );
    await falkor.graph.client.query("MATCH (f:FILE {path: 'a.ts'}) DELETE f");
    const report = await verifyWith(engine, TARGET, root);
    expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 3,
      expected: 4,
      localisedTo: ['.'],
    });
    expect(report.state).toBe('fail');
    expect(report.consumers).toEqual(['falkor']);
    // The engine's memory store still holds a.ts: verify did not read it. (The session's close
    // closed it; open() only lets the test read it again.)
    await memory.open();
    expect((await memory.fileStates()).map((f) => f.file)).toContain('a.ts');
  });

  it('a definer METHOD deleted in FalkorDB leaves its resolved caller undefined: identity-invariants fails (planted)', async () => {
    const root = await treeIn(roots, { 'a.py': 'def f():\n    return 1\n\n\nf()\n' });
    const falkor = await testGraph('verify planted method');
    const engine = falkor.engine();
    await indexWith(engine, TARGET, root);
    expect(checkOf(await verifyWith(engine, TARGET, root), 'identity-invariants').state).toBe(
      'pass',
    );
    await falkor.graph.client.query("MATCH (m:METHOD {id: 'file:a.py:METHOD:f'}) DELETE m");
    expect(checkOf(await verifyWith(engine, TARGET, root), 'identity-invariants')).toMatchObject({
      state: 'fail',
      observed: 1,
      expected: 0,
      localisedTo: ['file:a.py:CALL:$root:0'],
      detail: '0 missing targets, 1 undefined target, 0 virtual root ids',
    });
  });
});
