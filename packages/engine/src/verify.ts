// cpg verify's six checks (C-CLI VerifyReport, 08-verification.md §3, BMO-80).

import { NODE_LABELS, WORKSPACE_ROOT, type RenderReport } from '@cpg/model';
import type { GraphSink } from '@cpg/sink';
import type { GraphStore } from '@cpg/store';
import type { CheckResult, CheckState, VerifyCheckId, VerifyConfig, VerifyReport } from './port';
import type { ResolveSummary } from './resolve-pass';
import { walkWorkspace } from './walker/walker';

type StoreSink = GraphSink & GraphStore;

const STATE_RANK: Readonly<Record<CheckState, number>> = {
  pass: 0,
  unavailable: 1,
  stale: 2,
  fail: 3,
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function distinctSorted(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].toSorted(compareCodeUnits);
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? WORKSPACE_ROOT : path.slice(0, slash);
}

function applyStrict(check: CheckResult, strict: boolean): CheckResult {
  if (!strict || check.state !== 'unavailable') return check;
  const suffix = '--strict counts unavailable as a failure';
  const detail = check.detail !== undefined ? `${check.detail}; ${suffix}` : suffix;
  return { ...check, state: 'fail', detail };
}

/**
 * A file that must be in the graph: the walker's admitted file, or a host's filesystem probe's.
 * Paths are plain strings on purpose: a malformed path in a payload shows up as an offender rather
 * than being dropped by a type (controller decision 25).
 */
export interface AdmittedPath {
  readonly path: string;
  /** The directory that holds `path`; `'.'` for the root. */
  readonly parent: string;
}

/** A FILE the graph holds (a store's FileState or a payload's FILE node). */
export interface GraphFile {
  readonly file: string;
}

/** An admitted file with the sha256 of its bytes on disk. */
export interface AdmittedRevision {
  readonly path: string;
  readonly revision_id: string;
}

/** A FILE the graph holds, with the revision it was derived from. */
export interface GraphRevision {
  readonly file: string;
  readonly revision_id: string;
}

/**
 * filesystem-reconciliation (08-verification §3.1, C1): the admitted files equal the graph's FILEs,
 * per directory, with the offending directories (code-unit order) in `localisedTo`. `observed` is
 * the number of distinct FILE paths in the graph, `expected` the number admitted. Pure and I/O-free:
 * the caller walks or lists.
 */
export function filesystemReconciliation(
  admitted: readonly AdmittedPath[],
  graph: readonly GraphFile[],
  asOfSeq: number,
): CheckResult {
  // REAL
  const admittedByDir = new Map<string, Set<string>>();
  for (const file of admitted) {
    let set = admittedByDir.get(file.parent);
    if (set === undefined) {
      set = new Set<string>();
      admittedByDir.set(file.parent, set);
    }
    set.add(file.path);
  }

  const storedByDir = new Map<string, Set<string>>();
  const storedPaths = new Set<string>();
  for (const state of graph) {
    storedPaths.add(state.file);
    const dir = parentDir(state.file);
    let set = storedByDir.get(dir);
    if (set === undefined) {
      set = new Set<string>();
      storedByDir.set(dir, set);
    }
    set.add(state.file);
  }

  const allDirs = new Set<string>([...admittedByDir.keys(), ...storedByDir.keys()]);
  const offenders: string[] = [];
  let missing = 0;
  let extra = 0;

  for (const dir of allDirs) {
    const expectedSet = admittedByDir.get(dir);
    const observedSet = storedByDir.get(dir);
    let missingHere = 0;
    let extraHere = 0;

    if (expectedSet !== undefined) {
      for (const path of expectedSet) {
        if (observedSet === undefined || !observedSet.has(path)) {
          missingHere += 1;
        }
      }
    }
    if (observedSet !== undefined) {
      for (const path of observedSet) {
        if (expectedSet === undefined || !expectedSet.has(path)) {
          extraHere += 1;
        }
      }
    }

    if (missingHere > 0 || extraHere > 0) {
      offenders.push(dir);
      missing += missingHere;
      extra += extraHere;
    }
  }

  const localisedTo = distinctSorted(offenders);
  const failed = localisedTo.length > 0;
  return {
    id: 'filesystem-reconciliation',
    state: failed ? 'fail' : 'pass',
    observed: storedPaths.size,
    expected: admitted.length,
    localisedTo,
    ...(failed ? { detail: `${missing} missing, ${extra} extra` } : {}),
    asOfSeq,
  };
}

/**
 * id-uniqueness (08-verification §3.1, C3a): node ids are unique within each list. `observed` is the
 * number of ids, `expected` the number of distinct ones (summed over the lists), `localisedTo` the
 * repeated ids. The same id in two lists is not a duplicate.
 */
export function idUniqueness(
  idLists: readonly (readonly string[])[],
  asOfSeq: number,
): CheckResult {
  // REAL
  let observed = 0;
  let expected = 0;
  const duplicates = new Set<string>();

  for (const keys of idLists) {
    observed += keys.length;
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) {
        duplicates.add(key);
      } else {
        seen.add(key);
      }
    }
    expected += seen.size;
  }

  const localisedTo = distinctSorted(duplicates);
  const failed = localisedTo.length > 0;
  return {
    id: 'id-uniqueness',
    state: failed ? 'fail' : 'pass',
    observed,
    expected,
    localisedTo,
    ...(failed
      ? { detail: `${observed - expected} duplicate ${observed - expected === 1 ? 'key' : 'keys'}` }
      : {}),
    asOfSeq,
  };
}

/**
 * revision-reconciliation (08-verification §3.1, C4): every FILE's revision equals the disk's, and
 * no node is stale against its FILE. `observed` is the number of mismatches, `expected` 0,
 * `localisedTo` the offending files. A file in the graph that is not admitted, or admitted but not
 * in the graph, is filesystem-reconciliation's to report.
 */
export function revisionReconciliation(
  admitted: readonly AdmittedRevision[],
  graph: readonly GraphRevision[],
  stale: readonly GraphFile[],
  asOfSeq: number,
): CheckResult {
  // REAL
  const admittedRevByPath = new Map<string, string>();
  for (const file of admitted) {
    admittedRevByPath.set(file.path, file.revision_id);
  }

  let mismatches = 0;
  const offendingFiles = new Set<string>();

  for (const state of graph) {
    const diskRev = admittedRevByPath.get(state.file);
    if (diskRev !== undefined && state.revision_id !== diskRev) {
      mismatches += 1;
      offendingFiles.add(state.file);
    }
  }

  for (const row of stale) {
    mismatches += 1;
    offendingFiles.add(row.file);
  }

  const localisedTo = distinctSorted(offendingFiles);
  const failed = mismatches > 0;
  return {
    id: 'revision-reconciliation',
    state: failed ? 'fail' : 'pass',
    observed: mismatches,
    expected: 0,
    localisedTo,
    ...(failed
      ? { detail: `${mismatches} revision ${mismatches === 1 ? 'mismatch' : 'mismatches'}` }
      : {}),
    asOfSeq,
  };
}

/** A check that could not be computed: `unavailable`, observed 0, expected 0, `detail` says why. */
export function unavailableCheck(id: VerifyCheckId, asOfSeq: number, detail: string): CheckResult {
  // REAL
  return {
    id,
    state: 'unavailable',
    observed: 0,
    expected: 0,
    localisedTo: [],
    detail,
    asOfSeq,
  };
}

/** The part of a graph identity-invariants reads: a store's whole payload, or a host's. */
export interface IdentityGraph {
  readonly nodes: readonly { readonly id: string; readonly type: string }[];
  readonly edges: readonly {
    readonly source: string;
    readonly target: string;
    /** Optional, as on a GraphEdge; an edge with none is not read. */
    readonly type?: string;
    readonly data?: Readonly<Record<string, unknown>>;
  }[];
}

/**
 * identity-invariants (08-verification §3.1, C2; CS-11: the target must EXIST, not merely have a
 * resolution recorded). Pure. Reads only CALLS and IMPORTS edges, DEFINES edges and node ids. Each
 * of these is one offence:
 * - a CALLS or IMPORTS edge whose `target` is not the id of a node of type SYMBOL (a missing
 *   target), whatever its status;
 * - a CALLS or IMPORTS edge whose target SYMBOL no DEFINES edge targets, unless its `data.status` is
 *   one of the recorded non-resolved statuses `ambiguous`, `external`, `unresolved`, `dynamic` (an
 *   undefined target): `resolved`, a missing status or any other value needs the definer;
 * - a node whose id is VIRTUAL_ROOT_ID (a virtual root id).
 * `observed` is the number of offences, `expected` 0, `localisedTo` the `source` of every offending
 * edge and the id of every offending node, distinct, code-unit order. `pass` with none, no detail;
 * else `fail`, detail `<m> missing target(s), <u> undefined target(s), <r> virtual root id(s)`
 * (`target`/`targets`, `id`/`ids` by count; all three parts always).
 */
export function identityInvariants(_graph: IdentityGraph, _asOfSeq: number): CheckResult {
  throw new Error('SEAT: identityInvariants lands with U6c.2a');
}

/**
 * The engine's record of its latest resolve pass (U6c.2a): its summary or why it failed, and
 * `throughSeq`, the seq of the last code-tier write (replace-file or delete-file) of the index or
 * watch batch that ran it (when that run wrote none: the previous record's, else -1).
 */
export type ResolveRecord =
  | { readonly kind: 'resolved'; readonly summary: ResolveSummary; readonly throughSeq: number }
  | { readonly kind: 'failed'; readonly message: string; readonly throughSeq: number };

/**
 * resolution-health (08-verification §3.1, CS-5: a ResolveReport reaches a screen). Pure.
 * `latestCodeSeq` is the highest `FileState.seq` the store reports (-1 when it reports none): its
 * last code-tier write. `asOfSeq` as given.
 * - No record: `unavailable`, observed 0, expected 0, localisedTo [], detail `no resolve pass has
 *   run on this store`.
 * - A failed record: `fail`, observed 0, expected 0, localisedTo [], detail `the resolve pass
 *   failed: <message>`.
 * - A resolved record: observed `report.degradedBatches`, expected 0, and
 *   - `fail` when `report.degradedBatches > 0` or `summary.backend === 'degraded'` (INV-25;
 *     localisedTo `summary.degradedFiles`), detail BODY;
 *   - else `stale` when `latestCodeSeq > throughSeq` (the report lags the graph), localisedTo [],
 *     detail `resolve pass through write seq <throughSeq> lags the store's write seq
 *     <latestCodeSeq>; BODY`;
 *   - else `pass`, localisedTo [], detail BODY.
 * BODY is `<kinds>; edges CALLS <c>, IMPORTS <i>, INHERITS_FROM <h>; droppedNoSymbol <d>;
 * degradedBatches <g>; backend <backend>, restarts <backendRestarts>` from the summary and its
 * report. `<kinds>` is one part per RefKind with sites, in the vocabulary's order (call, import,
 * receiver, receiver-type, base), joined by `; `: `<kind> <siteCount> sites, unresolved <r>%
 * (<status> <n>, ...)`, `<r>` being `(unresolvedRate[kind] * 100).toFixed(1)` (each kind over its
 * own sites: INV-21's separate denominators) and the statuses those sites have, in the vocabulary's
 * order (resolved, ambiguous, external, unresolved, dynamic), joined by `, `; `no ref sites` when no
 * kind has sites.
 */
export function resolutionHealth(
  _record: ResolveRecord | undefined,
  _latestCodeSeq: number,
  _asOfSeq: number,
): CheckResult {
  throw new Error('SEAT: resolutionHealth lands with U6c.2a');
}

/** The worst of `states`: fail > stale > unavailable > pass; `pass` when empty. */
export function worstState(states: readonly CheckState[]): CheckState {
  // REAL
  let worst: CheckState = 'pass';
  for (const state of states) {
    if (STATE_RANK[state] > STATE_RANK[worst]) {
      worst = state;
    }
  }
  return worst;
}

/** The latest render-report the page sent, as the front door saw it (the message's seq and body). */
export interface RenderObservation {
  readonly seq: number;
  readonly report: RenderReport;
}

export interface RenderReconciliationInput {
  /** The seq of the payload the renderer was sent: the check's `asOfSeq`. */
  readonly payloadSeq: number;
  /** `payload.nodes.length` of that payload: `expected` (controller decision 25). */
  readonly payloadNodeCount: number;
  /** The latest render-report, or null before the page has sent one. */
  readonly latest: RenderObservation | null;
  /** Where the picture is served. The `unavailable` detail names it, so the human knows what to open. */
  readonly url: string;
}

/**
 * render-reconciliation from the renderer's render-report (08-verification §3.1, C-EXT I-10, I-19;
 * controller decisions 21 and 25). Pure and I/O-free: the front door that runs the renderer calls
 * it with the payload's `payloadNodeCount` and the latest report; the report's own
 * `payloadNodeCount` decides nothing (controller decision 25). `asOfSeq` is `payloadSeq`.
 *
 * - No report: `unavailable`, observed 0, expected 0, detail `no render-report yet: open <url>`.
 * - `latest.seq < payloadSeq`: `stale` (never pass at a lagging seq), no localisedTo, detail
 *   `render-report at seq <r> lags the payload's seq <p>`. A later seq is judged, not stale.
 * - Otherwise `pass` iff `renderedNodeCount === input.payloadNodeCount` and `droppedNodeIds` is
 *   empty, else `fail`, with the dropped ids (distinct, sorted) in `localisedTo` and
 *   `<rendered> of <payload> payload nodes drawn` in `detail`.
 *
 * With a report, `observed` is `renderedNodeCount` and `expected` is `input.payloadNodeCount`.
 * `duplicateEdges > 0` adds `<n> duplicate edge(s) drawn once` to `detail` and never changes the
 * state (owner decision 12a: visible, not silent).
 */
export function renderReconciliation(input: RenderReconciliationInput): CheckResult {
  // REAL
  const { payloadSeq, payloadNodeCount, latest, url } = input;
  if (latest === null) {
    return {
      id: 'render-reconciliation',
      state: 'unavailable',
      observed: 0,
      expected: 0,
      localisedTo: [],
      detail: `no render-report yet: open ${url}`,
      asOfSeq: payloadSeq,
    };
  }

  const { report } = latest;
  const observed = report.renderedNodeCount;
  const expected = payloadNodeCount;
  const parts: string[] = [];
  let state: CheckState;
  let localisedTo: readonly string[] = [];

  if (latest.seq < payloadSeq) {
    state = 'stale';
    parts.push(
      `render-report at seq ${String(latest.seq)} lags the payload's seq ${String(payloadSeq)}`,
    );
  } else if (observed === expected && report.droppedNodeIds.length === 0) {
    state = 'pass';
  } else {
    state = 'fail';
    localisedTo = distinctSorted(report.droppedNodeIds);
    parts.push(`${String(observed)} of ${String(expected)} payload nodes drawn`);
  }

  if (report.duplicateEdges > 0) {
    const n = report.duplicateEdges;
    parts.push(`${String(n)} duplicate ${n === 1 ? 'edge' : 'edges'} drawn once`);
  }

  return {
    id: 'render-reconciliation',
    state,
    observed,
    expected,
    localisedTo,
    ...(parts.length > 0 ? { detail: parts.join('; ') } : {}),
    asOfSeq: payloadSeq,
  };
}

/** Internal to @cpg/engine: runs verify's six read-only checks against one store. */
export async function verifyStore(
  store: StoreSink,
  config: VerifyConfig,
  languageOf: (path: string) => string | undefined,
): Promise<VerifyReport> {
  // REAL
  const start = performance.now();
  const asOfSeq = (await store.inspect()).highWaterSeq;

  const [walkResult, fileStates, keyLists, staleNodes] = await Promise.all([
    walkWorkspace({
      root: config.root,
      languageOf,
      ...(config.include !== undefined ? { include: config.include } : {}),
      ...(config.exclude !== undefined ? { exclude: config.exclude } : {}),
      ...(config.maxFileSizeBytes !== undefined
        ? { maxFileSizeBytes: config.maxFileSizeBytes }
        : {}),
    }),
    store.fileStates(),
    Promise.all(NODE_LABELS.map((spec) => store.nodeKeys(spec.label))),
    store.staleNodes(),
  ]);

  const fsCheck = filesystemReconciliation(walkResult.files, fileStates, asOfSeq);
  const idUniquenessCheck = idUniqueness(keyLists, asOfSeq);
  const revisionCheck = revisionReconciliation(walkResult.files, fileStates, staleNodes, asOfSeq);

  const rawChecks: readonly CheckResult[] = [
    fsCheck,
    // SEAT: identity-invariants is computed from U6c (no code tier yet).
    unavailableCheck(
      'identity-invariants',
      asOfSeq,
      'identity-invariants is computed from U6c (no code tier yet)',
    ),
    idUniquenessCheck,
    // `verify` has no renderer to ask, so this check is `unavailable` here (ND-8); the front door
    // that runs the renderer computes it with `renderReconciliation` from the page's render-report.
    unavailableCheck('render-reconciliation', asOfSeq, 'no renderer consumer is enabled (ND-8)'),
    revisionCheck,
    // SEAT: resolution-health is computed from U6c (no ResolveReport yet).
    unavailableCheck(
      'resolution-health',
      asOfSeq,
      'resolution-health is computed from U6c (no ResolveReport yet)',
    ),
  ];

  const strict = config.strict === true;
  const checks = rawChecks.map((check) => applyStrict(check, strict));
  const state = worstState(checks.map((check) => check.state));

  return {
    state,
    checks,
    consumers: [store.id],
    durationMs: performance.now() - start,
  };
}
