// runResolvePass's step 5, after applyFile: a file's edges and node properties as its replace-file
// takes them.

import type { EdgeElement, ExtractedFile, ExtractedFileSet, SymbolElement } from '@cpg/extract';
import type { AppliedFile } from '@cpg/resolve';
import type { CompactResolution } from '../held-files';

/** One file as its replace-file takes it after the pass. */
export interface ResolvedFile {
  /**
   * The extracted file with three changes, everything else as extracted:
   * - `nodes`: each node whose id applyResolutions' `nodeProperties` holds carries those properties
   *   besides its own (the resolution carrier, controller decisions 148, 155, 272, 273: `resolution_status`,
   *   `resolution_reason`, `target_module`, `target_symbol`, `base_resolution_status`,
   *   `base_resolution_reason`, `base_target_symbol`, `base_target_module`), in place; every other node is the extracted one.
   * - `edges` without each CALLS edge E for which `resolved` has a CALLS edge R with `R.from.key ===
   *   E.from.key` and either R's `status` property is `'resolved'` or `'external'`, whatever either
   *   edge's target (controller decision 139: one CALLS edge per CALL; the resolver's edge, with its
   *   status, reason, confidence and resolvedBy, replaces the extractor's I11 edge of that CALL), or
   *   `R.to.key === E.to.key` (decision 123, which 139 amends: one edge per (CALL, SYMBOL) pair).
   *   Every other extractor edge stays as it is: an I11 edge of a CALL the resolver left unresolved
   *   or declined, or whose answer gave no edge (droppedNoSymbol), and of a CALL whose resolver edges
   *   all say `'ambiguous'` and name other targets (decision 139 names resolved and external only; an
   *   ambiguous answer has one edge per candidate, BMO-266, and the extractor gives no I11 edge to a
   *   method call, so only python-path's call of an import fallback, decision 315, meets one, and that
   *   names the I11 edge's own target: the same-pair rule replaces it).
   * - `symbols` followed by one copy of the definer's SymbolElement for each `to.key` of `resolved`
   *   that `symbols` does not hold: the SymbolElement of that fqn in the first file of the sealed set
   *   (set order) whose `symbols` hold it, once per fqn, in `resolved` order. So the target of every
   *   edge is a row of the op whatever order the files are written in (C-STORE replace-file: an edge
   *   endpoint is a row of the op or an identity node already held; schema 04 SYMBOL: merge on key,
   *   a caller's save never nulls the definer's properties). A fqn no file holds adds nothing.
   */
  readonly file: ExtractedFile;
  /**
   * The edges of applyResolutions whose `from.key` is the `nodeId` of one of this file's ref sites
   * or the id of one of this file's IMPORT nodes (BMO-204: a side-effect import's LOADS has no ref
   * site), in applyResolutions' order. `[]` for a file with none.
   */
  readonly resolved: readonly EdgeElement[];
}

/** Each fqn's SymbolElement in the first file of the set that holds it. */
export type Definers = ReadonlyMap<string, SymbolElement>;

export function definersOf(set: ExtractedFileSet): Definers {
  const symbolByFqn = new Map<string, SymbolElement>();
  for (const file of set.files.values()) {
    for (const sym of file.symbols) {
      if (!symbolByFqn.has(sym.fqn)) symbolByFqn.set(sym.fqn, sym);
    }
  }
  return symbolByFqn;
}

/** The definers' rows `file` needs for its edges' targets: those it does not hold, once each. */
function carriedSymbols(
  file: ExtractedFile,
  resolved: readonly EdgeElement[],
  definers: Definers,
): SymbolElement[] {
  const heldFqns = new Set<string>(file.symbols.map((sym) => sym.fqn));
  const carried: SymbolElement[] = [];
  for (const edge of resolved) {
    const fqn = edge.to.key;
    if (heldFqns.has(fqn)) continue;
    const definerSymbol = definers.get(fqn);
    if (definerSymbol === undefined) continue;
    heldFqns.add(fqn);
    carried.push(definerSymbol);
  }
  return carried;
}

/** `file`'s edges less each CALLS edge the resolver's replace (decisions 123 and 139); the same array when none is. */
function keptEdges(file: ExtractedFile, resolved: readonly EdgeElement[]): ExtractedFile['edges'] {
  const callSources = new Set<string>();
  const callPairs = new Set<string>();
  for (const edge of resolved) {
    if (edge.type !== 'CALLS') continue;
    const edgeStatus = edge.properties['status'];
    if (edgeStatus === 'resolved' || edgeStatus === 'external') {
      callSources.add(edge.from.key);
    } else {
      callPairs.add(JSON.stringify([edge.from.key, edge.to.key]));
    }
  }
  if (callSources.size === 0 && callPairs.size === 0) return file.edges;
  return file.edges.filter(
    (edge) =>
      edge.type !== 'CALLS' ||
      (!callSources.has(edge.from.key) &&
        !callPairs.has(JSON.stringify([edge.from.key, edge.to.key]))),
  );
}

/** `file` as ResolvedFile.file says; `file` itself when the pass changes nothing of it. */
function withAnswers(
  file: ExtractedFile,
  resolved: readonly EdgeElement[],
  carried: readonly SymbolElement[],
  nodeProperties: AppliedFile['nodeProperties'],
): ExtractedFile {
  const edges = keptEdges(file, resolved);
  let changed = false;
  const nodes = file.nodes.map((node) => {
    const extra = nodeProperties.get(node.id);
    if (extra === undefined) return node;
    changed = true;
    return { ...node, properties: { ...node.properties, ...extra } };
  });
  if (edges === file.edges && carried.length === 0 && !changed) return file;
  return {
    ...file,
    nodes: changed ? nodes : file.nodes,
    edges,
    symbols: carried.length === 0 ? file.symbols : [...file.symbols, ...carried],
  };
}

/** `file`'s own part of what applyFile made of its answers; undefined when it has none. */
interface Applied {
  readonly file: ExtractedFile;
  readonly applied: AppliedFile | undefined;
}

const edgesOf = ({ applied }: Applied): readonly EdgeElement[] =>
  applied === undefined ? [] : [...applied.siteEdges, ...applied.loadEdges];

/** An extracted file after the pass. */
export function resolvedFile(of: Applied, definers: Definers): ResolvedFile {
  const { file, applied } = of;
  const resolved = edgesOf(of);
  const carried = carriedSymbols(file, resolved, definers);
  return {
    file: withAnswers(file, resolved, carried, applied?.nodeProperties ?? new Map()),
    resolved,
  };
}

/** A held file after the pass; `file` is the extraction that stands for it. */
export function compactResolution(of: Applied, definers: Definers): CompactResolution {
  const resolved = edgesOf(of);
  return {
    carrier: of.applied?.nodeProperties ?? new Map(),
    carried: carriedSymbols(of.file, resolved, definers),
    resolved,
  };
}
