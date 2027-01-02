/**
 * What the analyze rules share: one index of a GraphPayload, where a node is, the order findings
 * sort in, and the module graph's edges from IMPORTS (U6d.1, BMO-144; controller decision 148).
 * Reads only @cpg/model.
 */
import { compareCodeUnits, readNodeLocation } from '@cpg/model';
import type { GraphEdge, GraphNode, GraphPayload, SourceRange, WorkspacePath } from '@cpg/model';
import type { AnalyzeRuleId, Finding, FindingSeverity } from './types';

/** One read of a payload, so each rule looks nodes and edges up by id instead of scanning. */
export interface GraphIndex {
  /** The first node of each id. */
  readonly node: (id: string) => GraphNode | undefined;
  /** The nodes of one type, in payload order. */
  readonly ofType: (type: string) => readonly GraphNode[];
  /** The edges of one type whose source is `id`, in payload order. */
  readonly out: (type: string, id: string) => readonly GraphEdge[];
  /** The node that is the source of the first DECLARES edge whose target is `id`. */
  readonly declaredBy: (id: string) => GraphNode | undefined;
  /** The distinct nodes that are the source of a DEFINES edge whose target is `id`, payload order. */
  readonly definers: (id: string) => readonly GraphNode[];
  /** The first MODULE node whose `data.file` is `file`. */
  readonly moduleOf: (file: string) => GraphNode | undefined;
}

/** Adds `value` to the list under `key`, creating it. */
// REAL
export function pushMap<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

/** `value` for one known to be there. */
export function present<T>(value: T | undefined): T {
  if (value === undefined) throw new RangeError('value missing');
  return value;
}

export function countSkip(skipped: Record<string, number>, key: string): void {
  const current = Object.hasOwn(skipped, key) ? skipped[key] : undefined;
  skipped[key] = (current ?? 0) + 1;
}

/**
 * One pass over nodes and one over edges. An edge whose source is not a node is still indexed.
 *
 * One index per payload object (G1a, controller decision 355d Q9): a second call with the same payload
 * object returns the same GraphIndex, so the rules of one analyze, and every analyze of one payload,
 * index it once. A payload is never changed once read (a memory store's generation shares one payload
 * object, C-MCP), so a kept index never goes stale; an equal payload in another object is indexed
 * afresh. The index is kept only while its payload lives (a WeakMap).
 */
// REAL
export function indexGraph(payload: GraphPayload): GraphIndex {
  const kept = indexes.get(payload);
  if (kept !== undefined) return kept;
  const built = buildIndex(payload);
  indexes.set(payload, built);
  return built;
}

const indexes = new WeakMap<GraphPayload, GraphIndex>();

function buildIndex(payload: GraphPayload): GraphIndex {
  const byId = new Map<string, GraphNode>();
  const byType = new Map<string, GraphNode[]>();
  const moduleByFile = new Map<string, GraphNode>();

  for (const node of payload.nodes) {
    if (!byId.has(node.id)) byId.set(node.id, node);
    pushMap(byType, node.type, node);
    if (node.type === 'MODULE') {
      const file = fileOf(node);
      if (file !== undefined && !moduleByFile.has(file)) moduleByFile.set(file, node);
    }
  }

  const outByType = new Map<string, Map<string, GraphEdge[]>>();
  const declarerByTarget = new Map<string, GraphNode | undefined>();
  const definersByTarget = new Map<string, GraphNode[]>();
  const seenDefinerIds = new Map<string, Set<string>>();

  for (const edge of payload.edges) {
    const edgeType = edge.type;
    if (edgeType === undefined) continue;
    let bySource = outByType.get(edgeType);
    if (bySource === undefined) {
      bySource = new Map();
      outByType.set(edgeType, bySource);
    }
    pushMap(bySource, edge.source, edge);

    if (edgeType === 'DECLARES') {
      if (!declarerByTarget.has(edge.target)) {
        declarerByTarget.set(edge.target, byId.get(edge.source));
      }
    } else if (edgeType === 'DEFINES') {
      const definer = byId.get(edge.source);
      if (definer !== undefined) {
        let seen = seenDefinerIds.get(edge.target);
        if (seen === undefined) {
          seen = new Set();
          seenDefinerIds.set(edge.target, seen);
        }
        if (!seen.has(definer.id)) {
          seen.add(definer.id);
          pushMap(definersByTarget, edge.target, definer);
        }
      }
    }
  }

  return {
    node: (id) => byId.get(id),
    ofType: (type) => byType.get(type) ?? [],
    out: (type, id) => outByType.get(type)?.get(id) ?? [],
    declaredBy: (id) => declarerByTarget.get(id),
    definers: (id) => definersByTarget.get(id) ?? [],
    moduleOf: (file) => moduleByFile.get(file),
  };
}

/** The strings of a list property; none when it is no list. */
export const stringsOf = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];

/** Whether the declaration starts on a line above its name: in Python a decorator stands there. */
export function isDecorated(node: GraphNode): boolean {
  const location = readNodeLocation(node);
  if (location.state !== 'present') return false;
  const { range, nameRange } = location.value;
  return nameRange !== undefined && range.startRow < nameRange.startRow;
}

/** Adds `value` to the set under `key`, creating it. */
// REAL
export function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

/** A node's name, else its id. */
// REAL
export function displayName(node: GraphNode): string {
  return node.name ?? node.id;
}

/** The nodes of one type, the first node of each id, in payload order. */
// REAL
export function uniqueOfType(index: GraphIndex, type: string): GraphNode[] {
  const seen = new Set<string>();
  const nodes: GraphNode[] = [];
  for (const node of index.ofType(type)) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    nodes.push(node);
  }
  return nodes;
}

/** A node's `data.file` when it is a string, else undefined. */
// REAL
export function fileOf(node: GraphNode): string | undefined {
  const file = node.data?.['file'];
  return typeof file === 'string' ? file : undefined;
}

/** Where a finding about a node goes: `readNodeLocation`'s file, and its `nameRange ?? range`. */
export interface Located {
  readonly file: WorkspacePath;
  readonly range: SourceRange;
}

/** `readNodeLocation(node)` when present; undefined when absent or malformed. */
// REAL
export function locate(node: GraphNode): Located | undefined {
  const location = readNodeLocation(node);
  if (location.state !== 'present') return undefined;
  const { filePath, nameRange, range } = location.value;
  return { file: filePath, range: nameRange ?? range };
}

/**
 * The finding located at `node` (R3): `nodeIds` is `[node.id, ...counted]`. Undefined when the
 * node has no readable location, so a node nobody can open gives no finding.
 */
// REAL
export function findingAt(
  node: GraphNode,
  rule: { readonly ruleId: AnalyzeRuleId; readonly severity: FindingSeverity },
  message: string,
  counted: readonly string[],
): Finding | undefined {
  const location = locate(node);
  if (location === undefined) return undefined;
  return {
    ruleId: rule.ruleId,
    severity: rule.severity,
    message,
    file: location.file,
    range: location.range,
    nodeIds: [node.id, ...counted],
  };
}

/**
 * The order findings sort in (decision e): `file` (code-unit order), then the range's
 * `startRow`, then `startColumn`, then `ruleId`, then `message`. Ends and node ids play no part.
 */
// REAL
export function compareFindings(a: Finding, b: Finding): number {
  return (
    compareCodeUnits(a.file, b.file) ||
    a.range.startRow - b.range.startRow ||
    a.range.startColumn - b.range.startColumn ||
    compareCodeUnits(a.ruleId, b.ruleId) ||
    compareCodeUnits(a.message, b.message)
  );
}

/**
 * What a CALLS or IMPORTS edge lets a rule use. A `resolved` edge whose target SYMBOL has a
 * definer gives `index.definers(edge.target)`. Anything else gives `[]` and adds one to `skipped`
 * (SkippedTally's keys): the edge's `data.status` when it is a non-empty string other than
 * `resolved`, `unknown` when it is not a non-empty string, `no-definer` for a resolved edge whose
 * target nothing DEFINES.
 */
// REAL
export function usableDefiners(
  index: GraphIndex,
  edge: GraphEdge,
  skipped: Record<string, number>,
): readonly GraphNode[] {
  const status = edge.data?.['status'];
  if (typeof status !== 'string' || status === '') {
    countSkip(skipped, 'unknown');
    return [];
  }
  if (status !== 'resolved') {
    countSkip(skipped, status);
    return [];
  }
  const definers = index.definers(edge.target);
  if (definers.length === 0) {
    countSkip(skipped, 'no-definer');
    return [];
  }
  return definers;
}

/**
 * Adds to `skipped` what the CALLS edges of one CALL were refused for (`refused`, usableDefiners' tally
 * over them alone): one per key, whatever its count, so an ambiguous call with three candidates is one
 * call left out, not three (BMO-266).
 */
// REAL
export function countCallOnce(
  skipped: Record<string, number>,
  refused: Readonly<Record<string, number>>,
): void {
  for (const key of Object.keys(refused)) countSkip(skipped, key);
}

/** One bound name of an IMPORT whose answer wrote no edge, read from the resolution carrier. */
export interface CarrierName {
  /** Its 0-based place among the IMPORT's bound names (its ref site `<IMPORT id>#<index>`). */
  readonly index: number;
  /** `resolution_status[index]`: never `''`. */
  readonly status: string;
  /** `resolution_reason[index]`, `''` when it is absent or not a string. */
  readonly reason: string;
  /** `target_module[index]`, `''` when it is absent or not a string. */
  readonly targetModule: string;
}

/** `list[i]` when `list` is an array whose `i`-th entry is a string, else `''`. */
function stringAt(list: unknown, i: number): string {
  const value: unknown = Array.isArray(list) ? list[i] : undefined;
  return typeof value === 'string' ? value : '';
}

/**
 * The names of `imp` (an IMPORT) whose answer wrote no edge (controller decisions 148, 155): one per
 * index k of `data.resolution_status`, when it is an array, whose entry is a non-empty string, in
 * index order. `[]` when `resolution_status` is absent or not an array (no carrier: every name wrote
 * an edge, or the payload predates the carrier).
 */
// REAL
export function carrierNames(imp: GraphNode): readonly CarrierName[] {
  const statuses = imp.data?.['resolution_status'];
  if (!Array.isArray(statuses)) return [];
  const reasons = imp.data?.['resolution_reason'];
  const targets = imp.data?.['target_module'];
  const names: CarrierName[] = [];
  for (const [index, status] of statuses.entries()) {
    if (typeof status !== 'string' || status === '') continue;
    names.push({
      index,
      status,
      reason: stringAt(reasons, index),
      targetModule: stringAt(targets, index),
    });
  }
  return names;
}

/**
 * What a rule counts for a CALL with no CALLS edge (acceptance 6 by reason, decision 148): its
 * carrier's `data.resolution_reason` when that is a non-empty string, else its
 * `data.resolution_status` when that is one, else `no-edge` (a payload without the carrier).
 */
// REAL
export function edgelessKey(call: GraphNode): string {
  const reason = call.data?.['resolution_reason'];
  if (typeof reason === 'string' && reason !== '') return reason;
  const status = call.data?.['resolution_status'];
  return typeof status === 'string' && status !== '' ? status : 'no-edge';
}

/** What `importsModuleEdges` reads beyond the IMPORTS edges. All default to false. */
export interface ModuleEdgeOptions {
  /**
   * A second source of module edges (controller decision 148): each carrier name with a
   * `targetModule` is an edge to that file's MODULE instead of a skip. import-cycle sets it.
   */
  readonly wholeModule?: boolean;
  /** Leave out an IMPORT whose `data.is_type_only` is `true` (decision 152). import-cycle sets it. */
  readonly skipTypeOnly?: boolean;
  /**
   * Loop 13 decision 587: mark each edge of an IMPORT written type-only with `typeOnly`. With
   * `skipTypeOnly` too, an `is_type_only` IMPORT still counts `type-only` once and nothing else, and
   * gives its edges, marked, where it otherwise gives none. import-cycle sets it.
   */
  readonly typeEdges?: boolean;
  /** Leave out an IMPORT whose `data.is_main_only` is `true` (decision 164b). import-cycle sets it. */
  readonly skipMainOnly?: boolean;
  /**
   * A third source of module edges (BMO-204, controller decisions 354 and 354a): each LOADS edge of
   * the IMPORT, to the own SYMBOL of a module file the statement loads (a package __init__ or a
   * barrel index included). hub sets it; import-cycle does not (a follow-up, decision 354a Q4).
   */
  readonly loads?: boolean;
  /**
   * BMO-221 (decision 368): an IMPORT whose `data.is_deferred` is `true` (an `import()`, or since issue
   * 126 a JavaScript `require`, in a function) is read whatever its container (the `'module-level'` test does not apply to it), counts `dynamic-import` once and
   * nothing else, and each edge it gives is marked `deferred: true`. import-cycle sets it.
   */
  readonly deferred?: boolean;
}

/** One edge of the module graph: module `from` imports module `to` through node `via` (an IMPORT). */
export interface ModuleEdge {
  readonly from: string;
  readonly to: string;
  readonly via: string;
  /** Present, true, only for an edge of a deferred IMPORT read with `options.deferred` (BMO-221). */
  readonly deferred?: true;
  /**
   * Present only for an edge read with `options.typeEdges` of an IMPORT whose `data.is_type_only` is
   * `true` (`statement`), or whose `data.type_specifiers_only` is (`specifiers`).
   */
  readonly typeOnly?: 'statement' | 'specifiers';
}

/** How an IMPORT is written type-only, or undefined when it is not. */
function typeOnlyOf(imp: GraphNode): ModuleEdge['typeOnly'] {
  if (imp.data?.['is_type_only'] === true) return 'statement';
  return imp.data?.['type_specifiers_only'] === true ? 'specifiers' : undefined;
}

/** A source of module edges, and the IMPORTS tally of what it skipped. */
export interface ModuleEdges {
  readonly edges: readonly ModuleEdge[];
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * The module edges the payload's IMPORTS edges give (R4), and with `options.wholeModule` those the
 * resolution carrier's `target_module` gives (decision 148). It reads every IMPORT node whose
 * `data.file` has a MODULE (`index.moduleOf`); with `scope: 'module-level'`, only the ones a MODULE
 * DECLARES (`index.declaredBy`), so an import in a function or a class body is left out, an import in a
 * module-level `if` or `try` is not — except that with `options.deferred`, an IMPORT whose
 * `data.is_deferred` is `true` is read whatever its container (BMO-221, decision 368). For each IMPORT
 * read, in payload order:
 * - with `options.skipTypeOnly`, one whose `data.is_type_only` is `true` counts `type-only` and gives
 *   nothing else (decision 152); with `options.typeEdges` too, it counts `type-only` once and nothing
 *   else, and gives the edges below;
 * - then, with `options.skipMainOnly`, one whose `data.is_main_only` is `true` counts `main-only` and
 *   gives nothing else (decision 164b);
 * - then, with `options.deferred`, one whose `data.is_deferred` is `true` counts `dynamic-import` once
 *   and nothing else (no `no-edge`, no `usableDefiners` status/`no-definer`, no carrier reason, no
 *   `no-module`, no `loads-no-module`), and every edge it gives carries `deferred: true`;
 * - with `options.typeEdges`, every edge below of an IMPORT whose `data.is_type_only` is `true` carries
 *   `typeOnly: 'statement'`, and of one whose `data.type_specifiers_only` is, `typeOnly: 'specifiers'`
 *   (loop 13 decision 587);
 * - one with no IMPORTS edge and no carrier name (`carrierNames`) counts `no-edge`, except that with
 *   `options.loads` one with a LOADS edge does not;
 * - each of its IMPORTS edges goes through `usableDefiners`, and each definer whose file has a MODULE
 *   other than the importer's gives one edge `{ from: importer MODULE id, to: that MODULE id, via:
 *   IMPORT id }` (plus `deferred: true` for a deferred IMPORT); a repeated pair is kept (consumers
 *   count distinct ends);
 * - then each carrier name, in index order: with `options.wholeModule` and a `targetModule`, the
 *   MODULE of that file (`index.moduleOf`) gives the edge `{ from, to: its id, via }` (plus
 *   `deferred: true` for a deferred IMPORT), unless that IMPORT has already given an edge to it (the
 *   two sources deduped), and none when it is the importer's own; no MODULE for that file counts
 *   `no-module`. Any other name counts its `reason`, or its `status` when the reason is `''` (so a
 *   whole-module import without the option counts `module-binding`).
 * - then, with `options.loads`, each of its LOADS edges in payload order: the first MODULE among
 *   `index.definers(edge.target)` gives the edge `{ from, to: its id, via }` (plus `deferred: true`
 *   for a deferred IMPORT), unless that IMPORT has already given an edge to it (the sources deduped),
 *   and none when it is the importer's own; when no definer is a MODULE it counts `loads-no-module`
 *   (never written by the resolve pass, INV-13).
 * A self-import gives no edge and counts nothing. Edges come in IMPORT payload order, then the IMPORTS
 * edges' order and definer order, then the carrier's, then the LOADS edges'.
 */
// REAL
export function importsModuleEdges(
  index: GraphIndex,
  scope: 'module-level' | 'any',
  options: ModuleEdgeOptions = {},
): ModuleEdges {
  const edges: ModuleEdge[] = [];
  const skipped: Record<string, number> = {};

  for (const imp of index.ofType('IMPORT')) {
    const file = fileOf(imp);
    if (file === undefined) continue;
    const fromModule = index.moduleOf(file);
    if (fromModule === undefined) continue;
    const isDeferred = options.deferred === true && imp.data?.['is_deferred'] === true;
    if (!isDeferred && scope === 'module-level' && index.declaredBy(imp.id)?.type !== 'MODULE') {
      continue;
    }
    const isTypeOnly = options.skipTypeOnly === true && imp.data?.['is_type_only'] === true;
    if (isTypeOnly) {
      countSkip(skipped, 'type-only');
      if (options.typeEdges !== true) continue;
    } else if (options.skipMainOnly === true && imp.data?.['is_main_only'] === true) {
      countSkip(skipped, 'main-only');
      continue;
    }
    if (isDeferred) countSkip(skipped, 'dynamic-import');

    const tally: Record<string, number> = isDeferred || isTypeOnly ? {} : skipped;
    const outEdges = index.out('IMPORTS', imp.id);
    const names = carrierNames(imp);
    const loadEdges = options.loads === true ? index.out('LOADS', imp.id) : [];
    if (outEdges.length === 0 && names.length === 0 && loadEdges.length === 0) {
      countSkip(tally, 'no-edge');
      continue;
    }

    const typeOnly = options.typeEdges === true ? typeOnlyOf(imp) : undefined;
    const emit = (to: string): ModuleEdge => ({
      from: fromModule.id,
      to,
      via: imp.id,
      ...(isDeferred ? { deferred: true } : {}),
      ...(typeOnly === undefined ? {} : { typeOnly }),
    });

    const reached = new Set<string>();
    for (const edge of outEdges) {
      for (const definer of usableDefiners(index, edge, tally)) {
        const targetFile = fileOf(definer);
        const toModule = targetFile === undefined ? undefined : index.moduleOf(targetFile);
        if (toModule === undefined || toModule.id === fromModule.id) continue;
        edges.push(emit(toModule.id));
        reached.add(toModule.id);
      }
    }

    for (const name of names) {
      if (options.wholeModule !== true || name.targetModule === '') {
        countSkip(tally, name.reason === '' ? name.status : name.reason);
        continue;
      }
      const toModule = index.moduleOf(name.targetModule);
      if (toModule === undefined) {
        countSkip(tally, 'no-module');
        continue;
      }
      if (toModule.id === fromModule.id || reached.has(toModule.id)) continue;
      edges.push(emit(toModule.id));
      reached.add(toModule.id);
    }

    for (const edge of loadEdges) {
      const toModule = index.definers(edge.target).find((definer) => definer.type === 'MODULE');
      if (toModule === undefined) {
        countSkip(tally, 'loads-no-module');
        continue;
      }
      if (toModule.id === fromModule.id || reached.has(toModule.id)) continue;
      edges.push(emit(toModule.id));
      reached.add(toModule.id);
    }
  }

  return { edges, skipped };
}
