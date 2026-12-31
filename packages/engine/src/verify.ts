// cpg verify's six checks (C-CLI VerifyReport, 08-verification.md §3, BMO-80).

import {
  compareCodeUnits,
  NODE_LABELS,
  RESOLUTION_STATUS,
  VIRTUAL_ROOT_ID,
  WORKSPACE_ROOT,
  type GraphPayload,
  type NodeLabel,
  type RenderReport,
} from '@cpg/model';
import type { RefKind } from '@cpg/resolve';
import type { FileState, StaleNode } from '@cpg/store';
import type { CheckResult, CheckState, VerifyCheckId, VerifyConfig, VerifyReport } from './port';
import type { ResolveSummary } from './resolve-pass';
import { trackedIgnored, type AskGit } from './walker/tracked';
import { walkWorkspace, type UnreadablePath } from './walker/walker';

const NON_RESOLVED_STATUSES: ReadonlySet<string> = new Set(
  RESOLUTION_STATUS.filter((status) => status !== 'resolved'),
);

const REF_KINDS: readonly RefKind[] = [
  'call',
  'import',
  'receiver',
  'receiver-type',
  'base',
  'reference',
  'type',
];

const STATE_RANK: Readonly<Record<CheckState, number>> = {
  pass: 0,
  unavailable: 1,
  stale: 2,
  fail: 3,
};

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

/** A path the graph holds (a store's FileState or a payload's FILE node). */
export interface GraphFile {
  readonly file: string;
  /**
   * '' on a path only code nodes hold, with no FILE (C-STORE INV-29, decision 291): such a path is
   * never a FILE, so it never stands for a file on disk. Absent: a FILE.
   */
  readonly revision_id?: string;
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
 *
 * BMO-188 (controller decision 348c Q9): `unreadable` is what the caller's walk could not read
 * (WalkResult.unreadable; a host that cannot tell passes none). A path it COVERS (an entry's own
 * path, or a path under an entry whose `entry` is `'directory'`; every path under the root `'.'`) is
 * left out on BOTH sides, so a FILE the graph keeps for it is neither extra nor missing, and
 * `observed` and `expected` count what is left. Any unreadable path fails the check: `localisedTo` is
 * the offending directories and every unreadable path, distinct, in code-unit order, and `detail` is
 * `<missing> missing, <extra> extra, <k> unreadable: <path> (<reason>), ...`, the entries in
 * code-unit path order joined by `, `. verifyStore passes its walk's `unreadable`.
 *
 * `gitFailure` (loop 14 decision 670): why that walk could not learn from git which ignored files it tracks
 * (WalkResult.trackedIgnored.failure). It fails nothing by itself, since an index without git left the same
 * files out. When the check fails, `detail` ends with `, git could not say which ignored files it tracks:
 * <reason>`: a file it tracks may then count as extra.
 */
export function filesystemReconciliation(
  admitted: readonly AdmittedPath[],
  graph: readonly GraphFile[],
  asOfSeq: number,
  unreadable: readonly UnreadablePath[] = [],
  gitFailure?: string,
): CheckResult {
  // REAL
  const sortedUnreadable = unreadable.toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const covered = (path: string): boolean =>
    unreadable.some(
      (entry) =>
        entry.path === path ||
        (entry.entry === 'directory' && (entry.path === '.' || path.startsWith(`${entry.path}/`))),
    );
  const admittedByDir = new Map<string, Set<string>>();
  let expectedCount = 0;
  for (const file of admitted) {
    if (covered(file.path)) continue;
    expectedCount += 1;
    let set = admittedByDir.get(file.parent);
    if (set === undefined) {
      set = new Set<string>();
      admittedByDir.set(file.parent, set);
    }
    set.add(file.path);
  }

  const admittedPaths = new Set<string>(admitted.map((file) => file.path));
  const storedByDir = new Map<string, Set<string>>();
  const storedPaths = new Set<string>();
  for (const state of graph) {
    // INV-29: a path only code nodes hold never stands for a file that is on disk.
    if (state.revision_id === '' && admittedPaths.has(state.file)) continue;
    if (covered(state.file)) continue;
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

  const localisedTo = distinctSorted([...offenders, ...unreadable.map((entry) => entry.path)]);
  const failed = localisedTo.length > 0;
  const unreadableDetail =
    sortedUnreadable.length > 0
      ? `, ${String(sortedUnreadable.length)} unreadable: ` +
        sortedUnreadable.map((entry) => `${entry.path} (${entry.reason})`).join(', ')
      : '';
  const gitDetail =
    gitFailure === undefined
      ? ''
      : `, git could not say which ignored files it tracks: ${gitFailure}`;
  return {
    id: 'filesystem-reconciliation',
    state: failed ? 'fail' : 'pass',
    observed: storedPaths.size,
    expected: expectedCount,
    localisedTo,
    ...(failed
      ? { detail: `${missing} missing, ${extra} extra${unreadableDetail}${gitDetail}` }
      : {}),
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
 * BMO-186 (decisions 347a, 347b): what revision-reconciliation needs to judge each FILE's build.
 */
export interface BuildRecord {
  /** The verifying engine's extraction build. */
  readonly current: string;
  /**
   * One entry per FILE the code tier wrote (its data has a `status`): its path, and its
   * `extract_build` when that is a string, else undefined.
   */
  readonly files: readonly { readonly file: string; readonly build: string | undefined }[];
}

/**
 * revision-reconciliation (08-verification §3.1, C4): every FILE's revision equals the disk's, and
 * no node is stale against its FILE. `observed` is the number of mismatches, `expected` 0,
 * `localisedTo` the offending files. A file in the graph that is not admitted, or admitted but not
 * in the graph, is filesystem-reconciliation's to report.
 *
 * BMO-186 (decisions 347a, 347b): with `builds`, every FILE the code tier wrote also carries the
 * verifying engine's build. Each entry of `builds.files` whose `build` is not `builds.current`
 * (undefined included) is one more mismatch, and its file is localised. When there is at least one
 * such entry the detail is `<n> revision mismatch(es)` followed by ` (<k> FILE(s) written by
 * extraction build <stored>, not this engine's <current>; cpg index rewrites them)`: `<k>` those
 * entries (`FILE` when 1, else `FILEs`), `<stored>` their distinct builds, each its first 12
 * characters or `none` for undefined, in code-unit order joined by `, `, and `<current>` the first 12
 * characters of `builds.current`. Without `builds`, or with none such, exactly as before.
 */
export function revisionReconciliation(
  admitted: readonly AdmittedRevision[],
  graph: readonly GraphRevision[],
  stale: readonly GraphFile[],
  asOfSeq: number,
  builds?: BuildRecord,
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

  let buildNote = '';
  if (builds !== undefined) {
    const outdated = builds.files.filter((entry) => entry.build !== builds.current);
    for (const entry of outdated) {
      mismatches += 1;
      offendingFiles.add(entry.file);
    }
    if (outdated.length > 0) {
      const stored = distinctSorted(outdated.map((entry) => entry.build?.slice(0, 12) ?? 'none'));
      buildNote =
        ` (${outdated.length} ${outdated.length === 1 ? 'FILE' : 'FILEs'} written by extraction build ` +
        `${stored.join(', ')}, not this engine's ${builds.current.slice(0, 12)}; cpg index rewrites them)`;
    }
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
      ? {
          detail: `${mismatches} revision ${mismatches === 1 ? 'mismatch' : 'mismatches'}${buildNote}`,
        }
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
 * resolution recorded). Pure. Reads only CALLS, REFERENCES, IMPORTS and LOADS edges, the package edges, DEFINES edges
 * and node ids.
 * Each of these is one offence:
 * - a CALLS, REFERENCES or IMPORTS edge whose `target` is not the id of a node of type SYMBOL (a missing
 *   target), whatever its status;
 * - a LOADS edge (BMO-204) whose `target` is not the id of a node of type SYMBOL, or whose target
 *   SYMBOL no DEFINES edge targets (a loaded module file deleted with no rewrite of its importers):
 *   LOADS has no status, so it always needs the definer;
 * - a CALLS, REFERENCES or IMPORTS edge whose target SYMBOL no DEFINES edge targets, unless its `data.status` is
 *   one of the recorded non-resolved statuses `ambiguous`, `external`, `unresolved`, `dynamic` (an
 *   undefined target): `resolved`, a missing status or any other value needs the definer;
 * - (schema version 15, ND-17) a DECLARES_PACKAGE, REQUIRES or IMPORTS_PACKAGE edge whose `target`
 *   is not the id of a node of type PACKAGE (a missing target);
 * - a node whose id is VIRTUAL_ROOT_ID (a virtual root id).
 * `observed` is the number of offences, `expected` 0, `localisedTo` the `source` of every offending
 * edge and the id of every offending node, distinct, code-unit order. `pass` with none, no detail;
 * else `fail`, detail `<m> missing target(s), <u> undefined target(s), <r> virtual root id(s)`
 * (`target`/`targets`, `id`/`ids` by count; all three parts always).
 */
/** Schema version 15 (ND-17): the edges whose target must be a stored PACKAGE. */
const PACKAGE_EDGE_TYPES: ReadonlySet<string> = new Set([
  'DECLARES_PACKAGE',
  'REQUIRES',
  'IMPORTS_PACKAGE',
]);

/** The edges whose target must be a stored SYMBOL. */
const TARGET_EDGE_TYPES: ReadonlySet<string> = new Set([
  'CALLS',
  'REFERENCES',
  'USES_TYPE',
  'IMPORTS',
  'LOADS',
]);

export function identityInvariants(graph: IdentityGraph, asOfSeq: number): CheckResult {
  // REAL
  const symbolIds = new Set<string>();
  const packageIds = new Set<string>();
  const offenders = new Set<string>();
  let virtualRoots = 0;

  for (const node of graph.nodes) {
    if (node.type === 'SYMBOL') {
      symbolIds.add(node.id);
    } else if (node.type === 'PACKAGE') {
      packageIds.add(node.id);
    }
    if (node.id === VIRTUAL_ROOT_ID) {
      virtualRoots += 1;
      offenders.add(node.id);
    }
  }

  const definedTargets = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.type === 'DEFINES') {
      definedTargets.add(edge.target);
    }
  }

  let missingTargets = 0;
  let undefinedTargets = 0;
  for (const edge of graph.edges) {
    if (edge.type !== undefined && PACKAGE_EDGE_TYPES.has(edge.type)) {
      if (!packageIds.has(edge.target)) {
        missingTargets += 1;
        offenders.add(edge.source);
      }
      continue;
    }
    if (edge.type === undefined || !TARGET_EDGE_TYPES.has(edge.type)) continue;
    if (!symbolIds.has(edge.target)) {
      missingTargets += 1;
      offenders.add(edge.source);
      continue;
    }
    if (!definedTargets.has(edge.target)) {
      const status = edge.data?.['status'];
      if (
        edge.type === 'LOADS' ||
        typeof status !== 'string' ||
        !NON_RESOLVED_STATUSES.has(status)
      ) {
        undefinedTargets += 1;
        offenders.add(edge.source);
      }
    }
  }

  const observed = missingTargets + undefinedTargets + virtualRoots;
  const localisedTo = distinctSorted(offenders);
  const failed = observed > 0;
  return {
    id: 'identity-invariants',
    state: failed ? 'fail' : 'pass',
    observed,
    expected: 0,
    localisedTo,
    ...(failed
      ? {
          detail:
            `${String(missingTargets)} missing ${missingTargets === 1 ? 'target' : 'targets'}, ` +
            `${String(undefinedTargets)} undefined ${undefinedTargets === 1 ? 'target' : 'targets'}, ` +
            `${String(virtualRoots)} virtual root ${virtualRoots === 1 ? 'id' : 'ids'}`,
        }
      : {}),
    asOfSeq,
  };
}

/**
 * The engine's record of its latest resolve pass (U6c.2a): its summary or why it failed, and
 * `throughSeq`, the seq of the last code-tier write (replace-file or delete-file) of the index or
 * watch batch that ran it (when that run wrote none: the previous record's, else -1).
 */
/**
 * The basedpyright checker as the engine's last index pass found it (sprint 91a, controller decision
 * 301): `unavailable` with why; `on` with `withoutChecker`, the Python files a watch's per-save pass
 * (the shipped chain) resolved since that index pass, so they hold python-path's answers.
 */
export type CheckerRecord =
  | { readonly state: 'off' }
  | { readonly state: 'unavailable'; readonly reason: string; readonly name?: 'ty' }
  | {
      readonly state: 'on';
      readonly withoutChecker: readonly string[];
      readonly name?: 'ty';
      /** The server's path and how it was found. */
      readonly at?: string;
    };

export type ResolveRecord =
  | {
      readonly kind: 'resolved';
      readonly summary: ResolveSummary;
      readonly throughSeq: number;
      /** Loop 13 decision 562: the files that failed alone and are still unresolved; absent: none. */
      readonly failedFiles?: readonly { readonly path: string; readonly message: string }[];
      /** Absent: the switch is off. */
      readonly checker?: CheckerRecord;
      /** U9.1.3 (decision 542): the TypeScript checker's; absent: its switch is off. */
      readonly tsChecker?: CheckerRecord;
    }
  | { readonly kind: 'failed'; readonly message: string; readonly throughSeq: number };

/**
 * resolution-health (08-verification §3.1, CS-5: a ResolveReport reaches a screen). Pure.
 * `latestCodeSeq` is the highest `FileState.seq` the store reports (-1 when it reports none): its
 * last code-tier write. `asOfSeq` as given. `stalePaths` (controller decision 264, sprint 89b round
 * two) are the paths of the FILEs whose status is 'stale' in the graph verify read: `verifyStore`
 * takes them from `readGraph()`'s payload (FILE nodes with `data.status === 'stale'`, their
 * `data.path`); absent, none.
 * - No record: `unavailable`, observed 0, expected 0, localisedTo [], detail `no resolve pass has
 *   run on this store`.
 * - A failed record: `fail`, observed 0, expected 0, localisedTo [], detail `the resolve pass
 *   failed: <message>`.
 * - A resolved record with `failedFiles` (loop 13 decision 562): `fail`, observed
 *   `report.degradedBatches` plus their count, expected 0, localisedTo their paths and
 *   `summary.degradedFiles`, distinct, detail `<n> file(s) failed to resolve (<path>: <message>; ...);
 *   BODY`.
 * - Any other resolved record: observed `report.degradedBatches`, expected 0, and
 *   - `fail` when `report.degradedBatches > 0` or `summary.backend === 'degraded'` (INV-25;
 *     localisedTo `summary.degradedFiles`), detail BODY;
 *   - else `stale` when `stalePaths` is not empty (a watch marked those FILEs and its drain has not
 *     resolved them; a mark-stale is not a code-tier write the record runs through, and later
 *     writes can outrun it), localisedTo `stalePaths` in code-unit order, detail `<n> file(s)
 *     stale until the drain resolves them; BODY`, n their count;
 *   - else `stale` when `latestCodeSeq > throughSeq` (the report lags the graph), localisedTo [],
 *     detail `resolve pass through write seq <throughSeq> lags the store's write seq
 *     <latestCodeSeq>; BODY`;
 *   - else `pass`, localisedTo [], detail BODY.
 * BODY is `<kinds>; edges CALLS <c>, IMPORTS <i>, INHERITS_FROM <h>; droppedNoSymbol <d>;
 * degradedBatches <g>, timedOutSites <t>; backend <backend>, restarts <backendRestarts>` from the
 * summary and its report, then the checker part from `record.checker` (absent or off: nothing):
 * `; checker basedpyright unavailable: <reason>`; `; checker basedpyright on`; or, when
 * `withoutChecker` has n paths, `; checker basedpyright on, <n> file(s) hold python-path answers
 * until the next index: <paths>` (code-unit order, joined by `, `), `on, <record.checker.at>` in place of
 * `on` when it says where the server is; then the TypeScript checker's part
 * from `record.tsChecker` (U9.1.3, decision 542) in the same three forms, `ts-checker` in place of
 * `basedpyright` and `ts-path` in place of `python-path`. The checker part and
 * timedOutSites never change a state; the stale and fail details carry them too. `<kinds>` is one part per RefKind with sites, in the vocabulary's order (call, import,
 * receiver, receiver-type, base), joined by `; `: `<kind> <siteCount> sites, unresolved <r>%
 * (<status> <n>, ...)`, `<r>` being `(unresolvedRate[kind] * 100).toFixed(1)` (each kind over its
 * own sites: INV-21's separate denominators) and the statuses those sites have, in the vocabulary's
 * order (resolved, ambiguous, external, unresolved, dynamic), joined by `, `; `no ref sites` when no
 * kind has sites.
 */
function checkerPart(
  checker: CheckerRecord | undefined,
  name = 'basedpyright',
  shipped = 'python-path',
): string {
  if (checker === undefined || checker.state === 'off') return '';
  if (checker.state === 'unavailable') {
    return `; checker ${name} unavailable: ${checker.reason}`;
  }
  const paths = checker.withoutChecker.toSorted(compareCodeUnits);
  const on = `; checker ${name} on${checker.at === undefined ? '' : `, ${checker.at}`}`;
  if (paths.length === 0) return on;
  return `${on}, ${String(paths.length)} file(s) hold ${shipped} answers until the next index: ${paths.join(', ')}`;
}

/** Which Python checker a record is of: `ty` when it says so, else basedpyright. */
const pythonCheckerName = (checker: CheckerRecord | undefined): string =>
  checker !== undefined && checker.state !== 'off'
    ? (checker.name ?? 'basedpyright')
    : 'basedpyright';

export function resolutionHealth(
  record: ResolveRecord | undefined,
  latestCodeSeq: number,
  asOfSeq: number,
  stalePaths: readonly string[] = [],
): CheckResult {
  // REAL
  const row = (
    state: CheckState,
    observed: number,
    localisedTo: readonly string[],
    detail: string,
  ): CheckResult => ({
    id: 'resolution-health',
    state,
    observed,
    expected: 0,
    localisedTo,
    detail,
    asOfSeq,
  });
  if (record === undefined) {
    return row('unavailable', 0, [], 'no resolve pass has run on this store');
  }
  if (record.kind === 'failed') {
    return row('fail', 0, [], `the resolve pass failed: ${record.message}`);
  }

  const { summary, throughSeq } = record;
  const { report } = summary;

  const kindParts: string[] = [];
  for (const kind of REF_KINDS) {
    // A record made before a kind existed (`type`, 2026-12-22) has no entry for it: none.
    const count = report.siteCount[kind] ?? 0;
    if (count <= 0) continue;
    const rate = ((report.unresolvedRate[kind] ?? 0) * 100).toFixed(1);
    const counts = report.statusCount[kind] ?? {};
    const statusParts: string[] = [];
    for (const status of RESOLUTION_STATUS) {
      const n = counts[status];
      if (n !== undefined && n > 0) {
        statusParts.push(`${status} ${String(n)}`);
      }
    }
    kindParts.push(
      `${kind} ${String(count)} sites, unresolved ${rate}% (${statusParts.join(', ')})`,
    );
  }

  const kindsText = kindParts.length > 0 ? kindParts.join('; ') : 'no ref sites';
  const body =
    `${kindsText}; ` +
    `edges CALLS ${String(summary.edgeCounts.CALLS)}, IMPORTS ${String(summary.edgeCounts.IMPORTS)}, INHERITS_FROM ${String(summary.edgeCounts.INHERITS_FROM)}; ` +
    `droppedNoSymbol ${String(report.droppedNoSymbol)}; ` +
    `degradedBatches ${String(report.degradedBatches)}, timedOutSites ${String(summary.timedOutSites)}; ` +
    `backend ${summary.backend}, restarts ${String(report.backendRestarts)}` +
    checkerPart(record.checker, pythonCheckerName(record.checker)) +
    checkerPart(record.tsChecker, 'ts-checker', 'ts-path');
  const observed = report.degradedBatches;

  const { failedFiles = [] } = record;
  if (failedFiles.length > 0) {
    const failed = failedFiles.map(({ path, message }) => `${path}: ${message}`).join('; ');
    return row(
      'fail',
      observed + failedFiles.length,
      distinctSorted([...summary.degradedFiles, ...failedFiles.map(({ path }) => path)]),
      `${String(failedFiles.length)} file(s) failed to resolve (${failed}); ${body}`,
    );
  }
  if (report.degradedBatches > 0 || summary.backend === 'degraded') {
    return row('fail', observed, distinctSorted(summary.degradedFiles), body);
  }
  if (stalePaths.length > 0) {
    return row(
      'stale',
      observed,
      stalePaths.toSorted(compareCodeUnits),
      `${String(stalePaths.length)} file(s) stale until the drain resolves them; ${body}`,
    );
  }
  if (latestCodeSeq > throughSeq) {
    const lag = `resolve pass through write seq ${String(throughSeq)} lags the store's write seq ${String(latestCodeSeq)}`;
    return row('stale', observed, [], `${lag}; ${body}`);
  }
  return row('pass', observed, [], body);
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

/**
 * The store reads verify's checks take (C-STORE Q8, the reconciliation reads), from the one store
 * a session verifies (controller decision 198b): the built-in memory store, or the FalkorStore a
 * falkor session opened. verifyStore only reads; it changes nothing it is given.
 */
export interface VerifySource {
  /** VerifyReport.consumers' one entry: the id of the store read ('memory', 'falkor', ...). */
  readonly id: string;
  /** The graph seq every check is stamped with (`asOfSeq`), read before any other read. */
  asOfSeq(): Promise<number>;
  /** filesystem-reconciliation, revision-reconciliation, resolution-health's latest code seq. */
  fileStates(): Promise<readonly FileState[]>;
  /** id-uniqueness, once per schema label. */
  nodeKeys(label: NodeLabel): Promise<readonly string[]>;
  /** revision-reconciliation. */
  staleNodes(): Promise<readonly StaleNode[]>;
  /** identity-invariants: the whole graph, read only (MemoryStore.readShared, FalkorStore.readAll). */
  readGraph(): Promise<GraphPayload>;
}

/** BuildRecord.files of a payload: each FILE the code tier wrote, in payload order. */
function writtenFiles(payload: GraphPayload): BuildRecord['files'] {
  return payload.nodes.flatMap((node) => {
    const path = node.data?.['path'];
    if (node.type !== 'FILE' || typeof path !== 'string' || node.data?.['status'] === undefined) {
      return [];
    }
    const build = node.data['extract_build'];
    return [{ file: path, build: typeof build === 'string' ? build : undefined }];
  });
}

/**
 * Internal to @cpg/engine: runs verify's six read-only checks against one store.
 *
 * BMO-186: revision-reconciliation gets `builds` when `extractBuild` is given and the payload holds
 * a FILE node with a `data.path` string and a `data.status` (the code tier wrote it): `current` is
 * `await extractBuild()`, `files` those FILEs (path, `data.extract_build` when a string), in payload
 * order. With no such FILE, extractBuild is not called. When it rejects, revision-reconciliation is
 * `unavailableCheck('revision-reconciliation', asOfSeq, <the rejection's message>)`. The engine
 * passes its own extractBuild.
 */
export async function verifyStore(
  source: VerifySource,
  config: VerifyConfig,
  languageOf: (path: string) => string | undefined,
  record: ResolveRecord | undefined,
  extractBuild?: () => Promise<string>,
  askGit: AskGit = trackedIgnored,
): Promise<VerifyReport> {
  // REAL
  const start = performance.now();
  const asOfSeq = await source.asOfSeq();

  const [walkResult, fileStates, keyLists, staleNodes, payload] = await Promise.all([
    askGit(config.root).then((tracked) =>
      walkWorkspace({
        root: config.root,
        languageOf,
        trackedIgnored: tracked,
        ...(config.include !== undefined ? { include: config.include } : {}),
        ...(config.exclude !== undefined ? { exclude: config.exclude } : {}),
        ...(config.maxFileSizeBytes !== undefined
          ? { maxFileSizeBytes: config.maxFileSizeBytes }
          : {}),
      }),
    ),
    source.fileStates(),
    Promise.all(NODE_LABELS.map((spec) => source.nodeKeys(spec.label))),
    source.staleNodes(),
    source.readGraph(),
  ]);

  let latestCodeSeq = -1;
  for (const state of fileStates) {
    if (state.seq > latestCodeSeq) latestCodeSeq = state.seq;
  }

  const fsCheck = filesystemReconciliation(
    walkResult.files,
    fileStates,
    asOfSeq,
    walkResult.unreadable,
    walkResult.trackedIgnored.failure,
  );
  const identityCheck = identityInvariants(payload, asOfSeq);
  const idUniquenessCheck = idUniqueness(keyLists, asOfSeq);
  const written = writtenFiles(payload);
  let revisionCheck: CheckResult;
  try {
    const builds =
      written.length > 0 && extractBuild !== undefined
        ? { current: await extractBuild(), files: written }
        : undefined;
    revisionCheck = revisionReconciliation(
      walkResult.files,
      fileStates,
      staleNodes,
      asOfSeq,
      builds,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    revisionCheck = unavailableCheck('revision-reconciliation', asOfSeq, message);
  }
  const stalePaths: string[] = [];
  for (const node of payload.nodes) {
    if (node.type === 'FILE' && node.data?.['status'] === 'stale') {
      const path = node.data['path'];
      if (typeof path === 'string') stalePaths.push(path);
    }
  }
  const resolutionCheck = resolutionHealth(record, latestCodeSeq, asOfSeq, stalePaths);

  const rawChecks: readonly CheckResult[] = [
    fsCheck,
    identityCheck,
    idUniquenessCheck,
    // `verify` has no renderer to ask, so this check is `unavailable` here (ND-8); the front door
    // that runs the renderer computes it with `renderReconciliation` from the page's render-report.
    unavailableCheck('render-reconciliation', asOfSeq, 'no renderer consumer is enabled (ND-8)'),
    revisionCheck,
    resolutionCheck,
  ];

  const strict = config.strict === true;
  const checks = rawChecks.map((check) => applyStrict(check, strict));
  const state = worstState(checks.map((check) => check.state));

  return {
    state,
    checks,
    consumers: [source.id],
    durationMs: performance.now() - start,
  };
}
