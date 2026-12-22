/**
 * always-raises (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2; loop 13 decision 587).
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload, SourceRange } from '@cpg/model';
import { withCoverage } from './coverage';
import {
  before,
  dataString,
  edgeKind,
  flowCoverage,
  flowGraph,
  flowTally,
  isControl,
  rangeOf,
  reachedFrom,
} from './flow';
import type { FlowMethod } from './flow';
import { compareFindings, displayName, findingAt } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

/**
 * A function whose every path raises: its body never completes normally. Read from the stored statement tier.
 * Pure.
 *
 * The METHODs and `skipped`: as unreachable-code (a METHOD with no `CFG` edge out of it counts once in
 * `skipped.CFG` as `no-body` when `data.bodiless === true`, else `no-tier`). Reached is exactly unreachable-code's: the METHOD, every CATCH tier node, and every
 * target of a `CFG` edge (any kind) from a reached node. So a handler the stored CFG leaves unentered
 * still gives the normal exit it leads. Its METHOD_RETURN
 * is the first `CONTAINS` target of type METHOD_RETURN; a METHOD with none gives no finding.
 *
 * A METHOD is a finding when its METHOD_RETURN is reached and every `CFG` edge into the METHOD_RETURN
 * whose source is reached is raising. An edge is raising when both hold:
 * - its `kind` is `exception`, or its `kind` is `false` and its source is a CONTROL_STRUCTURE whose
 *   `control_structure_type` is `CATCH` (no handler matched: the exception goes on);
 * - its source is not a STATEMENT whose `statement_type` is `assert` (`python -O` strips an assert, so
 *   `while True: assert c` then never raises);
 * - its source's range does not lie within the range (start not before, end not after) of a tier node of
 *   the same METHOD that is a CONTROL_STRUCTURE with `control_structure_type` `WITH`: its `__exit__` may
 *   suppress the exception, and the stored CFG then leaves the function on that same edge.
 * Any other edge into the METHOD_RETURN (`next`, an IF's `false`, a finally's own-kind way out) is a
 * normal exit. That loses a raise that passes through a finally, but never invents one. A call is never
 * a raise only (`sys.exit()`, a NoReturn function).
 *
 * A METHOD that would be a finding and whose `data.seat_stub` is `true` (its one statement throws an
 * error labelled `SEAT:`: a stub that says it is one, loop 13 decision 587) is none: it counts once in
 * `skipped.CFG` as `seat-stub`. It has a statement tier, so every other finding's coverage still counts it.
 *
 * The claim is about the body: for a generator or a coroutine (`async def`), calling it returns the
 * generator or coroutine object, and it is running that object which always raises.
 *
 * Message `always raises: every path through <method> ends in a raise; functions: <seen> of <total> with a statement tier (<share>)`
 * (or `; functions: none` when total is 0; BMO-224, decision 392), `<method>` the METHOD's `name`,
 * else its id, carrying `coverage: { seen, total, unit: 'functions' }`. `nodeIds` the METHOD, then the distinct sources of its reached edges into the METHOD_RETURN
 * in range order (start row, start column, as numbers, then id in code-unit order; a source with no
 * readable range after every one with one, by id). The location is the METHOD's (its
 * `name_range ?? range`); one with no readable location gives no finding. Severity: the config's.
 * Findings in `compareFindings` order.
 */
// REAL
export function alwaysRaises(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const graph = flowGraph(payload);
  const coverage = flowCoverage(graph);
  const rule = {
    ruleId: 'always-raises',
    severity: config.rules['always-raises'].severity,
  } as const;
  const findings: Finding[] = [];
  let stubs = 0;
  for (const flow of graph.methods) {
    const exit = flow.methodReturn;
    if (exit === undefined) continue;
    const reached = reachedFrom(graph, flow, 'handlers');
    if (!reached.has(exit.id)) continue;
    const edges = graph.cfgIn(exit.id).filter((e) => reached.has(e.source));
    const withs = flow.tier.filter((n) => isControl(n, 'WITH'));
    const raising = (source: string, kind: string | undefined): boolean => {
      const node = graph.index.node(source);
      const caught = kind === 'false' && isControl(node, 'CATCH');
      if (kind !== 'exception' && !caught) return false;
      if (node?.type === 'STATEMENT' && dataString(node, 'statement_type') === 'assert')
        return false;
      return !inWith(rangeOf(node), withs);
    };
    if (!edges.every((e) => raising(e.source, edgeKind(e)))) continue;
    const sources = [...new Set(edges.map((e) => e.source))].toSorted((a, b) =>
      compareSources(graph.index.node(a), graph.index.node(b), a, b),
    );
    const message = `always raises: every path through ${displayName(flow.method)} ends in a raise`;
    const finding = findingAt(flow.method, rule, message, sources);
    if (finding === undefined) continue;
    if (flow.method.data?.['seat_stub'] === true) stubs += 1;
    else findings.push(withCoverage(finding, coverage));
  }
  const tally = flowTally(graph);
  return {
    findings: findings.toSorted(compareFindings),
    skipped: stubs === 0 ? tally : { CFG: { ...tally.CFG, 'seat-stub': stubs } },
  };
}

function inWith(range: SourceRange | undefined, withs: FlowMethod['tier']): boolean {
  if (range === undefined) return false;
  return withs.some((w) => {
    const r = rangeOf(w);
    return (
      r !== undefined &&
      !before(range.startRow, range.startColumn, r.startRow, r.startColumn) &&
      !before(r.endRow, r.endColumn, range.endRow, range.endColumn)
    );
  });
}

function compareSources(
  a: GraphNode | undefined,
  b: GraphNode | undefined,
  aId: string,
  bId: string,
): number {
  const ra = rangeOf(a);
  const rb = rangeOf(b);
  if (ra !== undefined && rb === undefined) return -1;
  if (ra === undefined && rb !== undefined) return 1;
  if (ra !== undefined && rb !== undefined) {
    const d = ra.startRow - rb.startRow || ra.startColumn - rb.startColumn;
    if (d !== 0) return d;
  }
  return compareCodeUnits(aId, bId);
}
