/**
 * What the flow rules share (L5a; BMO-224, decisions 372 and 392): per distinct METHOD, whether it
 * has a statement tier, its tier nodes, which nodes the stored CFG reaches, its `no-body` and
 * `no-tier` counts, and its function coverage. Reads only @cpg/model.
 */
import { readNodeLocation } from '@cpg/model';
import type { GraphEdge, GraphNode, GraphPayload, SourceRange } from '@cpg/model';
import { indexGraph, uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';

/** A METHOD that has a statement tier, with what the rules read of it. */
export interface FlowMethod {
  readonly method: GraphNode;
  /** The distinct targets of its CONTAINS edges whose type is in `types`, in edge order. */
  readonly tier: readonly GraphNode[];
  /** The first CONTAINS target of type METHOD_RETURN, when it has one. */
  readonly methodReturn: GraphNode | undefined;
}

/** Every METHOD with a tier, and the `no-tier` and `no-body` counts of those without. */
export interface FlowGraph {
  readonly index: GraphIndex;
  readonly methods: readonly FlowMethod[];
  /** The sources of the `CFG` edges into a node id, in payload order. */
  readonly cfgIn: (id: string) => readonly GraphEdge[];
  readonly noTier: number;
  readonly noBody: number;
}

const TIER_TYPES = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT']);

/** Reads the payload's methods and tiers (distinct METHOD ids, first node each). */
// REAL
export function flowGraph(payload: GraphPayload): FlowGraph {
  const index = indexGraph(payload);
  const incoming = new Map<string, GraphEdge[]>();
  for (const edge of payload.edges) {
    if (edge.type !== 'CFG') continue;
    const list = incoming.get(edge.target);
    if (list === undefined) incoming.set(edge.target, [edge]);
    else list.push(edge);
  }
  const methods: FlowMethod[] = [];
  let noTier = 0;
  let noBody = 0;
  for (const method of uniqueOfType(index, 'METHOD')) {
    if (index.out('CFG', method.id).length === 0) {
      if (method.data?.['bodiless'] === true) noBody += 1;
      else noTier += 1;
      continue;
    }
    const tier: GraphNode[] = [];
    const seen = new Set<string>();
    let methodReturn: GraphNode | undefined;
    for (const edge of index.out('CONTAINS', method.id)) {
      const target = index.node(edge.target);
      if (target === undefined) continue;
      if (target.type === 'METHOD_RETURN' && methodReturn === undefined) methodReturn = target;
      if (!TIER_TYPES.has(target.type) || seen.has(target.id)) continue;
      seen.add(target.id);
      tier.push(target);
    }
    methods.push({ method, tier, methodReturn });
  }
  return { index, methods, cfgIn: (id) => incoming.get(id) ?? [], noTier, noBody };
}

/**
 * `{ CFG: { 'no-body'?: b, 'no-tier'?: t } }`, each key present only when >= 1; `{}` when both are
 * 0 (BMO-224, decision 372).
 */
// REAL
export function flowTally(graph: Pick<FlowGraph, 'noBody' | 'noTier'>): SkippedTally {
  const cfg: Record<string, number> = {};
  if (graph.noBody >= 1) cfg['no-body'] = graph.noBody;
  if (graph.noTier >= 1) cfg['no-tier'] = graph.noTier;
  return Object.keys(cfg).length > 0 ? { CFG: cfg } : {};
}

/**
 * Function coverage of a FlowGraph (BMO-224, decision 392): `seen` = METHODs with a CFG edge out,
 * `total` = `seen + noTier`, `unit` = `'functions'`. No-body METHODs enter neither.
 */
// REAL
export function flowCoverage(graph: Pick<FlowGraph, 'methods' | 'noTier'>): {
  readonly seen: number;
  readonly total: number;
  readonly unit: 'functions';
} {
  const seen = graph.methods.length;
  return { seen, total: seen + graph.noTier, unit: 'functions' };
}

/** A string property of a node's `data`, else undefined. */
// REAL
export function dataString(node: GraphNode | undefined, key: string): string | undefined {
  const value = node?.data?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** A CONTROL_STRUCTURE whose `control_structure_type` is `kind`. */
// REAL
export function isControl(node: GraphNode | undefined, kind: string): boolean {
  return node?.type === 'CONTROL_STRUCTURE' && dataString(node, 'control_structure_type') === kind;
}

/** An edge's `data.kind` when it is a string. */
// REAL
export function edgeKind(edge: GraphEdge): string | undefined {
  const kind = edge.data?.['kind'];
  return typeof kind === 'string' ? kind : undefined;
}

/** A node's `range` (not its name range) when readable. */
// REAL
export function rangeOf(node: GraphNode | undefined): SourceRange | undefined {
  if (node === undefined) return undefined;
  const location = readNodeLocation(node);
  return location.state === 'present' ? location.value.range : undefined;
}

/** `(aRow, aCol) < (bRow, bCol)` as numbers. */
// REAL
export function before(aRow: number, aCol: number, bRow: number, bCol: number): boolean {
  return aRow < bRow || (aRow === bRow && aCol < bCol);
}

/**
 * The ids reached from the METHOD over `CFG` edges of any kind. With `seeds: 'handlers'` every CATCH tier
 * node also seeds it (unreachable-code and always-raises): CPython compiles a handler whose try body
 * cannot raise (`try: x = 1 / except E:`), which the stored CFG leaves unentered. `'method'` seeds the
 * METHOD alone (constant-condition). A FINALLY and the code after a WITH seed nothing (L5b, decision
 * 300): the stored CFG enters every finally its try reaches and gives a with's later items their way
 * out, so they are reached only by an edge.
 */
// REAL
export function reachedFrom(
  graph: FlowGraph,
  flow: FlowMethod,
  seeds: 'method' | 'handlers',
): Set<string> {
  const reached = new Set<string>();
  const work: string[] = [];
  const add = (id: string): void => {
    if (reached.has(id)) return;
    reached.add(id);
    work.push(id);
  };
  add(flow.method.id);
  if (seeds === 'handlers') {
    for (const node of flow.tier) if (isControl(node, 'CATCH')) add(node.id);
  }
  while (work.length > 0) {
    const id = work.pop();
    if (id === undefined) break;
    for (const edge of graph.index.out('CFG', id)) add(edge.target);
  }
  return reached;
}
