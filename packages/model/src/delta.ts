/**
 * `applyGraphDelta`: folds one `GraphDelta` into a `GraphPayload`, gated on seq (I-10) and merging
 * re-added node ids by per-property owner (DQ-01c) instead of appending a duplicate (L-01).
 *
 * Imports from `./index` are types only, so there is no runtime cycle with the re-export there.
 */
import type { GraphDelta, GraphEdge, GraphNode, GraphPayload } from './index';
import { nodeSpec, type NodeLabelSpec, type PropertyOwner } from './schema';

/**
 * Why a delta was rejected as a whole. `readd-without-removal`: a node id already present (after this
 * delta's removals, including an earlier add in the same delta) is re-added by its own home tier on a
 * label whose `write` is not `'merge-on-key'`. `type-conflict`: a re-add whose `type` differs from the
 * existing node's.
 */
export type DeltaDefectCode = 'readd-without-removal' | 'type-conflict';

export interface DeltaDefect {
  readonly code: DeltaDefectCode;
  readonly nodeId: string;
}

/**
 * The outcome of one apply. `already-applied` returns the input payload by reference; `gap` and
 * `malformed` carry no payload (all-or-nothing, C-SINK INV-10). No outcome mutates either argument.
 */
export type DeltaApplyResult =
  | { readonly outcome: 'applied'; readonly payload: GraphPayload }
  | { readonly outcome: 'already-applied'; readonly payload: GraphPayload }
  | { readonly outcome: 'gap'; readonly expected: number; readonly got: number }
  | { readonly outcome: 'malformed'; readonly defects: readonly [DeltaDefect, ...DeltaDefect[]] };

/**
 * Every id `delta` removes: its `removedNodeIds`, then its `removedSymbolIds`, then its
 * `removedPackageIds` (each none when absent), in the order each lists them (owner decision
 * 2026-11-29, BMO-147; schema version 15). A fresh array: changing it changes no list. Every consumer
 * that removes what a delta removes reads this, never one list alone.
 */
export function removedIdsOf(
  delta: Pick<GraphDelta, 'removedNodeIds' | 'removedSymbolIds' | 'removedPackageIds'>,
): readonly string[] {
  // REAL
  return [
    ...delta.removedNodeIds,
    ...(delta.removedSymbolIds ?? []),
    ...(delta.removedPackageIds ?? []),
  ];
}

/**
 * Applies `delta` to `payload`:
 * - seq gate first: `delta.seq === payload.seq + 1` applies (or is malformed); `delta.seq <=
 *   payload.seq` is `already-applied`; anything else (NaN, non-integer, ahead by more than one) is `gap`.
 * - removals before additions (I-5): every id `removedIdsOf(delta)` lists, a SYMBOL in
 *   `removedSymbolIds` as much as a file-owned id; edges touching a removed id are dropped (I-8);
 *   added edges are kept even with a missing endpoint (I-9).
 * - a re-added id merges in place: keys the producer's tier owns come from the incoming node, keys
 *   the other tier owns come from the existing node. Unknown labels shallow-merge.
 *
 * Pure: neither argument is mutated.
 */
// REAL
export function applyGraphDelta(payload: GraphPayload, delta: GraphDelta): DeltaApplyResult {
  const expected = payload.seq + 1;
  if (delta.seq <= payload.seq) return { outcome: 'already-applied', payload };
  if (delta.seq !== expected) return { outcome: 'gap', expected, got: delta.seq };

  const removed = new Set(removedIdsOf(delta));
  const nodes: GraphNode[] = payload.nodes.filter((node) => !removed.has(node.id));
  const indexById = new Map<string, number>();
  nodes.forEach((node, index) => indexById.set(node.id, index));

  const plan = planAddedNodes(delta, (id) => {
    const at = indexById.get(id);
    return at === undefined ? undefined : nodes[at];
  });
  if (plan.kind === 'malformed') return { outcome: 'malformed', defects: plan.defects };
  for (const [id, planned] of plan.nodes) {
    const at = planned.held ? indexById.get(id) : undefined;
    if (at === undefined) nodes.push(planned.node);
    else nodes[at] = planned.node;
  }

  const edges = payload.edges
    .filter((edge) => !removed.has(edge.source) && !removed.has(edge.target))
    .concat(delta.addedEdges);
  return { outcome: 'applied', payload: { seq: delta.seq, nodes, edges } };
}

/** What `planAddedNodes` decided for one added id. */
interface PlannedNode {
  /** The node the id ends as: the incoming node, or a merge of it into what was held. */
  readonly node: GraphNode;
  /** True when the graph held the id after the delta's removals: it merges in that node's place. */
  readonly held: boolean;
}

/**
 * The add half of applyGraphDelta, shared with LiveGraph so the two cannot drift apart. `held(id)` is
 * the node the graph holds under `id` after the delta's removals (its last copy), or undefined. Each
 * added node, in order: a new id is added (in the order of its first add); a re-added id merges into
 * what it is by then (held, or an earlier add of this delta) by the module's rules, or is a defect.
 * `nodes` iterates in first-add order. Defects make the whole delta malformed.
 */
function planAddedNodes(
  delta: GraphDelta,
  held: (id: string) => GraphNode | undefined,
):
  | { readonly kind: 'ok'; readonly nodes: ReadonlyMap<string, PlannedNode> }
  | { readonly kind: 'malformed'; readonly defects: readonly [DeltaDefect, ...DeltaDefect[]] } {
  const nodes = new Map<string, PlannedNode>();
  const defects: DeltaDefect[] = [];
  for (const incoming of delta.addedNodes) {
    const earlier = nodes.get(incoming.id);
    const existing = earlier?.node ?? held(incoming.id);
    if (existing === undefined) {
      nodes.set(incoming.id, { node: incoming, held: false });
      continue;
    }
    const wasHeld = earlier?.held ?? true;
    if (existing.type !== incoming.type) {
      defects.push({ code: 'type-conflict', nodeId: incoming.id });
      continue;
    }
    const spec = nodeSpec(incoming.type);
    if (spec === undefined) {
      nodes.set(incoming.id, { node: shallowMerge(existing, incoming), held: wasHeld });
      continue;
    }
    const home = homeTier(spec);
    if (spec.write !== 'merge-on-key' && delta.producer === home) {
      defects.push({ code: 'readd-without-removal', nodeId: incoming.id });
      continue;
    }
    nodes.set(incoming.id, {
      node: ownerMerge(spec, delta.producer, existing, incoming),
      held: wasHeld,
    });
  }
  const [first, ...rest] = defects;
  if (first !== undefined) return { kind: 'malformed', defects: [first, ...rest] };
  return { kind: 'ok', nodes };
}

/** LiveGraph.apply's outcome: applyGraphDelta's, without the payload (read it with `payload()`). */
export type LiveApplyResult =
  | { readonly outcome: 'applied' | 'already-applied' }
  | Extract<DeltaApplyResult, { readonly outcome: 'gap' | 'malformed' }>;

/**
 * A payload a holder keeps current one delta at a time, in place (2026-12-13 performance research
 * R3). `apply(delta)` has applyGraphDelta's outcome, and afterwards `payload()` equals what
 * applyGraphDelta's payload would be, order included; a gap or malformed delta changes nothing. An
 * apply visits the delta's ids, their copies and the edges that touch a removed id, never the whole
 * graph (amortized: the holder compacts once its removed slots outnumber its live ones).
 */
export interface LiveGraph {
  readonly seq: number;
  /** payload().nodes.length: every copy of a repeated id counted. */
  readonly nodeCount: number;
  /** payload().edges.length. */
  readonly edgeCount: number;
  apply(delta: GraphDelta): LiveApplyResult;
  /**
   * The graph as one payload: before the first applied delta, the payload the graph was made from;
   * after it, fresh arrays of the held node and edge objects, read again only after an apply changes
   * them (the same object until then). Its readonly types are the contract: the
   * holder never changes a node or edge object, so a reader must not either.
   */
  payload(): GraphPayload;
  /** The first copy of `id` in payload() order, or undefined. */
  node(id: string): GraphNode | undefined;
}

/** Positions in a slot array, ascending, some possibly freed since. */
type Slots = number[];

function addSlot(map: Map<string, Slots>, key: string, at: number): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [at]);
  else list.push(at);
}

/** The items of a slot array that are not freed, in order. */
function* live<T>(slots: readonly (T | undefined)[]): Generator<T> {
  for (const item of slots) if (item !== undefined) yield item;
}

/** A LiveGraph holding `payload` (its arrays are copied; the node and edge objects are not). */
// REAL
export function createLiveGraph(payload: GraphPayload): LiveGraph {
  let seq = payload.seq;
  let nodes: (GraphNode | undefined)[] = [];
  let edges: (GraphEdge | undefined)[] = [];
  let slotsById = new Map<string, Slots>();
  let edgesByEnd = new Map<string, Slots>();
  let liveNodes = 0;
  let liveEdges = 0;
  let cached: GraphPayload | undefined = payload;

  function pushNode(node: GraphNode): void {
    addSlot(slotsById, node.id, nodes.length);
    nodes.push(node);
    liveNodes += 1;
  }
  function pushEdge(edge: GraphEdge): void {
    const at = edges.length;
    edges.push(edge);
    addSlot(edgesByEnd, edge.source, at);
    if (edge.target !== edge.source) addSlot(edgesByEnd, edge.target, at);
    liveEdges += 1;
  }
  function load(nextNodes: Iterable<GraphNode>, nextEdges: Iterable<GraphEdge>): void {
    nodes = [];
    edges = [];
    slotsById = new Map();
    edgesByEnd = new Map();
    liveNodes = 0;
    liveEdges = 0;
    for (const node of nextNodes) pushNode(node);
    for (const edge of nextEdges) pushEdge(edge);
  }
  function compactIfSparse(): void {
    if (
      nodes.length - liveNodes > liveNodes + 1024 ||
      edges.length - liveEdges > liveEdges + 1024
    ) {
      load([...live(nodes)], [...live(edges)]);
    }
  }
  function lastHeld(id: string): GraphNode | undefined {
    const slots = slotsById.get(id);
    const at = slots?.at(-1);
    return at === undefined ? undefined : nodes[at];
  }

  load(payload.nodes, payload.edges);

  return {
    get seq() {
      return seq;
    },
    get nodeCount() {
      return liveNodes;
    },
    get edgeCount() {
      return liveEdges;
    },
    apply(delta: GraphDelta): LiveApplyResult {
      const expected = seq + 1;
      if (delta.seq <= seq) return { outcome: 'already-applied' };
      if (delta.seq !== expected) return { outcome: 'gap', expected, got: delta.seq };

      const removed = new Set(removedIdsOf(delta));
      const plan = planAddedNodes(delta, (id) => (removed.has(id) ? undefined : lastHeld(id)));
      if (plan.kind === 'malformed') return { outcome: 'malformed', defects: plan.defects };

      for (const id of removed) {
        for (const at of slotsById.get(id) ?? []) {
          nodes[at] = undefined;
          liveNodes -= 1;
        }
        slotsById.delete(id);
        for (const at of edgesByEnd.get(id) ?? []) {
          if (edges[at] === undefined) continue;
          edges[at] = undefined;
          liveEdges -= 1;
        }
        edgesByEnd.delete(id);
      }
      for (const [id, planned] of plan.nodes) {
        const at = planned.held ? slotsById.get(id)?.at(-1) : undefined;
        if (at === undefined) pushNode(planned.node);
        else nodes[at] = planned.node;
      }
      for (const edge of delta.addedEdges) pushEdge(edge);
      seq = delta.seq;
      cached = undefined;
      compactIfSparse();
      return { outcome: 'applied' };
    },
    payload(): GraphPayload {
      cached ??= { seq, nodes: [...live(nodes)], edges: [...live(edges)] };
      return cached;
    },
    node(id: string): GraphNode | undefined {
      const at = slotsById.get(id)?.[0];
      return at === undefined ? undefined : nodes[at];
    },
  };
}

/** `'filesystem'` for filesystem-class labels, else `'code'` (D2). */
function homeTier(spec: NodeLabelSpec): PropertyOwner {
  return spec.ownership === 'filesystem' ? 'filesystem' : 'code';
}

function withData(
  node: GraphNode,
  name: string | undefined,
  data: Record<string, unknown> | undefined,
): GraphNode {
  return {
    id: node.id,
    type: node.type,
    ...(name !== undefined ? { name } : {}),
    ...(data !== undefined ? { data } : {}),
  };
}

/** Unknown label: no ownership data, so the only non-destructive rule is a shallow merge (D9). */
function shallowMerge(existing: GraphNode, incoming: GraphNode): GraphNode {
  const data =
    existing.data === undefined && incoming.data === undefined
      ? undefined
      : { ...existing.data, ...incoming.data };
  return withData(existing, incoming.name ?? existing.name, data);
}

/** Producer-owned keys come from `incoming`, every other key from `existing` (D6, D15). */
function ownerMerge(
  spec: NodeLabelSpec,
  producer: PropertyOwner,
  existing: GraphNode,
  incoming: GraphNode,
): GraphNode {
  const home = homeTier(spec);
  const ownerOf = (key: string): PropertyOwner =>
    spec.properties.find((property) => property.name === key)?.owner ?? home;

  let data: Record<string, unknown> | undefined;
  if (existing.data !== undefined || incoming.data !== undefined) {
    data = {};
    for (const [key, value] of Object.entries(existing.data ?? {})) {
      if (ownerOf(key) !== producer) data[key] = value;
    }
    for (const [key, value] of Object.entries(incoming.data ?? {})) {
      if (ownerOf(key) === producer) data[key] = value;
    }
  }
  const name = ownerOf('name') === producer ? incoming.name : existing.name;
  return withData(existing, name, data);
}
