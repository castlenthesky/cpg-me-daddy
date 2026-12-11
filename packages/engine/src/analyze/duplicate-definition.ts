/**
 * duplicate-definition (BMO-226 U-b; decisions 373, 376, 400, 401): the same function, copied into more
 * than one module. It reads METHOD.body_hash (U-a, schema 18), the extractor's normalised body
 * fingerprint, and nothing else of the body.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * One finding per group of METHODs that share a name and a body, when the group spans two or more files.
 *
 * - Candidates: each distinct METHOD id (its first node) with a string `name`, a string
 *   `data.body_hash` and a readable location (`readNodeLocation` present). Anything else is passed over
 *   uncounted: a METHOD with no body_hash has no body or an empty one, or comes from a payload older
 *   than schema 18 (decision 376).
 * - Python dunders (decision 400): a candidate whose file is Python (the FILE node whose `data.path` is
 *   the location's file has `data.language` `'python'`) and whose name is longer than 4 characters,
 *   starts with `__` and ends with `__` (`__init__`, `__aenter__`, a module-level `__getattr__`) is left
 *   out of the groups and counted under `skipped.METHOD['python-dunder']`, one per such candidate,
 *   grouped or lone. The node keeps its body_hash; only this rule passes it over. A METHOD of any other
 *   language is never exempt, whatever its name.
 * - Groups: the remaining candidates by (name, body_hash). The body_hash holds the language family, so
 *   a Python and a TypeScript or JavaScript METHOD never share one; TypeScript and JavaScript do.
 * - A group whose members lie in 2 or more distinct files is a finding; copies within one file alone
 *   are not, and they are listed when another file shares the body.
 * - Members are sorted by file (code-unit order), then the location's start row, start column, then
 *   id. The finding sits at the first member (its `nameRange ?? range`); `nodeIds` is every member in
 *   that order.
 * - Message: `duplicate definition: <name> has the same body in <n> places: <file>:<line>, ...`, where
 *   `<n>` is the member count and each member is listed in order, `<line>` its start row + 1.
 * - Severity: the config's. Findings in `compareFindings` order.
 *
 * `skipped` is `{ METHOD: { 'python-dunder': <n> } }` when n is 1 or more, else `{}`.
 */
// SEAT: BMO-226 U-b (sprint 9D2)
export function duplicateDefinitions(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: duplicateDefinitions lands with BMO-226 U-b (sprint 9D2)');
}
