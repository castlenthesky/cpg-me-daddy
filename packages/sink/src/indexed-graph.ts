// MemoryStore's graph (controller decision 167, BMO-153): the one graph both halves share, held as
// indexes so that a write visits only the nodes and edges it changes, never the whole graph.
// REAL (BMO-153 part 1): createIndexedGraph and every method of what it returns.

import type { GraphEdge, GraphNode, GraphPayload, NodeLabelSpec } from '@cpg/model';
import { NODE_LABELS } from '@cpg/model';

/** One edge's place in the edge order. `edge` is the value held there now. */
export interface EdgeSlot {
  readonly edge: GraphEdge;
}

interface Slot {
  edge: GraphEdge;
}

/** One node's place in the node order. */
interface NodeSlot {
  node: GraphNode;
}

/**
 * A GraphPayload held as indexes. `payload()` reads back the payload the same changes would give
 * when made to a GraphPayload's arrays: a node keeps its place in `nodes` while its id is held and
 * goes to the end when it is removed and set again; an edge keeps its place in `edges` while it is
 * held, through `replaceEdge` too, and `addEdge` puts a new one at the end.
 * C-MODEL I-4 makes node ids unique, but a snapshot can break it (verify's id-uniqueness check
 * reads such a graph), so the graph holds every copy of a repeated id in its place; `setNode`,
 * `collapseRepeated` and the removals say what becomes of them. Edges are not unique either: two
 * edges may share (source, type, target), and an edge's source or target need not be a held id.
 */
export interface IndexedGraph {
  /** GraphPayload.seq: the GraphSink half's high-water seq. Writes through GraphStore keep it. */
  seq: number;
  /** The number of nodes `payload()` holds, each copy of a repeated id counted. */
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** The node held for `id` (its last copy), else undefined. */
  node(id: string): GraphNode | undefined;
  /** Every copy held for `id`, in node order: one, or none. A fresh array. */
  copies(id: string): GraphNode[];
  /**
   * Holds `node` for its id: in the place of that id's first copy when it is held (every other copy
   * goes), else at the end.
   */
  setNode(node: GraphNode): void;
  /**
   * The ids of `file`'s file-owned subgraph (C-STORE INV-12, C-MODEL I-15): every held node whose
   * owner (`fileOwnerOf`) is `file`, each id once. Kept up to date through every change, so a node
   * whose `data.file` or label a later `setNode` changes moves to its new owner or out. A fresh
   * array, in no particular order.
   */
  fileOwnedIds(file: string): string[];
  /**
   * Removes every node whose owner is `file` (a copy of the same id with another owner stays) and
   * every held edge whose source or target is the id of one of them. Returns how many nodes it
   * removed and both ends of each edge it removed, as `removeIds` does.
   */
  removeFileOwned(file: string): { readonly removed: number; readonly ends: string[] };
  /** Every id held more than once becomes one node: its last copy, in its first copy's place. */
  collapseRepeated(): void;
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
   * Removes every node of each id (each copy), and every held edge whose source or target is one
   * of the ids, whether or not a node is held for it. Returns the source and the target of each
   * edge it removed, an edge once (one between two of the ids, or a self-loop, included), in no
   * particular order.
   */
  removeIds(ids: Iterable<string>): string[];
  /** `{ seq, nodes, edges }` in order: fresh arrays of the held node and edge objects. */
  payload(): GraphPayload;
}

const NODE_SPEC_BY_LABEL: ReadonlyMap<string, NodeLabelSpec> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabelSpec] => [spec.label, spec]),
);

/**
 * The file whose file-owned subgraph holds `node`: its `data.file` when that is a string and its
 * label is a file-owned one or not in the schema; else undefined.
 */
export function fileOwnerOf(node: GraphNode): string | undefined {
  // REAL
  const file = node.data?.['file'];
  if (typeof file !== 'string') return undefined;
  const spec = NODE_SPEC_BY_LABEL.get(node.type);
  return spec === undefined || spec.ownership === 'file-owned' ? file : undefined;
}

function addToSetMap<V>(index: Map<string, Set<V>>, key: string, value: V): void {
  let set = index.get(key);
  if (set === undefined) {
    set = new Set<V>();
    index.set(key, set);
  }
  set.add(value);
}

function removeFromSetMap<V>(index: Map<string, Set<V>>, key: string, value: V): void {
  const set = index.get(key);
  if (set === undefined) return;
  set.delete(value);
  if (set.size === 0) index.delete(key);
}

/**
 * An IndexedGraph holding `payload`'s seq, nodes and edges in its order (an empty graph at seq -1
 * when absent), every copy of a repeated node id included. Reads `payload` and changes nothing of
 * it; later changes to the graph never change `payload`'s arrays.
 */
export function createIndexedGraph(payload?: GraphPayload): IndexedGraph {
  // REAL
  let seq = payload?.seq ?? -1;
  const order = new Set<NodeSlot>();
  // The first copy of each id, and the later copies of a repeated one, in order.
  const first = new Map<string, NodeSlot>();
  const later = new Map<string, NodeSlot[]>();
  const owners = new Map<string, Set<NodeSlot>>();
  const edges = new Set<Slot>();
  const outs = new Map<string, Set<Slot>>();
  const ins = new Map<string, Set<Slot>>();

  function own(slot: NodeSlot): void {
    const owner = fileOwnerOf(slot.node);
    if (owner !== undefined) addToSetMap(owners, owner, slot);
  }

  function disown(slot: NodeSlot): void {
    const owner = fileOwnerOf(slot.node);
    if (owner !== undefined) removeFromSetMap(owners, owner, slot);
  }

  function slotsOf(id: string): NodeSlot[] {
    const head = first.get(id);
    return head === undefined ? [] : [head, ...(later.get(id) ?? [])];
  }

  function append(value: GraphNode): void {
    const slot: NodeSlot = { node: value };
    order.add(slot);
    own(slot);
    if (first.has(value.id)) {
      const rest = later.get(value.id);
      if (rest === undefined) later.set(value.id, [slot]);
      else rest.push(slot);
    } else {
      first.set(value.id, slot);
    }
  }

  /** `head` (the first copy) takes `value`; every later copy goes. */
  function keepOnly(head: NodeSlot, value: GraphNode): void {
    for (const extra of later.get(head.node.id) ?? []) {
      order.delete(extra);
      disown(extra);
    }
    later.delete(head.node.id);
    disown(head);
    head.node = value;
    own(head);
  }

  function dropSlot(slot: NodeSlot): void {
    const { id } = slot.node;
    order.delete(slot);
    disown(slot);
    const rest = later.get(id) ?? [];
    if (first.get(id) === slot) {
      const next = rest.shift();
      if (next === undefined) first.delete(id);
      else first.set(id, next);
    } else {
      rest.splice(rest.indexOf(slot), 1);
    }
    if (rest.length === 0) later.delete(id);
  }

  function dropEdgesOf(ids: Iterable<string>): string[] {
    const ends: string[] = [];
    for (const id of ids) {
      for (const slot of [...(outs.get(id) ?? []), ...(ins.get(id) ?? [])]) {
        if (!edges.delete(slot)) continue;
        const { source, target } = slot.edge;
        removeFromSetMap(outs, source, slot);
        removeFromSetMap(ins, target, slot);
        ends.push(source, target);
      }
    }
    return ends;
  }

  function node(id: string): GraphNode | undefined {
    return later.get(id)?.at(-1)?.node ?? first.get(id)?.node;
  }

  function copies(id: string): GraphNode[] {
    return slotsOf(id).map((slot) => slot.node);
  }

  function setNode(next: GraphNode): void {
    const head = first.get(next.id);
    if (head === undefined) append(next);
    else keepOnly(head, next);
  }

  function fileOwnedIds(file: string): string[] {
    const set = owners.get(file);
    return set === undefined ? [] : [...new Set(Array.from(set, (slot) => slot.node.id))];
  }

  function removeFileOwned(file: string): { readonly removed: number; readonly ends: string[] } {
    const slots = [...(owners.get(file) ?? [])];
    const ids = new Set(slots.map((slot) => slot.node.id));
    for (const slot of slots) dropSlot(slot);
    return { removed: slots.length, ends: dropEdgesOf(ids) };
  }

  function collapseRepeated(): void {
    // Deleting the entry being visited is safe while iterating a Map.
    for (const [id, rest] of later) {
      const head = first.get(id);
      const last = rest.at(-1);
      if (head !== undefined && last !== undefined) keepOnly(head, last.node);
    }
  }

  function outEdges(id: string): EdgeSlot[] {
    const set = outs.get(id);
    return set === undefined ? [] : [...set];
  }

  function inDegree(id: string): number {
    return ins.get(id)?.size ?? 0;
  }

  function addEdge(edge: GraphEdge): EdgeSlot {
    const slot: Slot = { edge };
    edges.add(slot);
    addToSetMap(outs, edge.source, slot);
    addToSetMap(ins, edge.target, slot);
    return slot;
  }

  function replaceEdge(slot: EdgeSlot, edge: GraphEdge): void {
    const held: Slot = slot;
    held.edge = edge;
  }

  function removeIds(ids: Iterable<string>): string[] {
    const ends: string[] = [];
    for (const id of ids) {
      for (const slot of slotsOf(id)) dropSlot(slot);
      ends.push(...dropEdgesOf([id]));
    }
    return ends;
  }

  function readPayload(): GraphPayload {
    return {
      seq,
      nodes: Array.from(order, (slot) => slot.node),
      edges: Array.from(edges, (slot) => slot.edge),
    };
  }

  if (payload !== undefined) {
    for (const item of payload.nodes) append(item);
    for (const item of payload.edges) addEdge(item);
  }

  return {
    get seq(): number {
      return seq;
    },
    set seq(value: number) {
      seq = value;
    },
    get nodeCount(): number {
      return order.size;
    },
    get edgeCount(): number {
      return edges.size;
    },
    node,
    copies,
    setNode,
    fileOwnedIds,
    removeFileOwned,
    collapseRepeated,
    outEdges,
    inDegree,
    addEdge,
    replaceEdge,
    removeIds,
    payload: readPayload,
  };
}
