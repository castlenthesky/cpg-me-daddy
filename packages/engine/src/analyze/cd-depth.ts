/**
 * cd-depth (loop 14, sprint 14B, loop 14 decision 651): lines that look as if they always run and do not. An
 * early exit above decides, and nothing around the line says so.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * One finding per METHOD that has a line with at least `minHidden` hidden conditions, those that decide
 * whether it runs and do not stand around it (conditions.ts has the rules). Only a line that does something
 * is one: a STATEMENT whose `statement_type` is `expression`, such as a call. So a list of checks that ends in
 * `return true` is no finding. An assignment is an `expression` in TypeScript and JavaScript and not in Python.
 * With `minBuried` above 0, at least that many exits that skip the line must be silent (`return`, `break`,
 * `continue`) and stand under two or more of its hidden conditions.
 *
 * Of the METHOD's lines it is the one with the most hidden conditions, the first of those. At the line; its
 * node ids are the line, the METHOD, then the hidden conditions in source order.
 *
 * Message: `hidden conditions: <k> conditions decide whether line <n> of <name> runs, <h> of them not around
 * it; exits at lines <a>, <b> skip it; depth max <m>, mean <x>, nesting <d>`, with `1 condition decides` and
 * `the exit at line <a> skips it` for one. `none of them around it` stands for `<h> of them not around it`
 * when h is k. After five lines the exits say `and <n> more`. `m` and `x` are the METHOD's depth
 * (`depthOf`), x to one decimal; `d` its `max_nesting_depth`.
 *
 * Which are the `top` (0: all) goes by hidden conditions, most first, then file, line, column and id; the
 * findings are in `compareFindings` order.
 *
 * Skipped, each key only when it counts something:
 * - CFG `no-body` and `no-tier`, as the flow rules count them; `endless-loop`, a METHOD with lines that have
 *   no way out, whose other lines are judged; `finally-label`, a METHOD whose conditions are not known
 *   (`conditionsOf`).
 * - METHOD, those with such a line that are no finding, under the first of
 *   - `bundled` and `vendored`, as complexity has them;
 *   - `complex`: its `cognitive_complexity` is above complexity's `maxCognitive`, so it is that rule's. The 1
 *     that rule adds for recursion is not in it;
 *   - `below-top`: `top` others are ahead of it.
 */
// SEAT
export function hiddenConditions(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
