/**
 * centrality (G1a, BMO-215; controller decisions 355c, 355d): PageRank, betweenness, in-degree and
 * out-degree over the module and function graphs (projection.ts), computed on read and stored nowhere.
 * Expected values come from networkx (`pagerank(G, alpha=0.85)`, `betweenness_centrality(G,
 * normalized=True)`), never from this code.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { callersText, callsText, confidenceOf, withLow } from './confidence';
import { callsInFunctionsCoverage, coverageField } from './coverage';
import { compareFindings, displayName, findingAt, indexGraph, locate, present } from './graph';
import type { GraphIndex, Located } from './graph';
import { functionGraph, moduleGraph } from './projection';
import type { Projection } from './projection';
import type { AnalyzeConfig, Finding, FindingConfidence, RuleOutcome } from './types';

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
// REAL
export function pageRank(out: readonly (readonly number[])[]): number[] {
  const n = out.length;
  let x: number[] = Array.from<number>({ length: n }).fill(1 / n);
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    let dangling = 0;
    for (const [i, targets] of out.entries()) {
      if (targets.length === 0) dangling += at(x, i);
    }
    const next: number[] = Array.from<number>({ length: n }).fill(
      (1 - DAMPING) / n + (DAMPING * dangling) / n,
    );
    for (const [i, targets] of out.entries()) {
      const share = (DAMPING * at(x, i)) / targets.length;
      for (const j of targets) next[j] = at(next, j) + share;
    }
    let change = 0;
    for (const [i, value] of next.entries()) change += Math.abs(value - at(x, i));
    x = next;
    if (change < TOLERANCE) break;
  }
  return x;
}

/** `list[i]` for an `i` known to be in range. */
function at<T>(list: ArrayLike<T>, i: number): T {
  return present(list[i]);
}

/**
 * Exact betweenness of the graph `out` (n = out.length), unweighted and directed, as networkx's
 * `betweenness_centrality(G, normalized=True)`: for each node `v`, the sum over ordered pairs `(s, t)`
 * of distinct nodes other than `v` of the share of the shortest `s -> t` paths that pass through `v`,
 * times `1 / ((n - 1)(n - 2))`; every value is 0 when n <= 2. Brandes' algorithm: one breadth-first
 * search per source in index order, each node's out-edges in `out` order. Each search resets only the
 * entries it touched, so the cost follows what each source reaches, not n². `[]` for n = 0.
 */
// REAL
export function betweenness(out: readonly (readonly number[])[]): number[] {
  const n = out.length;
  if (n <= 2) return Array.from<number>({ length: n }).fill(0);
  // Every node's out-edges in one array: those of `v` are to[first[v]] up to to[first[v + 1] - 1].
  const first = new Int32Array(n + 1);
  for (const [v, targets] of out.entries()) first[v + 1] = first[v]! + targets.length;
  const to = new Int32Array(first[n]!);
  for (const [v, targets] of out.entries()) to.set(targets, first[v]);
  const result = new Float64Array(n);
  const dist = new Int32Array(n).fill(-1);
  const sigma = new Float64Array(n);
  const delta = new Float64Array(n);
  const order = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (first[s] === first[s + 1]) continue;
    let size = 0;
    dist[s] = 0;
    sigma[s] = 1;
    order[size++] = s;
    for (let head = 0; head < size; head++) {
      const v = order[head]!;
      const next = dist[v]! + 1;
      const paths = sigma[v]!;
      const end = first[v + 1]!;
      for (let e = first[v]!; e < end; e++) {
        const w = to[e]!;
        if (dist[w]! < 0) {
          dist[w] = next;
          order[size++] = w;
        }
        if (dist[w] === next) sigma[w]! += paths;
      }
    }
    for (let k = size - 1; k >= 0; k--) {
      const v = order[k]!;
      const next = dist[v]! + 1;
      const paths = sigma[v]!;
      const end = first[v + 1]!;
      let sum = 0;
      for (let e = first[v]!; e < end; e++) {
        const w = to[e]!;
        if (dist[w] === next) sum += (paths / sigma[w]!) * (1 + delta[w]!);
      }
      delta[v] = sum;
      if (v !== s) result[v]! += sum;
    }
    for (let k = 0; k < size; k++) {
      const v = order[k]!;
      dist[v] = -1;
      sigma[v] = 0;
      delta[v] = 0;
    }
  }
  const scale = 1 / ((n - 1) * (n - 2));
  return Array.from(result, (value) => value * scale);
}

/**
 * A PageRank or betweenness value as centrality compares and writes it: rounded to 6 significant digits,
 * `Number(value.toPrecision(6))`. Two values with the same shown number are a tie.
 */
// REAL
export function shown(value: number): number {
  return Number(value.toPrecision(6));
}

/**
 * centrality: one finding per node that takes a place in any of its graph's four lists.
 *
 * The graphs are `moduleGraph(index)` and `functionGraph(index)` of `indexGraph(payload)`. A graph's
 * LISTED nodes are all of the module graph's and the function graph's METHODs and TYPE_DECLs: a MODULE in
 * the function graph (its top-level code, 2026-12-22) shapes every value there but is never listed,
 * ranked or counted, since the module graph already reports it (and a second finding at it would share
 * its id). n is the number of listed nodes. Each node of a graph has four values:
 * - pagerank, `pageRank(out)[i]`, and betweenness, `betweenness(out)[i]`, each compared and written as
 *   its `shown` number;
 * - in-degree (how many nodes have an edge to it) and out-degree (`out[i].length`), exact integers.
 * A value's rank is 1 plus the number of the graph's listed nodes whose value (shown, for the first
 * two) is greater: equal values share a rank.
 *
 * Each graph has four lists, each keeping at most `top` listed nodes:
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
 * - Function-graph findings then say how far the two degrees can be trusted (confidence.ts; loop 14 decision
 *   657), in this order:
 *   - `callersText(callers, true)`, `callers` being the calls beyond the in-degree that could reach the node
 *     (a call of its own is no edge, so it adds nothing);
 *   - for a METHOD, `callsText` of its own calls, beside the out-degree less what rests only on `ambiguous`
 *     edges;
 *   - when some neighbours rest only on `ambiguous` edges (`Projection.possible`): `; <a> of its in-degree rest
 *     only on calls or uses with several possible targets`, `; <b> of its out-degree rest ..` or `; <a> of its
 *     in-degree and <b> of its out-degree rest ..`;
 *   - when either degree is low: `; pagerank and betweenness can be higher or lower`. They are no lower bounds:
 *     PageRank sums to 1, so an edge missing elsewhere makes a node read high.
 *   A degree that is low is written `in-degree at least <i>` or `out-degree at least <o>`, unless some of it
 *   rests only on `ambiguous` edges: that number may be too high as well as too low.
 * - They carry `coverage: { seen, total, unit: 'calls in functions' }` (BMO-224, decisions 372 and 392) and
 *   `confidence`, by `withLow` and the config's `minResolved`: `{ low, callers, calls, file, possible }`, with
 *   no `callers` for a constructor and no `calls` for a class. Module-graph findings carry neither, and their
 *   messages end at the bracket.
 * Findings in `compareFindings` order.
 *
 * Skipped: functionGraph's tallies (CALLS, and REFERENCES when it counts something) and `IMPORTS:
 * <moduleGraph's tally>`: every call, linked use and import that gave no edge (unresolved, external,
 * ambiguous, dynamic, no definer, one outside any function, a call through a variable), so a ranking over
 * a partial graph never reads as complete. A call to its own function and an import of its own module
 * give no edge and are not counted: nothing is missing.
 */
// REAL
export function centrality(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const { severity, top, minResolved } = config.rules.centrality;
  const index = indexGraph(payload);
  const modules = moduleGraph(index);
  const functions = functionGraph(index);
  const findings = [
    ...graphFindings(modules, 'modules', severity, top, undefined, () => true),
    ...graphFindings(
      functions,
      'functions and classes',
      severity,
      top,
      { index, minResolved },
      (node) => node.type !== 'MODULE',
    ),
  ];
  return {
    findings: findings.toSorted(compareFindings),
    skipped: { ...functions.skipped, IMPORTS: modules.skipped.IMPORTS ?? {} },
  };
}

interface Entry {
  readonly i: number;
  readonly node: GraphNode;
  readonly loc: Located;
}

/** value -> rank (1 + the number of strictly greater values), from one sort. */
function rankTable(values: readonly number[]): Map<number, number> {
  const table = new Map<number, number>();
  const sorted = values.toSorted((a, b) => b - a);
  for (const [position, value] of sorted.entries()) {
    if (!table.has(value)) table.set(value, position + 1);
  }
  return table;
}

/** What a function-graph row carries beside its message. */
type Beside = Required<Pick<Finding, 'coverage' | 'confidence'>>;

/** Every node's coverage and confidence: its degrees are `columns`' last two. */
function trustOf(
  graph: Projection,
  inDegree: readonly number[],
  { index, minResolved }: { readonly index: GraphIndex; readonly minResolved: number },
): (entry: Entry) => Beside {
  const { callers, calls, file } = confidenceOf(index);
  const coverage = coverageField(callsInFunctionsCoverage(index));
  const into = graph.nodes.map((node) => new Set([node.id]));
  for (const [i, targets] of graph.out.entries()) {
    for (const j of targets) at(into, j).add(at(graph.nodes, i).id);
  }
  return ({ i, node, loc }) => {
    const known = callers(node, at(inDegree, i), at(into, i));
    const possible = present(graph.possible);
    const surely = at(graph.out, i).length - at(possible.out, i);
    return {
      coverage,
      confidence: withLow(
        {
          ...(known === undefined ? {} : { callers: known }),
          ...(node.type === 'METHOD' ? { calls: calls(node.id, surely) } : {}),
          file: file(loc.file),
          possible: { in: at(possible.in, i), out: at(possible.out, i) },
        },
        minResolved,
      ),
    };
  };
}

/** What a function-graph row says after its bracket. */
function trustText({ low, callers, calls, possible }: FindingConfidence): string {
  const resting = [
    ...((possible?.in ?? 0) > 0 ? [`${String(possible?.in)} of its in-degree`] : []),
    ...((possible?.out ?? 0) > 0 ? [`${String(possible?.out)} of its out-degree`] : []),
  ];
  return [
    callersText(callers, true),
    calls === undefined ? '' : callsText(calls),
    resting.length === 0
      ? ''
      : `; ${resting.join(' and ')} rest only on calls or uses with several possible targets`,
    low.length === 0 ? '' : '; pagerank and betweenness can be higher or lower',
  ].join('');
}

function whatOf(node: GraphNode, loc: Located): string {
  if (node.type === 'MODULE') return `module ${loc.file}`;
  return node.type === 'TYPE_DECL' ? `class ${displayName(node)}` : `function ${displayName(node)}`;
}

function graphFindings(
  graph: Projection,
  kind: string,
  severity: 'error' | 'warning' | 'info',
  top: number,
  trusted: { readonly index: GraphIndex; readonly minResolved: number } | undefined,
  listed: (node: GraphNode) => boolean,
): Finding[] {
  if (top <= 0) return [];
  const listedAt = graph.nodes.flatMap((node, i) => (listed(node) ? [i] : []));
  const n = listedAt.length;
  const entries: Entry[] = [];
  for (const i of listedAt) {
    const node = present(graph.nodes[i]);
    const loc = locate(node);
    if (loc !== undefined) entries.push({ i, node, loc });
  }
  if (entries.length === 0) return [];
  const pagerank = pageRank(graph.out).map(shown);
  const between = betweenness(graph.out).map(shown);
  const inDegree = Array.from<number>({ length: graph.nodes.length }).fill(0);
  for (const targets of graph.out) {
    for (const j of targets) inDegree[j] = at(inDegree, j) + 1;
  }
  const outDegree = graph.out.map((targets) => targets.length);
  const columns = [pagerank, between, inDegree, outDegree] as const;
  const ranks = columns.map((values) => rankTable(listedAt.map((i) => at(values, i))));
  // Who may take a place in each list: pagerank and in-degree need in-degree 1 or more, betweenness a
  // shown value above 0, out-degree 1 or more.
  const eligible = [
    (i: number) => at(inDegree, i) >= 1,
    (i: number) => at(between, i) > 0,
    (i: number) => at(inDegree, i) >= 1,
    (i: number) => at(outDegree, i) >= 1,
  ];
  const kept = new Map<number, Entry>();
  for (const [column, values] of columns.entries()) {
    const list = entries
      .filter((entry) => at(eligible, column)(entry.i))
      .toSorted(
        (a, b) =>
          at(values, b.i) - at(values, a.i) ||
          compareCodeUnits(a.loc.file, b.loc.file) ||
          a.loc.range.startRow - b.loc.range.startRow ||
          a.loc.range.startColumn - b.loc.range.startColumn ||
          compareCodeUnits(a.node.id, b.node.id),
      )
      .slice(0, top);
    for (const entry of list) kept.set(entry.i, entry);
  }

  const trust = trusted === undefined ? undefined : trustOf(graph, inDegree, trusted);
  return [...kept.values()].map((entry) => {
    const beside = trust?.(entry);
    const { low = [], possible } = beside?.confidence ?? {};
    // A low degree some of which rests on a possible target alone may be too high as well as too low.
    const least = {
      'in-degree': low.includes('callers') && possible?.in === 0,
      'out-degree': low.includes('calls') && possible?.out === 0,
    };
    const parts = (['pagerank', 'betweenness', 'in-degree', 'out-degree'] as const).map(
      (label, column) => {
        const v = at(at(columns, column), entry.i);
        const r = v === 0 ? '' : ` (#${present(at(ranks, column).get(v))})`;
        const bound = (label === 'in-degree' || label === 'out-degree') && least[label];
        return `${label} ${bound ? 'at least ' : ''}${String(v)}${r}`;
      },
    );
    const text = beside === undefined ? '' : trustText(beside.confidence);
    const message = `${whatOf(entry.node, entry.loc)}: ${parts.join(', ')} (${n} ${kind})${text}`;
    const rule = { ruleId: 'centrality', severity } as const;
    return { ...present(findingAt(entry.node, rule, message, [])), ...beside };
  });
}
