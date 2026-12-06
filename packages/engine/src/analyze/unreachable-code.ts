/**
 * unreachable-code (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2).
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * A statement that no control-flow path from its METHOD's entry reaches, read from the stored statement
 * tier (the extractor's CFG, ND-14). Pure.
 *
 * The METHODs: each distinct METHOD id (its first node). A METHOD with no `CFG` edge out of it has no tier:
 * it gives no finding and counts once as `CFG` `no-tier` in `skipped` (the only key this rule tallies;
 * `skipped` is `{}` when the count is 0). Every other METHOD's tier nodes are the distinct targets of its
 * `CONTAINS` edges whose type is STATEMENT, CONTROL_STRUCTURE, RETURN or IMPORT. Reached: the METHOD, and
 * every target of a `CFG` edge (any `kind`) whose source is reached. A tier node not reached is
 * unreachable.
 *
 * One finding per dead region, at its head: an unreachable tier node none of whose `CFG` predecessors (the
 * sources of `CFG` edges into it) is an unreachable tier node of the same METHOD whose range starts before
 * its own (row, then column). A back edge from later in a dead loop does not hide the loop's head. A head
 * that is a CONTROL_STRUCTURE with `control_structure_type` `CATCH` gives no finding (a handler whose try
 * body cannot raise: CPython still compiles it; precision first), and the nodes it leads are not heads
 * either, since it starts before them. A METHOD_RETURN is never a tier node here (an endless loop is no
 * dead statement).
 *
 * Message `unreachable code in <method>: no path from its entry reaches this <what>`, `<method>` the
 * METHOD's `name`, else its id; `<what>` a STATEMENT's `statement_type` with each `_` a space
 * (`aug assignment`), a CONTROL_STRUCTURE's `control_structure_type` in lower case (`if`, `for`), `return`
 * for a RETURN, `import` for an IMPORT (the label in lower case when the property is not a string).
 * `nodeIds` the head, then the METHOD. The location is the head's `range` (`findingAt`); a head with no
 * readable location gives no finding. Severity: the config's. Findings in `compareFindings` order.
 */
// SEAT (L5a)
export function unreachableCode(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
