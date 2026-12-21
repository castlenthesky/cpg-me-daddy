// What a search could not follow (pathBetween's doc, step 5 and R3). Moved from apps/mcp/src/path.ts.

import type { GraphPayload } from '@cpg/model';
import type { CallIndex } from './calls';
import { methodOf, push } from './path-index';
import type { PathIndex } from './path-index';
import type { PathLayer } from './steps';
import { str } from '../util';

/** How many ids a frontier kind samples. */
const PATH_FRONTIER_SAMPLE = 5;

/** The frontier kinds, in the order the answer lists them. */
const FRONTIER_KINDS = [
  'call-no-edge',
  'callee-not-method',
  'import-no-edge',
  'base-no-edge',
  'symbol-no-declaration',
  'alias-ambiguous',
  'no-statement-tier',
  'unattributed-call',
  'unattributed-import',
  'depth-limit',
  'budget',
] as const;

/** R3's unattributed-call: unvisited CALLs with no CALLS edge to a SYMBOL, named like a visited declaration. */
export function unattributedCalls(
  index: PathIndex,
  payload: GraphPayload,
  order: readonly string[],
): string[] {
  const names = new Set<string>();
  for (const id of order) {
    const node = index.nodes.get(id);
    if (node?.type !== 'METHOD' && node?.type !== 'TYPE_DECL' && node?.type !== 'MEMBER') continue;
    const name = str(node.data?.['name']);
    if (name !== null) names.add(name);
  }
  const visited = new Set(order);
  const hits: string[] = [];
  for (const node of payload.nodes) {
    if (node.type !== 'CALL' || visited.has(node.id) || hits.includes(node.id)) continue;
    const callee = str(node.data?.['callee_name']);
    if (callee === null) continue;
    const linked = (index.out.get(node.id) ?? []).some(
      (e) => e.type === 'CALLS' && index.nodes.get(e.target)?.type === 'SYMBOL',
    );
    if (linked) continue;
    if (names.has(callee) || names.has(callee.slice(callee.lastIndexOf('.') + 1))) {
      hits.push(node.id);
    }
  }
  return hits;
}

export function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
    ? value.filter((v) => typeof v === 'string')
    : null;
}

/** R3's unattributed-import: the sites (`<IMPORT id>#<k>`) of unvisited IMPORTs that land in visited files. */
export function unattributedImports(
  index: PathIndex,
  payload: GraphPayload,
  order: readonly string[],
): string[] {
  const visited = new Set(order);
  const files = new Set<string>();
  const moduleFiles = new Set<string>();
  for (const id of order) {
    const node = index.nodes.get(id);
    const file = str(node?.data?.['file']);
    if (node === undefined || file === null) continue;
    files.add(file);
    if (node.type === 'MODULE') moduleFiles.add(file);
  }
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const node of payload.nodes) {
    if (node.type !== 'IMPORT' || visited.has(node.id) || seen.has(node.id)) continue;
    seen.add(node.id);
    const data = node.data ?? {};
    const modules = stringList(data['target_module']);
    if (modules === null) continue;
    const bound = stringList(data['bound_names']);
    const sites = bound !== null ? bound.length : modules.length;
    const symbols = stringList(data['target_symbol']);
    const bareImports = stringList(data['bound_imports']);
    const noEdge =
      !(index.out.get(node.id) ?? []).some((e) => e.type === 'IMPORTS') &&
      Array.isArray(data['resolution_status']);
    for (let k = 0; k < sites; k++) {
      const module = modules[k];
      if (module === undefined) continue;
      const edgeless = symbols !== null ? symbols[k] === '' || noEdge : noEdge;
      if ((edgeless && files.has(module)) || (bareImports?.[k] === '' && moduleFiles.has(module))) {
        hits.push(`${node.id}#${k}`);
      }
    }
  }
  return hits;
}

/** The frontier (step 5). */
export function frontierOf(
  index: PathIndex,
  calls: CallIndex,
  chosen: ReadonlySet<PathLayer>,
  order: readonly string[],
  budgetLeft: readonly string[],
  atLimit: readonly string[],
  unattributedCall: readonly string[],
  unattributedImport: readonly string[],
  toId: string | null,
): { total: number; kinds: { kind: string; count: number; sample: string[] }[] } {
  const hits = new Map<string, string[]>();
  const hit = (kind: string, id: string): void => push(hits, kind, id);
  const left = new Set(budgetLeft);
  const statements = chosen.has('cfg') || chosen.has('cdg') || chosen.has('dfg');
  const tierless = new Set<string>();
  for (const id of order) {
    if (id === toId || left.has(id)) continue;
    const node = index.nodes.get(id);
    if (node === undefined) continue;
    const data = node.data ?? {};
    const outs = index.out.get(id) ?? [];
    switch (node.type) {
      case 'CALL':
        if (
          chosen.has('calls') &&
          !outs.some((e) => e.type === 'CALLS' && index.nodes.get(e.target)?.type === 'SYMBOL')
        ) {
          hit('call-no-edge', id);
        }
        break;
      case 'TYPE_DECL':
      case 'MEMBER':
        if (
          chosen.has('calls') &&
          outs.some((e) => e.type === 'DEFINES' && index.callTargets.has(e.target))
        ) {
          hit('callee-not-method', id);
        }
        if (node.type === 'TYPE_DECL' && chosen.has('inherits')) {
          const bases = data['base_target_symbol'];
          if (Array.isArray(bases) && bases.includes('')) hit('base-no-edge', id);
        }
        break;
      case 'IMPORT':
        if (chosen.has('imports')) {
          const targets: unknown = data['target_symbol'];
          if (
            (Array.isArray(targets) && targets.includes('')) ||
            (!outs.some((e) => e.type === 'IMPORTS') && Array.isArray(data['resolution_status']))
          ) {
            hit('import-no-edge', id);
          }
        }
        break;
      case 'SYMBOL': {
        const aliases = calls.aliasOf.get(id)?.length ?? 0;
        if (!calls.declarationOf.has(id) && aliases === 0) hit('symbol-no-declaration', id);
        if (aliases >= 2) hit('alias-ambiguous', id);
        break;
      }
      default:
        break;
    }
    if (statements) {
      const method = methodOf(index, node);
      let counted: string | null = null;
      if (method === null) {
        if (['MODULE', 'TYPE_DECL', 'MEMBER', 'CALL', 'IMPORT'].includes(node.type)) counted = id;
      } else if (
        index.nodes.get(method)?.type === 'METHOD' &&
        !(index.out.get(method) ?? []).some((e) => e.type === 'CONTAINS')
      ) {
        counted = method;
      }
      if (counted !== null && !tierless.has(counted)) {
        tierless.add(counted);
        hit('no-statement-tier', counted);
      }
    }
  }
  for (const id of unattributedCall) hit('unattributed-call', id);
  for (const id of unattributedImport) hit('unattributed-import', id);
  for (const id of atLimit) hit('depth-limit', id);
  for (const id of budgetLeft) hit('budget', id);
  const kinds = FRONTIER_KINDS.flatMap((kind) => {
    const ids = hits.get(kind);
    return ids === undefined
      ? []
      : [{ kind, count: ids.length, sample: ids.slice(0, PATH_FRONTIER_SAMPLE) }];
  });
  return { total: kinds.reduce((n, k) => n + k.count, 0), kinds };
}
