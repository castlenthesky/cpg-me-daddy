/**
 * The communities the graph view draws: which modules group together by how much they use each other, over
 * the whole graph and inside each package. Computed on read and stored nowhere. The `community` rule's
 * findings are from other partitions: modules by imports alone, and functions apart, both unweighted.
 */
import { compareCodeUnits } from '@cpg/model';
import type { CommunityMap, CommunityPartition, GraphPayload, ModuleCommunity } from '@cpg/model';
import { findBarrels, findFoundations, manifestDirs, packageNames, packageOf } from './community';
import { displayName, fileOf, indexGraph, present, uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import { louvainWeighted, modularityWeighted } from './louvain';
import { functionGraph, moduleGraph } from './projection';
import type { CommunitySettings } from './types';

/** A partition below this is no better than noise (Newman's usual floor), so its groups are not given. */
const CLEAR_MODULARITY = 0.3;

/** A package with fewer modules gets no partition of its own. */
const MIN_PACKAGE_MODULES = 8;

/**
 * **Modules.** Every MODULE in id order, but the re-export-only barrels. A shared foundation (more importers
 * than `foundation`, as the community rule decides) is a module with no link: it would tie everything together.
 *
 * **Links.** A pair weighs its import directions (0 to 2), plus `damped(calls)`, plus `damped(bases)`.
 * `calls` is the distinct pairs of functions and classes across the two files where one calls the other or
 * uses it as a value (`functionGraph`), `bases` the INHERITS_FROM edges across them. `damped(n)` is n's length in bits (0, 1, 2, 2, 3, ...), so one chatty pair
 * does not outweigh many ties, and every weight is an integer.
 *
 * **Partitions.** The whole graph, then each package of 8 or more modules when there is more than one package,
 * by the links with both ends in it. Communities have 2 or more members, largest first, then by first member.
 */
// REAL
export function communityMap(
  payload: GraphPayload,
  { foundation }: Pick<CommunitySettings, 'foundation'>,
): CommunityMap {
  const index = indexGraph(payload);
  const full = moduleGraph(index);
  const barrels = findBarrels(index, full);
  const shared = new Set(findFoundations(full, barrels, foundation).map((entry) => entry.index));
  const kept = [...full.nodes.keys()].filter((i) => !barrels.has(i));
  const position = new Map(kept.map((i, at) => [i, at]));
  const nodes = kept.map((i) => present(full.nodes[i]));
  const files = nodes.map((node) => fileOf(node));

  const byFile = new Map<string, number>();
  for (const [at, file] of files.entries()) {
    if (file !== undefined && !shared.has(present(kept[at]))) byFile.set(file, at);
  }
  const imports = new Map<string, number>();
  for (const [i, targets] of full.out.entries()) {
    if (shared.has(i)) continue;
    for (const j of targets) {
      if (!shared.has(j)) count(imports, position.get(i), position.get(j));
    }
  }
  const graph = nodes.map(() => new Map<number, number>());
  for (const [key, n] of imports) addWeight(graph, key, n);
  for (const [key, n] of callPairs(index, byFile)) addWeight(graph, key, damped(n));
  for (const [key, n] of basePairs(index, byFile)) addWeight(graph, key, damped(n));

  const dirs = manifestDirs(index);
  const names = packageNames(index, payload);
  const dirOf = files.map((file) => packageOf(file, dirs));
  const packageDirs = [...new Set(dirOf)].toSorted(compareCodeUnits);
  const label = nodes.map((node, at) => shortPath(files[at] ?? displayName(node)));
  const everyone = [...nodes.keys()];
  const partitions = [partitionOf(null, everyone, graph, label)];
  if (packageDirs.length > 1) {
    for (const [scope, dir] of packageDirs.entries()) {
      const members = everyone.filter((at) => dirOf[at] === dir);
      if (members.length >= MIN_PACKAGE_MODULES) {
        partitions.push(partitionOf(scope, members, graph, label));
      }
    }
  }
  return {
    modules: nodes.map((node, at) => ({
      id: node.id,
      package: packageDirs.indexOf(present(dirOf[at])),
    })),
    packages: packageDirs.map((dir) => (dir === '.' ? '(root)' : (names.get(dir) ?? dir))),
    links: graph.flatMap((row, a) =>
      [...row]
        .filter(([b]) => a < b)
        .toSorted(([x], [y]) => x - y)
        .map(([b, weight]) => [a, b, weight] as const),
    ),
    partitions,
  };
}

/** `n`'s length in bits. */
function damped(n: number): number {
  return 32 - Math.clz32(n);
}

/** One more for the unordered pair; nothing for a pair with itself or with a module left out. */
function count(pairs: Map<string, number>, a: number | undefined, b: number | undefined): void {
  if (a === undefined || b === undefined || a === b) return;
  const key = a < b ? `${String(a)},${String(b)}` : `${String(b)},${String(a)}`;
  pairs.set(key, (pairs.get(key) ?? 0) + 1);
}

function addWeight(graph: readonly Map<number, number>[], key: string, weight: number): void {
  const [a = 0, b = 0] = key.split(',').map(Number);
  present(graph[a]).set(b, (present(graph[a]).get(b) ?? 0) + weight);
  present(graph[b]).set(a, (present(graph[b]).get(a) ?? 0) + weight);
}

function callPairs(index: GraphIndex, byFile: ReadonlyMap<string, number>): Map<string, number> {
  const calls = functionGraph(index);
  const moduleOf = calls.nodes.map((node) => byFile.get(fileOf(node) ?? ''));
  const pairs = new Map<string, number>();
  for (const [i, targets] of calls.out.entries()) {
    for (const j of targets) count(pairs, moduleOf[i], moduleOf[j]);
  }
  return pairs;
}

function basePairs(index: GraphIndex, byFile: ReadonlyMap<string, number>): Map<string, number> {
  const pairs = new Map<string, number>();
  for (const type of uniqueOfType(index, 'TYPE_DECL')) {
    const from = byFile.get(fileOf(type) ?? '');
    for (const edge of index.out('INHERITS_FROM', type.id)) {
      for (const base of index.definers(edge.target)) {
        count(pairs, from, byFile.get(fileOf(base) ?? ''));
      }
    }
  }
  return pairs;
}

/** The file and the folder that says whose it is: `packages/engine/src/engine.ts` is `engine/engine.ts`. */
function shortPath(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== 'src')
    .slice(-2)
    .join('/');
}

function partitionOf(
  scope: number | null,
  members: readonly number[],
  graph: readonly ReadonlyMap<number, number>[],
  label: readonly string[],
): CommunityPartition {
  const local = new Map(members.map((at, i) => [at, i]));
  const inner = members.map((at) => {
    const row = new Map<number, number>();
    for (const [other, weight] of present(graph[at])) {
      const i = local.get(other);
      if (i !== undefined) row.set(i, weight);
    }
    return row;
  });
  const labels = louvainWeighted(inner);
  const modularity = Number(modularityWeighted(inner, labels).toPrecision(3));
  if (modularity < CLEAR_MODULARITY) return { scope, modularity, communities: [] };

  const groups = new Map<number, number[]>();
  for (const [i, group] of labels.entries()) {
    const held = groups.get(group);
    if (held === undefined) groups.set(group, [i]);
    else held.push(i);
  }
  const communities = [...groups.values()]
    .filter((group) => group.length > 1)
    .toSorted((a, b) => b.length - a.length || present(a[0]) - present(b[0]))
    .map((group): ModuleCommunity => {
      const own = new Set(group);
      let ends = 0;
      let insideEnds = 0;
      for (const i of group) {
        for (const j of present(inner[i]).keys()) {
          ends += 1;
          if (own.has(j)) insideEnds += 1;
        }
      }
      const inside = insideEnds / 2;
      const hub = group.reduce((best, i) =>
        present(inner[i]).size > present(inner[best]).size ? i : best,
      );
      return {
        label: present(label[present(members[hub])]),
        cohesion: Number((inside / (ends - inside)).toPrecision(3)),
        members: group.map((i) => present(members[i])),
      };
    });
  return { scope, modularity, communities };
}
