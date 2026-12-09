/**
 * centrality (G1a, BMO-215; controller decisions 355c, 355d): PageRank, betweenness, in-degree and
 * out-degree over the module and function graphs (projection.ts), computed on read and stored nowhere.
 * Expected values come from networkx (`pagerank(G, alpha=0.85)`, `betweenness_centrality(G,
 * normalized=True)`), never from this code.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/** PageRank's damping factor (decision 355c c). */
// REAL
export const DAMPING = 0.85;

/** PageRank stops after the first iteration whose L1 change is below this. */
// REAL
export const TOLERANCE = 1e-12;

/** A guard PageRank never reaches with DAMPING 0.85 (its change falls below TOLERANCE in about 175). */
// REAL
export const MAX_ITERATIONS = 1000;

/**
 * PageRank of the graph `out` (n = out.length; `out[i]` the nodes node `i` points at), with DAMPING
 * and no weight, as networkx's `pagerank(G, alpha=0.85)`:
 * - the vector `x` starts at 1/n for every node;
 * - each iteration builds `next`: every node gets `(1 - DAMPING) / n + DAMPING * D / n`, where `D` is
 *   the sum of `x` over the nodes with no out-edge (dangling: their rank is spread over every node);
 *   then each node `i` with out-edges, in index order, adds `DAMPING * x[i] / out[i].length` to each
 *   node of `out[i]`, in that order;
 * - it stops after the first iteration whose L1 change (the sum over `i`, in index order, of
 *   `|next[i] - x[i]|`) is below TOLERANCE, or after MAX_ITERATIONS, and returns that `next`.
 * Since DAMPING contracts the change, every value is then within 6e-12 of the fixed point. `[]` for
 * n = 0.
 */
// SEAT
export function pageRank(_out: readonly (readonly number[])[]): number[] {
  throw new Error('SEAT: pageRank (G1a, BMO-215)');
}

/**
 * Exact betweenness of the graph `out` (n = out.length), unweighted and directed, as networkx's
 * `betweenness_centrality(G, normalized=True)`: for each node `v`, the sum over ordered pairs `(s, t)`
 * of distinct nodes other than `v` of the share of the shortest `s -> t` paths that pass through `v`,
 * times `1 / ((n - 1)(n - 2))`; every value is 0 when n <= 2. Brandes' algorithm: one breadth-first
 * search per source in index order, each node's out-edges in `out` order. Each search resets only the
 * entries it touched, so the cost follows what each source reaches, not n². `[]` for n = 0.
 */
// SEAT
export function betweenness(_out: readonly (readonly number[])[]): number[] {
  throw new Error('SEAT: betweenness (G1a, BMO-215)');
}

/**
 * A PageRank or betweenness value as centrality compares and writes it: rounded to 6 significant digits,
 * `Number(value.toPrecision(6))`. Two values with the same shown number are a tie.
 */
// SEAT
export function shown(_value: number): number {
  throw new Error('SEAT: shown (G1a, BMO-215)');
}

/**
 * centrality: one finding per node that takes a place in any of its graph's four lists.
 *
 * The graphs are `moduleGraph(index)` and `functionGraph(index)` of `indexGraph(payload)`. Each node of
 * a graph of n nodes has four values:
 * - pagerank, `pageRank(out)[i]`, and betweenness, `betweenness(out)[i]`, each compared and written as
 *   its `shown` number;
 * - in-degree (how many nodes have an edge to it) and out-degree (`out[i].length`), exact integers.
 * A value's rank is 1 plus the number of the graph's nodes whose value (shown, for the first two) is
 * greater: equal values share a rank.
 *
 * Each graph has four lists, each keeping at most `top` nodes:
 * - pagerank: the nodes with in-degree 1 or more (with none, PageRank is only the base score);
 * - betweenness: the nodes whose shown betweenness is above 0;
 * - in-degree and out-degree: the nodes whose value is 1 or more.
 * Each list is ordered by value (shown, for the first two) descending, then the finding's file
 * (code-unit order), start row and start column (`locate`: `nameRange ?? range`), then id. A node with
 * no readable location takes no place in a list; its values still count in every rank and in n. `top`
 * 0 or less keeps nothing.
 *
 * Each node in at least one of its graph's lists gives one finding at it (`findingAt`), `nodeIds` the
 * node alone, severity the config's. Message:
 * `<what>: pagerank <p>[ (#<r>)], betweenness <b>[ (#<r>)], in-degree <i>[ (#<r>)], out-degree <o>[ (#<r>)] (<n> <kind>)`.
 * - `<what>` is `module <file>` for a MODULE (the finding's file), `function <name>` for a METHOD and
 *   `class <name>` for a TYPE_DECL (`displayName`).
 * - Each value is written as JavaScript's `String` writes its number (shown, for the first two).
 * - ` (#<r>)` follows a value only when that value is not 0.
 * - `<kind>` is `modules` for the module graph and `functions and classes` for the function graph.
 * Findings in `compareFindings` order.
 *
 * Skipped: `{ CALLS: <functionGraph's tally>, IMPORTS: <moduleGraph's tally> }`: every call and import
 * that gave no edge (unresolved, external, ambiguous, dynamic, no definer, a call outside any function,
 * a call through a variable), so a ranking over a partial graph never reads as complete. A call to its
 * own function and an import of its own module give no edge and are not counted: nothing is missing.
 */
// SEAT
export function centrality(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: centrality (G1a, BMO-215)');
}
