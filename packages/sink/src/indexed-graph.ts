// MemoryStore's graph (controller decision 167, BMO-153): the one graph both halves share, held as
// indexes so that a write visits only the nodes and edges it changes, never the whole graph.
// SEAT (BMO-153 part 1): createIndexedGraph and every method of what it returns.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';

/** One edge's place in the edge order. `edge` is the value held there now. */
export interface EdgeSlot {
  readonly edge: GraphEdge;
}

/**
 * A GraphPayload held as indexes. `payload()` reads back the payload the same changes would give
 * when made to a GraphPayload's arrays: a node keeps its place in `nodes` while its id is held and
 * goes to the end when it is removed and set again; an edge keeps its place in `edges` while it is
 * held, through `replaceEdge` too, and `addEdge` puts a new one at the end.
 * Node ids are unique (C-MODEL I-4). Edges are not: two edges may share (source, type, target), and
 * an edge's source or target need not be the id of a held node.
 */
export interface IndexedGraph {
  /** GraphPayload.seq: the GraphSink half's high-water seq. Writes through GraphStore keep it. */
  seq: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** The node held for `id`, else undefined. */
  node(id: string): GraphNode | undefined;
  /** Holds `node` for its id: in that id's place when it is held, else at the end. */
  setNode(node: GraphNode): void;
  /**
   * The ids of `file`'s file-owned subgraph (C-STORE INV-12, C-MODEL I-15): every held node whose
   * `data.file` is `file` and whose label is a file-owned one or not in the schema. A FILE, SYMBOL,
   * TAG, DIRECTORY, COMMUNITY or META_DATA node is never in it, whatever its `data.file`. Kept up
   * to date through every `setNode` and removal, so a node whose `data.file` a later `setNode`
   * changes moves to the other file. A fresh array, in no particular order.
   */
  fileOwnedIds(file: string): string[];
  /** The held edges whose source is `id`, in edge order. A fresh array. */
  outEdges(id: string): EdgeSlot[];
  /** The number of held edges whose target is `id`, a self-loop included. */
  inDegree(id: string): number;
  /** Holds `edge` at the end of the edge order. */
  addEdge(edge: GraphEdge): EdgeSlot;
  /**
   * Holds `edge` in the place of `slot`, a held slot. `edge` has the slot's source, type and target:
   * only its data differs.
   */
  replaceEdge(slot: EdgeSlot, edge: GraphEdge): void;
  /**
   * Removes the node of each id that holds one, and every held edge whose source or target is one
   * of the ids, whether or not a node is held for it. Returns the source and the target of each
   * edge it removed, an edge once (one between two of the ids, or a self-loop, included), in no
   * particular order.
   */
  removeIds(ids: Iterable<string>): string[];
  /** `{ seq, nodes, edges }` in order: fresh arrays of the held node and edge objects. */
  payload(): GraphPayload;
}

/**
 * An IndexedGraph holding `payload`'s seq, nodes and edges in its order (an empty graph at seq -1
 * when absent). Reads `payload` and changes nothing of it; later changes to the graph never change
 * `payload`'s arrays. A repeated node id takes its first place and its last node, as `setNode` does.
 */
export function createIndexedGraph(payload?: GraphPayload): IndexedGraph {
  // SEAT (BMO-153 part 1)
  throw new Error(
    `SEAT: createIndexedGraph(${String(payload?.seq)}) lands with BMO-153 part 1 (sprint 64)`,
  );
}
