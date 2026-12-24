/**
 * Who depends on a function: what the rules that rank or group functions read beside a call's own target
 * (hub, and centrality and community through projection.ts). Reads only @cpg/model, through graph.ts.
 *
 * - A function read as a value (REFERENCES, schema version 22; loop 13 decisions 596 and 597). A use is
 *   no call: nothing says when, or whether, the function runs. It counts as one all the same, because
 *   these rules ask who depends on a function, not who runs it: whoever passes, stores, returns or
 *   renders a function breaks with it as a caller does. A pair counts once, however often the one calls
 *   or uses the other, so a use never adds to a call.
 * - A function a field holds (`onUnload = () => {..}`), called or used through the field (loop 13
 *   decision 603). A function written where the field is assigned later (`this.f = () => {..}`) DEFINES
 *   the field's SYMBOL too, so the field stands for both. Known limit: the graph does not tell any other
 *   write (`this.f = g`, `this.f = make()`, one through another object), and the field then still stands
 *   for the functions written in it alone.
 */
import { readNodeLocation } from '@cpg/model';
import type { GraphEdge, GraphNode } from '@cpg/model';
import { countCallOnce, uniqueOfType, usableDefiners } from './graph';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';

/** `{ REFERENCES: tally }`, or `{}` for a tally that counts nothing (SkippedTally). */
// REAL
export function referencesTally(tally: Readonly<Record<string, number>>): SkippedTally {
  return Object.keys(tally).length === 0 ? {} : { REFERENCES: tally };
}

/** One place where a function is read as a value. */
interface FunctionUse {
  /** The METHOD the read is in, or the MODULE for one at module or class level. */
  readonly user: GraphNode;
  /** The METHODs that DEFINE what it reads: distinct, at least one (several for an overloaded function). */
  readonly functions: readonly GraphNode[];
}

/** `functionUses`' answer. */
export interface FunctionUses {
  readonly uses: readonly FunctionUse[];
  /** The places that gave no use, by reason (SkippedTally's keys, under REFERENCES). */
  readonly skipped: Readonly<Record<string, number>>;
}

const usesKept = new WeakMap<GraphIndex, FunctionUses>();
const heldKept = new WeakMap<GraphIndex, ReadonlyMap<string, GraphNode>>();

/**
 * Every place the REFERENCES edges of a METHOD or a MODULE tell. A place is one user, line and column:
 * an ambiguous read has an edge per candidate there and is one place, as an ambiguous call is one call
 * (BMO-266).
 *
 * Each edge goes through `functionDefiners`. A place counts in `skipped` once per reason an edge of it
 * was refused for, and once as `callee-not-function` when a definer is no METHOD (the resolve pass
 * writes no such edge). A read the resolver could not link has no edge and no carrier, so nothing here
 * counts it.
 *
 * Kept per index: the same index gives the same object.
 */
// REAL
export function functionUses(index: GraphIndex): FunctionUses {
  const kept = usesKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildUses(index);
  usesKept.set(index, built);
  return built;
}

function buildUses(index: GraphIndex): FunctionUses {
  const uses: FunctionUse[] = [];
  const skipped: Record<string, number> = {};
  for (const user of [...uniqueOfType(index, 'METHOD'), ...uniqueOfType(index, 'MODULE')]) {
    for (const edges of places(index.out('REFERENCES', user.id))) {
      const refused: Record<string, number> = {};
      const functions = new Map<string, GraphNode>();
      for (const definer of edges.flatMap((edge) => functionDefiners(index, edge, refused))) {
        if (definer.type === 'METHOD') functions.set(definer.id, definer);
        else refused['callee-not-function'] = 1;
      }
      countCallOnce(skipped, refused);
      if (functions.size > 0) uses.push({ user, functions: [...functions.values()] });
    }
  }
  return { uses, skipped };
}

/** The REFERENCES edges of one user, by the place they are read at. */
function places(edges: readonly GraphEdge[]): Iterable<readonly GraphEdge[]> {
  const byPlace = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const place = `${String(edge.data?.['line'])}:${String(edge.data?.['column'])}`;
    const list = byPlace.get(place);
    if (list === undefined) byPlace.set(place, [edge]);
    else list.push(edge);
  }
  return byPlace.values();
}

/**
 * `usableDefiners` of a CALLS or REFERENCES edge, with each field that holds a function written there
 * read as that function: for a MEMBER, the inline METHOD that DEFINES nothing and whose name token is
 * the MEMBER's, as DefinitionLookup.holdsFunction reads it (loop 13 decision 597). Any other definer
 * stays as it is, a MEMBER that holds no function included. `skipped` counts as usableDefiners counts.
 */
// REAL
export function functionDefiners(
  index: GraphIndex,
  edge: GraphEdge,
  skipped: Record<string, number>,
): readonly GraphNode[] {
  return usableDefiners(index, edge, skipped).map((definer) => {
    const token = definer.type === 'MEMBER' ? nameToken(definer) : undefined;
    return (token === undefined ? undefined : heldFunctions(index).get(token)) ?? definer;
  });
}

/** `functionDefiners` of an `ambiguous` edge's candidate, read as a resolved edge's. Nothing is tallied. */
// REAL
export function candidateDefiners(index: GraphIndex, edge: GraphEdge): readonly GraphNode[] {
  return functionDefiners(index, { ...edge, data: { ...edge.data, status: 'resolved' } }, {});
}

/** Every inline METHOD that DEFINES nothing, by its name token. Kept per index. */
function heldFunctions(index: GraphIndex): ReadonlyMap<string, GraphNode> {
  const kept = heldKept.get(index);
  if (kept !== undefined) return kept;
  const built = new Map<string, GraphNode>();
  for (const node of uniqueOfType(index, 'METHOD')) {
    if (node.data?.['inline'] !== true || index.out('DEFINES', node.id).length > 0) continue;
    const token = nameToken(node);
    if (token !== undefined) built.set(token, node);
  }
  heldKept.set(index, built);
  return built;
}

/** Where a node's name starts, with its file; undefined for a node with no readable name range. */
function nameToken(node: GraphNode): string | undefined {
  const location = readNodeLocation(node);
  if (location.state !== 'present' || location.value.nameRange === undefined) return undefined;
  const { startRow, startColumn } = location.value.nameRange;
  return `${String(startRow)}:${String(startColumn)}:${location.value.filePath}`;
}
