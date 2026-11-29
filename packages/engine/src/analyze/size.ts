/**
 * size (U6d.1c, BMO-144 acceptance 5).
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * SEAT: three smells, each a finding when its count is above its threshold (R7):
 *
 * - long parameter list: a METHOD whose `data.params_count` is a number above `maxParams` (`self`
 *   and `cls` count, as the extractor writes them). Message
 *   `long parameter list: <name> has <n> parameters (more than <max>)`; `nodeIds` the METHOD.
 * - large class: a TYPE_DECL whose DECLARES edges reach more than `maxClassMembers` distinct MEMBER
 *   and METHOD nodes (its own; a nested class's are its own). Message
 *   `large class: <name> has <n> members and methods (more than <max>)`; `nodeIds` the TYPE_DECL,
 *   then the counted ids in code-unit order.
 * - large module: a MODULE whose file holds more than `maxModuleDeclarations` METHOD, TYPE_DECL and
 *   MEMBER nodes (distinct ids whose `data.file` equals the MODULE's, whatever DECLARES them; nested
 *   ones count, IMPORTs are not declarations). Message
 *   `large module: <file> has <n> declarations (more than <max>)`; `nodeIds` the MODULE, then the
 *   counted ids in code-unit order.
 *
 * Each distinct METHOD, TYPE_DECL and MODULE id (its first node) is a candidate; one with no readable
 * location gives no finding. `<name>` is the node's `name`, else its id. Severity: the config's.
 * Findings in `compareFindings` order. It reads no resolve edge, so it skips nothing: `skipped` is `{}`.
 */
export function sizeSmells(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: sizeSmells (U6d.1c)');
}
