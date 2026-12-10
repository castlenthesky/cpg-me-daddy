/**
 * community (G1b, BMO-216; controller decisions 355c, 355f): the communities of the module graph and of
 * the function graph (projection.ts), found by `louvain` (louvain.ts), computed on read and stored nowhere
 * (COMMUNITY and MEMBER_OF stay reserved). Expected values come from networkx and from a reference written
 * from this doc comment, never from this code.
 */
import type { GraphNode, GraphPayload } from '@cpg/model';
import { callsInFunctionsCoverage, withCoverage } from './coverage';
import type { CallCoverage } from './coverage';
import {
  compareFindings,
  compareStrings,
  displayName,
  fileOf,
  findingAt,
  indexGraph,
  locate,
  uniqueOfType,
} from './graph';
import type { GraphIndex } from './graph';
import { louvain } from './louvain';
import { functionGraph, moduleGraph } from './projection';
import type { Projection } from './projection';
import type { AnalyzeConfig, Finding, FindingSeverity, RuleOutcome } from './types';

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
 * `D`. A `D` other than `.` is written as its name (schema version 15, ND-17): the least `data.name`
 * (`compareStrings`) of the PACKAGEs a DECLARES_PACKAGE edge reaches from a MANIFEST whose `data.root` is
 * `D`, else `D` itself. The packages are ordered by count descending, then by the written name, then by
 * `D` (`compareStrings`), and the first 3 are written.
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
 * - Function-graph findings (only when `functions` is true) also end with `; calls in functions: <seen>
 *   of <total> resolved (<share>), <external> external (<share>)` (or `; calls in functions: none` when
 *   total is 0) and carry `coverage: { seen, total, unit: 'calls in functions' }` (BMO-224, decisions 372
 *   and 392); module-graph findings carry neither.
 *
 * For example, a.py and b.py importing each other and nothing else: `community 1 of 1 (modules): 2
 * modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: a.py 1, b.py 1`.
 *
 * Findings in `compareFindings` order.
 *
 * **Barrels (re-export-only, BMO-225; decisions 374, 397).** A module-graph MODULE that DECLARES at
 * least one node, every one an IMPORT, and that no CALL's first IN_SCOPE edge reaches. It is left out
 * with every edge to or from it, whatever `foundation` is. Counted under IMPORTS as `re-export-only`,
 * one per barrel.
 *
 * **Importers.** A module's importers are the distinct non-barrel modules with an edge to it in the
 * module graph.
 *
 * **Shared foundations (BMO-225).** A non-barrel module whose importers number strictly more than
 * `foundation` (`analyze.rules.community.foundation`, default 30; 0 or less turns it off). Foundations
 * are decided once, on the module graph with barrels left out. They are removed with their edges before
 * Louvain, so degree, `inside` and `touching` are all on the reduced graph. Only the module graph is
 * affected; the function graph is unaffected.
 *
 * **Foundations finding.** One per module graph that has at least one foundation, ruleId `community`,
 * severity the config's, carrying no `coverage`. Foundations are ordered by importers descending, then
 * node index, and the first `members` are shown. The finding is anchored at the first foundation in
 * that order, over all foundations, that has a location (`locate`). Its `nodeIds` are the anchor, then
 * the other shown foundations in order. `top` never limits it. When no foundation has a location there
 * is no finding, and IMPORTS `unlocated` goes up by 1. Message:
 *
 * `community shared foundations (modules): <n> module[s] imported by more than <t> module[s] each, left
 * out of the communities; top by importers: <file1> <in1>, <file2> <in2>, ...[ and <x> more]`
 *
 * Singular `module` when the number is 1, for both `<n>` and `<t>`.
 *
 * **Skipped.** `{ IMPORTS: ... }`, and `CALLS: ...` too when `functions` is true:
 * - each is its graph's projection tally (moduleGraph's IMPORTS, functionGraph's CALLS: the same counts as
 *   centrality's for the same payload: every import and call that gave no edge, by reason),
 * - under IMPORTS, `re-export-only`: one per barrel left out,
 * - plus `singleton`: the graph's nodes in a community of one (foundations and barrels are not counted
 *   as `singleton`),
 * - plus `unlocated`: the graph's communities of 2 or more with no located member, whatever `top` is,
 *   plus 1 under IMPORTS when there are foundations and none has a location.
 * A key appears only with a count of 1 or more, as in every tally; an edge type with nothing counted is
 * `{}`.
 */
// REAL
export function community(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const { severity, top, members, functions, foundation } = config.rules.community;
  const index = indexGraph(payload);
  const dirs = manifestDirs(index);
  const names = packageNames(index, payload);
  const settings = { severity, top, members, dirs, names };
  const full = moduleGraph(index);
  const barrels = findBarrels(index, full);
  const foundations = findFoundations(full, barrels, foundation);
  const excluded = new Set<number>(barrels);
  for (const entry of foundations) excluded.add(entry.index);
  const reduced = reduceProjection(full, excluded);
  const moduleResult = graphCommunities(reduced, 'modules', settings, undefined);
  const foundationResult = foundationsOutcome(full, foundations, foundation, settings);
  const importsSkipped: Record<string, number> = {
    ...full.skipped.IMPORTS,
    ...moduleResult.counts,
  };
  if (barrels.size >= 1) importsSkipped['re-export-only'] = barrels.size;
  if (foundationResult.unlocated) {
    const existing = Object.hasOwn(importsSkipped, 'unlocated')
      ? present(importsSkipped['unlocated'])
      : 0;
    importsSkipped['unlocated'] = existing + 1;
  }
  const skipped: Record<'CALLS' | 'IMPORTS', Record<string, number>> = {
    CALLS: {},
    IMPORTS: importsSkipped,
  };
  const findings = [...moduleResult.findings];
  if (foundationResult.finding !== undefined) findings.push(foundationResult.finding);
  if (functions) {
    const graph = functionGraph(index);
    const result = graphCommunities(
      graph,
      'functions and classes',
      settings,
      callsInFunctionsCoverage(index),
    );
    findings.push(...result.findings);
    skipped.CALLS = { ...graph.skipped.CALLS, ...result.counts };
  }
  return {
    findings: findings.toSorted(compareFindings),
    skipped: functions ? skipped : { IMPORTS: skipped.IMPORTS },
  };
}

const MANIFESTS = ['/pyproject.toml', '/setup.py', '/package.json'];

interface Settings {
  readonly severity: FindingSeverity;
  readonly top: number;
  readonly members: number;
  readonly dirs: ReadonlySet<string>;
  readonly names: ReadonlyMap<string, string>;
}

/** Each MANIFEST root to the least name of the PACKAGEs it DECLARES (schema version 15, ND-17). */
function packageNames(index: GraphIndex, payload: GraphPayload): Map<string, string> {
  const names = new Map<string, string>();
  for (const edge of payload.edges) {
    if (edge.type !== 'DECLARES_PACKAGE') continue;
    const root = index.node(edge.source)?.data?.['root'];
    const name = index.node(edge.target)?.data?.['name'];
    if (typeof root !== 'string' || typeof name !== 'string') continue;
    const held = names.get(root);
    if (held === undefined || compareStrings(name, held) < 0) names.set(root, name);
  }
  return names;
}

/** The directories holding a manifest (a FILE node whose path ends in one), root manifests left out. */
function manifestDirs(index: GraphIndex): Set<string> {
  const dirs = new Set<string>();
  for (const file of uniqueOfType(index, 'FILE')) {
    const path = file.data?.['path'];
    if (typeof path !== 'string') continue;
    const name = MANIFESTS.find((m) => path.endsWith(m));
    if (name !== undefined) dirs.add(path.slice(0, path.length - name.length));
  }
  return dirs;
}

/** The longest manifest directory above `file`, else `.`. */
function packageOf(file: string | undefined, dirs: ReadonlySet<string>): string {
  if (file === undefined) return '.';
  for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) {
    const dir = file.slice(0, cut);
    if (dirs.has(dir)) return dir;
  }
  return '.';
}

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new RangeError('value missing');
  return value;
}

interface FoundationEntry {
  readonly index: number;
  readonly importers: number;
}

/** Node indices in `full` whose MODULE declares only IMPORTs and has no module-level CALL. */
function findBarrels(index: GraphIndex, full: Projection): Set<number> {
  const callScopes = new Set<string>();
  for (const call of uniqueOfType(index, 'CALL')) {
    const scope = index.out('IN_SCOPE', call.id)[0];
    if (scope !== undefined) callScopes.add(scope.target);
  }
  const barrels = new Set<number>();
  for (const [i, node] of full.nodes.entries()) {
    if (callScopes.has(node.id)) continue;
    const declared = index.out('DECLARES', node.id);
    if (
      declared.length > 0 &&
      declared.every((edge) => index.node(edge.target)?.type === 'IMPORT')
    ) {
      barrels.add(i);
    }
  }
  return barrels;
}

/** Non-barrel modules with strictly more than `threshold` distinct non-barrel importers, decided once. */
function findFoundations(
  full: Projection,
  barrels: ReadonlySet<number>,
  threshold: number,
): FoundationEntry[] {
  if (threshold <= 0) return [];
  const importers = Array.from<number>({ length: full.nodes.length }).fill(0);
  for (const [i, targets] of full.out.entries()) {
    if (barrels.has(i)) continue;
    for (const j of targets) {
      importers[j] = present(importers[j]) + 1;
    }
  }
  const found: FoundationEntry[] = [];
  for (const [j, count] of importers.entries()) {
    if (!barrels.has(j) && count > threshold) {
      found.push({ index: j, importers: count });
    }
  }
  return found;
}

/** `full` without `excluded` nodes and every edge touching them, keeping relative id order. */
function reduceProjection(full: Projection, excluded: ReadonlySet<number>): Projection {
  if (excluded.size === 0) return full;
  const remap = new Map<number, number>();
  const nodes: GraphNode[] = [];
  for (const [i, node] of full.nodes.entries()) {
    if (excluded.has(i)) continue;
    remap.set(i, nodes.length);
    nodes.push(node);
  }
  const out: number[][] = [];
  for (const [i, targets] of full.out.entries()) {
    if (excluded.has(i)) continue;
    const row: number[] = [];
    for (const j of targets) {
      const mapped = remap.get(j);
      if (mapped !== undefined) row.push(mapped);
    }
    out.push(row);
  }
  return { nodes, out, skipped: full.skipped };
}

/** Singular `module` when `count` is 1, else `modules`. */
function moduleWord(count: number): string {
  return count === 1 ? 'module' : 'modules';
}

/** The one shared-foundations finding, or `unlocated: true` when none of the foundations has a location. */
function foundationsOutcome(
  full: Projection,
  foundations: readonly FoundationEntry[],
  threshold: number,
  settings: Pick<Settings, 'severity' | 'members'>,
): { finding: Finding | undefined; unlocated: boolean } {
  if (foundations.length === 0) return { finding: undefined, unlocated: false };
  const ordered = foundations.toSorted((a, b) => b.importers - a.importers || a.index - b.index);
  const anchor = ordered.find((entry) => locate(present(full.nodes[entry.index])) !== undefined);
  if (anchor === undefined) return { finding: undefined, unlocated: true };
  const shown = ordered.slice(0, settings.members);
  const more = ordered.length - shown.length;
  const topList = shown
    .map((entry) => {
      const node = present(full.nodes[entry.index]);
      const name = fileOf(node) ?? displayName(node);
      return `${name} ${String(entry.importers)}`;
    })
    .join(', ');
  const suffix = more > 0 ? ` and ${String(more)} more` : '';
  const message =
    `community shared foundations (modules): ${String(ordered.length)} ${moduleWord(ordered.length)} ` +
    `imported by more than ${String(threshold)} ${moduleWord(threshold)} each, ` +
    `left out of the communities; top by importers: ${topList}${suffix}`;
  const counted = shown
    .filter((entry) => entry.index !== anchor.index)
    .map((entry) => present(full.nodes[entry.index]).id);
  const finding = findingAt(
    present(full.nodes[anchor.index]),
    { ruleId: 'community', severity: settings.severity },
    message,
    counted,
  );
  return { finding, unlocated: false };
}

function graphCommunities(
  graph: Projection,
  kind: string,
  settings: Settings,
  coverage: CallCoverage | undefined,
): { findings: Finding[]; counts: Record<string, number> } {
  const n = graph.nodes.length;
  const neighbours = Array.from({ length: n }, () => new Set<number>());
  for (const [i, targets] of graph.out.entries()) {
    for (const j of targets) {
      present(neighbours[i]).add(j);
      present(neighbours[j]).add(i);
    }
  }
  const labels = louvain(graph);
  const groups = new Map<number, number[]>();
  for (const [i, label] of labels.entries()) {
    const group = groups.get(label);
    if (group === undefined) groups.set(label, [i]);
    else group.push(i);
  }
  const counts: Record<string, number> = {};
  const ranked: number[][] = [];
  let singleton = 0;
  for (const group of groups.values()) {
    if (group.length >= 2) ranked.push(group);
    else singleton += 1;
  }
  ranked.sort((a, b) => b.length - a.length || present(a[0]) - present(b[0]));
  const findings: Finding[] = [];
  let unlocated = 0;
  for (const [position, group] of ranked.entries()) {
    const degree = (i: number): number => present(neighbours[i]).size;
    const order = group.toSorted((a, b) => degree(b) - degree(a) || a - b);
    const anchor = order.find((i) => locate(present(graph.nodes[i])) !== undefined);
    if (anchor === undefined) {
      unlocated += 1;
      continue;
    }
    if (findings.length >= settings.top) continue;
    const shown = order.slice(0, settings.members);
    let inside = 0;
    let degreeSum = 0;
    for (const i of group) {
      degreeSum += degree(i);
      for (const j of present(neighbours[i])) {
        if (j > i && labels[j] === labels[i]) inside += 1;
      }
    }
    const touching = degreeSum - inside;
    const cohesion = Number((inside / touching).toPrecision(3));
    const message =
      `community ${String(position + 1)} of ${String(ranked.length)} (${kind}): ` +
      `${String(group.length)} ${kind}, cohesion ${String(cohesion)} ` +
      `(${String(inside)} of ${String(touching)} edges inside); ` +
      `packages ${packages(graph, order, settings)}; top members by degree: ` +
      shown
        .map((i) => {
          const node = present(graph.nodes[i]);
          const name =
            node.type === 'MODULE' ? (fileOf(node) ?? displayName(node)) : displayName(node);
          return `${name} ${String(degree(i))}`;
        })
        .join(', ');
    const counted = shown.filter((i) => i !== anchor).map((i) => present(graph.nodes[i]).id);
    const finding = findingAt(
      present(graph.nodes[anchor]),
      { ruleId: 'community', severity: settings.severity },
      message,
      counted,
    );
    if (finding !== undefined) {
      findings.push(coverage === undefined ? finding : withCoverage(finding, coverage));
    }
  }
  if (singleton >= 1) counts['singleton'] = singleton;
  if (unlocated >= 1) counts['unlocated'] = unlocated;
  return { findings, counts };
}

/** `D1 n1, D2 n2, D3 n3[ and x more]` over all members. */
function packages(
  graph: Projection,
  members: readonly number[],
  { dirs, names }: Pick<Settings, 'dirs' | 'names'>,
): string {
  const count = new Map<string, number>();
  for (const i of members) {
    const dir = packageOf(fileOf(present(graph.nodes[i])), dirs);
    count.set(dir, (count.get(dir) ?? 0) + 1);
  }
  const label = (dir: string): string => (dir === '.' ? dir : (names.get(dir) ?? dir));
  const list = [...count]
    .map(([dir, c]) => [label(dir), dir, c] as const)
    .toSorted((a, b) => b[2] - a[2] || compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]));
  const text = list
    .slice(0, 3)
    .map(([name, , c]) => `${name} ${String(c)}`)
    .join(', ');
  return list.length > 3 ? `${text} and ${String(list.length - 3)} more` : text;
}
