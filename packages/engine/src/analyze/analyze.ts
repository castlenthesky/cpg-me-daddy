/**
 * Every rule over one payload (U6d.1, BMO-144). U6d.2's `cpg analyze` and the VS Code host call it.
 */
import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, AnalyzeResult } from './types';

/**
 * SEAT: runs each enabled rule on `payload` and returns all their findings in `compareFindings`
 * order, with each run rule's tally under its id. A rule whose `enabled` is false is not run and has
 * no `skipped` entry. Pure: the same payload and config give the same result, whatever store the
 * payload came from (ND-12).
 *
 * U6d.1 runs `import-cycle` only. `hub` and `size` (U6d.1c) and `unresolved-import` (U6d.1b) have no
 * body yet: they are never run, enabled or not, so they give no finding and no `skipped` entry.
 */
export function analyze(_payload: GraphPayload, _config: AnalyzeConfig): AnalyzeResult {
  throw new Error('SEAT: analyze (U6d.1)');
}
