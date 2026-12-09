/**
 * A deterministic Louvain over a Projection read as undirected (G1b, BMO-216; controller decisions 355c,
 * 355f): the same graph gives the same communities on every run and every store, because every choice is
 * fixed by node index (the projection's id order), every gain is an exact integer, and a tie never depends
 * on a float. Not Leiden (decision 355f): its refinement is randomized, and networkx 3.4.2 has none to
 * check against. Expected values come from networkx (`community.modularity`, `louvain_communities`) and
 * from a reference written from these doc comments, never from this code.
 */
import type { Projection } from './projection';

/**
 * The communities of `graph`, read as undirected: one community index per node index (`result[i]` for
 * node `i`), numbered `0, 1, ...` in the order of each community's smallest node index, so `result[0]` is
 * 0. `[]` for a graph of no node.
 *
 * **The undirected graph.** Nodes `0 .. N-1` (N = `graph.nodes.length`). The pair `i < j` weighs
 * `w(i,j) = [j ∈ out[i]] + [i ∈ out[j]]`: 1, or 2 for a mutual pair (each import or call direction counts
 * once). At level 0 no node has a self weight.
 *
 * **Each level** has nodes `0 .. N-1`, symmetric integer weights `w` and self weights `s`. A node's degree
 * is `k_i = Σ_j w(i,j) + 2·s(i)`, and `2m = Σ_i k_i`. When `2m` is 0 (no edge), every node is its own
 * community and the levels stop.
 *
 * **Local moving.** Every node starts alone: community `c` holds node `c`. A pass visits `i = 0 .. N-1` in
 * that order. Each visit takes `i` out of its community, then computes, for its own community and for each
 * community holding a neighbour `j ≠ i` with `w(i,j) > 0`:
 * `gain(c) = k_{i,c}·2m − tot_c·k_i`, where `k_{i,c}` is the weight from `i` to `c`'s other nodes (its self
 * weight is not counted) and `tot_c` is `c`'s degree sum without `i`. The gains are exact integers (this is
 * the modularity gain times `2m²`). `i` stays in its own community unless another community's gain is
 * strictly greater; among equal greatest gains of other communities, the lowest community index wins. `i`
 * then joins the chosen community. A pass in which no node moved ends local moving.
 *
 * **Levels.** When local moving moved no node at this level, the levels stop. Otherwise the communities
 * become the next level's nodes, numbered in the order of their lowest node at this level, with
 * `w'(a,b) = Σ w(i,j)` over `i ∈ a`, `j ∈ b` for `a ≠ b`, and `s'(a) = Σ_{i ∈ a} s(i) + Σ w(i,j)` over the
 * pairs `i < j` inside `a`; then the next level runs. Each level-0 node belongs to the community its
 * last level's node ended in.
 *
 * **The split.** Then each community is split into its connected parts, in the level-0 graph restricted to
 * its members (two members are joined when `w(i,j) > 0`), so no community is two disconnected pieces. The
 * final numbering is by each part's smallest node index.
 */
// SEAT
export function louvain(_graph: Projection): readonly number[] {
  throw new Error('SEAT: louvain (G1b, BMO-216)');
}

/**
 * The modularity of `labels` (a community label per node index, any integers: equal labels are one
 * community) over `graph` read as louvain reads it: the same weights `w(i,j)` (1, or 2 for a mutual
 * pair). With `m = Σ_{i<j} w(i,j)`, `L_c` the weight of the pairs with both ends in `c` and `d_c` the sum
 * of its nodes' degrees `k_i = Σ_j w(i,j)`:
 * `Q = Σ_c [L_c/m − (d_c/2m)²]`, networkx's `community.modularity(G, parts, weight='weight')` on the
 * weighted undirected graph. 0 for a graph with no edge (`m` = 0), where networkx has no answer. The
 * yggdrasil end proof (decision 355f, gate c) reads it.
 */
// SEAT
export function modularity(_graph: Projection, _labels: readonly number[]): number {
  throw new Error('SEAT: modularity (G1b, BMO-216)');
}
