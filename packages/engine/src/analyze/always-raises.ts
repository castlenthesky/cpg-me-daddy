/**
 * always-raises (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2).
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * A function whose every path raises: it never returns normally. Read from the stored statement tier.
 * Pure.
 *
 * The METHODs and `skipped`: as unreachable-code (a METHOD with no `CFG` edge out of it counts once as
 * `CFG` `no-tier`; reached means reached from the METHOD over `CFG` edges of any kind). Its METHOD_RETURN
 * is the first `CONTAINS` target of type METHOD_RETURN; a METHOD with none gives no finding.
 *
 * A METHOD is a finding when its METHOD_RETURN is reached and every `CFG` edge into the METHOD_RETURN
 * whose source is reached is raising. An edge is raising when both hold:
 * - its `kind` is `exception`, or its `kind` is `false` and its source is a CONTROL_STRUCTURE whose
 *   `control_structure_type` is `CATCH` (no handler matched: the exception goes on);
 * - its source's range does not lie within the range (start not before, end not after) of a tier node of
 *   the same METHOD that is a CONTROL_STRUCTURE with `control_structure_type` `WITH`: its `__exit__` may
 *   suppress the exception, and the stored CFG then leaves the function on that same edge.
 * Any other edge into the METHOD_RETURN (`next`, an IF's `false`, a finally's own-kind way out) is a
 * normal exit. That loses a raise that passes through a finally, but never invents one. An `assert` is
 * never a raise only (`python -O` strips it), and a call is never one (`sys.exit()`, a NoReturn function).
 *
 * Message `always raises: <method> never returns normally`, `<method>` the METHOD's `name`, else its id.
 * `nodeIds` the METHOD, then the distinct sources of its reached edges into the METHOD_RETURN in range
 * order (start row, start column, then id in code-unit order). The location is the METHOD's (its
 * `name_range ?? range`); one with no readable location gives no finding. Severity: the config's.
 * Findings in `compareFindings` order.
 */
// SEAT (L5a)
export function alwaysRaises(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
