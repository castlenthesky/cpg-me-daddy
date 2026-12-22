/**
 * The two graphs the analytics rules rank over (G1a, BMO-215; controller decisions 355c b, 355d Q1-Q4),
 * projected from a GraphIndex on read and stored nowhere: COMMUNITY, MEMBER_OF and DEPENDS_ON stay
 * reserved. community (G1b, BMO-216) reuses them.
 *
 * One projection per GraphIndex (G1b, controller decision 355f): a second call of `moduleGraph` (or of
 * `functionGraph`) with the same index returns the same Projection object, so centrality and community
 * project an index once; another index, even of an equal payload, gets its own. A GraphIndex is never
 * changed (indexGraph keeps one per payload object), so a kept projection never goes stale. Each is kept
 * only while its index lives (a WeakMap per function). Reads only @cpg/model, through graph.ts.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode } from '@cpg/model';
import { edgelessKey, importsModuleEdges, present, uniqueOfType, countCallOnce } from './graph';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';
import { functionDefiners, functionUses, referencesTally } from './uses';

/**
 * A directed graph over the nodes `0 .. nodes.length - 1`, unweighted, with no self-edge and no
 * repeated edge. Its order depends on ids alone, never on a payload's order, so the memory and falkor
 * stores give the same projection (and every sum over it runs in one order).
 */
export interface Projection {
  /** Node `i` is `nodes[i]`: each distinct id once (its first node), in code-unit order of id. */
  readonly nodes: readonly GraphNode[];
  /** `out[i]`: the distinct `j` other than `i` with an edge from node `i` to node `j`, ascending. */
  readonly out: readonly (readonly number[])[];
  /** What the projection left out, under each edge type it reads (SkippedTally's keys). */
  readonly skipped: SkippedTally;
}

/**
 * The module graph (decision 355c b; 355d Q3). Nodes: every distinct MODULE id (`uniqueOfType`).
 * Edges: the distinct `(from, to)` pairs of `importsModuleEdges(index, 'any', { wholeModule: true })`.
 * That is an IMPORT at any depth (module level, function level or a class body; `is_type_only` and
 * `is_main_only` ones included) to the module whose file defines what its resolved IMPORTS edge reaches
 * (the definer view, R4), and a whole-module bound name to the module its carrier's `target_module`
 * names. A self-import gives no edge (importsModuleEdges gives none).
 *
 * skipped: `{ IMPORTS: <importsModuleEdges' tally> }`: each IMPORTS edge or carrier name that gave no
 * edge, by status, `no-definer`, carrier reason or `no-module`, and `no-edge`.
 *
 * Kept per index: the same index gives the same object (the module comment).
 */
// REAL
export function moduleGraph(index: GraphIndex): Projection {
  const kept = moduleKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildModuleGraph(index);
  moduleKept.set(index, built);
  return built;
}

const moduleKept = new WeakMap<GraphIndex, Projection>();
const functionKept = new WeakMap<GraphIndex, Projection>();

function buildModuleGraph(index: GraphIndex): Projection {
  const nodes = uniqueOfType(index, 'MODULE').toSorted((a, b) => compareCodeUnits(a.id, b.id));
  const position = new Map<string, number>();
  for (const [i, node] of nodes.entries()) position.set(node.id, i);
  const sets = nodes.map(() => new Set<number>());
  const { edges, skipped } = importsModuleEdges(index, 'any', { wholeModule: true });
  for (const edge of edges) {
    present(sets[present(position.get(edge.from))]).add(present(position.get(edge.to)));
  }
  return { nodes, out: sortedOut(sets), skipped: { IMPORTS: skipped } };
}

function sortedOut(sets: readonly ReadonlySet<number>[]): number[][] {
  return sets.map((set) => [...set].toSorted((a, b) => a - b));
}

function countKey(tally: Record<string, number>, key: string): void {
  tally[key] = (Object.hasOwn(tally, key) ? present(tally[key]) : 0) + 1;
}

/**
 * The function graph (decision 355c b; 355d Q1, Q2). Nodes: each distinct id of a METHOD or TYPE_DECL
 * node once (its first METHOD node, else its first TYPE_DECL node). A call to a class is a call to its
 * constructor, so a TYPE_DECL is a callee. An edge says that its source depends on its target: it calls
 * it, or it uses it as a value (uses.ts says why the two weigh the same).
 *
 * Edges from calls: each distinct CALL is read once, in payload order (`uniqueOfType(index, 'CALL')`):
 * 1. A CALL with no CALLS edge adds one to `edgelessKey(call)` and gives nothing else.
 * 2. Each of its CALLS edges goes through `functionDefiners` once. An unresolved, external, ambiguous or
 *    other status, `unknown` and `no-definer` add one each to the tally per CALL, not per edge (an
 *    ambiguous call has an edge per candidate, BMO-266). Its usable definers are those of all its edges,
 *    in edge order.
 * 3. A CALL with no usable definer gives nothing else.
 * 4. Its caller is the target of its first IN_SCOPE edge. When that is absent or not a METHOD (a call
 *    at module level or in a class body), the CALL adds one to `outside-function` and gives nothing
 *    else.
 * 5. Otherwise each usable definer that is a METHOD or a TYPE_DECL gives the edge caller -> definer,
 *    except the caller itself (recursion: no edge, nothing counted); each other definer (a MEMBER that
 *    holds no function written there: a call through a variable) adds one to `callee-not-function`.
 *
 * Edges from uses (loop 13 decision 603): each use of `functionUses` whose user is a METHOD gives the
 * edge user -> function for each of its functions, except the user itself, where no call has given it
 * yet. A use at module or class level has a MODULE for its user, which is no node here: it adds one to
 * `outside-function`.
 *
 * skipped: `{ CALLS: <the calls' tally>, REFERENCES: <functionUses' tally with that `outside-function`> }`,
 * REFERENCES only when it counts something.
 *
 * Kept per index: the same index gives the same object (the module comment).
 */
// REAL
export function functionGraph(index: GraphIndex): Projection {
  const kept = functionKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildFunctionGraph(index);
  functionKept.set(index, built);
  return built;
}

function buildFunctionGraph(index: GraphIndex): Projection {
  const first = new Map<string, GraphNode>();
  for (const node of uniqueOfType(index, 'METHOD')) first.set(node.id, node);
  for (const node of uniqueOfType(index, 'TYPE_DECL')) {
    if (!first.has(node.id)) first.set(node.id, node);
  }
  const nodes = [...first.values()].toSorted((a, b) => compareCodeUnits(a.id, b.id));
  const position = new Map<string, number>();
  for (const [i, node] of nodes.entries()) position.set(node.id, i);
  const sets = nodes.map(() => new Set<number>());
  const tally: Record<string, number> = {};

  for (const call of uniqueOfType(index, 'CALL')) {
    const callsEdges = index.out('CALLS', call.id);
    if (callsEdges.length === 0) {
      countKey(tally, edgelessKey(call));
      continue;
    }
    const refused: Record<string, number> = {};
    const definers = callsEdges.flatMap((edge) => functionDefiners(index, edge, refused));
    countCallOnce(tally, refused);
    if (definers.length === 0) continue;
    const scope = index.out('IN_SCOPE', call.id)[0];
    const scopeNode = scope === undefined ? undefined : index.node(scope.target);
    if (scopeNode === undefined || scopeNode.type !== 'METHOD') {
      countKey(tally, 'outside-function');
      continue;
    }
    const callerSet = present(sets[present(position.get(scopeNode.id))]);
    const caller = present(position.get(scopeNode.id));
    for (const definer of definers) {
      if (definer.type !== 'METHOD' && definer.type !== 'TYPE_DECL') {
        countKey(tally, 'callee-not-function');
        continue;
      }
      const callee = present(position.get(definer.id));
      if (callee !== caller) callerSet.add(callee);
    }
  }

  const { uses, skipped: usesSkipped } = functionUses(index);
  const usesTally: Record<string, number> = { ...usesSkipped };
  for (const { user, functions } of uses) {
    if (user.type !== 'METHOD') {
      countKey(usesTally, 'outside-function');
      continue;
    }
    const from = present(position.get(user.id));
    for (const used of functions) {
      const to = present(position.get(used.id));
      if (to !== from) present(sets[from]).add(to);
    }
  }
  return {
    nodes,
    out: sortedOut(sets),
    skipped: { CALLS: tally, ...referencesTally(usesTally) },
  };
}
