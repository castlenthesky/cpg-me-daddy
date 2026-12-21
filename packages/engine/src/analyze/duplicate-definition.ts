/**
 * duplicate-definition (BMO-226 U-b; decisions 373, 376, 400, 401, 422): the same function, copied into more
 * than one module. It reads METHOD.body_hash (U-a, schema 18), the extractor's normalised body
 * fingerprint, and nothing else of the body.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload } from '@cpg/model';
import {
  compareFindings,
  findingAt,
  indexGraph,
  locate,
  uniqueOfType,
  type Located,
} from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome, SkippedTally } from './types';

interface Candidate {
  readonly node: GraphNode;
  readonly name: string;
  readonly location: Located;
}

function isDunder(name: string): boolean {
  return name.length > 4 && name.startsWith('__') && name.endsWith('__');
}

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    compareCodeUnits(a.location.file, b.location.file) ||
    a.location.range.startRow - b.location.range.startRow ||
    a.location.range.startColumn - b.location.range.startColumn ||
    compareCodeUnits(a.node.id, b.node.id)
  );
}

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
 * - Synthetic names (decision 422, BMO-236): a candidate whose `data.kind` is `'lambda'` (a call or
 *   `new` argument function named `<callee>()`, an IIFE `$iife`, a returned function `$return`; PR
 *   110's decision 416) is left out of the groups and counted under `skipped.METHOD.lambda`, one per
 *   such candidate, grouped or lone. Its name says where it sits, not what it is, so two callbacks
 *   `map()` with one body are no copied function. An inline METHOD named by its slot (`lambda_named`:
 *   an object pair, a class field, a JSX attribute, an assignment; `method`; an accessor) stays a
 *   candidate (PR 110's decision 415). `kind` alone decides; `inline` is not read.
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
 * `skipped` is `{ METHOD: { 'python-dunder': <n>, lambda: <m> } }`, each key present only when its
 * count is 1 or more; `{}` when both are 0.
 */
// REAL
export function duplicateDefinitions(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const languageByPath = new Map<string, string>();
  for (const file of uniqueOfType(index, 'FILE')) {
    const path = file.data?.['path'];
    if (typeof path !== 'string' || languageByPath.has(path)) continue;
    const language = file.data?.['language'];
    languageByPath.set(path, typeof language === 'string' ? language : '');
  }

  let pythonDunder = 0;
  let lambda = 0;
  const groups = new Map<string, Candidate[]>();

  for (const node of uniqueOfType(index, 'METHOD')) {
    const { name } = node;
    if (typeof name !== 'string') continue;
    const bodyHash = node.data?.['body_hash'];
    if (typeof bodyHash !== 'string') continue;
    const location = locate(node);
    if (location === undefined) continue;

    if (languageByPath.get(location.file) === 'python' && isDunder(name)) {
      pythonDunder += 1;
      continue;
    }
    if (node.data?.['kind'] === 'lambda') {
      lambda += 1;
      continue;
    }

    const key = JSON.stringify([name, bodyHash]);
    const member: Candidate = { node, name, location };
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [member]);
    } else {
      group.push(member);
    }
  }

  const rule = {
    ruleId: 'duplicate-definition',
    severity: config.rules['duplicate-definition'].severity,
  } as const;
  const findings: Finding[] = [];

  for (const group of groups.values()) {
    if (new Set(group.map((member) => member.location.file)).size < 2) continue;
    const sorted = group.toSorted(compareCandidates);
    const [first, ...rest] = sorted;
    if (first === undefined) continue;
    const places = sorted
      .map((member) => `${member.location.file}:${String(member.location.range.startRow + 1)}`)
      .join(', ');
    const message = `duplicate definition: ${first.name} has the same body in ${String(sorted.length)} places: ${places}`;
    const finding = findingAt(
      first.node,
      rule,
      message,
      rest.map((member) => member.node.id),
    );
    if (finding !== undefined) findings.push(finding);
  }

  const methods: Record<string, number> = {};
  if (pythonDunder > 0) methods['python-dunder'] = pythonDunder;
  if (lambda > 0) methods['lambda'] = lambda;
  const skipped: SkippedTally = Object.keys(methods).length > 0 ? { METHOD: methods } : {};
  return { findings: findings.toSorted(compareFindings), skipped };
}
