// A fresh index removes what the store holds that the walk did not find (sprint 89g; owner decision
// 290, controller decision 291), on a durable FalkorDB fake: one MemoryStore outlives every engine,
// as a FalkorDB graph outlives `cpg` processes, and each engine is a fresh process with its own empty
// built-in memory store. Nothing dials a port. The cases and their expected values are
// test/support/index-removal-cases.ts; the real-FalkorDB suite runs the same cases.
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { storeError, type CpgStoreConfig, type OpenedCpgStore, type WriteOp } from '@cpg/store';
import { wholeRead } from '../test/support/whole-read';
import { canonicalLines, indexRemovalCases } from '../test/support/index-removal-cases';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'falkor.local', port: 7100, graph: 'g' };

indexRemovalCases('a durable FalkorDB fake', {
  target: TARGET,
  async graph() {
    const graph: MemoryStore = createMemoryStore({ id: 'falkor-graph' });
    await graph.open();
    let lost = 0;
    const sent: WriteOp[] = [];
    let losing: WriteOp['kind'] | undefined;
    /** The graph's write, except that a lost store throws at every write of the lost kind. */
    const write = (op: WriteOp) => {
      sent.push(op);
      if (op.kind === losing) {
        lost += 1;
        return Promise.reject(storeError('CONNECTION_LOST', `lost at ${op.kind}`));
      }
      return graph.write(op);
    };
    const openFalkor = (config: CpgStoreConfig): Promise<OpenedCpgStore> =>
      Promise.resolve({
        store: {
          ...graph,
          write,
          graphName: config.graph,
          read: wholeRead,
          schemaVersion: () => Promise.resolve(undefined),
        },
        bootstrapReport: undefined,
        endpoint: { host: config.host, port: config.port },
        close: () => Promise.resolve(),
      });
    return {
      engine(opts = {}) {
        return createEngine(
          { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
          {
            openFalkor,
            falkorSink: () => ({ ...graph, id: 'falkor', write, close: () => Promise.resolve() }),
            memoryStore: createMemoryStore({ id: 'memory' }),
            ...(opts.watchBackend !== undefined && { watchBackend: opts.watchBackend }),
          },
        );
      },
      loseAt(kind) {
        losing = kind;
      },
      lost: () => lost,
      writes: () => sent,
      lines: async () => canonicalLines(await graph.readAll()),
    };
  },
});
