// Issue 113, over an in-memory graph that outlives each engine as a FalkorDB graph does. Its write refuses what
// the real store's planner refuses, so an oversized op that reaches it fails the run, as it did. The cases are
// test/support/row-limit-cases.ts's; the same ones on a real FalkorDB are in row-limit.integration.test.ts.
import { rm } from 'node:fs/promises';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import {
  createCypherPlanner,
  type CpgStoreConfig,
  type OpenedCpgStore,
  type WriteOp,
} from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalLines } from '../test/support/index-removal-cases';
import { rowLimitCases } from '../test/support/row-limit-cases';
import { treeIn } from '../test/support/verify-cases';
import { wholeRead } from '../test/support/whole-read';
import { createEngine, type EngineConfig } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };
const SETTINGS = { mode: 'remote', queryTimeoutMs: 30_000 } as const;

async function durableGraph() {
  const graph: MemoryStore = createMemoryStore({ id: 'falkor-graph' });
  await graph.open();
  const sent: WriteOp[] = [];
  /** What a store opened with `maxRowsPerFile` takes. */
  const writeWith = (maxRowsPerFile: number) => {
    const planner = createCypherPlanner({ maxRowsPerStatement: maxRowsPerFile });
    return async (op: WriteOp) => {
      if (op.kind === 'replace-file') planner.plan(op);
      sent.push(op);
      return graph.write(op);
    };
  };
  const opened = ({ host, port, graph: graphName, maxRowsPerFile }: CpgStoreConfig) => {
    const store: OpenedCpgStore = {
      store: {
        ...graph,
        write: writeWith(maxRowsPerFile),
        graphName,
        read: wholeRead,
        schemaVersion: () => Promise.resolve(undefined),
      },
      bootstrapReport: undefined,
      endpoint: { host, port },
      close: () => Promise.resolve(),
    };
    return store;
  };
  return { graph, sent, opened, writeWith };
}

rowLimitCases('a durable FalkorDB fake', {
  target: TARGET,
  async graph() {
    const { graph, sent, opened, writeWith } = await durableGraph();
    return {
      engine: ({ maxRowsPerFile, watchBackend, extractor, createResolvers }) =>
        createEngine(
          {
            version: '0',
            consumers: { inspect: false, store: 'falkor', vscode: false },
            store: { ...SETTINGS, maxRowsPerFile },
          },
          {
            openFalkor: (config) => Promise.resolve(opened(config)),
            falkorSink: () => ({
              ...graph,
              id: 'falkor',
              write: writeWith(maxRowsPerFile),
              close: () => Promise.resolve(),
            }),
            memoryStore: createMemoryStore({ id: 'memory' }),
            ...(watchBackend === undefined ? {} : { watchBackend }),
            ...(extractor === undefined ? {} : { extractor }),
            ...(createResolvers === undefined ? {} : { createResolvers }),
          },
        ),
      writes: () => sent,
      lines: async () => canonicalLines(await graph.readAll()),
    };
  },
});

describe('the row limit of a run that dials no FalkorDB (issue 113)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });
  const TREE = { 'a.ts': 'export function a() {}\nexport function b() {}\n' };
  /** a.ts alone has more rows than this. */
  const store: EngineConfig['store'] = { ...SETTINGS, maxRowsPerFile: 3 };

  const indexed = async (kind: 'memory' | 'falkor') => {
    const root = await treeIn(roots, TREE);
    const engine = createEngine({
      version: '0',
      consumers: { inspect: false, store: kind, vscode: false },
      store,
    });
    const session = kind === 'memory' ? await engine.connect(TARGET, { readOnly: false }) : null;
    const report = await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    await session?.close();
    return report.files.find(({ path }) => path === 'a.ts');
  };

  it('a dry run for FalkorDB says what the index would leave out', async () => {
    expect((await indexed('falkor'))?.errorReason).toContain('store.falkor.max_rows_per_file');
  });

  it('the memory store has no such limit', async () => {
    const file = await indexed('memory');
    expect(file?.errorReason).toBeUndefined();
    expect(file?.nodes).toBeGreaterThan(0);
  });
});
