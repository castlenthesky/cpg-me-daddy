// REAL (U6c.1a): applyResolutions, the DQ-03 fold. Adapted from archive
// 21754b4:packages/file-watcher/src/resolvePass.ts: edges only, never a symbol; its counters become
// ResolveReport.
import type { EdgeElement, ExtractedFileSet, PropertyValue } from '@cpg/extract';
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type {
  RefKind,
  Resolution,
  ResolutionReason,
  ResolutionStatus,
  ResolveBatch,
  ResolveReport,
} from './contract';
import { createDefinitionLookup } from './lookup';
import { statusRank } from './resolution';

const REF_KINDS: readonly RefKind[] = ['call', 'import', 'receiver', 'receiver-type', 'base'];
type StatusCounts = ResolveReport['statusCount'];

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
 */
export function applyResolutions(
  set: ExtractedFileSet,
  batches: readonly ResolveBatch[],
): {
  readonly edges: readonly EdgeElement[];
  readonly report: ResolveReport;
  readonly nodeProperties: ReadonlyMap<string, Readonly<Record<string, PropertyValue>>>;
} {
  const definitions = createDefinitionLookup(set);
  const answersByFile = new Map<WorkspacePath, Map<string, Resolution>>();
  const loadsByFile = new Map<WorkspacePath, Map<string, readonly WorkspacePath[]>>();
  let degradedBatches = 0;
  for (const { diagnostics, resolutions, loads } of batches) {
    if (diagnostics.degraded) degradedBatches += 1;
    if (loads !== undefined) {
      const byKey = loadsByFile.get(diagnostics.filePath) ?? new Map();
      loadsByFile.set(diagnostics.filePath, byKey);
      for (const [key, files] of Object.entries(loads)) byKey.set(key, files);
    }
    const byRef = answersByFile.get(diagnostics.filePath) ?? new Map<string, Resolution>();
    answersByFile.set(diagnostics.filePath, byRef);
    for (const r of resolutions) byRef.set(r.refId, r);
  }

  const siteCount = { call: 0, import: 0, receiver: 0, 'receiver-type': 0, base: 0 };
  const statusCount: StatusCounts = {
    call: {},
    import: {},
    receiver: {},
    'receiver-type': {},
    base: {},
  };
  const reasonCount: ResolveReport['reasonCount'] = {};
  const byResolver = new Map<string, number>();
  const edges: EdgeElement[] = [];
  const seen = new Set<string>();
  let droppedNoSymbol = 0;
  const outcomes = new Map<string, SiteOutcome[]>();
  const record = (nodeId: string, outcome: SiteOutcome): void => {
    const list = outcomes.get(nodeId);
    if (list === undefined) outcomes.set(nodeId, [outcome]);
    else list.push(outcome);
  };

  for (const site of set.refSites) {
    const byRef = answersByFile.get(site.filePath);
    if (!byRef) continue;
    const answer = byRef.get(site.id);
    const status = answer?.status ?? 'unresolved';
    const reason =
      !answer || (statusRank(answer.status) === 0 && answer.reason === 'no-resolver')
        ? (site.declined ?? 'no-resolver')
        : answer.reason;
    siteCount[site.kind] += 1;
    statusCount[site.kind][status] = (statusCount[site.kind][status] ?? 0) + 1;
    if (reason !== undefined) reasonCount[reason] = (reasonCount[reason] ?? 0) + 1;
    if (answer) byResolver.set(answer.resolvedBy, (byResolver.get(answer.resolvedBy) ?? 0) + 1);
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
    if (!answer || statusRank(answer.status) < 2) {
      record(site.nodeId, noEdge);
      continue;
    }

    const def = answer.definition;
    const fqn =
      answer.target !== undefined
        ? answer.target.fqn
        : def && definitions.symbolAt(def.filePath, def.position.row, def.position.column);
    const isCall = site.kind === 'call';
    const isImport = site.kind === 'import';
    const baseAllowed =
      site.kind === 'base' && (answer.status === 'resolved' || answer.status === 'external');
    const named = [fqn, ...(isCall ? (answer.candidates ?? []).map((c) => c.fqn) : [])];
    const exists = (f: string | undefined): f is string =>
      f !== undefined && definitions.hasSymbol(f);
    const targets = [...new Set(named)].filter(exists);
    if ((!isCall && !isImport && !baseAllowed) || targets.length === 0) {
      droppedNoSymbol += 1;
      record(site.nodeId, noEdge);
      continue;
    }
    record(site.nodeId, { ...noEdge, wroteEdge: true, fqn });

    const type = isCall ? 'CALLS' : isImport ? 'IMPORTS' : 'INHERITS_FROM';
    for (const to of targets.toSorted()) {
      const key = `${type}\0${site.nodeId}\0${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        type,
        from: {
          by: 'id',
          label: isCall ? 'CALL' : isImport ? 'IMPORT' : 'TYPE_DECL',
          key: site.nodeId,
        },
        to: { by: 'fqn', label: 'SYMBOL', key: to },
        properties: isCall
          ? {
              status: answer.status,
              ...(answer.reason !== undefined ? { reason: answer.reason } : {}),
              confidence: answer.confidence,
              resolvedBy: answer.resolvedBy,
            }
          : isImport
            ? { status: answer.status }
            : { relation: 'extends' },
      });
    }
  }

  // Each file's import sites in `set.refSites` order, gathered in one walk: scanning every site of
  // the set once per file was quadratic, most of a save's CPU on a large workspace.
  const importSitesByFile = new Map<WorkspacePath, string[]>();
  if (loadsByFile.size > 0) {
    for (const site of set.refSites) {
      if (site.kind !== 'import' || !loadsByFile.has(site.filePath)) continue;
      const list = importSitesByFile.get(site.filePath);
      if (list === undefined) importSitesByFile.set(site.filePath, [site.nodeId]);
      else list.push(site.nodeId);
    }
  }
  for (const [path, file] of set.files) {
    const byKey = loadsByFile.get(path);
    if (byKey === undefined || !answersByFile.has(path)) continue;
    const imports: string[] = [];
    const listed = new Set<string>();
    const add = (id: string): void => {
      if (listed.has(id)) return;
      listed.add(id);
      imports.push(id);
    };
    for (const node of file.nodes) if (node.label === 'IMPORT') add(node.id);
    for (const nodeId of importSitesByFile.get(path) ?? []) add(nodeId);
    for (const importId of imports) {
      const files = byKey.get(importId);
      if (files === undefined) continue;
      for (const target of files) {
        if (target === path) continue;
        const fqn = makeSymbolFqn({ form: 'local', path: target, descriptors: [] });
        if (!definitions.hasSymbol(fqn)) continue;
        const key = `LOADS\0${importId}\0${fqn}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({
          type: 'LOADS',
          from: { by: 'id', label: 'IMPORT', key: importId },
          to: { by: 'fqn', label: 'SYMBOL', key: fqn },
          properties: {},
        });
      }
    }
  }

  const callsFromExtraction = new Set<string>();
  for (const path of answersByFile.keys()) {
    for (const edge of set.files.get(path)?.edges ?? []) {
      if (edge.type === 'CALLS') callsFromExtraction.add(edge.from.key);
    }
  }
  const nodeProperties = new Map<string, Readonly<Record<string, PropertyValue>>>();
  for (const [nodeId, list] of outcomes) {
    const imports = list
      .filter((o) => o.kind === 'import')
      .toSorted((a, b) => a.row - b.row || a.column - b.column);
    const bases = list
      .filter((o) => o.kind === 'base')
      .toSorted((a, b) => a.row - b.row || a.column - b.column);
    const call = list.find((o) => o.kind === 'call');
    if (bases.length > 0) {
      nodeProperties.set(nodeId, {
        base_resolution_status: bases.map((o) => o.status),
        base_resolution_reason: bases.map((o) => o.reason ?? ''),
        base_target_symbol: bases.map((o) => o.fqn ?? ''),
        base_target_module: bases.map((o) => (o.wroteEdge ? '' : (o.module ?? ''))),
      });
    } else if (imports.length > 0) {
      const target_symbol = imports.map((o) => o.fqn ?? '');
      if (imports.every((o) => o.wroteEdge)) {
        nodeProperties.set(nodeId, { target_symbol });
        continue;
      }
      nodeProperties.set(nodeId, {
        target_symbol,
        resolution_status: imports.map((o) => (o.wroteEdge ? '' : o.status)),
        resolution_reason: imports.map((o) => (o.wroteEdge ? '' : (o.reason ?? ''))),
        target_module: imports.map((o) => (o.wroteEdge ? '' : (o.module ?? ''))),
      });
    } else if (call !== undefined && !call.wroteEdge && !callsFromExtraction.has(nodeId)) {
      nodeProperties.set(nodeId, {
        resolution_status: call.status,
        ...(call.reason !== undefined ? { resolution_reason: call.reason } : {}),
      });
    }
  }

  const unresolvedRate: ResolveReport['unresolvedRate'] = {};
  for (const k of REF_KINDS) {
    if (siteCount[k] > 0) unresolvedRate[k] = (statusCount[k].unresolved ?? 0) / siteCount[k];
  }
  return {
    edges,
    nodeProperties,
    report: {
      siteCount,
      statusCount,
      reasonCount,
      byResolver: Object.fromEntries(byResolver),
      unresolvedRate,
      degradedBatches,
      backendRestarts: 0,
      edgeCount: edges.length,
      droppedNoSymbol,
    },
  };
}
