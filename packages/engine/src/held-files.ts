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
import type { EdgeRow, NodeRow } from '@cpg/store';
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
  /**
   * `properties.all_names` as extracted, present only on a MEMBER whose `name` is `__all__` and
   * that `declared` holds for, and only when the extraction has that property (decision 134).
   */
  readonly allNames?: PropertyValue;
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
export interface HeldCall {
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

/**
 * The held form of `file`, as HeldFile's fields say. Pure: `file` is not changed, and the result
 * shares the extraction's `symbols`, `refSites`, `stats` and CALLS EdgeElements but never its
 * `nodes` or `edges` arrays.
 */
export function compactFile(file: ExtractedFile): HeldFile {
  throw new Error(`SEAT: compactFile(${file.path}) (BMO-157)`);
}

/**
 * The extraction the resolve pass seals for a held file: built afresh for each pass and never held.
 * - `path`, `grammarId`, `revision_id`, `stats`, `elementDigest`, `interfaceHash`, `symbols` and
 *   `refSites`: the held file's.
 * - `nodes`: one NodeElement per `held.lookup` entry, in order: `{ label, id, file: held.path,
 *   revision_id: held.revision_id, tier: 'structural', range, nameRange (when present), properties
 *   }`, where `properties` holds `name` when the entry has one, `import_fallback: true` when it has
 *   `importFallback`, and `all_names` when it has `allNames`.
 * - `edges`: for each entry with `defines`, in order, `{ type: 'DEFINES', from: { by: 'id', label,
 *   key: id }, to: { by: 'fqn', label: 'SYMBOL', key: defines }, properties: {} }`; then for each
 *   entry that is `declared`, in order, `{ type: 'DECLARES', from: { by: 'id', label: 'MODULE', key:
 *   the id of the first MODULE entry }, to: { by: 'id', label, key: id }, properties: {} }`; then
 *   each `held.calls` edge, in order.
 * Over it, `createDefinitionLookup` answers every query (`symbolAt`, `symbolNamed`, `hasSymbol`,
 * `isIndexed`, `importBindings`, `dunderAll`) as over the full extraction, `sealExtractedFiles`
 * reads the same paths and ref sites, and `applyResolutions` reads the same CALLS sources.
 */
export function lookupFile(held: HeldFile): ExtractedFile {
  throw new Error(`SEAT: lookupFile(${held.path}) (BMO-157)`);
}

/**
 * A dependent's replace-file, rebuilt without its extraction (controller decisions 191a, 192):
 * byte for byte the op `toWriteOp(file, resolution.resolved, seq)` (@cpg/store) of the ResolvedFile
 * the pass would give for the full extraction, where `slice` is the built-in memory store's
 * `readFile(held.path)`, read after the batch's earlier writes. Its rows and edges are those of the
 * file's last applied replace-file, in that op's order. SOURCE_FILE stays the caller's
 * (`attachSourceFile`).
 * - First, a check: the rows of `slice.nodes` whose label is not FILE must number `held.nodeCount`,
 *   and the edges of `slice.edges` whose type is none of CALLS, IMPORTS, INHERITS_FROM and
 *   SOURCE_FILE must number `held.edgeCount - held.calls.length`. Otherwise it throws `Error('held
 *   file <path> does not match the store: <rows> file-owned rows and <edges> extractor edges,
 *   held <nodeCount> and <edgeCount - calls.length>')`, so the batch rejects and is retried or
 *   reported degraded: a write the engine cannot stand behind is never made.
 * - `nodes`: for each row of `slice.nodes` whose label is not FILE, in order, `{ label, key,
 *   properties }` where `properties` is, in this key order: the row's own properties other than
 *   `resolution_status`, `resolution_reason`, `target_module`, `file`, `revision_id`, `range` and
 *   `name_range`, in their order; then `resolution.carrier.get(key)`'s, in its order; then `file`,
 *   `revision_id` and `range` from the row, and `name_range` when the row has it. Then one row per
 *   element of `[...held.symbols, ...resolution.carried]`, in order: `{ label: 'SYMBOL', key: fqn,
 *   properties: { ...its properties, fqn, language } }`. Then `{ label: 'FILE', key: held.path,
 *   properties: { interface_hash: held.interfaceHash, loc: held.stats.lineCount } }`.
 * - `edges`: the extraction's edges, rebuilt in order: `slice.edges` without those of type CALLS,
 *   IMPORTS, INHERITS_FROM and SOURCE_FILE, with each `held.calls` edge at its `index`; leaving out
 *   each held CALLS edge E for which `resolution.resolved` holds a CALLS edge R with `R.from.key ===
 *   E.from.key` and either R's `status` property is `'resolved'` or `'external'`, or `R.to.key ===
 *   E.to.key` (decisions 123 and 139, as ResolvedFile.file's `edges`). Then `resolution.resolved`,
 *   in order. A slice row is kept as it is; an EdgeElement becomes `{ type, fromLabel: from.label,
 *   fromKey: from.key, toLabel: to.label, toKey: to.key, properties: a copy of its properties }`.
 * - `kind: 'replace-file'`, `file: held.path`, `seq`, `revision_id: held.revision_id`.
 * Pure: reads `held`, `slice` and `resolution` and changes none of them.
 */
export function rebuildReplaceFile(
  held: HeldFile,
  slice: FileSlice,
  resolution: CompactResolution,
  seq: number,
): ReplaceFileOp {
  throw new Error(
    `SEAT: rebuildReplaceFile(${held.path}, ${String(slice.nodes.length)} rows, ${String(resolution.resolved.length)} edges, ${String(seq)}) (BMO-157)`,
  );
}
