// The reach search (pathBetween's doc, R0 to R3) and the impact view's rows (V1 to V7), shared by the
// MCP's path_between and `cpg impact`. Moved from apps/mcp/src/path.ts.

import type { GraphPayload } from '@cpg/model';
import { callIndexOf } from './calls';
import { frontierOf, unattributedCalls, unattributedImports } from './frontier';
import { fileNotReady, indexOf } from './graph-index';
import type { GraphIndex } from './graph-index';
import { cmp, isStale, parseRange, pathIndexOf, push, qualifiedName } from './path-index';
import type { PathIndex, PayloadNode } from './path-index';
import { DECLARATION, admittedRows, depthLimited, isAmbiguous, search, stepsOf } from './steps';
import type { PathLayer, Searched, Step } from './steps';
import { str } from '../util';

/** The language families no IMPORTS, LOADS, CALLS or INHERITS_FROM edge joins (I2, decision 359a). */
export const LANGUAGE_FAMILY: Readonly<Record<string, string>> = {
  python: 'python',
  typescript: 'script',
  tsx: 'script',
  javascript: 'script',
};

/** The families of the FILEs of `ids`' nodes (LANGUAGE_FAMILY; an unknown language is its own). */
export function familiesOf(
  index: PathIndex,
  files: GraphIndex['files'],
  ids: Iterable<string>,
): Set<string> {
  const families = new Set<string>();
  for (const id of ids) {
    const path = str(index.nodes.get(id)?.data?.['file']);
    const language = path === null ? undefined : files.get(path)?.language;
    if (typeof language === 'string') families.add(LANGUAGE_FAMILY[language] ?? language);
  }
  return families;
}

/** How many not-ready code FILEs hold a language of one of `families`. */
export function unreadableIn(files: GraphIndex['files'], families: ReadonlySet<string>): number {
  let count = 0;
  for (const entry of files.values()) {
    const { language } = entry;
    if (language === null || !fileNotReady(entry.status, language, entry.syntax_error !== null)) {
      continue;
    }
    if (families.has(LANGUAGE_FAMILY[language] ?? language)) count += 1;
  }
  return count;
}

/** R4: the MODULE of a Python package's __init__.py (decision 362). */
function isPackageInit(node: PayloadNode | undefined): boolean {
  const file = str(node?.data?.['file']);
  return (
    node?.type === 'MODULE' &&
    file !== null &&
    (file === '__init__.py' || file.endsWith('/__init__.py'))
  );
}

const SEED_LABELS: ReadonlySet<string> = new Set(['TYPE_DECL', 'METHOD', 'MEMBER']);

/** V1: the TYPE_DECL, METHOD and MEMBER nodes of `moduleId`'s file reached down DECLARES, by id. */
export function moduleDeclarations(index: PathIndex, moduleId: string): string[] {
  const file = str(index.nodes.get(moduleId)?.data?.['file']);
  const seen = new Set<string>([moduleId]);
  const queue = [moduleId];
  for (const id of queue) {
    for (const ed of index.out.get(id) ?? []) {
      const node = index.nodes.get(ed.target);
      if (ed.type !== 'DECLARES' || node === undefined || seen.has(node.id)) continue;
      if (!SEED_LABELS.has(node.type) || str(node.data?.['file']) !== file) continue;
      seen.add(node.id);
      queue.push(node.id);
    }
  }
  return queue.slice(1).toSorted(cmp);
}

/** One row of the impact view's tuple (V5): hops, kind, name, line, via, certain. */
export type ImpactTuple = readonly [number, string, string | null, number, string, boolean];

/** A declaration of the impact answer, with the file it is grouped under. */
export interface ImpactRow {
  readonly id: string;
  readonly file: string;
  readonly tuple: ImpactTuple;
}

const DECLARATION_LABELS: ReadonlySet<string> = new Set(DECLARATION);

const VIA_KINDS = ['contains', 'inherits', 'import', 'call'] as const;

/** V4's priority of a step: call, import (IMPORTS, LOADS, IMPORTS_PACKAGE), inherits, anything else (contains). */
function viaPriority(type: string): number {
  if (type === 'CALLS') return 3;
  if (type === 'IMPORTS' || type === 'LOADS' || type === 'IMPORTS_PACKAGE') return 2;
  return type === 'INHERITS_FROM' ? 1 : 0;
}

/**
 * V3 and V4: for each visited node, the fewest declarations on a walk of the step rule from a seed
 * (a step onto a declaration costs 1, onto any other node 0) and, at that cost, the highest via
 * priority of the segment since the last declaration. A declaration's priority is its arriving
 * segment's; leaving a declaration starts a new segment.
 */
function hopsOf(
  index: PathIndex,
  stepsFrom: (id: string) => Step[],
  visited: ReadonlyMap<string, number>,
  seeds: readonly string[],
  passes: (id: string) => boolean,
): Map<string, { hops: number; prio: number }> {
  const isDeclaration = (id: string): boolean =>
    DECLARATION_LABELS.has(index.nodes.get(id)?.type ?? '') && !passes(id);
  const labels = new Map<string, { hops: number; prio: number }>(
    seeds.map((id) => [id, { hops: 0, prio: 0 }]),
  );
  let level = [...seeds];
  for (let h = 0; level.length > 0; h++) {
    const next = new Set<string>();
    const work = [...level];
    for (let i = 0; i < work.length; i++) {
      const id = work[i] ?? '';
      const base = isDeclaration(id) ? 0 : (labels.get(id)?.prio ?? 0);
      for (const step of stepsFrom(id)) {
        if (!visited.has(step.next)) continue;
        const prio = Math.max(base, viaPriority(step.ed.type));
        const known = labels.get(step.next);
        if (isDeclaration(step.next)) {
          if (known !== undefined && (known.hops <= h || prio <= known.prio)) continue;
          labels.set(step.next, { hops: h + 1, prio });
          next.add(step.next);
        } else {
          if (known !== undefined && (known.hops < h || prio <= known.prio)) continue;
          labels.set(step.next, { hops: h, prio });
          work.push(step.next);
        }
      }
    }
    level = [...next];
  }
  return labels;
}

/**
 * V2: every visited declaration that is not a seed, with its tuple. A declaration `passes` accepts is
 * walked like a call or a symbol: no row, and no hop.
 */
export function impactRowsOf(
  reach: Reach,
  seeds: readonly string[],
  passes: (id: string) => boolean = () => false,
): ImpactRow[] {
  const { index, stepsFrom, found, certain } = reach;
  const labels = hopsOf(index, stepsFrom, found.depth, seeds, passes);
  const isSeed = new Set(seeds);
  const items: ImpactRow[] = [];
  for (const id of found.order) {
    const node = index.nodes.get(id);
    const label = labels.get(id);
    if (node === undefined || label === undefined || isSeed.has(id)) continue;
    if (!DECLARATION_LABELS.has(node.type) || passes(id)) continue;
    items.push({
      id,
      file: str(node.data?.['file']) ?? '',
      tuple: [
        label.hops,
        node.type,
        qualifiedName(index, node),
        parseRange(node.data?.['range'])?.sr ?? 0,
        VIA_KINDS[label.prio] ?? 'contains',
        certain.has(id),
      ],
    });
  }
  return items;
}

/** V6's row order: hops, line, name (null first), id. */
function compareImpactRows(a: ImpactRow, b: ImpactRow): number {
  const [, , an, al] = a.tuple;
  const [, , bn, bl] = b.tuple;
  return (
    a.tuple[0] - b.tuple[0] ||
    al - bl ||
    (an === null ? 0 : 1) - (bn === null ? 0 : 1) ||
    cmp(an ?? '', bn ?? '') ||
    cmp(a.id, b.id)
  );
}

/** One file's declarations in the impact view: the header values count these rows. */
export interface ImpactGroup {
  readonly file: string;
  readonly declarations: number;
  readonly nearest: number;
  readonly rows: readonly ImpactRow[];
}

/** V6: the rows grouped by file; groups by nearest, then declarations descending, then file. */
export function groupImpact(items: readonly ImpactRow[]): ImpactGroup[] {
  const byFile = new Map<string, ImpactRow[]>();
  for (const item of items) push(byFile, item.file, item);
  return [...byFile]
    .map(([file, list]): ImpactGroup => {
      const rows = list.toSorted(compareImpactRows);
      return { file, declarations: rows.length, nearest: rows[0]?.tuple[0] ?? 0, rows };
    })
    .toSorted(
      (a, b) => a.nearest - b.nearest || b.declarations - a.declarations || cmp(a.file, b.file),
    );
}

/** V7: a frontier sample as '<file>:<line> <name>', or the id of a node with no file (or no node). */
export function sampleText(index: PathIndex, id: string): string {
  const node = index.nodes.get(id);
  const file = str(node?.data?.['file']);
  if (node === undefined || file === null) return id;
  const name = str(node.data?.['callee_name']) ?? str(node.data?.['name']) ?? node.type;
  return `${file}:${parseRange(node.data?.['range'])?.sr ?? 0} ${name}`;
}

export interface ReachQuery {
  readonly layers: ReadonlySet<PathLayer>;
  readonly direction: 'forward' | 'backward';
  readonly maxDepth: number;
  /** The steps of the table to take from `id`; absent, all of them. */
  readonly follows?: (index: PathIndex, id: string, step: Step) => boolean;
}

/** What one reach search from its seeds found, before any view of it. */
export interface Reach {
  readonly index: PathIndex;
  readonly files: GraphIndex['files'];
  readonly stepsFrom: (id: string) => Step[];
  readonly found: Searched;
  /** The nodes a search that takes no ambiguous step also visits. */
  readonly certain: ReadonlyMap<string, number>;
  readonly frontier: ReturnType<typeof frontierOf>;
  /** Not-ready code FILEs of the answer's language families. */
  readonly unreadable: number;
  /** Some visited node is stale. */
  readonly staleOnWay: boolean;
  /** A visited node is the MODULE of a Python package's __init__.py, imports walked backward (R4). */
  readonly packageGap: boolean;
  readonly searched: { readonly visited: number; readonly depth: number; readonly cut: string };
}

/** The reach search from `seeds`, each at depth 0 (R0 to R3): what depends on them, or they on. */
// REAL
export function reachOf(payload: GraphPayload, seeds: readonly string[], query: ReachQuery): Reach {
  const index = pathIndexOf(payload);
  const calls = callIndexOf(payload);
  const { files } = indexOf(payload);
  const { layers: chosen, direction, maxDepth } = query;
  const rows = admittedRows(chosen, true);
  const { follows } = query;
  const stepsFrom = (id: string): Step[] => {
    const steps = stepsOf(index, calls, rows, direction === 'forward', true, id);
    return follows === undefined ? steps : steps.filter((step) => follows(index, id, step));
  };
  const found = search(stepsFrom, seeds, maxDepth, null);
  const certain = search(stepsFrom, seeds, maxDepth, null, isAmbiguous);
  const budgetLeft = found.budget ? found.order.slice(found.expanded) : [];
  const atLimit = found.budget ? [] : depthLimited(found.levels, found.depth, maxDepth, stepsFrom);
  const backward = direction === 'backward';
  const frontier = frontierOf(
    index,
    calls,
    chosen,
    found.order,
    budgetLeft,
    atLimit,
    backward && chosen.has('calls') ? unattributedCalls(index, payload, found.order) : [],
    backward && chosen.has('imports') ? unattributedImports(index, payload, found.order) : [],
    null,
  );
  const staleOnWay = found.order.some((id) => {
    const node = index.nodes.get(id);
    return node !== undefined && isStale(node, files);
  });
  return {
    index,
    files,
    stepsFrom,
    found,
    certain: certain.depth,
    frontier,
    unreadable: unreadableIn(files, familiesOf(index, files, found.order)),
    staleOnWay,
    packageGap:
      backward &&
      chosen.has('imports') &&
      found.order.some((id) => isPackageInit(index.nodes.get(id))),
    searched: {
      visited: found.order.length,
      depth: found.levels.reduce((n, l, i) => (l.length > 0 ? i : n), 0),
      cut: found.budget ? 'budget' : atLimit.length > 0 ? 'depth' : 'none',
    },
  };
}
