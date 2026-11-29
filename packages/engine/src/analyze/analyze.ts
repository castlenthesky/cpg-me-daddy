/**
 * Every rule over one payload (U6d.1, BMO-144). U6d.2's `cpg analyze` and the VS Code host call it.
 */
import type { GraphPayload } from '@cpg/model';
import { compareFindings } from './graph';
import { importCycles } from './import-cycle';
import type { AnalyzeConfig, AnalyzeResult, AnalyzeRuleId, Finding, SkippedTally } from './types';

/**
 * Runs each enabled rule on `payload` and returns all their findings in `compareFindings`
 * order, with each run rule's tally under its id. A rule whose `enabled` is false is not run and has
 * no `skipped` entry. Pure: the same payload and config give the same result, whatever store the
 * payload came from (ND-12).
 *
 * U6d.1 runs `import-cycle` only. `hub` and `size` (U6d.1c) and `unresolved-import` (U6d.1b) have no
 * body yet: they are never run, enabled or not, so they give no finding and no `skipped` entry.
 */
// REAL
export function analyze(payload: GraphPayload, config: AnalyzeConfig): AnalyzeResult {
  const findings: Finding[] = [];
  const skipped: Partial<Record<AnalyzeRuleId, SkippedTally>> = {};

  if (config.rules['import-cycle'].enabled) {
    const outcome = importCycles(payload, config);
    findings.push(...outcome.findings);
    skipped['import-cycle'] = outcome.skipped;
  }

  return { findings: findings.toSorted(compareFindings), skipped };
}
