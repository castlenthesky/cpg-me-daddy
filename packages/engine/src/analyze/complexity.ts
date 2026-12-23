/**
 * complexity (loop 14, sprint 14A, loop 14 decision 647): the functions that are hardest to understand, the
 * ones a reader would think of splitting first.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * One finding per METHOD whose score is above `maxCognitive`, the `top` highest of them (0: all).
 *
 * The score is `METHOD.cognitive_complexity` (cfg/complexity.ts has the rules), plus 1 for a METHOD in a
 * recursion cycle, direct or through others, as the metric's paper counts it. A cycle is read from the CALLS
 * edges whose definer is known (`functionDefiners`): a call the resolver left unlinked or ambiguous makes
 * none, and a call of a class is not followed to its constructor.
 *
 * Message: `complex function: <name> has cognitive complexity <score> (p<k>, rank <r> of <n>), cyclomatic
 * <c>, nesting <d>, lines <l>`, with `1 of it for recursion, ` before `p<k>` where it is. `n` counts the
 * workspace's METHODs that have a score, but for those in a `bundled` or `vendored` file (below); `r` is 1
 * more than the number of them with a higher score; `k` is the share of them, in whole percent rounded down,
 * whose score is no higher. `l` is the lines of the METHOD's range. At the name, the METHOD its one node id.
 * Which are the `top` goes by score, highest first, then file, line, column and id; the findings are in
 * `compareFindings` order.
 *
 * Skipped, each key only when it counts something:
 * - CFG `no-body` and `no-tier`, as the flow rules count them: a METHOD with no number, a signature and any
 *   other. What a `no-tier` METHOD would score is not known.
 * - METHOD, those whose score is above `maxCognitive` and that are no finding, under the first of
 *   - `bundled`: its file has a line on which 20 or more METHODs start: a bundle committed as source;
 *   - `vendored`: its file is under a directory named `vendor`, `vendored`, `_vendor` or `third_party`;
 *   - `below-top`: `top` others are ahead of it.
 */
// SEAT
export function complexFunctions(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  return { findings: [], skipped: {} };
}
