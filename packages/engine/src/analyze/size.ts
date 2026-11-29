/**
 * size (U6d.1c, BMO-144 acceptance 5).
 */
import type { GraphNode, GraphPayload } from '@cpg/model';
import { compareFindings, compareStrings, fileOf, findingAt, indexGraph } from './graph';
import type { GraphIndex } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function displayName(node: GraphNode): string {
  return node.name ?? node.id;
}

function uniqueOfType(index: GraphIndex, type: string): GraphNode[] {
  const seen = new Set<string>();
  const nodes: GraphNode[] = [];
  for (const node of index.ofType(type)) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    nodes.push(node);
  }
  return nodes;
}

/**
 * Three smells, each a finding when its count is above its threshold (R7):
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
      if (target !== undefined && (target.type === 'MEMBER' || target.type === 'METHOD')) {
        declared.add(target.id);
      }
    }
    if (declared.size > maxClassMembers) {
      const message = `large class: ${displayName(cls)} has ${String(declared.size)} members and methods (more than ${String(maxClassMembers)})`;
      const finding = findingAt(cls, rule, message, [...declared].toSorted(compareStrings));
      if (finding !== undefined) findings.push(finding);
    }
  }

  const declarationsByFile = new Map<string, Set<string>>();
  for (const list of [methods, classes, members]) {
    for (const node of list) {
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
      const finding = findingAt(mod, rule, message, counted.toSorted(compareStrings));
      if (finding !== undefined) findings.push(finding);
    }
  }

  return { findings: findings.toSorted(compareFindings), skipped: {} };
}
