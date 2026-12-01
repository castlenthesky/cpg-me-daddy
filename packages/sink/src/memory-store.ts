// MemoryStore: the always-on, durable, in-memory graph. One graph, two doors: this file is the
// GraphSink half (C-SINK); memory-graph-store.ts is the GraphStore half (C-STORE). The graph is an
// IndexedGraph (controller decision 167, BMO-153); a delta still applies through a whole payload
// (BMO-153 part 2 makes it incremental).

import type { GraphDelta, GraphPayload } from '@cpg/model';
import { applyGraphDelta, graphDigest } from '@cpg/model';
import type {
  DeliverableDelta,
  DeltaMeta,
  GraphSink,
  SinkCapabilities,
  SinkState,
  SnapshotMeta,
} from './contract';
import type { GraphStore } from '@cpg/store';
import { assertDeltaWellFormed, sinkError } from './delta';
import { createIndexedGraph, type IndexedGraph } from './indexed-graph';
import { createStoreHalf, MEMORY_TIER_CAPABILITIES, type StoreHalf } from './memory-graph-store';

export interface MemoryStoreOptions {
  /** Default 'memory'. */
  readonly id?: string;
  /** Stamps audit entries. Default Date.now. */
  readonly now?: () => number;
}

/**
 * C-SINK's and C-STORE's capabilities share a name but no field, so one object carries both.
 * `readAll` is the store half's whole-graph read (C-CLI Q6) and `nextWriteSeq` its write seq
 * (decision 98a), both outside both contracts.
 */
export type MemoryStore = GraphSink & GraphStore & Pick<StoreHalf, 'readAll' | 'nextWriteSeq'>;

const MEMORY_STORE_CAPABILITIES: SinkCapabilities = {
  durability: 'durable',
  resyncBySnapshot: false,
  deadlineMs: 1000,
  maxQueueDepth: 1024,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function createMemoryStore(options: MemoryStoreOptions = {}): MemoryStore {
  // REAL
  const id = options.id ?? 'memory';
  let graph: IndexedGraph = createIndexedGraph();
  let disposed = false;

  return {
    ...createStoreHalf(
      {
        get: () => graph,
        set: (next) => {
          graph = next;
        },
      },
      options.now ?? Date.now,
    ),
    id,
    capabilities: { ...MEMORY_STORE_CAPABILITIES, ...MEMORY_TIER_CAPABILITIES },

    async onSnapshot(payload: GraphPayload, meta: SnapshotMeta): Promise<void> {
      if (disposed) {
        throw sinkError('permanent', id, meta.seq, 'sink is disposed');
      }
      if (!isObject(payload)) {
        throw sinkError('malformed', id, meta.seq, 'snapshot payload must be an object');
      }
      if (meta.seq <= graph.seq) return;

      const copy = structuredClone(payload);
      const nodeIds = new Set(copy.nodes.map((node) => node.id));
      for (const edge of copy.edges) {
        if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
          throw sinkError(
            'malformed',
            id,
            meta.seq,
            `dangling edge ${edge.source} -> ${edge.target}`,
          );
        }
      }
      // C-MODEL I-4: the indexed graph holds one node per id, so a repeated id is refused whole.
      if (nodeIds.size !== copy.nodes.length) {
        const seen = new Set<string>();
        const repeated = copy.nodes.find((node) => {
          if (seen.has(node.id)) return true;
          seen.add(node.id);
          return false;
        });
        throw sinkError('malformed', id, meta.seq, `duplicate node id ${String(repeated?.id)}`);
      }
      graph = createIndexedGraph({ seq: meta.seq, nodes: copy.nodes, edges: copy.edges });
    },

    async onDelta(delta: DeliverableDelta, meta: DeltaMeta): Promise<void> {
      if (disposed) {
        throw sinkError('permanent', id, meta.seq, 'sink is disposed');
      }
      if (!isObject(delta)) {
        throw sinkError('malformed', id, meta.seq, 'delta must be an object');
      }
      if (meta.seq <= graph.seq) return;
      const state = graph.payload();
      if (meta.seq > state.seq + 1) {
        throw sinkError(
          'out-of-order',
          id,
          meta.seq,
          `expected seq ${String(state.seq + 1)}, got ${String(meta.seq)}`,
        );
      }

      const copy: GraphDelta = { ...structuredClone(delta), seq: meta.seq };
      const priorNodeIds = new Set(state.nodes.map((node) => node.id));
      assertDeltaWellFormed(copy, priorNodeIds, id, meta.seq);

      const result = applyGraphDelta(state, copy);
      switch (result.outcome) {
        case 'applied':
          graph = createIndexedGraph(result.payload);
          return;
        case 'malformed': {
          const detail = result.defects.map((d) => `${d.code}:${d.nodeId}`).join(', ');
          throw sinkError('malformed', id, meta.seq, `delta malformed (${detail})`);
        }
        case 'gap':
          throw sinkError(
            'out-of-order',
            id,
            meta.seq,
            `expected seq ${String(result.expected)}, got ${String(result.got)}`,
          );
        case 'already-applied':
          return;
      }
    },

    async inspect(): Promise<SinkState> {
      const state = graph.payload();
      return {
        highWaterSeq: state.seq,
        nodeCount: state.nodes.length,
        edgeCount: state.edges.length,
        digest: graphDigest(state),
        nodeIds: state.nodes.map((node) => node.id),
      };
    },

    async dispose(): Promise<void> {
      disposed = true;
    },
  };
}
