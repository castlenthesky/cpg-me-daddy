// MemoryStore's GraphStore half (C-STORE). It shares one graph with the GraphSink half through a
// GraphCell, so a FILE written by merge-filesystem and the code tier's delta onto it merge in place.
// REAL: merge-filesystem (directories, files, links, removals), replace-file and delete-file
// (file-writes.ts, U6a.3-1), readShared, and every read. The cell holds an IndexedGraph (controller
// decisions 167 and 169, BMO-153): every write (replace-file, delete-file, merge-filesystem) changes
// it in place without reading a whole payload, and every store read reads the index (readAll and
// readShared return the whole payload).
// SEAT, each with its first caller: merge-filesystem moves (U4), merge-singleton (bootstrap, U5),
// overlayWriter (U10).

import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  WorkspacePath,
} from '@cpg/model';
import { EDGE_TYPES, isWorkspacePath, makeNodeId, NODE_LABELS, WORKSPACE_ROOT } from '@cpg/model';
import type {
  AuditEntry,
  DeleteScope,
  EdgeRow,
  FileState,
  GraphStore,
  NodeRow,
  OverlayWriter,
  Properties,
  StaleNode,
  StoreCapabilities,
  WriteOp,
  WriteReceipt,
} from '@cpg/store';
import { storeError } from '@cpg/store';
import { markStaleFiles, writeFileOp, type CodeTierFile } from './file-writes';
import { entryKey, type EdgeSlot, type IndexedGraph, type NodeSlot } from './indexed-graph';

/** The graph both halves share; `set` replaces it whole (a snapshot); every write changes it in place. */
export interface GraphCell {
  get(): IndexedGraph;
  set(next: IndexedGraph): void;
}

/**
 * The GraphStore half, plus `readAll`: the whole-graph read C-CLI Q6 names ("MemoryStore's
 * readFile/readAll"), which CpgEngine.inspect reads (U2b.1 part 3b), and `nextWriteSeq`, the code
 * tier's write seq (controller decision 98a). Neither is part of C-STORE's GraphStore.
 */
export type StoreHalf = Omit<GraphStore, 'capabilities'> & {
  /**
   * A deep copy of the whole graph, `{ seq, nodes, edges }`: mutating it never changes the store.
   * Like every read, it throws STORE_NOT_OPEN before open() or after close().
   */
  readAll(): Promise<GraphPayload>;
  /**
   * The whole graph as `readAll` reads it, without the copy (controller decision 169): fresh
   * arrays of the store's own node and edge objects. The store never changes a node or edge object
   * it holds (a write replaces it), so the payload stays as it was read; a caller that changed one
   * would change the store, so only a reader that changes nothing may take it (the engine's verify,
   * whose checks read GraphPayload's readonly types). Throws STORE_NOT_OPEN like every read.
   */
  readShared(): Promise<GraphPayload>;
  /**
   * The seq for the next replace-file or delete-file (controller decision 98a: SINK is the one seq
   * allocator, 03-architecture §4; the engine asks, it holds no counter). One more than the highest
   * of every value it has returned and every code-tier record's seq (FileState.seq), so it is
   * strictly monotone per store instance across index() and every watch(), and above a seq a caller
   * wrote directly: 0 on a fresh store. Synchronous, never throws, and not a write: it needs no
   * open() and changes neither the graph nor any record.
   */
  nextWriteSeq(): number;
  /**
   * Raises the seq floor so the next nextWriteSeq() returns more than `seq` (a no-op when it already
   * would). The engine calls it with the highest FileState.seq a durable store (FalkorDB) already
   * holds, so a new process's seqs continue above the stored ones instead of restarting at 0 and
   * being refused as stale (INV-13). Allocation stays here (decision 98a); the engine holds no
   * counter. Synchronous, needs no open(), changes neither the graph nor any record. REAL.
   */
  raiseWriteSeq(seq: number): void;
};

export const MEMORY_TIER_CAPABILITIES: StoreCapabilities = {
  tier: 'memory',
  dialect: 'none',
  allowDropGraph: false,
  softLimitNodes: 500_000,
  maxRowsPerStatement: 1_000_000,
};

const NODE_LABEL_BY_NAME: ReadonlyMap<string, NodeLabel> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabel] => [spec.label, spec.label]),
);
const FILE_EDGE_TYPE_BY_NAME: ReadonlyMap<string | undefined, EdgeType> = new Map(
  EDGE_TYPES.filter((spec) => spec.type !== 'HAS_ENTRY').map((spec): [string, EdgeType] => [
    spec.type,
    spec.type,
  ]),
);

function pruneProperties(properties: Properties): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function idOf(label: NodeLabel, key: string): string {
  if (label !== 'DIRECTORY' && label !== 'FILE') return key;
  if (!isWorkspacePath(key) || (label === 'FILE' && key === '.')) {
    throw storeError('WRITE_SHAPE_VIOLATION', `invalid ${label} key: ${key}`);
  }
  return makeNodeId({ form: label === 'DIRECTORY' ? 'directory' : 'file', path: key });
}

function nodeKey(node: GraphNode): string {
  return entryKey(node) ?? node.id;
}

function sortByField<K extends string, T extends Readonly<Record<K, string>>>(
  items: readonly T[],
  field: K,
): T[] {
  return items.toSorted((a, b) => Number(a[field] > b[field]) - Number(a[field] < b[field]));
}

/** `now` stamps AuditEntry.at. */
export function createStoreHalf(cell: GraphCell, now: () => number): StoreHalf {
  // REAL
  let isOpen = false;
  const audit: AuditEntry[] = [];
  // Per file, the code tier's last seq and revision (INV-13, decision 97). It outlives the FILE, so
  // a file's seq stays monotone across its removal and return.
  const codeTier = new Map<WorkspacePath, CodeTierFile>();
  let highestSeq = -1;

  function assertOpen(): void {
    if (!isOpen) {
      throw storeError('STORE_NOT_OPEN', 'store is not open; call open() first');
    }
  }

  return {
    async open(): Promise<void> {
      isOpen = true;
    },

    async close(): Promise<void> {
      isOpen = false;
    },

    async write(op: WriteOp): Promise<WriteReceipt> {
      assertOpen();
      const start = now();
      if (op.kind === 'replace-file' || op.kind === 'delete-file') {
        const result = writeFileOp(cell.get(), op, codeTier.get(op.file));
        codeTier.set(op.file, result.file);
        highestSeq = Math.max(highestSeq, result.file.seq);
        if (result.audit !== undefined) audit.push({ at: now(), ...result.audit });
        return { ...result.receipt, durationMs: Math.max(0, now() - start) };
      }
      if (op.kind === 'mark-stale') {
        // REAL
        const marked = markStaleFiles(cell.get(), op, (file) => codeTier.get(file));
        for (const file of marked) {
          codeTier.set(file, { seq: op.seq, revision_id: codeTier.get(file)?.revision_id });
        }
        if (marked.length > 0) highestSeq = Math.max(highestSeq, op.seq);
        return {
          applied: true,
          nodesWritten: marked.length,
          edgesWritten: 0,
          nodesDeleted: 0,
          statementCount: 1,
          durationMs: Math.max(0, now() - start),
        };
      }
      if (op.kind !== 'merge-filesystem') {
        // SEAT: merge-singleton (U5)
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          `SEAT: ${op.kind} lands with its first caller (U5)`,
        );
      }
      if (op.moves.length > 0) {
        // SEAT: merge-filesystem moves (U4)
        throw storeError(
          'WRITE_SHAPE_VIOLATION',
          'SEAT: merge-filesystem moves lands with its first caller (U4)',
        );
      }

      const rowGroups: readonly [NodeLabel, readonly NodeRow[]][] = [
        ['DIRECTORY', op.directories],
        ['FILE', op.files],
      ];
      for (const [expectedLabel, rows] of rowGroups) {
        for (const row of rows) {
          if (row.label !== expectedLabel || row.properties['path'] !== row.key) {
            throw storeError(
              'WRITE_SHAPE_VIOLATION',
              `invalid ${expectedLabel} row: label=${row.label} key=${row.key}`,
            );
          }
        }
      }
      // Removing the root is a whole-graph drop: only DeleteScope 'whole-graph' with the confirm
      // token and allowDropGraph may do that (C-STORE INV-7), never a merge-filesystem removal.
      if (op.removals.includes(WORKSPACE_ROOT)) {
        throw storeError('UNSAFE_DELETE_REFUSED', "merge-filesystem may not remove the root '.'");
      }
      for (const edgeRow of op.links) {
        if (edgeRow.type !== 'HAS_ENTRY') {
          throw storeError(
            'WRITE_SHAPE_VIOLATION',
            `merge-filesystem links must be HAS_ENTRY, got ${edgeRow.type}`,
          );
        }
      }

      const graph = cell.get();
      const gone = new Set<NodeSlot>();
      const goneIds = new Set<string>();
      const pendingAudit: AuditEntry[] = [];
      let totalNodesDeleted = 0;

      for (const targetPath of op.removals) {
        const here = graph.entries(targetPath).filter((slot) => !gone.has(slot));
        const isDir = here.some((slot) => slot.node.type === 'DIRECTORY');
        const taken = isDir
          ? [...here, ...graph.entriesUnder(targetPath).filter((slot) => !gone.has(slot))]
          : here.filter((slot) => slot.node.type === 'FILE');
        for (const slot of taken) {
          gone.add(slot);
          goneIds.add(slot.node.id);
        }
        const deletedHere = taken.length;
        totalNodesDeleted += deletedHere;
        const scope: DeleteScope = isDir
          ? { kind: 'subtree', directory: targetPath }
          : { kind: 'file', file: targetPath };
        pendingAudit.push({
          at: now(),
          scope,
          nodesDeleted: deletedHere,
          calledBy: 'merge-filesystem',
        });
      }

      const staged = new Map<string, GraphNode>();
      const keptNode = (id: string): GraphNode | undefined =>
        graph.slots(id).findLast((slot) => !gone.has(slot))?.node;

      for (const row of [...op.directories, ...op.files]) {
        const id = idOf(row.label, row.key);
        const incomingData = pruneProperties(row.properties);
        const existing = staged.has(id) ? staged.get(id) : keptNode(id);
        const data =
          existing?.data !== undefined ? { ...existing.data, ...incomingData } : incomingData;
        const name =
          typeof incomingData['name'] === 'string' ? incomingData['name'] : existing?.name;
        staged.set(id, {
          id,
          type: row.label,
          ...(name !== undefined ? { name } : {}),
          data,
        });
      }

      const isLive = (id: string): boolean => staged.has(id) || keptNode(id) !== undefined;
      const hasKeptEdge = (source: string, type: EdgeType, target: string): boolean => {
        if (goneIds.has(source) || goneIds.has(target)) return false;
        const slots =
          graph.outDegree(source) <= graph.inDegree(target)
            ? graph.outEdges(source)
            : graph.inEdges(target);
        return slots.some(
          ({ edge }) => edge.source === source && edge.type === type && edge.target === target,
        );
      };

      const seenLinks = new Set<string>();
      const newEdges: GraphEdge[] = [];
      for (const edgeRow of op.links) {
        const source = idOf(edgeRow.fromLabel, edgeRow.fromKey);
        const target = idOf(edgeRow.toLabel, edgeRow.toKey);
        if (!isLive(source) || !isLive(target)) {
          throw storeError(
            'WRITE_SHAPE_VIOLATION',
            `dangling link ${source} -[${edgeRow.type}]-> ${target}`,
          );
        }
        const edgeKey = JSON.stringify([source, edgeRow.type, target]);
        if (seenLinks.has(edgeKey)) continue;
        seenLinks.add(edgeKey);
        if (hasKeptEdge(source, edgeRow.type, target)) continue;
        const data = pruneProperties(edgeRow.properties);
        newEdges.push({
          source,
          target,
          type: edgeRow.type,
          ...(Object.keys(data).length > 0 ? { data } : {}),
        });
      }

      graph.removeSlots(gone);
      graph.collapseRepeated();
      for (const node of staged.values()) {
        graph.setNode(node);
      }
      for (const edge of newEdges) {
        graph.addEdge(edge);
      }
      audit.push(...pendingAudit);

      return {
        applied: true,
        nodesWritten: op.directories.length + op.files.length,
        edgesWritten: op.links.length,
        nodesDeleted: totalNodesDeleted,
        statementCount: 1,
        durationMs: Math.max(0, now() - start),
      };
    },

    overlayWriter(job: string): OverlayWriter {
      // SEAT: U10
      throw new Error(`SEAT: overlayWriter(${job}) lands with its first caller (U10)`);
    },

    async fileStates(): Promise<readonly FileState[]> {
      assertOpen();
      const graph = cell.get();
      const fileEntries = graph
        .allEntries()
        .filter((slot) => slot.node.type === 'FILE')
        .toSorted((a, b) => a.rank - b.rank);
      const states: FileState[] = [];
      for (const { node } of fileEntries) {
        const path = node.data?.['path'];
        if (typeof path !== 'string' || !isWorkspacePath(path)) continue;
        const revision = node.data?.['revision_id'];
        let nodeCount = 0;
        for (const slot of graph.fileSlots(path)) {
          if (slot.node.type !== 'FILE') nodeCount += 1;
        }
        states.push({
          file: path,
          seq: codeTier.get(path)?.seq ?? -1,
          revision_id: typeof revision === 'string' ? revision : '',
          nodeCount,
        });
      }
      // INV-29: a path only code nodes hold has no FILE row; it is listed with seq -1, revision ''.
      const withFile = new Set<string>(states.map((state) => state.file));
      for (const file of graph.ownedFiles()) {
        if (withFile.has(file) || !isWorkspacePath(file)) continue;
        let nodeCount = 0;
        for (const slot of graph.fileSlots(file)) {
          if (slot.node.type !== 'FILE') nodeCount += 1;
        }
        if (nodeCount > 0) states.push({ file, seq: -1, revision_id: '', nodeCount });
      }
      return sortByField(states, 'file');
    },

    async nodeKeys(label: NodeLabel): Promise<readonly string[]> {
      assertOpen();
      const keys: string[] = [];
      for (const node of cell.get().eachNode()) {
        if (node.type === label) keys.push(nodeKey(node));
      }
      return keys;
    },

    nextWriteSeq(): number {
      // REAL
      highestSeq += 1;
      return highestSeq;
    },

    raiseWriteSeq(seq: number): void {
      // REAL
      if (Number.isSafeInteger(seq)) highestSeq = Math.max(highestSeq, seq);
    },

    async readAll(): Promise<GraphPayload> {
      // REAL
      assertOpen();
      return structuredClone(cell.get().payload());
    },

    async readShared(): Promise<GraphPayload> {
      // REAL
      assertOpen();
      return cell.get().payload();
    },

    async stats(): Promise<{ nodeCount: number; edgeCount: number; beyondMeasuredScale: boolean }> {
      assertOpen();
      const { nodeCount, edgeCount } = cell.get();
      return {
        nodeCount,
        edgeCount,
        beyondMeasuredScale: nodeCount > MEMORY_TIER_CAPABILITIES.softLimitNodes,
      };
    },

    async readFile(
      file: WorkspacePath,
    ): Promise<{ nodes: readonly NodeRow[]; edges: readonly EdgeRow[] }> {
      assertOpen();
      const graph = cell.get();
      const ownedSet = new Set<NodeSlot>(graph.fileSlots(file));
      for (const slot of graph.entries(file)) {
        if (slot.node.type === 'FILE') ownedSet.add(slot);
      }
      const ownedSlots = [...ownedSet].toSorted((a, b) => a.rank - b.rank);
      const ownedById = new Map<string, NodeRow>();
      for (const { node } of ownedSlots) {
        const label = NODE_LABEL_BY_NAME.get(node.type);
        if (label === undefined) continue;
        ownedById.set(node.id, { label, key: nodeKey(node), properties: { ...node.data } });
      }

      const outgoing: EdgeSlot[] = [];
      for (const id of ownedById.keys()) {
        for (const slot of graph.outEdges(id)) outgoing.push(slot);
      }
      const sortedEdges = outgoing.toSorted((a, b) => a.rank - b.rank);
      const targetById = new Map<
        string,
        { readonly label: NodeLabel; readonly key: string } | null
      >();
      const targetOf = (id: string): { readonly label: NodeLabel; readonly key: string } | null => {
        const cached = targetById.get(id);
        if (cached !== undefined) return cached;
        const found = graph.copies(id).findLast((node) => NODE_LABEL_BY_NAME.has(node.type));
        const label = found !== undefined ? NODE_LABEL_BY_NAME.get(found.type) : undefined;
        const result =
          found !== undefined && label !== undefined ? { label, key: nodeKey(found) } : null;
        targetById.set(id, result);
        return result;
      };

      const edgeRows: EdgeRow[] = [];
      for (const { edge } of sortedEdges) {
        const from = ownedById.get(edge.source);
        const type = FILE_EDGE_TYPE_BY_NAME.get(edge.type);
        if (from === undefined || type === undefined) continue;
        const to = targetOf(edge.target);
        if (to === null) continue;
        edgeRows.push({
          type,
          fromLabel: from.label,
          fromKey: from.key,
          toLabel: to.label,
          toKey: to.key,
          properties: { ...edge.data },
        });
      }

      return { nodes: [...ownedById.values()], edges: edgeRows };
    },

    async staleNodes(): Promise<readonly StaleNode[]> {
      assertOpen();
      const graph = cell.get();
      const fileEntries = graph
        .allEntries()
        .filter((slot) => slot.node.type === 'FILE')
        .toSorted((a, b) => a.rank - b.rank);
      const fileRevisions = new Map<string, string>();
      for (const { node } of fileEntries) {
        const path = node.data?.['path'];
        const revision = node.data?.['revision_id'];
        if (typeof path === 'string' && typeof revision === 'string') {
          fileRevisions.set(path, revision);
        }
      }

      const stale: StaleNode[] = [];
      for (const node of graph.eachNode()) {
        const file = node.data?.['file'];
        const nodeRevision = node.data?.['revision_id'];
        if (
          typeof file !== 'string' ||
          !isWorkspacePath(file) ||
          typeof nodeRevision !== 'string'
        ) {
          continue;
        }
        const fileRevision = fileRevisions.get(file);
        if (fileRevision !== undefined && nodeRevision !== fileRevision) {
          stale.push({
            id: node.id,
            file,
            node_revision: nodeRevision,
            file_revision: fileRevision,
          });
        }
      }
      return sortByField(stale, 'id');
    },

    auditLog(): readonly AuditEntry[] {
      return [...audit];
    },
  };
}
