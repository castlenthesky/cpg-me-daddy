// The watch's compact held form of each extracted file (BMO-157; owner decision 187, controller
// decisions 191 and 192). The watch keeps, per file, what the batch resolve pass reads of a file it
// does not extract, and what a dependent's replace-file needs besides the built-in store's slice of
// that file. A held file has no `nodes` array and no full `edges` array: the only edges it keeps
// are the extractor's CALLS, because decisions 123 and 139 drop some of them from the written op,
// so the store cannot give them back (controller decision 192: Option A).

import type {
  EdgeElement,
  ExtractedFile,
  GrammarId,
  NodeElement,
  PropertyValue,
  RefSite,
  SymbolElement,
} from '@cpg/extract';
import type { SourceRange, WorkspacePath } from '@cpg/model';
import { toWriteOp, type EdgeRow, type NodeRow } from '@cpg/store';
import type { ReplaceFileOp } from './code-tier';

/**
 * One node of an extraction that `createDefinitionLookup` reads (C-RESOLVE; `@cpg/resolve`
 * `src/lookup.ts`), kept as data, never as a NodeElement.
 */
export interface HeldLookupNode {
  readonly id: string;
  readonly label: NodeElement['label'];
  readonly range: SourceRange;
  /** The node's `nameRange`, when it has one. */
  readonly nameRange?: SourceRange;
  /** `properties.name`, when it is a string. */
  readonly name?: string;
  /** Present only when `properties.import_fallback` is `true` (controller decision 166). */
  readonly importFallback?: true;
  /** `properties.exported`, present only when it is a boolean (controller decision 205). */
  readonly exported?: boolean;
  /**
   * `properties.all_names` as extracted, present only on a MEMBER whose `name` is `__all__` and
   * that `declared` holds for, and only when the extraction has that property (decision 134).
   */
  readonly allNames?: PropertyValue;
  /** Present only beside `allNames`, when `properties.all_exact` is `true` (decision 347f). */
  readonly allExact?: true;
  /** Present only when `properties.annotation_only` is `true` (decision 347f). */
  readonly annotationOnly?: true;
  /**
   * Present only when `properties.inline` is `true`, on an entry with `defines` (an assigned
   * function's SYMBOL binds no name of the module, BMO-263) or on the function a field holds: a
   * METHOD kept, without `defines`, because its name token is that of a MEMBER that has one
   * (DefinitionLookup.holdsFunction, loop 13 decision 597).
   */
  readonly inline?: true;
  /**
   * `properties.source_text`, present only on an IMPORT that `declared` holds for, that no ref site
   * of kind `import` of the extraction names by `nodeId`, and whose `source_text` is a non-empty
   * string (BMO-204: a side-effect import's specifier, which the resolve pass asks Resolver.loads).
   */
  readonly sourceText?: string;
  /**
   * The `to.key` of the LAST edge of the extraction, in edge order, of type DEFINES whose `from` is
   * `{ by: 'id', key: id }` and whose `to` is by fqn; absent when there is none.
   */
  readonly defines?: string;
  /**
   * True when an edge of the extraction of type DECLARES, from by id to by id, has this id as its
   * `to.key` and the id of one of the extraction's MODULE nodes as its `from.key`.
   */
  readonly declared: boolean;
}

/** One CALLS edge of an extraction (the extractor's I11 edge), with its index in `edges`. */
interface HeldCall {
  readonly index: number;
  readonly edge: EdgeElement;
}

/** One extracted file, as the watch holds it between batches. */
export interface HeldFile {
  readonly path: WorkspacePath;
  readonly grammarId: GrammarId;
  readonly revision_id: string;
  readonly stats: ExtractedFile['stats'];
  readonly elementDigest: string;
  readonly interfaceHash: string;
  /** The extraction's `symbols`, the same array. */
  readonly symbols: readonly SymbolElement[];
  /** The extraction's `refSites`, the same array. */
  readonly refSites: readonly RefSite[];
  /**
   * The extraction's `exports`, the same object (controller decision 205); no `exports` key when the
   * extraction has none.
   */
  readonly exports?: ExtractedFile['exports'];
  /**
   * The extraction's `syntaxError` (L5f, decisions 327 and 328b); no `syntaxError` key when the
   * extraction has none.
   */
  readonly syntaxError?: string;
  /** The extraction's `unextracted`, the same array (loop 13 decision 630); no key when it has none. */
  readonly unextracted?: readonly string[];
  /** The extraction's `moduleNames`, the same array (loop 15 decision 773); no key when it has none. */
  readonly moduleNames?: readonly string[];
  /**
   * The extraction's `typeMembers`, the same array (BMO-229 R1a, controller decisions 378 and 379:
   * DefinitionLookup.typeMembers reads it, so the held form keeps it, as it keeps `exports`); no
   * `typeMembers` key when the extraction has none.
   */
  readonly typeMembers?: ExtractedFile['typeMembers'];
  /**
   * The extraction's `returnTypes`, the same array (BMO-229 R1c, controller decision 411:
   * DefinitionLookup.declaredReturns reads it, so the held form keeps it, as it keeps `typeMembers`);
   * no `returnTypes` key when the extraction has none.
   */
  readonly returnTypes?: ExtractedFile['returnTypes'];
  /**
   * The extraction's `typeBases`, the same array (BMO-229 R1f, controller decision 419:
   * DefinitionLookup.typeBases reads it, so the held form keeps it, as it keeps `typeMembers`); no
   * `typeBases` key when the extraction has none.
   */
  readonly typeBases?: ExtractedFile['typeBases'];
  /**
   * The extraction's `augmentation`, the same object (BMO-237, controller decisions 423 and 427:
   * DefinitionLookup.augmented reads it, so the held form keeps it, as it keeps `typeBases`); no
   * `augmentation` key when the extraction has none.
   */
  readonly augmentation?: ExtractedFile['augmentation'];
  /**
   * The extraction's `pythonClasses`, the same object (BMO-244 part 1, controller decisions 432 and
   * 437: DefinitionLookup.pythonClasses reads it, so the held form keeps it, as it keeps
   * `typeBases`); no `pythonClasses` key when the extraction has none.
   */
  readonly pythonClasses?: ExtractedFile['pythonClasses'];
  /**
   * One entry per node of the extraction, in node order, that is a MODULE; or that `defines` names
   * a SYMBOL for; or that `declared` holds for and is an IMPORT, or a MEMBER whose `name` property
   * is `__all__`. No other node is kept.
   */
  readonly lookup: readonly HeldLookupNode[];
  /** Every CALLS edge of the extraction, in edge order (the same EdgeElement objects). */
  readonly calls: readonly HeldCall[];
  /** `nodes.length` of the extraction. */
  readonly nodeCount: number;
  /** `edges.length` of the extraction. */
  readonly edgeCount: number;
}

/**
 * What the resolve pass says of a file it was given as a HeldFile (`runResolvePass`): the parts of
 * its ResolvedFile that a dependent's rebuilt replace-file takes (`rebuildReplaceFile`).
 */
export interface CompactResolution {
  /**
   * The resolution carrier (controller decisions 148, 155): every entry of applyResolutions'
   * `nodeProperties` whose key is the `nodeId` of one of this file's ref sites, in
   * `nodeProperties` order. ResolvedFile.file's nodes carry exactly these, each over its own node.
   */
  readonly carrier: ReadonlyMap<string, Readonly<Record<string, PropertyValue>>>;
  /** The SymbolElements ResolvedFile.file appends to the file's own `symbols`, in that order. */
  readonly carried: readonly SymbolElement[];
  /** As ResolvedFile.resolved: this file's applyResolutions edges, in applyResolutions' order. */
  readonly resolved: readonly EdgeElement[];
}

/** The store's slice of one file (`GraphStore.readFile`). */
export interface FileSlice {
  readonly nodes: readonly NodeRow[];
  readonly edges: readonly EdgeRow[];
}

/** A range as a key: two tokens of one file are one token when their starts are. */
const rangeKey = ({ startRow, startColumn }: SourceRange): string =>
  `${String(startRow)}:${String(startColumn)}`;

/**
 * The held form of `file`, as HeldFile's fields say. Pure: `file` is not changed, and the result
 * shares the extraction's `symbols`, `refSites`, `stats` and CALLS EdgeElements but never its
 * `nodes` or `edges` arrays.
 */
export function compactFile(file: ExtractedFile): HeldFile {
  // REAL
  const modules = new Set<string>();
  for (const node of file.nodes) {
    if (node.label === 'MODULE') modules.add(node.id);
  }

  const defines = new Map<string, string>();
  const declared = new Set<string>();
  const calls: HeldCall[] = [];
  for (let i = 0; i < file.edges.length; i += 1) {
    const edge = file.edges[i];
    if (edge === undefined) continue;
    if (edge.type === 'CALLS') {
      calls.push({ index: i, edge });
      continue;
    }
    if (edge.from.by !== 'id') continue;
    if (edge.type === 'DEFINES' && edge.to.by === 'fqn') {
      defines.set(edge.from.key, edge.to.key);
    } else if (edge.type === 'DECLARES' && edge.to.by === 'id' && modules.has(edge.from.key)) {
      declared.add(edge.to.key);
    }
  }

  const fieldNames = new Set<string>();
  for (const node of file.nodes) {
    if (node.label === 'MEMBER' && node.nameRange !== undefined && defines.has(node.id)) {
      fieldNames.add(rangeKey(node.nameRange));
    }
  }
  const importSiteNodes = new Set<string>();
  for (const site of file.refSites) if (site.kind === 'import') importSiteNodes.add(site.nodeId);
  const lookup: HeldLookupNode[] = [];
  for (const node of file.nodes) {
    const isDeclared = declared.has(node.id);
    const definedFqn = defines.get(node.id);
    const nameProp = node.properties['name'];
    const isDeclaredDunderAll = isDeclared && node.label === 'MEMBER' && nameProp === '__all__';
    const isInline = node.label === 'METHOD' && node.properties['inline'] === true;
    const isFieldFunction =
      isInline && node.nameRange !== undefined && fieldNames.has(rangeKey(node.nameRange));
    if (
      node.label !== 'MODULE' &&
      definedFqn === undefined &&
      !isFieldFunction &&
      !(isDeclared && node.label === 'IMPORT') &&
      !isDeclaredDunderAll
    ) {
      continue;
    }
    const exportedProp = node.properties['exported'];
    const allNamesProp = node.properties['all_names'];
    const sourceTextProp = node.properties['source_text'];
    lookup.push({
      id: node.id,
      label: node.label,
      range: node.range,
      ...(node.nameRange !== undefined ? { nameRange: node.nameRange } : {}),
      ...(typeof nameProp === 'string' ? { name: nameProp } : {}),
      ...(node.properties['import_fallback'] === true ? { importFallback: true } : {}),
      ...(typeof exportedProp === 'boolean' ? { exported: exportedProp } : {}),
      ...(isDeclaredDunderAll && allNamesProp !== undefined ? { allNames: allNamesProp } : {}),
      ...(isDeclaredDunderAll && node.properties['all_exact'] === true ? { allExact: true } : {}),
      ...(node.properties['annotation_only'] === true ? { annotationOnly: true } : {}),
      ...(isInline ? { inline: true } : {}),
      ...(isDeclared &&
      node.label === 'IMPORT' &&
      !importSiteNodes.has(node.id) &&
      typeof sourceTextProp === 'string' &&
      sourceTextProp !== ''
        ? { sourceText: sourceTextProp }
        : {}),
      ...(definedFqn !== undefined ? { defines: definedFqn } : {}),
      declared: isDeclared,
    });
  }

  return {
    path: file.path,
    grammarId: file.grammarId,
    revision_id: file.revision_id,
    stats: file.stats,
    elementDigest: file.elementDigest,
    interfaceHash: file.interfaceHash,
    symbols: file.symbols,
    refSites: file.refSites,
    ...(file.exports !== undefined ? { exports: file.exports } : {}),
    ...(file.syntaxError !== undefined ? { syntaxError: file.syntaxError } : {}),
    ...(file.unextracted !== undefined ? { unextracted: file.unextracted } : {}),
    ...(file.typeMembers !== undefined ? { typeMembers: file.typeMembers } : {}),
    ...(file.returnTypes !== undefined ? { returnTypes: file.returnTypes } : {}),
    ...(file.typeBases !== undefined ? { typeBases: file.typeBases } : {}),
    ...(file.moduleNames !== undefined ? { moduleNames: file.moduleNames } : {}),
    ...(file.augmentation !== undefined ? { augmentation: file.augmentation } : {}),
    ...(file.pythonClasses !== undefined ? { pythonClasses: file.pythonClasses } : {}),
    lookup,
    calls,
    nodeCount: file.nodes.length,
    edgeCount: file.edges.length,
  };
}

/**
 * The extraction the resolve pass seals for a held file: built afresh for each pass and never held.
 * - `path`, `grammarId`, `revision_id`, `stats`, `elementDigest`, `interfaceHash`, `symbols` and
 *   `refSites`: the held file's; `exports` the held file's when it has one, else no `exports` key;
 *   `syntaxError` the held file's when it has one, else no `syntaxError` key (L5f); `unextracted`
 *   alike (loop 13 decision 630); `typeMembers`
 *   the held file's when it has one, else no `typeMembers` key (BMO-229 R1a); `returnTypes`
 *   alike (BMO-229 R1c), `typeBases` alike (BMO-229 R1f), `augmentation` alike (BMO-237), and
 *   `pythonClasses` alike (BMO-244 part 1).
 * - `nodes`: one NodeElement per `held.lookup` entry, in order: `{ label, id, file: held.path,
 *   revision_id: held.revision_id, tier: 'structural', range, nameRange (when present), properties
 *   }`, where `properties` holds `name` when the entry has one, `import_fallback: true` when it has
 *   `importFallback`, `exported` when it has `exported`, `all_names` when it has `allNames`,
 *   `all_exact: true` when it has `allExact`, `annotation_only: true` when it has
 *   `annotationOnly`, `inline: true` when it has `inline` (BMO-263), and `source_text` when it has
 *   `sourceText` (BMO-204).
 * - `edges`: for each entry with `defines`, in order, `{ type: 'DEFINES', from: { by: 'id', label,
 *   key: id }, to: { by: 'fqn', label: 'SYMBOL', key: defines }, properties: {} }`; then for each
 *   entry that is `declared`, in order, `{ type: 'DECLARES', from: { by: 'id', label: 'MODULE', key:
 *   the id of the first MODULE entry }, to: { by: 'id', label, key: id }, properties: {} }`; then
 *   each `held.calls` edge, in order.
 * Over it, `createDefinitionLookup` answers every query (`symbolAt`, `symbolNamed`, `hasSymbol`,
 * `isIndexed`, `importBindings`, `dunderAll`, `moduleExports`, `definerExported`) as over the full
 * extraction, `sealExtractedFiles`
 * reads the same paths and ref sites, and `applyResolutions` reads the same CALLS sources.
 */
export function lookupFile(held: HeldFile): ExtractedFile {
  // REAL
  const firstModuleId = held.lookup.find((entry) => entry.label === 'MODULE')?.id ?? '';
  const nodes: NodeElement[] = held.lookup.map((entry) => ({
    label: entry.label,
    id: entry.id,
    file: held.path,
    revision_id: held.revision_id,
    tier: 'structural',
    range: entry.range,
    ...(entry.nameRange !== undefined ? { nameRange: entry.nameRange } : {}),
    properties: {
      ...(entry.name !== undefined ? { name: entry.name } : {}),
      ...(entry.importFallback === true ? { import_fallback: true } : {}),
      ...(entry.exported !== undefined ? { exported: entry.exported } : {}),
      ...(entry.allNames !== undefined ? { all_names: entry.allNames } : {}),
      ...(entry.allExact === true ? { all_exact: true } : {}),
      ...(entry.annotationOnly === true ? { annotation_only: true } : {}),
      ...(entry.inline === true ? { inline: true } : {}),
      ...(entry.sourceText !== undefined ? { source_text: entry.sourceText } : {}),
    },
  }));

  const edges: EdgeElement[] = [];
  for (const entry of held.lookup) {
    if (entry.defines === undefined) continue;
    edges.push({
      type: 'DEFINES',
      from: { by: 'id', label: entry.label, key: entry.id },
      to: { by: 'fqn', label: 'SYMBOL', key: entry.defines },
      properties: {},
    });
  }
  for (const entry of held.lookup) {
    if (!entry.declared) continue;
    edges.push({
      type: 'DECLARES',
      from: { by: 'id', label: 'MODULE', key: firstModuleId },
      to: { by: 'id', label: entry.label, key: entry.id },
      properties: {},
    });
  }
  for (const call of held.calls) {
    edges.push(call.edge);
  }

  return {
    path: held.path,
    grammarId: held.grammarId,
    revision_id: held.revision_id,
    stats: held.stats,
    elementDigest: held.elementDigest,
    interfaceHash: held.interfaceHash,
    nodes,
    edges,
    symbols: held.symbols,
    refSites: held.refSites,
    ...(held.exports !== undefined ? { exports: held.exports } : {}),
    ...(held.syntaxError !== undefined ? { syntaxError: held.syntaxError } : {}),
    ...(held.unextracted !== undefined ? { unextracted: held.unextracted } : {}),
    ...(held.typeMembers !== undefined ? { typeMembers: held.typeMembers } : {}),
    ...(held.returnTypes !== undefined ? { returnTypes: held.returnTypes } : {}),
    ...(held.typeBases !== undefined ? { typeBases: held.typeBases } : {}),
    ...(held.moduleNames !== undefined ? { moduleNames: held.moduleNames } : {}),
    ...(held.augmentation !== undefined ? { augmentation: held.augmentation } : {}),
    ...(held.pythonClasses !== undefined ? { pythonClasses: held.pythonClasses } : {}),
  };
}

/** A file as a resolve pass is given it: extracted now, or held. */
export type PassFile = ExtractedFile | HeldFile;

export const isHeldFile = (file: PassFile): file is HeldFile => !('nodes' in file);

/** The extraction a resolve pass reads of `file`: itself, or `lookupFile` of a HeldFile. */
export const extractionOf = (file: PassFile): ExtractedFile =>
  isHeldFile(file) ? lookupFile(file) : file;

/** The resolution carrier: the node properties the resolve pass writes (controller decisions 148, 155). */
export const RESOLUTION_CARRIER: readonly string[] = [
  'resolution_status',
  'resolution_reason',
  'target_module',
  'target_symbol',
  'base_resolution_status',
  'base_resolution_reason',
  'base_target_symbol',
  'base_target_module',
];
const OMIT_SLICE_NODE_PROPERTIES: ReadonlySet<string> = new Set([
  ...RESOLUTION_CARRIER,
  'file',
  'revision_id',
  'range',
  'name_range',
]);

/** The edges a file's rows get from the resolve pass. The store compares them too (C-STORE INV-26). */
export const RESOLVED_EDGE_TYPES: ReadonlySet<EdgeRow['type']> = new Set([
  'CALLS',
  'REFERENCES',
  'USES_TYPE',
  'IMPORTS',
  'INHERITS_FROM',
  'LOADS',
  // Schema version 15 (ND-17): attachPackageImports adds them again, from the rebuilt op.
  'IMPORTS_PACKAGE',
]);
const SKIP_SLICE_EDGE_TYPES: ReadonlySet<EdgeRow['type']> = new Set([
  ...RESOLVED_EDGE_TYPES,
  'SOURCE_FILE',
]);

/**
 * Why `slice` (the store's `readFile(held.path)`) cannot rebuild `held`'s replace-file, or
 * `undefined` when it can (controller decisions 191a, 192, 197). The store holds the file at
 * another revision than the watch does only after a degraded batch: the memory store applied part
 * of a save whose batch then failed, and nothing else advanced (C-WATCH INV-22). In order:
 * - Each row of `slice.nodes`, in order, FILE row included, must have `properties.revision_id ===
 *   held.revision_id`. The first that does not gives `held file <path> does not match the store:
 *   <label> row <key> is at revision <revision_id: as it is when a string, JSON otherwise, none when
 *   absent>, held <held.revision_id>`.
 * - The rows whose label is not FILE must number `held.nodeCount`, and the edges whose type is none
 *   of CALLS, IMPORTS, LOADS (BMO-204), INHERITS_FROM and SOURCE_FILE must number `held.edgeCount -
 *   held.calls.length`. Otherwise: `held file <path> does not match the store: <rows> file-owned
 *   rows and <edges> extractor edges, held <nodeCount> and <edgeCount - calls.length>`.
 * Pure.
 */
export function sliceMismatch(held: HeldFile, slice: FileSlice): string | undefined {
  // REAL
  const said = `held file ${held.path} does not match the store`;
  for (const row of slice.nodes) {
    const revision = row.properties['revision_id'];
    if (revision !== held.revision_id) {
      const shown =
        revision === undefined
          ? 'none'
          : typeof revision === 'string'
            ? revision
            : JSON.stringify(revision);
      return `${said}: ${row.label} row ${row.key} is at revision ${shown}, held ${held.revision_id}`;
    }
  }
  const rows = slice.nodes.filter((row) => row.label !== 'FILE').length;
  const edges = slice.edges.filter((edge) => !SKIP_SLICE_EDGE_TYPES.has(edge.type)).length;
  const heldEdges = held.edgeCount - held.calls.length;
  if (rows !== held.nodeCount || edges !== heldEdges) {
    return `${said}: ${String(rows)} file-owned rows and ${String(edges)} extractor edges, held ${String(held.nodeCount)} and ${String(heldEdges)}`;
  }
  return undefined;
}

/**
 * A dependent's replace-file, rebuilt without its extraction (controller decisions 191a, 192):
 * byte for byte the op `toWriteOp(file, resolution.resolved, seq)` (@cpg/store) of the ResolvedFile
 * the pass would give for the full extraction, where `slice` is the built-in memory store's
 * `readFile(held.path)`, read after the batch's earlier writes. Its rows and edges are those of the
 * file's last applied replace-file, in that op's order. SOURCE_FILE stays the caller's
 * (`attachSourceFile`).
 * - First, a check: when `sliceMismatch(held, slice)` gives a reason it throws `Error(reason)`, so
 *   a write the engine cannot stand behind is never made. (The watch asks `sliceMismatch` first and
 *   never rebuilds a file that fails it: controller decision 197.)
 * - `nodes`: for each row of `slice.nodes` whose label is not FILE, in order, `{ label, key,
 *   properties }` where `properties` is, in this key order: the row's own properties other than
 *   `resolution_status`, `resolution_reason`, `target_module`, `target_symbol`,
 *   `base_resolution_status`, `base_resolution_reason`, `base_target_symbol`, `base_target_module`,
 *   `file`, `revision_id`, `range` and
 *   `name_range`, in their order; then `resolution.carrier.get(key)`'s, in its order; then `file`,
 *   `revision_id` and `range` from the row, and `name_range` when the row has it. Then one row per
 *   element of `[...held.symbols, ...resolution.carried]`, in order: `{ label: 'SYMBOL', key: fqn,
 *   properties: { ...its properties, fqn, language } }`. Then `{ label: 'FILE', key: held.path,
 *   properties: { interface_hash: held.interfaceHash, loc: held.stats.lineCount } }`, plus
 *   `syntax_error: held.syntaxError` after `loc` when the held file has one (L5f), then
 *   `unextracted` when it has that (loop 13 decision 630): byte for byte
 *   toWriteOp's FILE row for the full extraction.
 * - `edges`: the extraction's edges, rebuilt in order: `slice.edges` without those of type CALLS,
 *   IMPORTS, LOADS (BMO-204), INHERITS_FROM and SOURCE_FILE, with each `held.calls` edge at its
 *   `index`; leaving out each held CALLS edge E for which `resolution.resolved` holds a CALLS edge
 *   R with `R.from.key === E.from.key` and either R's `status` property is `'resolved'` or
 *   `'external'`, or `R.to.key === E.to.key` (decisions 123 and 139, as ResolvedFile.file's
 *   `edges`). Then `resolution.resolved`, in order. A slice row is kept as it is; an EdgeElement
 *   becomes `{ type, fromLabel: from.label, fromKey: from.key, toLabel: to.label, toKey: to.key,
 *   properties: a copy of its properties }`.
 * - `kind: 'replace-file'`, `file: held.path`, `seq`, `revision_id: held.revision_id`, and `build`
 *   as given (BMO-186, C-STORE INV-30): the index wrote the same file with toWriteOp's `build`.
 * Pure: reads `held`, `slice` and `resolution` and changes none of them.
 */
export function rebuildReplaceFile(
  held: HeldFile,
  slice: FileSlice,
  resolution: CompactResolution,
  seq: number,
  build: string,
): ReplaceFileOp {
  // REAL
  const mismatch = sliceMismatch(held, slice);
  if (mismatch !== undefined) throw new Error(mismatch);
  const fileOwnedRows = slice.nodes.filter(
    (row) => row.label !== 'FILE' && row.label !== 'PACKAGE',
  );
  const sliceExtractorEdges = slice.edges.filter((edge) => !SKIP_SLICE_EDGE_TYPES.has(edge.type));

  const resolvedCallSources = new Set<string>();
  const resolvedCallPairs = new Set<string>();
  for (const edge of resolution.resolved) {
    if (edge.type !== 'CALLS') continue;
    const edgeStatus = edge.properties['status'];
    if (edgeStatus === 'resolved' || edgeStatus === 'external') {
      resolvedCallSources.add(edge.from.key);
    } else {
      resolvedCallPairs.add(JSON.stringify([edge.from.key, edge.to.key]));
    }
  }

  const callKept: boolean[] = [];
  const keptCallEdges: EdgeElement[] = [];
  for (const { edge } of held.calls) {
    const keep =
      !resolvedCallSources.has(edge.from.key) &&
      !resolvedCallPairs.has(JSON.stringify([edge.from.key, edge.to.key]));
    callKept.push(keep);
    if (keep) keptCallEdges.push(edge);
  }

  const baseOp = toWriteOp(
    {
      path: held.path,
      grammarId: held.grammarId,
      revision_id: held.revision_id,
      stats: held.stats,
      elementDigest: held.elementDigest,
      interfaceHash: held.interfaceHash,
      nodes: [],
      edges: keptCallEdges,
      symbols: [...held.symbols, ...resolution.carried],
      refSites: held.refSites,
      ...(held.syntaxError !== undefined ? { syntaxError: held.syntaxError } : {}),
      ...(held.unextracted !== undefined ? { unextracted: held.unextracted } : {}),
    },
    resolution.resolved,
    seq,
    build,
  );

  const rebuiltSliceRows: NodeRow[] = fileOwnedRows.map((row) => {
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row.properties)) {
      if (OMIT_SLICE_NODE_PROPERTIES.has(key)) continue;
      properties[key] = Array.isArray(value) ? [...value] : value;
    }
    const carrier = resolution.carrier.get(row.key);
    if (carrier !== undefined) {
      for (const [key, value] of Object.entries(carrier)) {
        properties[key] = Array.isArray(value) ? [...value] : value;
      }
    }
    if (row.properties['file'] !== undefined) properties['file'] = row.properties['file'];
    if (row.properties['revision_id'] !== undefined) {
      properties['revision_id'] = row.properties['revision_id'];
    }
    if (row.properties['range'] !== undefined) properties['range'] = row.properties['range'];
    if (row.properties['name_range'] !== undefined) {
      properties['name_range'] = row.properties['name_range'];
    }
    return { label: row.label, key: row.key, properties };
  });

  const edges: EdgeRow[] = [];
  let callCursor = 0;
  let keptCallRowCursor = 0;
  let sliceCursor = 0;
  for (let i = 0; i < held.edgeCount; i += 1) {
    if (held.calls[callCursor]?.index === i) {
      if (callKept[callCursor]) {
        const callRow = baseOp.edges[keptCallRowCursor];
        if (callRow !== undefined) edges.push(callRow);
        keptCallRowCursor += 1;
      }
      callCursor += 1;
    } else {
      const sliceEdge = sliceExtractorEdges[sliceCursor];
      if (sliceEdge !== undefined) edges.push(sliceEdge);
      sliceCursor += 1;
    }
  }
  for (let i = keptCallEdges.length; i < baseOp.edges.length; i += 1) {
    const resolvedRow = baseOp.edges[i];
    if (resolvedRow !== undefined) edges.push(resolvedRow);
  }

  return {
    ...baseOp,
    nodes: [...rebuiltSliceRows, ...baseOp.nodes],
    edges,
  };
}
