/**
 * size (U6d.1c, BMO-144 acceptance 5; inline METHODs: decisions 415 and 422).
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import {
  addToSet,
  compareFindings,
  displayName,
  fileOf,
  findingAt,
  indexGraph,
  uniqueOfType,
} from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

/**
 * Three smells, each a finding when its count is above its threshold (R7):
 *
 * - long parameter list: a METHOD whose `data.params_count` is a number above `maxParams` (`self`
 *   and `cls` count, as the extractor writes them). Message
 *   `long parameter list: <name> has <n> parameters (more than <max>)`; `nodeIds` the METHOD.
 * - large class: a TYPE_DECL whose DECLARES edges reach more than `maxClassMembers` distinct MEMBER
 *   nodes and METHOD nodes that are not inline (`data.inline` is not `true`; its own; a nested
 *   class's are its own). An inline METHOD binds no name of the class (decision 422, BMO-236): a
 *   class field whose value is a function is a MEMBER and an inline METHOD of the same name (PR 110's
 *   decision 417), so it counts once, through its MEMBER. Message
 *   `large class: <name> has <n> members and methods (more than <max>)`; `nodeIds` the TYPE_DECL,
 *   then the counted ids in code-unit order.
 * - large module: a MODULE whose file holds more than `maxModuleDeclarations` METHOD, TYPE_DECL and
 *   MEMBER nodes (distinct ids whose `data.file` equals the MODULE's, whatever DECLARES them; nested
 *   ones count, IMPORTs are not declarations, nor is an inline METHOD, `inline: true`, which binds
 *   no name: decision 415). Message
 *   `large module: <file> has <n> declarations (more than <max>)`; `nodeIds` the MODULE, then the
 *   counted ids in code-unit order.
 *
 * Each distinct METHOD, TYPE_DECL and MODULE id (its first node) is a candidate; one with no readable
 * location gives no finding. `<name>` is the node's `name`, else its id. Severity: the config's.
 * Findings in `compareFindings` order. It reads no resolve edge, so it skips nothing: `skipped` is `{}`.
 */
// REAL
export function sizeSmells(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const { severity, maxParams, maxClassMembers, maxModuleDeclarations } = config.rules.size;
  const rule = { ruleId: 'size', severity } as const;
  const findings: Finding[] = [];

  const methods = uniqueOfType(index, 'METHOD');
  const classes = uniqueOfType(index, 'TYPE_DECL');
  const members = uniqueOfType(index, 'MEMBER');

  for (const method of methods) {
    const paramsCount = method.data?.['params_count'];
    if (typeof paramsCount === 'number' && paramsCount > maxParams) {
      const message = `long parameter list: ${displayName(method)} has ${String(paramsCount)} parameters (more than ${String(maxParams)})`;
      const finding = findingAt(method, rule, message, []);
      if (finding !== undefined) findings.push(finding);
    }
  }

  for (const cls of classes) {
    const declared = new Set<string>();
    for (const edge of index.out('DECLARES', cls.id)) {
      const target = index.node(edge.target);
      if (target === undefined) continue;
      const named =
        target.type === 'MEMBER' || (target.type === 'METHOD' && target.data?.['inline'] !== true);
      if (named) declared.add(target.id);
    }
    if (declared.size > maxClassMembers) {
      const message = `large class: ${displayName(cls)} has ${String(declared.size)} members and methods (more than ${String(maxClassMembers)})`;
      const finding = findingAt(cls, rule, message, [...declared].toSorted(compareCodeUnits));
      if (finding !== undefined) findings.push(finding);
    }
  }

  const declarationsByFile = new Map<string, Set<string>>();
  for (const list of [methods, classes, members]) {
    for (const node of list) {
      // A1 (decision 415): an inline METHOD (an object-literal member) binds no name, so it is no
      // declaration of its module (nor, decision 422, of its class); long parameter list reads it.
      if (node.data?.['inline'] === true) continue;
      const file = fileOf(node);
      if (file !== undefined) addToSet(declarationsByFile, file, node.id);
    }
  }

  for (const mod of uniqueOfType(index, 'MODULE')) {
    const file = fileOf(mod);
    if (file === undefined) continue;
    const counted = [...(declarationsByFile.get(file) ?? [])];
    if (counted.length > maxModuleDeclarations) {
      const message = `large module: ${file} has ${String(counted.length)} declarations (more than ${String(maxModuleDeclarations)})`;
      const finding = findingAt(mod, rule, message, counted.toSorted(compareCodeUnits));
      if (finding !== undefined) findings.push(finding);
    }
  }

  return { findings: findings.toSorted(compareFindings), skipped: {} };
}
