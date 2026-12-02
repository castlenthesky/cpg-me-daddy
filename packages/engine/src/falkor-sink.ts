// FalkorStore's GraphSink half (U5.1.2, store module). C-SINK names FalkorStore a durable GraphSink,
// but @cpg/sink depends on @cpg/store, so the store package cannot import the sink types; this file
// in the composition-root package composes the two halves into the one object the engine's sinks
// list holds (GraphSink & GraphStore, the EngineSink shape).
// REAL: createFalkorSink (every GraphStore member, id, capabilities, dispose).
// SEAT: onSnapshot, onDelta, inspect (U5.1.2): the engine writes FalkorDB through write(op) only.

import type {
  DeliverableDelta,
  DeltaMeta,
  GraphSink,
  SinkCapabilities,
  SinkState,
  SnapshotMeta,
} from '@cpg/sink';
import type { FalkorStore, GraphStore } from '@cpg/store';
import type { GraphPayload } from '@cpg/model';

export interface FalkorSinkOptions {
  /** Default 'falkor'. */
  readonly id?: string;
}

/** C-SINK: FalkorStore is the durable sink; it never resyncs by snapshot. */
const FALKOR_SINK_CAPABILITIES: SinkCapabilities = {
  durability: 'durable',
  resyncBySnapshot: false,
  deadlineMs: 1000,
  maxQueueDepth: 1024,
};

/**
 * Every GraphStore member delegates to `store`. capabilities = FALKOR_SINK_CAPABILITIES merged with
 * the store's. GraphSink half: id (default 'falkor'), and dispose() closing the store. The engine writes
 * FalkorDB through write(op) (writeAll), never through onSnapshot/onDelta, so those two and
 * inspect() are SEAT until a caller needs them: each rejects with 'not yet implemented (U5.1.2)'.
 */
export function createFalkorSink(
  store: FalkorStore,
  opts: FalkorSinkOptions = {},
): GraphSink & GraphStore {
  // REAL
  const id = opts.id ?? 'falkor';
  return {
    id,
    // C-SINK's and C-STORE's capabilities share a name but no field, so one object carries both
    // (as MemoryStore's does).
    capabilities: { ...FALKOR_SINK_CAPABILITIES, ...store.capabilities },
    open: () => store.open(),
    close: () => store.close(),
    write: (op) => store.write(op),
    overlayWriter: (job) => store.overlayWriter(job),
    fileStates: () => store.fileStates(),
    nodeKeys: (label) => store.nodeKeys(label),
    stats: () => store.stats(),
    readFile: (file) => store.readFile(file),
    staleNodes: () => store.staleNodes(),
    auditLog: () => store.auditLog(),

    async onSnapshot(_payload: GraphPayload, _meta: SnapshotMeta): Promise<void> {
      // SEAT: U5.1.2 (the engine writes FalkorDB through write(op); no caller sends it a snapshot)
      throw new Error(`not yet implemented (U5.1.2): ${id}.onSnapshot`);
    },
    async onDelta(_delta: DeliverableDelta, _meta: DeltaMeta): Promise<void> {
      // SEAT: U5.1.2 (as onSnapshot)
      throw new Error(`not yet implemented (U5.1.2): ${id}.onDelta`);
    },
    async inspect(): Promise<SinkState> {
      // SEAT: U5.1.2 (needs a server-side graphDigest; no caller yet)
      throw new Error(`not yet implemented (U5.1.2): ${id}.inspect`);
    },
    dispose: () => store.close(),
  };
}
