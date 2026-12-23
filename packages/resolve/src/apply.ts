// REAL (U6c.1a): applyResolutions, the DQ-03 fold. Adapted from archive
// 21754b4:packages/file-watcher/src/resolvePass.ts: edges only, never a symbol; its counters become
// ResolveReport.
import type {
  EdgeElement,
  ExtractedFile,
  ExtractedFileSet,
  PropertyValue,
  RefSite,
} from '@cpg/extract';
import { compareCodeUnits, makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  RefKind,
  Resolution,
  ResolutionReason,
  ResolutionStatus,
  ResolveBatch,
  ResolveReport,
} from './contract';
import { createDefinitionLookup } from './lookup';
import { statusRank } from './resolution';

const REF_KINDS: readonly RefKind[] = [
  'call',
  'import',
  'receiver',
  'receiver-type',
  'base',
  'reference',
  'type',
];

/** One site's answer as the carrier reads it: whether it wrote an edge, and what it said. */
interface SiteOutcome {
  readonly kind: RefKind;
  readonly row: number;
  readonly column: number;
  readonly wroteEdge: boolean;
  readonly status: ResolutionStatus;
  readonly reason: ResolutionReason | undefined;
  /** The answer's `module` when the set holds that file, else undefined. */
  readonly module: WorkspacePath | undefined;
  /** The fqn of the edge the site wrote (an edge an earlier site already wrote included); undefined when it wrote none. */
  readonly fqn: string | undefined;
}

type NodeProperties = Readonly<Record<string, PropertyValue>>;

/** What a file's batches say of it. */
interface FileAnswers {
  readonly byRef: ReadonlyMap<string, Resolution>;
  /** The files of each IMPORT node id, when a batch has `loads`. */
  readonly loads: ReadonlyMap<string, readonly WorkspacePath[]>;
}

/** What `batches`, all of one file, say: a later batch's entry replaces an earlier one's. */
function readBatches(batches: readonly ResolveBatch[]): FileAnswers {
  const byRef = new Map<string, Resolution>();
  const loads = new Map<string, readonly WorkspacePath[]>();
  for (const batch of batches) {
    for (const r of batch.resolutions) byRef.set(r.refId, r);
    for (const [key, files] of Object.entries(batch.loads ?? {})) loads.set(key, files);
  }
  return { byRef, loads };
}

/**
 * What the application of one file's answers counts, or a sum of such counts: the parts of a
 * ResolveReport that add up over files, each as `applyResolutions` says, and the edges written, by type.
 */
export interface ApplyTally {
  /** All six kinds, 0 when there is none. */
  readonly siteCount: ResolveReport['siteCount'];
  /** All six kinds; a kind's record holds only the statuses seen. */
  readonly statusCount: ResolveReport['statusCount'];
  readonly reasonCount: ResolveReport['reasonCount'];
  readonly byResolver: ResolveReport['byResolver'];
  readonly droppedNoSymbol: number;
  /** `siteEdges` and `loadEdges` by type; only the types seen. */
  readonly edgesByType: Readonly<Partial<Record<EdgeElement['type'], number>>>;
}

/** Adds the counts of `from` to `into`, key by key. */
function addCounts<K extends string>(
  into: Partial<Record<K, number>>,
  from: Readonly<Partial<Record<K, number>>>,
): void {
  for (const key in from) into[key] = (into[key] ?? 0) + (from[key] ?? 0);
}

/** The counts of the sites in scope, as they are visited. */
class SiteTally implements ApplyTally {
  readonly siteCount = {
    call: 0,
    import: 0,
    receiver: 0,
    'receiver-type': 0,
    base: 0,
    reference: 0,
    type: 0,
  };
  readonly statusCount: Record<RefKind, Partial<Record<ResolutionStatus, number>>> = {
    call: {},
    import: {},
    receiver: {},
    'receiver-type': {},
    base: {},
    reference: {},
    type: {},
  };
  readonly reasonCount: Partial<Record<ResolutionReason, number>> = {};
  readonly byResolver: Record<string, number> = {};
  readonly edgesByType: Partial<Record<EdgeElement['type'], number>> = {};
  droppedNoSymbol = 0;

  count(
    kind: RefKind,
    answer: Resolution | undefined,
    status: ResolutionStatus,
    reason: ResolutionReason | undefined,
  ): void {
    const { siteCount, statusCount, reasonCount, byResolver } = this;
    siteCount[kind] += 1;
    statusCount[kind][status] = (statusCount[kind][status] ?? 0) + 1;
    if (reason !== undefined) reasonCount[reason] = (reasonCount[reason] ?? 0) + 1;
    if (answer) byResolver[answer.resolvedBy] = (byResolver[answer.resolvedBy] ?? 0) + 1;
  }

  add(other: ApplyTally): void {
    addCounts(this.siteCount, other.siteCount);
    for (const kind of REF_KINDS) addCounts(this.statusCount[kind], other.statusCount[kind]);
    addCounts(this.reasonCount, other.reasonCount);
    addCounts(this.byResolver, other.byResolver);
    addCounts(this.edgesByType, other.edgesByType);
    this.droppedNoSymbol += other.droppedNoSymbol;
  }
}

/** The sum of `tallies`, a new object; of none, the tally of a file with no site. Changes none of them. */
export function sumTallies(tallies: Iterable<ApplyTally>): ApplyTally {
  const sum = new SiteTally();
  for (const tally of tallies) sum.add(tally);
  return sum;
}

/**
 * The ResolveReport of `tally`, the sum over every file in scope: its counts, `unresolvedRate` from
 * them, `edgeCount` the sum of `edgesByType`, `degradedBatches` as given, `backendRestarts` 0.
 */
export function reportOf(tally: ApplyTally, degradedBatches: number): ResolveReport {
  const { siteCount, statusCount, reasonCount, byResolver, droppedNoSymbol, edgesByType } = tally;
  const unresolvedRate: ResolveReport['unresolvedRate'] = {};
  for (const k of REF_KINDS) {
    if (siteCount[k] > 0) unresolvedRate[k] = (statusCount[k].unresolved ?? 0) / siteCount[k];
  }
  let edgeCount = 0;
  for (const count of Object.values(edgesByType)) edgeCount += count;
  return {
    siteCount,
    statusCount,
    reasonCount,
    byResolver,
    unresolvedRate,
    degradedBatches,
    backendRestarts: 0,
    edgeCount,
    droppedNoSymbol,
  };
}

/** The edges written so far, one per (type, from, to): the first. */
class EdgeList {
  readonly edges: EdgeElement[] = [];
  private readonly seen = new Set<string>();

  add(edge: EdgeElement): void {
    const { line = '', column = '' } = edge.properties;
    const key = `${edge.type}\0${edge.from.key}\0${edge.to.key}\0${String(line)}\0${String(column)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.edges.push(edge);
  }
}

/** The reason a site counts under: its answer's, or its own when no link looked (decision 122). */
function reasonOf(site: RefSite, answer: Resolution | undefined): ResolutionReason | undefined {
  return !answer || (statusRank(answer.status) === 0 && answer.reason === 'no-resolver')
    ? (site.declined ?? 'no-resolver')
    : answer.reason;
}

/** Whether a site of `kind` may write an edge when its answer, of rank >= 2, says `status`. */
function admitsEdge(kind: RefKind, status: ResolutionStatus): boolean {
  if (kind === 'base') return status === 'resolved' || status === 'external';
  if (kind === 'reference' || kind === 'type')
    return status === 'resolved' || status === 'ambiguous';
  return kind === 'call' || kind === 'import';
}

/** The symbol an answer names: its target's, else the one at its definition. */
function namedFqn(answer: Resolution, definitions: DefinitionLookup): string | undefined {
  if (answer.target !== undefined) return answer.target.fqn;
  const def = answer.definition;
  return def && definitions.symbolAt(def.filePath, def.position.row, def.position.column);
}

/** The symbols the site's edges go to: `fqn`, and a call's candidates, each that exists, in code-unit order. */
function edgeTargets(
  site: RefSite,
  answer: Resolution,
  fqn: string | undefined,
  definitions: DefinitionLookup,
): string[] {
  if (!admitsEdge(site.kind, answer.status)) return [];
  const isMany = site.kind === 'call' || site.kind === 'reference' || site.kind === 'type';
  const candidates = isMany ? (answer.candidates ?? []).map((c) => c.fqn) : [];
  const exists = (f: string | undefined): f is string =>
    f !== undefined && definitions.hasSymbol(f);
  return [...new Set([fqn, ...candidates])].filter(exists).toSorted();
}

function callEdge(site: RefSite, answer: Resolution, to: string): EdgeElement {
  return {
    type: 'CALLS',
    from: { by: 'id', label: 'CALL', key: site.nodeId },
    to: { by: 'fqn', label: 'SYMBOL', key: to },
    properties: {
      status: answer.status,
      ...(answer.reason !== undefined ? { reason: answer.reason } : {}),
      confidence: answer.confidence,
      resolvedBy: answer.resolvedBy,
    },
  };
}

function importEdge(site: RefSite, answer: Resolution, to: string): EdgeElement {
  return {
    type: 'IMPORTS',
    from: { by: 'id', label: 'IMPORT', key: site.nodeId },
    to: { by: 'fqn', label: 'SYMBOL', key: to },
    properties: { status: answer.status },
  };
}

function baseEdge(site: RefSite, to: string): EdgeElement {
  return {
    type: 'INHERITS_FROM',
    from: { by: 'id', label: 'TYPE_DECL', key: site.nodeId },
    to: { by: 'fqn', label: 'SYMBOL', key: to },
    properties: { relation: 'extends' },
  };
}

/** Its line is 1-based and its column 0-based, as the ranges of the nodes are stored. */
function referenceEdge(site: RefSite, answer: Resolution, to: string): EdgeElement {
  return {
    type: 'REFERENCES',
    from: {
      by: 'id',
      label: site.nodeId.endsWith(':MODULE:$root') ? 'MODULE' : 'METHOD',
      key: site.nodeId,
    },
    to: { by: 'fqn', label: 'SYMBOL', key: to },
    properties: {
      line: site.position.row + 1,
      column: site.position.column,
      status: answer.status,
      ...(answer.reason !== undefined ? { reason: answer.reason } : {}),
      confidence: answer.confidence,
      resolvedBy: answer.resolvedBy,
    },
  };
}

/**
 * A name written as a type (2026-12-22, owner request): USES_TYPE from the METHOD, the TYPE_DECL
 * (`fromLabel`) or the MODULE that writes it, with the place, as REFERENCES has it.
 */
function typeEdge(site: RefSite, answer: Resolution, to: string): EdgeElement {
  const label = site.fromLabel ?? 'METHOD';
  return {
    ...referenceEdge(site, answer, to),
    type: 'USES_TYPE',
    from: { by: 'id', label, key: site.nodeId },
  };
}

/** The edge from a site of an admitted kind to `to`. */
function siteEdge(site: RefSite, answer: Resolution, to: string): EdgeElement {
  if (site.kind === 'type') return typeEdge(site, answer, to);
  if (site.kind === 'reference') return referenceEdge(site, answer, to);
  if (site.kind === 'call') return callEdge(site, answer, to);
  return site.kind === 'import' ? importEdge(site, answer, to) : baseEdge(site, to);
}

/** Counts one site, writes its edges, and returns its outcome. */
function applySite(
  site: RefSite,
  answer: Resolution | undefined,
  definitions: DefinitionLookup,
  tally: SiteTally,
  written: EdgeList,
): SiteOutcome {
  const status = answer?.status ?? 'unresolved';
  const reason = reasonOf(site, answer);
  tally.count(site.kind, answer, status, reason);
  const noEdge: SiteOutcome = {
    kind: site.kind,
    row: site.position.row,
    column: site.position.column,
    wroteEdge: false,
    status,
    reason,
    module:
      answer?.module !== undefined && definitions.isIndexed(answer.module)
        ? answer.module
        : undefined,
    fqn: undefined,
  };
  if (!answer || statusRank(answer.status) < 2) return noEdge;
  const fqn = namedFqn(answer, definitions);
  const targets = edgeTargets(site, answer, fqn, definitions);
  if (targets.length === 0) {
    // A use of no function or class, or of one outside the workspace, has no edge to drop.
    const isUse = site.kind === 'reference' || site.kind === 'type';
    if (!isUse || (fqn !== undefined && admitsEdge(site.kind, answer.status))) {
      tally.droppedNoSymbol += 1;
    }
    return noEdge;
  }
  for (const to of targets) written.add(siteEdge(site, answer, to));
  return { ...noEdge, wroteEdge: true, fqn };
}

/** Visits `sites`; the outcomes of all but the uses among them, by node id. */
function applySites(
  sites: readonly RefSite[],
  { byRef }: FileAnswers,
  definitions: DefinitionLookup,
  tally: SiteTally,
  written: EdgeList,
): Map<string, SiteOutcome[]> {
  const outcomes = new Map<string, SiteOutcome[]>();
  for (const site of sites) {
    const outcome = applySite(site, byRef.get(site.id), definitions, tally, written);
    if (site.kind === 'reference' || site.kind === 'type') continue;
    const list = outcomes.get(site.nodeId);
    if (list === undefined) outcomes.set(site.nodeId, [outcome]);
    else list.push(outcome);
  }
  return outcomes;
}

/** Writes the LOADS edges of the file, whose sites are `sites`. */
function applyLoads(
  { path, nodes }: ExtractedFile,
  sites: readonly RefSite[],
  { loads }: FileAnswers,
  definitions: DefinitionLookup,
  written: EdgeList,
): void {
  if (loads.size === 0) return;
  const imports = new Set<string>();
  for (const { id, label } of nodes) if (label === 'IMPORT') imports.add(id);
  for (const { kind, nodeId } of sites) if (kind === 'import') imports.add(nodeId);
  for (const importId of imports) {
    for (const target of loads.get(importId) ?? []) {
      if (target === path) continue;
      const fqn = makeSymbolFqn({ form: 'local', path: target, descriptors: [] });
      if (!definitions.hasSymbol(fqn)) continue;
      written.add({
        type: 'LOADS',
        from: { by: 'id', label: 'IMPORT', key: importId },
        to: { by: 'fqn', label: 'SYMBOL', key: fqn },
        properties: {},
      });
    }
  }
}

/** The CALLs of `file` that extraction gave a CALLS edge. */
function callsFromExtraction({ edges }: ExtractedFile): Set<string> {
  const calls = new Set<string>();
  for (const edge of edges) if (edge.type === 'CALLS') calls.add(edge.from.key);
  return calls;
}

/** The outcomes of a node's sites of one kind, in source order. */
function inSourceOrder(outcomes: readonly SiteOutcome[], kind: RefKind): SiteOutcome[] {
  return outcomes
    .filter((o) => o.kind === kind)
    .toSorted((a, b) => a.row - b.row || a.column - b.column);
}

/** A TYPE_DECL's carrier (INV-29). */
function baseCarrier(bases: readonly SiteOutcome[]): NodeProperties {
  return {
    base_resolution_status: bases.map((o) => o.status),
    base_resolution_reason: bases.map((o) => o.reason ?? ''),
    base_target_symbol: bases.map((o) => o.fqn ?? ''),
    base_target_module: bases.map((o) => (o.wroteEdge ? '' : (o.module ?? ''))),
  };
}

/** An IMPORT's carrier (INV-28). */
function importCarrier(imports: readonly SiteOutcome[]): NodeProperties {
  const target_symbol = imports.map((o) => o.fqn ?? '');
  if (imports.every((o) => o.wroteEdge)) return { target_symbol };
  return {
    target_symbol,
    resolution_status: imports.map((o) => (o.wroteEdge ? '' : o.status)),
    resolution_reason: imports.map((o) => (o.wroteEdge ? '' : (o.reason ?? ''))),
    target_module: imports.map((o) => (o.wroteEdge ? '' : (o.module ?? ''))),
  };
}

/** The carrier of a CALL whose answer writes no edge. */
function callCarrier(call: SiteOutcome): NodeProperties {
  return {
    resolution_status: call.status,
    ...(call.reason !== undefined ? { resolution_reason: call.reason } : {}),
  };
}

/** Each node's carrier, in the order its first site was visited. */
function carriers(
  outcomes: ReadonlyMap<string, readonly SiteOutcome[]>,
  extracted: ReadonlySet<string>,
): Map<string, NodeProperties> {
  const nodeProperties = new Map<string, NodeProperties>();
  for (const [nodeId, list] of outcomes) {
    const bases = inSourceOrder(list, 'base');
    const imports = inSourceOrder(list, 'import');
    const call = list.find((o) => o.kind === 'call');
    if (bases.length > 0) nodeProperties.set(nodeId, baseCarrier(bases));
    else if (imports.length > 0) nodeProperties.set(nodeId, importCarrier(imports));
    else if (call !== undefined && !call.wroteEdge && !extracted.has(nodeId)) {
      nodeProperties.set(nodeId, callCarrier(call));
    }
  }
  return nodeProperties;
}

/**
 * Turns answers into edges, and the answers that write no edge into node properties (the carrier,
 * below). Symbols come from the set (`createDefinitionLookup(set)`); this mints, renames and changes
 * none, and writes no node itself: the resolve pass merges `nodeProperties` into the file's nodes.
 *
 * Scope: the files the batches answer for (`diagnostics.filePath`). A batch's resolutions are matched
 * to that file's ref sites by `refId`; an answer for a site the file does not hold is ignored, and
 * when several batches answer one site the later batch's answer counts. Sites are visited in the
 * set's `refSites` order, which is also the order of `edges`.
 *
 * Each site of a file in scope counts once in `siteCount[kind]`. Its status and reason are its
 * answer's; with no answer it is `unresolved`, reason its `declined` or else `no-resolver`, and it
 * counts in no `byResolver` entry. A site the extractor `declined` also keeps its declined reason
 * when its answer is rank 0 with reason `no-resolver` (controller decision 122: "I never looked",
 * INV-14, whichever link said it, NullResolver or a chain's own fallback); its status stays
 * `unresolved` and the answer still counts for its `resolvedBy`. `statusCount[kind][status]` and `reasonCount[reason]` count every
 * site (a site with no reason adds no reason count); `byResolver[resolvedBy]` every answered one.
 *
 * An answer of rank >= 2 (resolved, ambiguous, external) names a symbol by `target.fqn` when it has
 * a target (the target wins, never falling back to `definition`), else by the exact
 * `symbolAt(definition.filePath, row, column)` (controller decision 193). It yields an edge only
 * when that fqn exists (`hasSymbol`, INV-13; for a call, when it or one of the answer's `candidates`
 * does, BMO-266) and the site's kind is `call`, `import`, or a `base`
 * whose status is `resolved` or `external` (an `ambiguous` base yields none, controller decision
 * 126); otherwise it counts in `droppedNoSymbol` (INV-26), and its status stays what the answer
 * said. A `receiver` or `receiver-type` answer never yields an edge in v1 (neither edge type is
 * admitted) and never touches a call's edge. An answer of rank <= 1 yields nothing.
 *
 * - call: CALLS from the CALL (`site.nodeId`, by id) to the SYMBOL (by fqn), properties
 *   `{ status, reason?, confidence, resolvedBy }` (reason only when the answer has one). An `ambiguous`
 *   answer yields one such edge per candidate (BMO-266, controller decision 510): to each fqn among the
 *   symbol it names and its `candidates` that exists (`hasSymbol`), all with the same properties, in
 *   code-unit order of fqn. The site still counts once; `edgeCount` counts every edge.
 * - import: IMPORTS from the IMPORT to the SYMBOL, properties `{ status }` (the schema's only one). It
 *   takes no notice of `candidates`: the carrier's `target_symbol` has one entry per name (INV-28).
 * - base: INHERITS_FROM from the TYPE_DECL (`site.nodeId`, by id) to the SYMBOL (by fqn), properties
 *   `{ relation: 'extends' }` (controller decision 126).
 * - One edge per (type, from, to): the first site's; a later site that lands on it adds no edge and
 *   is not dropped.
 * - LOADS (BMO-204, controller decisions 354 and 354a; C-RESOLVE `ResolveBatch.loads`): a batch's
 *   `loads` maps an IMPORT's node id to module files. An entry counts only when its key is the
 *   `nodeId` of an `import` ref site of the batch's file (`diagnostics.filePath`, in scope) or the id
 *   of an IMPORT node of it (a site-less import; a held file keeps only its declared IMPORT nodes,
 *   while its sites keep every IMPORT's id); any other key is ignored.
 *   When several batches give an entry for one IMPORT, the later batch's entry counts (a batch with no
 *   `loads`, or no entry for it, changes nothing). Each file P of a counting entry, in its order,
 *   yields LOADS from the IMPORT (by id) to the SYMBOL (by fqn) `makeSymbolFqn({ form: 'local',
 *   path: P, descriptors: [] })` (P's own module SYMBOL, the one its MODULE DEFINES), properties
 *   `{}`, when P is not the batch's file and that fqn exists (`hasSymbol`, INV-13); else no edge.
 *   One edge per (IMPORT, SYMBOL). LOADS edges follow every site's edge in `edges`, in the set's file
 *   order, then the file's IMPORTs in order (each IMPORT node in `nodes` order, then each other
 *   `nodeId` of its import sites in `refSites` order), then the entry's order. They count in
 *   `edgeCount` and in no site count; they change no `nodeProperties` entry.
 *
 * Report: `siteCount` and `statusCount` carry all five kinds (0 / `{}` when none); `statusCount`'s
 * inner records, `reasonCount` and `byResolver` hold only values seen. `unresolvedRate[kind]` =
 * `statusCount[kind].unresolved` / `siteCount[kind]` for each kind with sites (absent otherwise,
 * INV-21); `degradedBatches` the batches with `diagnostics.degraded` (INV-25); `edgeCount`
 * edges.length; `backendRestarts` 0, since no batch carries a restart count.
 *
 * The resolution carrier (controller decisions 148, 155, 270 Q4, 272, 273): `nodeProperties` maps a
 * node id to the properties the resolve pass writes on that node. Only sites of
 * files in scope count; a site's status and reason are the ones counted above (so an unanswered
 * site is `unresolved` with its declined reason or `no-resolver`). A site WRITES AN EDGE when its
 * answer meets the edge rule above (rank >= 2, an fqn that exists, an admitted kind), whether
 * or not an earlier site already wrote that edge.
 * - TYPE_DECL (the `nodeId` of `base` sites; INV-29): its base sites in source order (by `position`:
 *   row, then column) are its bases, entry k for `#base<k>`. It gets four `string[]` of one entry
 *   per base, for EVERY base, an edge-writing one included: `base_resolution_status` (its status),
 *   `base_resolution_reason` (its reason, `''` when it has none), `base_target_symbol` (the fqn of
 *   the INHERITS_FROM edge it wrote, an edge an earlier site already wrote included; `''` when it
 *   wrote none) and `base_target_module` (its answer's `module` when it wrote no edge and
 *   `isIndexed` holds for it, else `''`).
 * - IMPORT (the `nodeId` of `import` sites; INV-28): its import sites in source order (by
 *   `position`: row, then column; the order of its bound names, which `imported_names` follows, and
 *   not `refSites` order, which sorts `#10` before `#2`) are its names, entry k for the k-th. It
 *   always gets `target_symbol`, one entry per name: the fqn of the IMPORTS edge the name wrote, `''`
 *   when it wrote none. When at least one name writes no edge it also gets three `string[]` of one
 *   entry per name: `resolution_status` (its status), `resolution_reason` (its reason, `''` when it
 *   has none) and `target_module` (its answer's `module` when `isIndexed` holds for it, else `''`).
 *   A name that writes an edge has `''` in those three. When every name writes an edge: only
 *   `target_symbol`.
 * - CALL (the `nodeId` of a `call` site): when its answer writes no edge and its file's extracted
 *   `edges` hold no CALLS edge from it (an I11 edge the pass keeps, decision 139):
 *   `resolution_status` (its status) and, when it has one, `resolution_reason` (its reason), as
 *   strings. Its `receiver` and `receiver-type` sites play no part.
 * - Nothing else gets an entry.
 *
 * It is the sum of `applyFile` over the files in scope, in set order: `edges` every file's `siteEdges`,
 * then every file's `loadEdges`; `nodeProperties` every file's; `report` `reportOf` of the sum of
 * their tallies.
 */
export function applyResolutions(
  set: ExtractedFileSet,
  batches: readonly ResolveBatch[],
): {
  readonly edges: readonly EdgeElement[];
  readonly report: ResolveReport;
  readonly nodeProperties: ReadonlyMap<string, NodeProperties>;
} {
  const definitions = createDefinitionLookup(set);
  const byFile = new Map<WorkspacePath, ResolveBatch[]>();
  for (const batch of batches) {
    const ofFile = byFile.get(batch.diagnostics.filePath);
    if (ofFile === undefined) byFile.set(batch.diagnostics.filePath, [batch]);
    else ofFile.push(batch);
  }
  const applied: AppliedFile[] = [];
  for (const [path, file] of set.files) {
    const ofFile = byFile.get(path);
    if (ofFile !== undefined) applied.push(applyFile(file, ofFile, definitions));
  }
  return {
    edges: [...applied.flatMap((a) => a.siteEdges), ...applied.flatMap((a) => a.loadEdges)],
    nodeProperties: new Map(applied.flatMap((a) => [...a.nodeProperties])),
    report: reportOf(
      sumTallies(applied.map((a) => a.tally)),
      batches.filter((batch) => batch.diagnostics.degraded).length,
    ),
  };
}

/** What `applyFile` makes of one file's answers. */
export interface AppliedFile {
  /** The edges of its ref sites, the sites in id order (UTF-16 code unit). */
  readonly siteEdges: readonly EdgeElement[];
  /** Its LOADS edges. */
  readonly loadEdges: readonly EdgeElement[];
  /** Its nodes' resolution carriers. */
  readonly nodeProperties: ReadonlyMap<string, NodeProperties>;
  readonly tally: ApplyTally;
}

/**
 * `applyResolutions` for `file` alone (loop 13 decision 606): what it says of a file in scope, from
 * `batches`, that file's own (at least one; a later batch's answer or `loads` entry replaces an earlier
 * one's). `file.refSites` may come in any order. `definitions` is the lookup over the whole set.
 *
 * It reads `file`, `batches` and `definitions`, nothing else, and it asks `definitions` only what the
 * resolve pass has recorded among the file's reads (C-RESOLVE INV-27, C-WATCH INV-30; loop 13 decision
 * 611): `hasSymbol` of a target's or a candidate's fqn, `symbolAt` of a definition with no target (and
 * `hasSymbol` of the fqn it answers, which the definition's own file holds), `isIndexed` of a `module`,
 * `hasSymbol` of the module SYMBOL of a loaded file. So while the batch is the same and no recorded read
 * answers differently, its result is the same, and the watch keeps the tally of a file no save reaches.
 * A new query here is a new recorded read there (`noteAnswers`, `noteLoads`), or a held tally goes stale
 * with no error; resolve-pass-tallies.test.ts fails on one that is not.
 */
export function applyFile(
  file: ExtractedFile,
  batches: readonly ResolveBatch[],
  definitions: DefinitionLookup,
): AppliedFile {
  const answers = readBatches(batches);
  const sites = file.refSites.toSorted((a, b) => compareCodeUnits(a.id, b.id));
  const tally = new SiteTally();
  const siteEdges = new EdgeList();
  const outcomes = applySites(sites, answers, definitions, tally, siteEdges);
  const loadEdges = new EdgeList();
  applyLoads(file, sites, answers, definitions, loadEdges);
  for (const { type } of [...siteEdges.edges, ...loadEdges.edges]) {
    tally.edgesByType[type] = (tally.edgesByType[type] ?? 0) + 1;
  }
  return {
    siteEdges: siteEdges.edges,
    loadEdges: loadEdges.edges,
    nodeProperties: carriers(outcomes, callsFromExtraction(file)),
    tally,
  };
}
