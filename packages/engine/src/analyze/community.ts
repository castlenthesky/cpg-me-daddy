/**
 * community (G1b, BMO-216; controller decisions 355c, 355f): the communities of the module graph and of
 * the function graph (projection.ts), found by `louvain` (louvain.ts), computed on read and stored nowhere
 * (COMMUNITY and MEMBER_OF stay reserved). Expected values come from networkx and from a reference written
 * from this doc comment, never from this code.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * community: one finding per listed community of the module graph and of the function graph.
 *
 * **Graphs.** `moduleGraph(index)` always, and `functionGraph(index)` only when `functions` is true, of
 * `index = indexGraph(payload)`. When `functions` is false the function graph is not read: no function
 * row and no CALLS tally. Each graph is read as louvain reads it: undirected, a pair joined when either
 * node has an edge to the other.
 *
 * **Communities.** `louvain(graph)`'s groups of 2 or more members. A community of one is never listed;
 * its node is counted (`singleton`, below). Each graph's communities are ordered by size descending, then
 * by smallest member node index; `r` is a community's rank in that order (1-based) and `K` the number of
 * communities of 2 or more in that graph.
 *
 * **Members.** A member's degree is its number of distinct neighbours in the undirected graph (a mutual
 * pair is one neighbour). Members are ordered by degree descending, then node index; the first `members`
 * of that order are shown.
 *
 * **Cohesion.** `inside` is the number of undirected pairs with both ends in the community, `touching` the
 * number with at least one end in it (pairs, not weights: a mutual pair is one). Cohesion, the share of
 * the edges touching the community that stay inside it, is `Number((inside / touching).toPrecision(3))`.
 *
 * **Packages.** A member's package is the longest directory `D` such that the payload holds a FILE node
 * whose `data.path` is `D + '/pyproject.toml'`, `D + '/setup.py'` or `D + '/package.json'`, and the
 * member's file (`fileOf`: its `data.file`) starts with `D + '/'`. A manifest at the root (`pyproject.toml`
 * and so on) gives `.`, as no manifest does, and so does a member with no file. Members are counted per
 * package; the packages are ordered by count descending, then by `D` (`compareStrings`), and the first 3
 * are written.
 *
 * **Anchor.** The first member in member order (over all members, not only the shown ones) with a location
 * (`locate`). The finding is `findingAt(anchor, ...)`, its `nodeIds` the anchor, then the other shown
 * members in member order. A community with no located member is not listed: it takes no place among the
 * `top`, and still counts in `r` and `K`.
 *
 * **Listing.** The first `top` communities of each graph, in rank order, that have a located member, are
 * listed; `top` 0 or less lists none. Each gives one finding, severity the config's, message:
 *
 * `community <r> of <K> (<kind>): <size> <kind>, cohesion <c> (<inside> of <touching> edges inside);
 * packages <D1> <n1>, <D2> <n2>, <D3> <n3>[ and <x> more]; top members by degree: <name1> <deg1>,
 * <name2> <deg2>, ...`
 *
 * - `<kind>` is `modules` for the module graph and `functions and classes` for the function graph.
 * - `<c>` is the cohesion as JavaScript's `String` writes its number (`0.667`, `1`).
 * - The packages are those of all members, `, ` between them, fewer when there are fewer; ` and <x> more`
 *   follows the third when `x` more packages hold members.
 * - The members are the shown ones, `, ` between them. A module is named by its file (`fileOf`, else
 *   `displayName`); a function or class by `displayName`. `<deg>` is the member's degree.
 * - Every number is written as JavaScript's `String` writes it.
 *
 * For example, a.py and b.py importing each other and nothing else: `community 1 of 1 (modules): 2
 * modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: a.py 1, b.py 1`.
 *
 * Findings in `compareFindings` order.
 *
 * **Skipped.** `{ IMPORTS: ... }`, and `CALLS: ...` too when `functions` is true:
 * - each is its graph's projection tally (moduleGraph's IMPORTS, functionGraph's CALLS: the same counts as
 *   centrality's for the same payload: every import and call that gave no edge, by reason),
 * - plus `singleton`: the graph's nodes in a community of one,
 * - plus `unlocated`: the graph's communities of 2 or more with no located member, whatever `top` is.
 * A key appears only with a count of 1 or more, as in every tally; an edge type with nothing counted is
 * `{}`.
 */
// SEAT
export function community(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: community (G1b, BMO-216)');
}
