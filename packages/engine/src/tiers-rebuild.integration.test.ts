// L2d (controller decision 256) against a real FalkorDB (cpg-test, 6381): no stored graph ever mixes
// files with and without the statement tier. A writer's bootstrap records its tier set in META_DATA.tiers
// (the optional tiers on: ['cfg'] or []); a later writer with another set drops the graph and rebuilds,
// as a schema-version change does, and its first index writes every file afresh. So after each engine
// (a fresh `cpg index`, or a fresh `cpg watch` up to ready) the stored graph is exactly that engine's own
// memory store graph (decision 198a: FalkorStore.readAll is MemoryStore's payload), holds the tier iff
// its tiers say so, and META_DATA.tiers names its set. The engine opens the store as openCpgStore does
// (bootstrapSchema with the engine's bootstrapOptions, then the real FalkorStore); only the open is
// injected, onto one isolated graph key. Expected values: the memory store's graph, 04-schema's
// statement_tier labels and edges, and the decision's record (['cfg'] or []).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  type CpgStoreConfig,
  type FalkorGraphClient,
  type OpenCpgStoreOptions,
  type OpenedCpgStore,
} from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { createEngine, type EngineConfig } from './engine';
import type { StoreTarget, WatchEvent } from './port';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws, so the suite fails
// rather than skips (tools/prove-gates.mjs).
const available = harnessAvailable();

const TARGET: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: 'cpg-test' };
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const TIER_LABELS: readonly string[] = [
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
];
const TIER_EDGES: readonly string[] = ['CFG', 'CONTAINS', 'HAS_CALL'];
/**
 * A Python function with an assignment, a loop, a branch, calls and returns (so every label and edge type of
 * the tier), a second function, and a TypeScript file beside them.
 */
const FILES: Readonly<Record<string, string>> = {
  'pkg/a.py':
    'def f(xs):\n    total = 0\n    for x in xs:\n        if x:\n            return g(x)\n        print(x)\n    return total\n\n\ndef g(y):\n    return y\n',
  'b.ts': 'export function h(n: number): number {\n  return n + 1;\n}\n',
};

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-l2d-tiers-'));
  roots.push(root);
  await mkdir(join(root, 'pkg'));
  for (const [path, text] of Object.entries(FILES)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, path), text);
  }
  return root;
}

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

function idleBackend(): WatchBackend {
  const capabilities = {
    id: 'idle',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root: string, _events: (events: readonly RawWatchEvent[]) => void) {
      return { capabilities, close: async () => {} };
    },
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const canon = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canon);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canon(Reflect.get(value, key))]),
    );
  }
  return value;
};
const lines = (payload: GraphPayload): string[] => [
  ...payload.nodes.map((n) => JSON.stringify(canon({ n }))).toSorted(),
  ...payload.edges.map((e) => JSON.stringify(canon({ e }))).toSorted(),
];
/** The tier's labels and edge types the graph holds, sorted. */
const tierTypes = (payload: GraphPayload): string[] =>
  [
    ...new Set([
      ...payload.nodes.map((n) => n.type ?? '').filter((type) => TIER_LABELS.includes(type)),
      ...payload.edges.map((e) => e.type ?? '').filter((type) => TIER_EDGES.includes(type)),
    ]),
  ].toSorted();

async function rig(label: string) {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  const client = sharedClient(graph.client);
  const openFalkor = async (
    config: CpgStoreConfig,
    options: OpenCpgStoreOptions,
  ): Promise<OpenedCpgStore> => {
    const bootstrapReport =
      options.readOnly === true
        ? undefined
        : await bootstrapSchema(client, {
            timeoutMs: config.queryTimeoutMs,
            ...options.bootstrapOptions,
          });
    const store = createFalkorStore({ client, queryTimeoutMs: config.queryTimeoutMs });
    await store.open();
    return {
      store,
      bootstrapReport,
      endpoint: { host: TARGET.host, port: TARGET.port },
      close: () => store.close(),
    };
  };
  const stored = async (): Promise<GraphPayload> => {
    const store = createFalkorStore({ client });
    await store.open();
    try {
      return await store.readAll();
    } finally {
      await store.close();
    }
  };
  const recorded = async (): Promise<unknown> => {
    const rows = await client.roQuery<{ tiers: unknown }>(
      'MATCH (m:META_DATA) RETURN m.tiers AS tiers',
    );
    return rows.data.map((row) => row.tiers);
  };
  const engine = (tiers: EngineConfig['tiers'] | undefined) => {
    const memory = createMemoryStore({ id: 'memory' });
    return {
      memory,
      engine: createEngine(
        { version: '0', consumers: FALKOR, ...(tiers === undefined ? {} : { tiers }) },
        { openFalkor, memoryStore: memory, watchBackend: idleBackend() },
      ),
    };
  };
  return { stored, recorded, engine };
}

describe.skipIf(!available)(
  'a changed tier set drops and rebuilds the FalkorDB graph (L2d, decision 256)',
  () => {
    it('by index: on, off, on again; each time the stored graph is that engine own memory graph', async () => {
      const root = await workspace();
      const r = await rig('l2d-tiers-index');
      const steps: readonly [EngineConfig['tiers'] | undefined, string[], unknown[]][] = [
        [undefined, [...TIER_EDGES, ...TIER_LABELS].toSorted(), [['cfg']]],
        [{ cfg: false }, [], [[]]],
        [{ cfg: true }, [...TIER_EDGES, ...TIER_LABELS].toSorted(), [['cfg']]],
      ];
      for (const [tiers, types, record] of steps) {
        const { engine, memory } = r.engine(tiers);
        // oxlint-disable-next-line no-await-in-loop -- one cpg process after the other
        const session = await engine.connect(TARGET, { readOnly: false });
        // oxlint-disable-next-line no-await-in-loop -- one cpg process after the other
        await engine.index(
          { config: { root }, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        // oxlint-disable-next-line no-await-in-loop -- read before the session closes the memory store
        const own = await memory.readAll();
        // oxlint-disable-next-line no-await-in-loop -- one cpg process after the other
        await session.close();
        // oxlint-disable-next-line no-await-in-loop -- one cpg process after the other
        const held = await r.stored();
        expect(tierTypes(own)).toEqual(types);
        expect(lines(held)).toEqual(lines(own));
        // oxlint-disable-next-line no-await-in-loop -- one cpg process after the other
        expect(await r.recorded()).toEqual(record);
      }
    });

    it('by watch: a watch started with the tier off over a tiers-on graph is the tiers-off graph at ready', async () => {
      const root = await workspace();
      const r = await rig('l2d-tiers-watch');
      const first = r.engine(undefined);
      const indexed = await first.engine.connect(TARGET, { readOnly: false });
      await first.engine.index(
        { config: { root }, session: indexed, resumeFrom: null },
        () => {},
        new AbortController().signal,
      );
      await indexed.close();
      expect(tierTypes(await r.stored())).toEqual([...TIER_EDGES, ...TIER_LABELS].toSorted());

      const second = r.engine({ cfg: false });
      const session = await second.engine.connect(TARGET, { readOnly: false });
      const events: WatchEvent[] = [];
      const controller = new AbortController();
      controllers.push(controller);
      running.push(
        second.engine.watch(
          { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
          (e) => events.push(e),
          controller.signal,
        ),
      );
      await until(() => events.some((e) => e.kind === 'ready'), 'ready');
      const own = await second.memory.readAll();
      const held = await r.stored();
      expect(tierTypes(own)).toEqual([]);
      expect(lines(held)).toEqual(lines(own));
      expect(await r.recorded()).toEqual([[]]);
    });
  },
);
