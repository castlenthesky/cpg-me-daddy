/**
 * The two graphs the analytics rules rank over (G1a, BMO-215; controller decisions 355c b, 355d Q1-Q4),
 * projected from a GraphIndex on every read and stored nowhere: COMMUNITY, MEMBER_OF and DEPENDS_ON stay
 * reserved. community (G1b) reuses them. Reads only @cpg/model, through graph.ts.
 */
import type { GraphNode } from '@cpg/model';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';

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
  /** What the projection left out, under the one edge type it reads (SkippedTally's keys). */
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
 */
// SEAT
export function moduleGraph(_index: GraphIndex): Projection {
  throw new Error('SEAT: moduleGraph (G1a, BMO-215)');
}

/**
 * The function graph (decision 355c b; 355d Q1, Q2). Nodes: each distinct id of a METHOD or TYPE_DECL
 * node once (its first METHOD node, else its first TYPE_DECL node). A call to a class is a call to its
 * constructor, so a TYPE_DECL is a callee.
 *
 * Edges: each distinct CALL is read once, in payload order (`uniqueOfType(index, 'CALL')`):
 * 1. A CALL with no CALLS edge adds one to `edgelessKey(call)` and gives nothing else.
 * 2. Each of its CALLS edges goes through `usableDefiners` once (an unresolved, external, ambiguous or
 *    other status, `unknown` and `no-definer` are counted there). Its usable definers are those of all
 *    its edges, in edge order.
 * 3. A CALL with no usable definer gives nothing else.
 * 4. Its caller is the target of its first IN_SCOPE edge. When that is absent or not a METHOD (a call
 *    at module level or in a class body), the CALL adds one to `outside-function` and gives nothing
 *    else.
 * 5. Otherwise each usable definer that is a METHOD or a TYPE_DECL gives the edge caller -> definer,
 *    except the caller itself (recursion: no edge, nothing counted); each other definer (a MEMBER: a
 *    call through a variable) adds one to `callee-not-function`.
 *
 * skipped: `{ CALLS: <that tally> }`.
 */
// SEAT
export function functionGraph(_index: GraphIndex): Projection {
  throw new Error('SEAT: functionGraph (G1a, BMO-215)');
}
