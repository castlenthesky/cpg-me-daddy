/**
 * Every rule over one payload (U6d.1, BMO-144). U6d.2's `cpg analyze` and the VS Code host call it.
 */
import type { GraphPayload } from '@cpg/model';
import { compareFindings } from './graph';
import { hubs } from './hub';
import { importCycles } from './import-cycle';
import { sizeSmells } from './size';
import { unresolvedImports } from './unresolved-import';
import type {
  AnalyzeConfig,
  AnalyzeResult,
  AnalyzeRuleId,
  Finding,
  RuleOutcome,
  SkippedTally,
} from './types';

const RULES = [
  ['import-cycle', importCycles],
  ['unresolved-import', unresolvedImports],
  ['hub', hubs],
  ['size', sizeSmells],
] as const satisfies readonly (readonly [
  AnalyzeRuleId,
  (payload: GraphPayload, config: AnalyzeConfig) => RuleOutcome,
])[];

/**
 * Runs each enabled rule on `payload` and returns all their findings in `compareFindings`
 * order, with each run rule's tally under its id. A rule whose `enabled` is false is not run and has
 * no `skipped` entry. Pure: the same payload and config give the same result, whatever store the
 * payload came from (ND-12).
 *
 * The rules run in RULES order: `import-cycle`, `unresolved-import` (U6d.1b part 2), `hub` and
 * `size` (U6d.1c).
 */
// REAL
export function analyze(payload: GraphPayload, config: AnalyzeConfig): AnalyzeResult {
  const findings: Finding[] = [];
  const skipped: Partial<Record<AnalyzeRuleId, SkippedTally>> = {};

  for (const [id, rule] of RULES) {
    if (!config.rules[id].enabled) continue;
    const outcome = rule(payload, config);
    findings.push(...outcome.findings);
    skipped[id] = outcome.skipped;
  }

  return { findings: findings.toSorted(compareFindings), skipped };
}
