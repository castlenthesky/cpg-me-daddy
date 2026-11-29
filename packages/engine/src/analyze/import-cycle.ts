/**
 * import-cycle (U6d.1, BMO-144 acceptance 2; controller decisions e and 148).
 */
import type { GraphPayload } from '@cpg/model';
import type { ModuleEdge } from './graph';
import type { AnalyzeConfig, RuleOutcome } from './types';

/**
 * SEAT: one finding per strongly connected component of two or more MODULEs in the module graph.
 *
 * The graph: a node per MODULE; the edges are `importsModuleEdges(index, 'module-level')` (R4: a
 * module-level IMPORT's resolved IMPORTS edge to a SYMBOL another module's file DEFINES). A
 * self-import is no edge, so a module alone is never a cycle. Whole-module imports (`import pkg.b`,
 * `from . import b`) write no IMPORTS edge yet and are not seen (U6d.1b, decision 148). Function-level
 * and class-level imports are not module-level and are left out.
 *
 * Each component is named from `s`, its member whose `data.file` is least in code-unit order. The
 * cycle is the shortest one through `s`; among those of that length, the one whose sequence of
 * module files is lexicographically least (decision e). Message:
 * `import cycle: <s> -> <m1> -> ... -> <s>` (module files); when the component has more members than
 * the cycle, followed by ` (<n> modules in the cycle's component: <every member's file, sorted, ", "
 * between>)`.
 *
 * The finding is located at the first hop's IMPORT: of the ModuleEdges from `s` to the cycle's
 * second module, the `via` node whose location is least (file, startRow, startColumn, then id), among
 * those with a location. `nodeIds`: that IMPORT, the cycle's MODULE ids in cycle order from `s`, then
 * the component's other MODULE ids in file order. Severity: the config's. Findings in
 * `compareFindings` order.
 *
 * Skipped: `{ IMPORTS: <importsModuleEdges' tally> }`, module-level IMPORTs only.
 */
export function importCycles(_payload: GraphPayload, _config: AnalyzeConfig): RuleOutcome {
  throw new Error('SEAT: importCycles (U6d.1)');
}

/**
 * SEAT: the strongly connected components of two or more members, over the ends of `edges` (an edge
 * whose end is not in `members` is ignored). Each component's members in `members` order; the
 * components in any order. Iterative, so a deep import chain cannot overflow the stack.
 */
export function components(
  _members: readonly string[],
  _edges: readonly ModuleEdge[],
): readonly (readonly string[])[] {
  throw new Error('SEAT: components (U6d.1)');
}
