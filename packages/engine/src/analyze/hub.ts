/**
 * hub (U6d.1c, BMO-144 acceptance 3; controller decision d of sprint 50, letter c of sprint 53).
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * SEAT: four rankings, each the `top` entries whose count is at least `minCount`, by count
 * descending, then file (code-unit order), then range start (row, column), then id:
 *
 * - module fan-in: per MODULE, the distinct other MODULEs with a ModuleEdge to it, from
 *   `importsModuleEdges(index, 'any')` (R6: an import in a function or a class body counts too).
 *   Message `module <file>: fan-in <n> (modules that import it)`.
 * - module fan-out: per MODULE, the distinct other MODULEs it has a ModuleEdge to. Message
 *   `module <file>: fan-out <n> (modules it imports)`.
 * - METHOD fan-in: per METHOD, the distinct callers of a CALLS edge whose target SYMBOL the METHOD
 *   DEFINES. A caller is the target of the CALL's first IN_SCOPE edge (a METHOD, or the MODULE for a
 *   call at module or class level); a CALL with no IN_SCOPE edge has no caller and counts for nothing.
 *   A recursive call counts its METHOD. Message `method <name>: fan-in <n> (distinct callers)`.
 * - METHOD fan-out: per METHOD, the distinct target SYMBOLs of the CALLS edges of the CALLs whose
 *   IN_SCOPE is that METHOD (a class's SYMBOL counts, as a call to its constructor). Message
 *   `method <name>: fan-out <n> (distinct callees)`.
 *
 * Every CALL node is read, with or without IN_SCOPE, and each of its CALLS edges goes through
 * `usableDefiners` once: an external, ambiguous or undefined target counts in neither ranking and is
 * tallied (decision d). `<name>` is the node's `name`, else its id; `<file>` is the finding's file.
 *
 * The candidates are every distinct MODULE and METHOD id (its first node) with a readable location,
 * count 0 included; a node with no location is not ranked and takes no place. The file and range start
 * a ranking breaks ties on are the finding's own (`nameRange ?? range`). `top` 0 or less keeps nothing.
 *
 * Each entry is one finding at its MODULE or METHOD; `nodeIds` the entity, then the counted ids
 * (importing or imported MODULEs, callers, callee SYMBOLs) in code-unit order. Severity: the config's.
 * Findings in `compareFindings` order.
 *
 * Skipped: `{ CALLS, IMPORTS }`: CALLS counts each CALL with no CALLS edge (`no-edge`) and each edge
 * `usableDefiners` refuses; IMPORTS is `importsModuleEdges(index, 'any')`'s tally.
 */
export function hubs(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: hubs (U6d.1c)');
}
