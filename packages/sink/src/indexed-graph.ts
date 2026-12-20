// MemoryStore's graph (controller decisions 167 and 169, BMO-153): the one graph both halves share,
// held as indexes so that a write visits only the nodes and edges it changes, never the whole graph.
// REAL: createIndexedGraph, entryKey, fileOwnerOf and every method of IndexedGraph (BMO-153 parts 1
// and 2).

import type { GraphEdge, GraphNode, GraphPayload, NodeLabelSpec } from '@cpg/model';
import { NODE_LABELS } from '@cpg/model';

/**
 * One edge's place in the edge order. `edge` is the value held there now; `rank` says where the place
 * is: of two held slots, the one with the smaller rank comes first in `payload().edges`.
 */
export interface EdgeSlot {
  readonly edge: GraphEdge;
  readonly rank: number;
}

interface Slot {
  edge: GraphEdge;
  readonly rank: number;
}

/**
 * One node copy's place in the node order. `node` is the value held there now; `rank` says where the
 * place is: of two held slots, the one with the smaller rank comes first in `payload().nodes`.
 */
export interface NodeSlot {
  readonly node: GraphNode;
  readonly rank: number;
}

interface HeldNode {
  node: GraphNode;
  readonly rank: number;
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

  // BMO-153 part 2 (controller decision 169): what merge-filesystem, the delta apply and the reads
  // need so that none of them visits the whole graph. Each list is a fresh array.
  /** Every copy held for `id`, as slots, in node order: one, or none. */
  slots(id: string): NodeSlot[];
  /**
   * Holds `node` in the place of `slot`, a held slot (else does nothing). `node` has the slot's id;
   * every other copy of it stays as it is. The indexes follow `node`'s file, label and path.
   */
  replaceSlot(slot: NodeSlot, node: GraphNode): void;
  /**
   * Removes each held slot of `slots` (a copy; the other copies of its id stay) and every held edge
   * whose source or target is the id of one of them, whether or not a copy of that id stays. A slot
   * that is not held is ignored.
   */
  removeSlots(slots: Iterable<NodeSlot>): void;
  /**
   * The DIRECTORY and FILE copies whose entry key is `path`, in node order. A copy's entry key is
   * its `data.path` when that is a string, else its id (`entryKey`).
   */
  entries(path: string): NodeSlot[];
  /**
   * The DIRECTORY and FILE copies whose entry key starts with `path` and `/` (a segment boundary:
   * `app` never reaches `application`), in no particular order.
   */
  entriesUnder(path: string): NodeSlot[];
  /** Every DIRECTORY and FILE copy, in no particular order. */
  allEntries(): NodeSlot[];
  /** Every copy whose `data.file` is the string `file`, of any label, in no particular order. */
  fileSlots(file: string): NodeSlot[];
  /** Every string some held copy's `data.file` holds: the keys of the by-file index. A fresh array. */
  ownedFiles(): string[];
  /** The held edges whose target is `id`, in edge order. */
  inEdges(id: string): EdgeSlot[];
  /** The number of held edges whose source is `id`, a self-loop included. */
  outDegree(id: string): number;
  /** The held nodes in order, read as they are iterated, without an array of them. */
  eachNode(): IterableIterator<GraphNode>;
}

const NODE_SPEC_BY_LABEL: ReadonlyMap<string, NodeLabelSpec> = new Map(
  NODE_LABELS.map((spec): [string, NodeLabelSpec] => [spec.label, spec]),
);

/**
 * `[...set].map(read)`, sized once. `Array.from(set, read)` grows its result as it iterates, and on a
 * whole graph each discarded backing store is a large object only a full collection frees; a reader
 * of the payload takes one copy per generation (R9).
 */
function valuesOf<S, T>(set: ReadonlySet<S>, read: (slot: S) => T): T[] {
  const out = Array.from<T>({ length: set.size });
  let i = 0;
  set.forEach((slot) => {
    out[i] = read(slot);
    i += 1;
  });
  return out;
}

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

/**
 * The key a DIRECTORY or FILE copy is found by (C-STORE NodeRow.key for those labels): its
 * `data.path` when that is a string, else its id. undefined for any other label.
 */
export function entryKey(node: GraphNode): string | undefined {
  // REAL
  if (node.type !== 'DIRECTORY' && node.type !== 'FILE') return undefined;
  const path = node.data?.['path'];
  return typeof path === 'string' ? path : node.id;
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
  let nodeRank = 0;
  let edgeRank = 0;
  const order = new Set<HeldNode>();
  // The first copy of each id, and the later copies of a repeated one, in order.
  const first = new Map<string, HeldNode>();
  const later = new Map<string, HeldNode[]>();
  const byFile = new Map<string, Set<HeldNode>>();
  const entryIndex = new Map<string, Set<HeldNode>>();
  const under = new Map<string, Set<HeldNode>>();
  const allEntrySlots = new Set<HeldNode>();
  const edges = new Set<Slot>();
  const outs = new Map<string, Set<Slot>>();
  const ins = new Map<string, Set<Slot>>();

  function own(slot: HeldNode): void {
    const file = slot.node.data?.['file'];
    if (typeof file === 'string') addToSetMap(byFile, file, slot);
    const key = entryKey(slot.node);
    if (key !== undefined) {
      addToSetMap(entryIndex, key, slot);
      allEntrySlots.add(slot);
      for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
        addToSetMap(under, key.slice(0, i), slot);
      }
    }
  }

  function disown(slot: HeldNode): void {
    const file = slot.node.data?.['file'];
    if (typeof file === 'string') removeFromSetMap(byFile, file, slot);
    const key = entryKey(slot.node);
    if (key !== undefined) {
      removeFromSetMap(entryIndex, key, slot);
      allEntrySlots.delete(slot);
      for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
        removeFromSetMap(under, key.slice(0, i), slot);
      }
    }
  }

  function slotsOf(id: string): HeldNode[] {
    const head = first.get(id);
    return head === undefined ? [] : [head, ...(later.get(id) ?? [])];
  }

  function append(value: GraphNode): void {
    const slot: HeldNode = { node: value, rank: nodeRank };
    nodeRank += 1;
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
  function keepOnly(head: HeldNode, value: GraphNode): void {
    for (const extra of later.get(head.node.id) ?? []) {
      order.delete(extra);
      disown(extra);
    }
    later.delete(head.node.id);
    disown(head);
    head.node = value;
    own(head);
  }

  function dropSlot(slot: HeldNode): void {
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
    const set = byFile.get(file);
    if (set === undefined) return [];
    const ids = new Set<string>();
    for (const slot of set) {
      if (fileOwnerOf(slot.node) !== undefined) ids.add(slot.node.id);
    }
    return [...ids];
  }

  function removeFileOwned(file: string): { readonly removed: number; readonly ends: string[] } {
    const ownedSlots: HeldNode[] = [];
    for (const slot of byFile.get(file) ?? []) {
      if (fileOwnerOf(slot.node) !== undefined) ownedSlots.push(slot);
    }
    const ids = new Set(ownedSlots.map((slot) => slot.node.id));
    for (const slot of ownedSlots) dropSlot(slot);
    return { removed: ownedSlots.length, ends: dropEdgesOf(ids) };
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
    const slot: Slot = { edge, rank: edgeRank };
    edgeRank += 1;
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
      nodes: valuesOf(order, (slot) => slot.node),
      edges: valuesOf(edges, (slot) => slot.edge),
    };
  }

  function slots(id: string): NodeSlot[] {
    return slotsOf(id);
  }

  function replaceSlot(slot: NodeSlot, next: GraphNode): void {
    const held: HeldNode = slot;
    if (!order.has(held)) return;
    disown(held);
    held.node = next;
    own(held);
  }

  function removeSlots(targetSlots: Iterable<NodeSlot>): void {
    const ids = new Set<string>();
    for (const slot of targetSlots) {
      const held: HeldNode = slot;
      if (!order.has(held)) continue;
      ids.add(held.node.id);
      dropSlot(held);
    }
    dropEdgesOf(ids);
  }

  function entries(path: string): NodeSlot[] {
    const set = entryIndex.get(path);
    return set === undefined ? [] : [...set].toSorted((a, b) => a.rank - b.rank);
  }

  function entriesUnder(path: string): NodeSlot[] {
    const set = under.get(path);
    return set === undefined ? [] : [...set];
  }

  function allEntries(): NodeSlot[] {
    return [...allEntrySlots];
  }

  function fileSlots(file: string): NodeSlot[] {
    const set = byFile.get(file);
    return set === undefined ? [] : [...set];
  }

  function ownedFiles(): string[] {
    return [...byFile.keys()];
  }

  function inEdges(id: string): EdgeSlot[] {
    const set = ins.get(id);
    return set === undefined ? [] : [...set];
  }

  function outDegree(id: string): number {
    return outs.get(id)?.size ?? 0;
  }

  function* eachNode(): IterableIterator<GraphNode> {
    for (const slot of order) yield slot.node;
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
    slots,
    replaceSlot,
    removeSlots,
    entries,
    entriesUnder,
    allEntries,
    fileSlots,
    ownedFiles,
    inEdges,
    outDegree,
    eachNode,
  };
}
