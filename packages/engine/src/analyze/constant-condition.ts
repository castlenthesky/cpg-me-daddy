/**
 * constant-condition (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2).
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * An `if`, `elif` or `while` whose condition is a literal, read from the stored statement tier. Pure.
 *
 * The CFG builder (extract cfg/build.ts) drops an IF's or a WHILE's `true` edge when its condition is a
 * LITERAL that is false, and its `false` edge when it is a LITERAL that is true; it drops neither for any
 * other condition. LITERAL is CPython's `ast.Constant` after parentheses are removed (python.ts
 * `isLiteral`): a number, `True`, `False`, `None`, `...`, a str or bytes literal with no `f` prefix and no
 * interpolation, or a concatenation of only those. `not 0`, `-1`, `1 == 1`, `()`, `__debug__`,
 * `TYPE_CHECKING`, an f-string and a walrus are not LITERAL.
 *
 * The METHODs and `skipped`: as unreachable-code (a METHOD with no `CFG` edge out of it counts once as
 * `CFG` `no-tier`, and its nodes are not read). The candidates: each distinct tier node of a METHOD (a
 * `CONTAINS` target) that is a CONTROL_STRUCTURE with `control_structure_type` `IF` or `WHILE` and has at
 * least one `CFG` edge out of it, reached or not. With T: it has a `CFG` out edge of kind `true`, and F:
 * one of kind `false`:
 * - IF, T and not F: message `constant condition in <method>: this if is always true`;
 * - IF, F and not T: `constant condition in <method>: this if is always false; its body never runs`;
 * - WHILE, F and not T: `constant condition in <method>: this while is always false; its body never runs`;
 * - anything else gives no finding. A WHILE that is always true (`while True:`, `while 1:`) is the loop
 *   idiom its break, return or raise ends, never a finding, with or without a break.
 * An `elif` is an IF of its own (its range is its clause). A literal `if` at module or class level has no
 * tier and gives no finding. `<method>` the METHOD's `name`, else its id; `nodeIds` the IF or WHILE, then
 * the METHOD; the location is its `range`, and one with no readable location gives no finding. Severity:
 * the config's. Findings in `compareFindings` order.
 */
// SEAT (L5a)
export function constantConditions(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
