/**
 * What the analyze rules share: one index of a GraphPayload, where a node is, the order findings
 * sort in, and the module graph's edges from IMPORTS (U6d.1, BMO-144; controller decision 148).
 * Reads only @cpg/model.
 */
import { readNodeLocation } from '@cpg/model';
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

/** SEAT: one pass over nodes and one over edges. An edge whose source is not a node is still indexed. */
export function indexGraph(_payload: GraphPayload): GraphIndex {
  throw new Error('SEAT: indexGraph (U6d.1)');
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
 * SEAT: the finding located at `node` (R3): `nodeIds` is `[node.id, ...counted]`. Undefined when the
 * node has no readable location, so a node nobody can open gives no finding.
 */
export function findingAt(
  _node: GraphNode,
  _rule: { readonly ruleId: AnalyzeRuleId; readonly severity: FindingSeverity },
  _message: string,
  _counted: readonly string[],
): Finding | undefined {
  throw new Error('SEAT: findingAt (U6d.1)');
}

/**
 * SEAT: the order findings sort in (decision e): `file` (code-unit order), then the range's
 * `startRow`, then `startColumn`, then `ruleId`, then `message`. Ends and node ids play no part.
 */
export function compareFindings(_a: Finding, _b: Finding): number {
  throw new Error('SEAT: compareFindings (U6d.1)');
}

/**
 * SEAT: what a CALLS or IMPORTS edge lets a rule use. A `resolved` edge whose target SYMBOL has a
 * definer gives `index.definers(edge.target)`. Anything else gives `[]` and adds one to `skipped`
 * (SkippedTally's keys): the edge's `data.status` when it is a non-empty string other than
 * `resolved`, `unknown` when it is not a non-empty string, `no-definer` for a resolved edge whose
 * target nothing DEFINES.
 */
export function usableDefiners(
  _index: GraphIndex,
  _edge: GraphEdge,
  _skipped: Record<string, number>,
): readonly GraphNode[] {
  throw new Error('SEAT: usableDefiners (U6d.1)');
}

/** One edge of the module graph: module `from` imports module `to` through node `via` (an IMPORT). */
export interface ModuleEdge {
  readonly from: string;
  readonly to: string;
  readonly via: string;
}

/** A source of module edges, and the IMPORTS tally of what it skipped. */
export interface ModuleEdges {
  readonly edges: readonly ModuleEdge[];
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * SEAT: the module edges the payload's IMPORTS edges give (R4). It reads every IMPORT node whose
 * `data.file` has a MODULE (`index.moduleOf`); with `scope: 'module-level'`, only the ones a MODULE
 * DECLARES (`index.declaredBy`), so an import in a function or a class body is left out, an import in a
 * module-level `if` or `try` is not. An IMPORT read with no IMPORTS edge counts `no-edge`; each of its
 * IMPORTS edges goes through `usableDefiners`, and each definer whose file has a MODULE other than the
 * importer's gives one edge `{ from: importer MODULE id, to: that MODULE id, via: IMPORT id }`. A
 * self-import gives no edge and counts nothing. Edges come in IMPORT payload order, then edge order,
 * then definer order; a repeated pair is kept (consumers count distinct ends).
 *
 * Whole-module imports (`import pkg.b`, `from . import b`) write no IMPORTS edge today (they answer
 * module-binding), so they are not seen: they count `no-edge`. U6d.1b's `target_module` carrier is a
 * second source of ModuleEdges, concatenated with this one.
 */
export function importsModuleEdges(
  _index: GraphIndex,
  _scope: 'module-level' | 'any',
): ModuleEdges {
  throw new Error('SEAT: importsModuleEdges (U6d.1)');
}
