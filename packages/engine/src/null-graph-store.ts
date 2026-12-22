// NullGraphStore: backs --dry-run (03-architecture §5). It counts what each write would touch and
// persists nothing, so every read is empty. It lives in the engine, never in a front door (C-CLI).
// All but `write` is a MemoryStore's that nothing is ever written to: open and close, STORE_NOT_OPEN
// while it is not open, the empty reads and the overlayWriter SEAT (U10).

import { createMemoryStore } from '@cpg/sink';
import type { GraphStore, StoreCapabilities, WriteOp, WriteReceipt } from '@cpg/store';

const CAPABILITIES: StoreCapabilities = {
  tier: 'memory',
  dialect: 'none',
  allowDropGraph: false,
  softLimitNodes: 500_000,
  maxRowsPerStatement: 1_000_000,
};

function countOp(op: WriteOp): { nodesWritten: number; edgesWritten: number } {
  if (op.kind === 'merge-filesystem') {
    return {
      nodesWritten: op.directories.length + op.files.length,
      edgesWritten: op.links.length,
    };
  }
  if (op.kind === 'replace-file') {
    return { nodesWritten: op.nodes.length, edgesWritten: op.edges.length };
  }
  if (op.kind === 'mark-stale') {
    return { nodesWritten: op.files.length, edgesWritten: 0 };
  }
  if (op.kind === 'merge-singleton') {
    return { nodesWritten: 1, edgesWritten: 0 };
  }
  return { nodesWritten: 0, edgesWritten: 0 };
}

export function createNullGraphStore(): GraphStore {
  // REAL
  const empty = createMemoryStore();

  return {
    capabilities: CAPABILITIES,
    open: () => empty.open(),
    close: () => empty.close(),

    async write(op: WriteOp): Promise<WriteReceipt> {
      // Refuses with STORE_NOT_OPEN, as every read does.
      await empty.stats();
      const { nodesWritten, edgesWritten } = countOp(op);
      return {
        applied: false,
        nodesWritten,
        edgesWritten,
        nodesDeleted: 0,
        statementCount: 0,
        durationMs: 0,
      };
    },

    overlayWriter: (job) => empty.overlayWriter(job),
    fileStates: () => empty.fileStates(),
    nodeKeys: (label) => empty.nodeKeys(label),
    stats: () => empty.stats(),
    readFile: (file) => empty.readFile(file),
    staleNodes: () => empty.staleNodes(),
    auditLog: () => empty.auditLog(),
  };
}
