// The per-payload search index behind path_between and `cpg impact`: nodes by id, deduplicated edges by
// end, and what a node of it is called and where it sits. Moved from apps/mcp/src/path.ts.

import type { GraphPayload } from '@cpg/model';
import { followAliases } from './calls';
import type { CallIndex } from './calls';
import type { GraphIndex } from './graph-index';

/** One parsed `data.range` (A1): rows 1-based, columns 0-based, the end exclusive. */
export interface Rng {
  readonly sr: number;
  readonly sc: number;
  readonly er: number;
  readonly ec: number;
}

const RANGE_PATTERN = /^(\d+):(\d+)-(\d+):(\d+)$/;

export function parseRange(value: unknown): Rng | null {
  if (typeof value !== 'string') return null;
  const m = RANGE_PATTERN.exec(value);
  if (m === null) return null;
  return { sr: Number(m[1]), sc: Number(m[2]), er: Number(m[3]), ec: Number(m[4]) };
}

export function cmpPos(ar: number, ac: number, br: number, bc: number): number {
  return ar - br || ac - bc;
}

export type PayloadNode = GraphPayload['nodes'][number];

/** One payload edge with its payload index (an edge repeating an earlier type/source/target is dropped). */
export interface Ed {
  readonly index: number;
  readonly type: string;
  readonly source: string;
  readonly target: string;
  readonly data: Readonly<Record<string, unknown>> | undefined;
}

/** The per-payload search index: nodes by id, deduplicated edges by end, and the first-edge lookups. */
export interface PathIndex {
  readonly nodes: ReadonlyMap<string, PayloadNode>;
  readonly out: ReadonlyMap<string, readonly Ed[]>;
  readonly inn: ReadonlyMap<string, readonly Ed[]>;
  /** Target to the source of its first CONTAINS / HAS_PARAM / DECLARES edge; source to first IN_SCOPE target. */
  readonly contains: ReadonlyMap<string, string>;
  readonly hasParam: ReadonlyMap<string, string>;
  readonly declares: ReadonlyMap<string, string>;
  readonly scope: ReadonlyMap<string, string>;
  /** Every id some CALLS edge targets. */
  readonly callTargets: ReadonlySet<string>;
  /** `${source}\0${target}` to the distinct string data.variable of every payload REACHING_DEF edge there. */
  readonly variables: ReadonlyMap<string, readonly string[]>;
}

const PATH_INDEXES = new WeakMap<GraphPayload, PathIndex>();

export function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The search index of `payload`, built once per payload object. */
export function pathIndexOf(payload: GraphPayload): PathIndex {
  const cached = PATH_INDEXES.get(payload);
  if (cached !== undefined) return cached;
  const nodes = new Map<string, PayloadNode>();
  for (const n of payload.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
  const out = new Map<string, Ed[]>();
  const inn = new Map<string, Ed[]>();
  const contains = new Map<string, string>();
  const hasParam = new Map<string, string>();
  const declares = new Map<string, string>();
  const scope = new Map<string, string>();
  const callTargets = new Set<string>();
  const variables = new Map<string, string[]>();
  const seen = new Set<string>();
  payload.edges.forEach((e, index) => {
    if (e.type === undefined) return;
    if (e.type === 'REACHING_DEF') {
      const variable = e.data?.['variable'];
      if (typeof variable === 'string') {
        const key = `${e.source}\u0000${e.target}`;
        const names = variables.get(key);
        if (names === undefined) variables.set(key, [variable]);
        else if (!names.includes(variable)) names.push(variable);
      }
    }
    const key = `${e.type}\u0000${e.source}\u0000${e.target}`;
    if (seen.has(key)) return;
    seen.add(key);
    const ed: Ed = { index, type: e.type, source: e.source, target: e.target, data: e.data };
    push(out, e.source, ed);
    push(inn, e.target, ed);
    if (e.type === 'CONTAINS' && !contains.has(e.target)) contains.set(e.target, e.source);
    else if (e.type === 'HAS_PARAM' && !hasParam.has(e.target)) hasParam.set(e.target, e.source);
    else if (e.type === 'DECLARES' && !declares.has(e.target)) declares.set(e.target, e.source);
    else if (e.type === 'IN_SCOPE' && !scope.has(e.source)) scope.set(e.source, e.target);
    else if (e.type === 'CALLS') callTargets.add(e.target);
  });
  const built: PathIndex = {
    nodes,
    out,
    inn,
    contains,
    hasParam,
    declares,
    scope,
    callTargets,
    variables,
  };
  PATH_INDEXES.set(payload, built);
  return built;
}

/** The id of the MODULE whose file is `path`, or null. */
function moduleOfFile(index: PathIndex, path: string | null): string | null {
  for (const node of index.nodes.values()) {
    if (node.type === 'MODULE' && path !== null && str(node.data?.['file']) === path)
      return node.id;
  }
  return null;
}

/**
 * The node an endpoint names (step 1; I2): an exact node id (a FILE stands for the MODULE of its
 * path), else an exact SYMBOL fqn, else `path`, the workspace path `name` spells (null when it spells
 * none), of a FILE the graph holds (its MODULE), or null.
 */
export function endpointOf(
  index: PathIndex,
  calls: CallIndex,
  files: GraphIndex['files'],
  name: string,
  path: string | null,
): string | null {
  const node = index.nodes.get(name);
  if (node?.type === 'FILE') return moduleOfFile(index, str(node.data?.['path']));
  if (node !== undefined && node.type !== 'SYMBOL') return name;
  const named = node === undefined ? calls.symbolByFqn.get(name) : name;
  if (named === undefined) {
    return path !== null && files.has(path) ? moduleOfFile(index, path) : null;
  }
  const symbol = followAliases(calls, named);
  const declaration = calls.declarationOf.get(symbol);
  const id = declaration !== undefined && index.nodes.has(declaration) ? declaration : symbol;
  return index.nodes.has(id) ? id : null;
}

export function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** A node as a path lists it (step 4). */
export interface PathNode {
  readonly id: string;
  readonly label: string;
  readonly name: string | null;
  readonly file: string | null;
  readonly range: string | null;
  readonly method: string | null;
}

/** The METHOD `node` sits in (step 4), or null. */
export function methodOf(index: PathIndex, node: PayloadNode): string | null {
  switch (node.type) {
    case 'METHOD':
      return node.id;
    case 'STATEMENT':
    case 'CONTROL_STRUCTURE':
    case 'RETURN':
    case 'METHOD_RETURN':
      return index.contains.get(node.id) ?? null;
    case 'IMPORT': {
      const contained = index.contains.get(node.id);
      if (contained !== undefined) return contained;
      const declarer = index.declares.get(node.id);
      return declarer !== undefined && index.nodes.get(declarer)?.type === 'METHOD'
        ? declarer
        : null;
    }
    case 'PARAM':
      return index.hasParam.get(node.id) ?? null;
    case 'CALL': {
      const target = index.scope.get(node.id);
      return target !== undefined && index.nodes.get(target)?.type === 'METHOD' ? target : null;
    }
    default:
      return null;
  }
}

export function nodeView(index: PathIndex, node: PayloadNode): PathNode {
  const data = node.data ?? {};
  return {
    id: node.id,
    label: node.type,
    name: str(data['name']),
    file: str(data['file']),
    range: str(data['range']),
    method: methodOf(index, node),
  };
}

/** Declaration.stale's rule, for a node of a returned path (step 8). */
export function isStale(node: PayloadNode, files: GraphIndex['files']): boolean {
  const data = node.data ?? {};
  const status = str(data['status']);
  if (status !== null && status !== 'ready') return true;
  const file = str(data['file']);
  if (file === null) return false;
  const entry = files.get(file);
  const revision = str(data['revision_id']);
  return (
    entry === undefined ||
    revision === null ||
    entry.revision_id === null ||
    revision !== entry.revision_id
  );
}

export function cmp(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** V5's name: the declaration's name qualified by its DECLARES parents below the MODULE; a MODULE's is null. */
export function qualifiedName(index: PathIndex, node: PayloadNode): string | null {
  const own = str(node.data?.['name']);
  if (own === null || node.type === 'MODULE') return null;
  const file = str(node.data?.['file']);
  const parts = [own];
  const seen = new Set<string>([node.id]);
  let parent = index.declares.get(node.id);
  while (parent !== undefined && !seen.has(parent)) {
    seen.add(parent);
    const up = index.nodes.get(parent);
    if (up === undefined || up.type === 'MODULE' || str(up.data?.['file']) !== file) break;
    const name = str(up.data?.['name']);
    if (name !== null) parts.unshift(name);
    parent = index.declares.get(parent);
  }
  return parts.join('.');
}
