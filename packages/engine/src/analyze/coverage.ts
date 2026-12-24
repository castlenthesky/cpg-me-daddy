/**
 * Call and function coverage for `cpg analyze` findings (BMO-224, decisions 372, 392 and 395).
 *
 * Two call bases, computed once per GraphIndex and kept in a WeakMap (as projection.ts does):
 * - `calls in functions` (centrality and community function-graph findings): distinct CALLs whose
 *   first `IN_SCOPE` target is a METHOD.
 * - `calls` (hub METHOD findings): every distinct CALL, with or without an `IN_SCOPE` edge.
 *
 * In each base:
 * - `seen` (R): CALLs with at least one `CALLS` edge one of whose `functionDefiners` is a METHOD or
 *   a TYPE_DECL (each CALL counted once; `functionDefiners` takes a throwaway tally so no rule's
 *   tally changes).
 * - `external` (E): CALLs not in R with at least one `CALLS` edge whose `data.status` is
 *   `'external'`, or whose own `data.resolution_status` is `'external'` (the resolution carrier:
 *   TypeScript and JavaScript write an external answer as a CALL with no `CALLS` edge and
 *   `resolution_status` `'external'`, decision 395; R wins over external; counted once per CALL).
 *
 * Reads only @cpg/model, through graph.ts.
 */
import { uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import type { Finding, FindingCoverage } from './types';
import { functionDefiners } from './uses';

/** One call base's coverage counts: `seen` (R), `total` (T) and `external` (E, suffix-only). */
export interface CallCoverage {
  readonly seen: number;
  readonly total: number;
  readonly external: number;
  readonly unit: 'calls in functions' | 'calls';
}

/** Input to `withCoverage`: a call base (with its suffix-only external count) or function coverage. */
export type CoverageSpec =
  | CallCoverage
  | {
      readonly seen: number;
      readonly total: number;
      readonly unit: 'functions';
    };

interface CallBases {
  readonly inFunctions: CallCoverage;
  readonly all: CallCoverage;
}

const basesKept = new WeakMap<GraphIndex, CallBases>();

function callBases(index: GraphIndex): CallBases {
  const kept = basesKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildCallBases(index);
  basesKept.set(index, built);
  return built;
}

function buildCallBases(index: GraphIndex): CallBases {
  let allTotal = 0;
  let allSeen = 0;
  let allExternal = 0;
  let fnTotal = 0;
  let fnSeen = 0;
  let fnExternal = 0;
  const throwaway: Record<string, number> = {};

  for (const call of uniqueOfType(index, 'CALL')) {
    const scope = index.out('IN_SCOPE', call.id)[0];
    const inFunction = scope !== undefined && index.node(scope.target)?.type === 'METHOD';
    const edges = index.out('CALLS', call.id);
    const isSeen = edges.some((edge) =>
      functionDefiners(index, edge, throwaway).some(
        (definer) => definer.type === 'METHOD' || definer.type === 'TYPE_DECL',
      ),
    );
    const isExternal =
      !isSeen &&
      (edges.some((edge) => edge.data?.['status'] === 'external') ||
        call.data?.['resolution_status'] === 'external');

    allTotal += 1;
    if (isSeen) allSeen += 1;
    else if (isExternal) allExternal += 1;

    if (inFunction) {
      fnTotal += 1;
      if (isSeen) fnSeen += 1;
      else if (isExternal) fnExternal += 1;
    }
  }

  return {
    inFunctions: { seen: fnSeen, total: fnTotal, external: fnExternal, unit: 'calls in functions' },
    all: { seen: allSeen, total: allTotal, external: allExternal, unit: 'calls' },
  };
}

/**
 * Call coverage over `'calls in functions'`: distinct CALLs whose first `IN_SCOPE` target is a
 * METHOD. Computed once per GraphIndex and cached in a WeakMap (BMO-224).
 */
// REAL
export function callsInFunctionsCoverage(index: GraphIndex): CallCoverage {
  return callBases(index).inFunctions;
}

/**
 * Call coverage over `'calls'`: every distinct CALL, with or without an `IN_SCOPE` edge. Computed
 * once per GraphIndex and cached in a WeakMap (BMO-224).
 */
// REAL
export function allCallsCoverage(index: GraphIndex): CallCoverage {
  return callBases(index).all;
}

/** A share as 3 significant digits without trailing zeros (`0.375`, `1`, `0`). */
function formatShare(count: number, total: number): string {
  return String(Number((count / total).toPrecision(3)));
}

/**
 * The finding message suffix for `spec`:
 * - `total === 0`: `; <unit>: none`
 * - calls units: `; <unit>: <seen> of <total> resolved (<seen/total>), <external> external (<external/total>)`
 * - functions unit: `; functions: <seen> of <total> with a statement tier (<seen/total>)`
 */
function coverageSuffix(spec: CoverageSpec): string {
  if (spec.total === 0) return `; ${spec.unit}: none`;
  if (spec.unit === 'functions') {
    return `; functions: ${String(spec.seen)} of ${String(spec.total)} with a statement tier (${formatShare(spec.seen, spec.total)})`;
  }
  return (
    `; ${spec.unit}: ${String(spec.seen)} of ${String(spec.total)} resolved (${formatShare(spec.seen, spec.total)}), ` +
    `${String(spec.external)} external (${formatShare(spec.external, spec.total)})`
  );
}

/**
 * Returns `finding` with its coverage suffix appended to `message` and `coverage: { seen, total,
 * unit }` attached (no other key on `coverage`, BMO-224).
 */
// REAL
export function withCoverage(finding: Finding, spec: CoverageSpec): Finding {
  return {
    ...finding,
    message: `${finding.message}${coverageSuffix(spec)}`,
    coverage: coverageField(spec),
  };
}

/** `Finding.coverage` for `spec`. hub and centrality set it alone: their messages say more (confidence.ts). */
// REAL
export function coverageField({ seen, total, unit }: CoverageSpec): FindingCoverage {
  return { seen, total, unit };
}
