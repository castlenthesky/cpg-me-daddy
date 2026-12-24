/**
 * Every rule over one payload (U6d.1, BMO-144). U6d.2's `cpg analyze` and the VS Code host call it.
 */
import type { GraphPayload } from '@cpg/model';
import { compareFindings } from './graph';
import { alwaysRaises } from './always-raises';
import { hiddenConditions } from './cd-depth';
import { centrality } from './centrality';
import { community } from './community';
import { constantConditions } from './constant-condition';
import { undeclaredDependencies, unusedDependencies } from './dependencies';
import { duplicateDefinitions } from './duplicate-definition';
import { hubs } from './hub';
import { importCycles } from './import-cycle';
import { sizeSmells } from './size';
import { unreachableCode } from './unreachable-code';
import { unresolvedImports } from './unresolved-import';
import { complexFunctions } from './complexity';
import { unusedFunctions } from './unused-function';
import type {
  AnalyzeConfig,
  AnalyzeResult,
  AnalyzeRuleId,
  Finding,
  OutsideNames,
  RuleOutcome,
  SkippedTally,
} from './types';

const RULES = [
  ['import-cycle', importCycles],
  ['unresolved-import', unresolvedImports],
  ['hub', hubs],
  ['size', sizeSmells],
  ['unreachable-code', unreachableCode],
  ['constant-condition', constantConditions],
  ['always-raises', alwaysRaises],
  ['centrality', centrality],
  ['community', community],
  ['undeclared-dependency', undeclaredDependencies],
  ['unused-dependency', unusedDependencies],
  ['duplicate-definition', duplicateDefinitions],
  ['unused-function', unusedFunctions],
  ['complexity', complexFunctions],
  ['cd-depth', hiddenConditions],
] as const satisfies readonly (readonly [
  AnalyzeRuleId,
  (payload: GraphPayload, config: AnalyzeConfig, outside?: OutsideNames) => RuleOutcome,
])[];

/**
 * Runs each enabled rule on `payload` and returns all their findings in `compareFindings`
 * order, with each run rule's tally under its id. A rule whose `enabled` is false is not run and has
 * no `skipped` entry. Pure: the same payload and config give the same result, whatever store the
 * payload came from (ND-12).
 *
 * The rules run in RULES order: `import-cycle`, `unresolved-import` (U6d.1b part 2), `hub` and
 * `size` (U6d.1c), the flow rules `unreachable-code`, `constant-condition` and `always-raises` (L5a),
 * `centrality` (G1a, BMO-215), `community` (G1b, BMO-216), `undeclared-dependency` and
 * `unused-dependency` (ND-17, U7), then `duplicate-definition` (BMO-226 U-b).
 */
// REAL
export function analyze(
  payload: GraphPayload,
  config: AnalyzeConfig,
  outside?: OutsideNames,
): AnalyzeResult {
  const findings: Finding[] = [];
  const skipped: Partial<Record<AnalyzeRuleId, SkippedTally>> = {};

  for (const [id, rule] of RULES) {
    if (!config.rules[id].enabled) continue;
    const outcome = rule(payload, config, outside);
    findings.push(...outcome.findings);
    skipped[id] = outcome.skipped;
  }

  return { findings: findings.toSorted(compareFindings), skipped };
}
