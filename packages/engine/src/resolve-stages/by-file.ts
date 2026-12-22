// runResolvePass's step 5, after applyResolutions: its edges and node properties given back to the
// files they belong to, as each file's replace-file takes them.

import type {
  EdgeElement,
  ExtractedFile,
  ExtractedFileSet,
  PropertyValue,
  SymbolElement,
} from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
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

/** applyResolutions' `nodeProperties`, or one file's part of it. */
type Carrier = ReadonlyMap<string, Readonly<Record<string, PropertyValue>>>;

/** What applyResolutions made of the pass's batches. */
interface AppliedAnswers {
  readonly edges: readonly EdgeElement[];
  readonly nodeProperties: Carrier;
}

interface FilesAfterPass {
  /** Each ExtractedFile's, in set order. */
  readonly files: ReadonlyMap<WorkspacePath, ResolvedFile>;
  /** Each HeldFile's, in set order. */
  readonly compact: ReadonlyMap<WorkspacePath, CompactResolution>;
}

/** The file of each node a resolver's edge can start at: a ref site's node, or an IMPORT. */
function nodeOwners(set: ExtractedFileSet): Map<string, WorkspacePath> {
  const owners = new Map<string, WorkspacePath>();
  for (const site of set.refSites) owners.set(site.nodeId, site.filePath);
  for (const file of set.files.values()) {
    for (const node of file.nodes) {
      if (node.label === 'IMPORT') owners.set(node.id, file.path);
    }
  }
  return owners;
}

/** Each file's edges, in applyResolutions' order; an edge no file owns is in none. */
function edgesByFile(
  edges: readonly EdgeElement[],
  owners: ReadonlyMap<string, WorkspacePath>,
): Map<WorkspacePath, EdgeElement[]> {
  const byFile = new Map<WorkspacePath, EdgeElement[]>();
  for (const edge of edges) {
    const owner = owners.get(edge.from.key);
    if (owner === undefined) continue;
    const list = byFile.get(owner);
    if (list !== undefined) list.push(edge);
    else byFile.set(owner, [edge]);
  }
  return byFile;
}

/** Each fqn's SymbolElement in the first file of the set that holds it. */
function definers(set: ExtractedFileSet): Map<string, SymbolElement> {
  const symbolByFqn = new Map<string, SymbolElement>();
  for (const file of set.files.values()) {
    for (const sym of file.symbols) {
      if (!symbolByFqn.has(sym.fqn)) symbolByFqn.set(sym.fqn, sym);
    }
  }
  return symbolByFqn;
}

/** The part of `nodeProperties` that belongs to each held file. */
function carriersOfHeld(
  nodeProperties: Carrier,
  owners: ReadonlyMap<string, WorkspacePath>,
  heldPaths: ReadonlySet<WorkspacePath>,
): Map<WorkspacePath, Map<string, Readonly<Record<string, PropertyValue>>>> {
  const byFile = new Map<WorkspacePath, Map<string, Readonly<Record<string, PropertyValue>>>>();
  if (heldPaths.size === 0) return byFile;
  for (const [nodeId, props] of nodeProperties) {
    const owner = owners.get(nodeId);
    if (owner === undefined || !heldPaths.has(owner)) continue;
    const existing = byFile.get(owner);
    if (existing !== undefined) existing.set(nodeId, props);
    else byFile.set(owner, new Map([[nodeId, props]]));
  }
  return byFile;
}

/** The definers' rows `file` needs for its edges' targets: those it does not hold, once each. */
function carriedSymbols(
  file: ExtractedFile,
  resolved: readonly EdgeElement[],
  symbolByFqn: ReadonlyMap<string, SymbolElement>,
): SymbolElement[] {
  const heldFqns = new Set<string>(file.symbols.map((sym) => sym.fqn));
  const carried: SymbolElement[] = [];
  for (const edge of resolved) {
    const fqn = edge.to.key;
    if (heldFqns.has(fqn)) continue;
    const definerSymbol = symbolByFqn.get(fqn);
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
  nodeProperties: Carrier,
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

/** Gives each file of the set its part of `applied`; `heldPaths` names the HeldFiles among them. */
export function filesAfterPass(
  set: ExtractedFileSet,
  heldPaths: ReadonlySet<WorkspacePath>,
  { edges, nodeProperties }: AppliedAnswers,
): FilesAfterPass {
  const owners = nodeOwners(set);
  const resolvedByFile = edgesByFile(edges, owners);
  const symbolByFqn = definers(set);
  const carriers = carriersOfHeld(nodeProperties, owners, heldPaths);
  const files = new Map<WorkspacePath, ResolvedFile>();
  const compact = new Map<WorkspacePath, CompactResolution>();
  for (const [path, file] of set.files) {
    const resolved = resolvedByFile.get(path) ?? [];
    const carried = carriedSymbols(file, resolved, symbolByFqn);
    if (heldPaths.has(path)) {
      compact.set(path, { carrier: carriers.get(path) ?? new Map(), carried, resolved });
    } else {
      files.set(path, { file: withAnswers(file, resolved, carried, nodeProperties), resolved });
    }
  }
  return { files, compact };
}
