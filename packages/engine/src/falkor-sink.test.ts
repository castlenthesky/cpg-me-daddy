// createFalkorSink over a fake FalkorStore: every GraphStore member delegates, the sink half carries
// C-SINK's durable capabilities, and the three SEAT members reject until a caller needs them.

import type { GraphNode, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type {
  FalkorStore,
  OverlayWriter,
  StoreCapabilities,
  WriteOp,
  WriteReceipt,
} from '@cpg/store';
import { describe, expect, it, vi } from 'vitest';
import { createFalkorSink } from './falkor-sink';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const STORE_CAPABILITIES: StoreCapabilities = {
  tier: 'falkordb',
  dialect: 'cypher',
  allowDropGraph: false,
  softLimitNodes: 500_000,
  maxRowsPerStatement: 5000,
};

const RECEIPT: WriteReceipt = {
  applied: true,
  nodesWritten: 1,
  edgesWritten: 0,
  nodesDeleted: 0,
  statementCount: 1,
  durationMs: 0,
};

function fakeStore() {
  const overlay: OverlayWriter = { write: async () => RECEIPT, close: async () => {} };
  const store = {
    graphName: 'cpg',
    capabilities: STORE_CAPABILITIES,
    open: vi.fn<FalkorStore['open']>(async () => {}),
    close: vi.fn<FalkorStore['close']>(async () => {}),
    write: vi.fn<FalkorStore['write']>(async () => RECEIPT),
    overlayWriter: vi.fn<FalkorStore['overlayWriter']>(() => overlay),
    fileStates: vi.fn<FalkorStore['fileStates']>(async () => [
      { file: wp('a.py'), seq: 1, revision_id: 'r', nodeCount: 2 },
    ]),
    nodeKeys: vi.fn<FalkorStore['nodeKeys']>(async () => ['k']),
    stats: vi.fn<FalkorStore['stats']>(async () => ({
      nodeCount: 3,
      edgeCount: 4,
      beyondMeasuredScale: false,
    })),
    readFile: vi.fn<FalkorStore['readFile']>(async () => ({ nodes: [], edges: [] })),
    staleNodes: vi.fn<FalkorStore['staleNodes']>(async () => []),
    auditLog: vi.fn<FalkorStore['auditLog']>(() => []),
    read: async () => {
      throw new Error('read is not delegated: it is not a GraphStore member');
    },
    schemaVersion: vi.fn<FalkorStore['schemaVersion']>(),
    readAll: async () => {
      throw new Error('readAll is not delegated: it is not a GraphStore member');
    },
  } satisfies FalkorStore;
  return { store, overlay };
}

describe('createFalkorSink', () => {
  it("defaults the id to 'falkor' and takes another", () => {
    expect(createFalkorSink(fakeStore().store).id).toBe('falkor');
    expect(createFalkorSink(fakeStore().store, { id: 'graph-db' }).id).toBe('graph-db');
  });

  it('carries the durable sink capabilities and the store capabilities in one object', () => {
    expect(createFalkorSink(fakeStore().store).capabilities).toEqual({
      durability: 'durable',
      resyncBySnapshot: false,
      deadlineMs: 1000,
      maxQueueDepth: 1024,
      ...STORE_CAPABILITIES,
    });
  });

  it('delegates every GraphStore member to the store, arguments and results unchanged', async () => {
    const { store, overlay } = fakeStore();
    const sink = createFalkorSink(store);
    const op: WriteOp = { kind: 'delete-file', file: wp('a.py'), seq: 2 };

    await sink.open();
    expect(store.open).toHaveBeenCalledTimes(1);
    expect(await sink.write(op)).toBe(RECEIPT);
    expect(store.write).toHaveBeenCalledWith(op);
    expect(sink.overlayWriter('communities')).toBe(overlay);
    expect(store.overlayWriter).toHaveBeenCalledWith('communities');
    expect(await sink.fileStates()).toEqual([
      { file: 'a.py', seq: 1, revision_id: 'r', nodeCount: 2 },
    ]);
    expect(await sink.nodeKeys('SYMBOL')).toEqual(['k']);
    expect(store.nodeKeys).toHaveBeenCalledWith('SYMBOL');
    expect(await sink.stats()).toEqual({ nodeCount: 3, edgeCount: 4, beyondMeasuredScale: false });
    expect(await sink.readFile(wp('a.py'))).toEqual({ nodes: [], edges: [] });
    expect(store.readFile).toHaveBeenCalledWith('a.py');
    expect(await sink.staleNodes()).toEqual([]);
    expect(store.staleNodes).toHaveBeenCalledTimes(1);
    expect(sink.auditLog()).toEqual([]);
    expect(store.auditLog).toHaveBeenCalledTimes(1);
    await sink.close();
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it('dispose() closes the store', async () => {
    const { store } = fakeStore();
    await createFalkorSink(store).dispose();
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it('onSnapshot, onDelta and inspect are SEAT: each rejects not yet implemented (U5.1.2)', async () => {
    const { store } = fakeStore();
    const sink = createFalkorSink(store);
    const node: GraphNode = { id: 'x', type: 'FILE' };
    await expect(
      sink.onSnapshot({ seq: 0, nodes: [], edges: [] }, { seq: 0, cause: 'initial' }),
    ).rejects.toThrow(/not yet implemented \(U5\.1\.2\)/);
    await expect(
      sink.onDelta(
        {
          seq: 1,
          file: wp('a.py'),
          revision_id: 'r',
          producer: 'code',
          addedNodes: [node],
          addedEdges: [],
          removedNodeIds: [],
        },
        { seq: 1, cause: 'live' },
      ),
    ).rejects.toThrow(/not yet implemented \(U5\.1\.2\)/);
    await expect(sink.inspect()).rejects.toThrow(/not yet implemented \(U5\.1\.2\)/);
    expect(store.write).not.toHaveBeenCalled();
  });
});
