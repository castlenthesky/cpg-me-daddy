// MemoryStore: the always-on, durable, in-memory graph. One graph, two doors: this file is the
// GraphSink half (C-SINK); memory-graph-store.ts is the GraphStore half (C-STORE). The graph is an
// IndexedGraph (controller decision 167, BMO-153); a delta still applies through a whole payload
// until BMO-153 part 2 (controller decision 169) applies it in place. SEAT: createSinkHalf.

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
import {
  createStoreHalf,
  MEMORY_TIER_CAPABILITIES,
  type GraphCell,
  type StoreHalf,
} from './memory-graph-store';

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
export type MemoryStore = GraphSink &
  GraphStore &
  Pick<StoreHalf, 'readAll' | 'readShared' | 'nextWriteSeq'>;

const MEMORY_STORE_CAPABILITIES: SinkCapabilities = {
  durability: 'durable',
  resyncBySnapshot: false,
  deadlineMs: 1000,
  maxQueueDepth: 1024,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The GraphSink half over `cell`, the graph it shares with the store half (controller decision
 * 169, BMO-153 part 2; createMemoryStore composes it with createStoreHalf, and the locality test
 * counts its visits through the cell). `id` names it in every SinkError. Every result, error and
 * read-back is today's:
 * - onSnapshot replaces the cell's graph (`cell.set`) with one built from a clone of the payload.
 * - onDelta keeps today's checks in today's order: disposed, not an object, a seq at or below the
 *   graph's (a no-op), a seq above the graph's + 1 (out-of-order), the clone (`seq` from meta), then
 *   a dangling added edge (`assertDeltaEdgesHeld`, the same refusal as assertDeltaWellFormed over
 *   the graph's ids). It then applies the delta to the graph in place, with the outcome, the defects
 *   in order, the errors and the read-back payload (order included) of `applyGraphDelta` over the
 *   whole payload: every copy of each removed id goes with every edge of it; an added id the graph
 *   still holds merges into its LAST copy, in that copy's place, and the other copies stay; every
 *   other added id goes to the end in the order of its first add, a later add of it merging into it;
 *   the added edges go to the end in order; seq becomes the delta's. A malformed or gap outcome
 *   changes nothing (INV-10). It visits the delta's ids, their copies and the edges of the removed
 *   ids, never every node or edge.
 * - inspect and dispose as today.
 */
export function createSinkHalf(
  cell: GraphCell,
  id: string,
): Omit<GraphSink, 'id' | 'capabilities'> {
  // SEAT (BMO-153 part 2, controller decision 169)
  throw new Error(`SEAT: createSinkHalf(${id}) over ${String(cell.get().seq)} lands with part 2`);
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
