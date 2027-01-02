// The row limit stage: each extracted file FalkorDB cannot take in one statement becomes a file the code tier
// could not write, before anything reads the extractions.

import { failureWarnings } from '../code-tier';
import type { ProjectConfiguration } from './configuration';
import type { IndexContext, IndexDeps } from './context';
import { failuresOf, type WalkedWorkspace } from './walk';

/** Issue 113: replaces the result of each file over the limit (`../row-limit`) and says its warning. */
export function refuseOversized(
  { rowLimit }: IndexDeps,
  { codeResults, warnings }: IndexContext,
  { packageScope }: ProjectConfiguration,
  { reportedFailures }: WalkedWorkspace,
): void {
  const refused: number[] = [];
  for (const [i, { file, result }] of codeResults.entries()) {
    if (result.kind !== 'extracted') continue;
    const failure = rowLimit.failureOf(result.file, packageScope);
    if (failure === undefined) continue;
    codeResults[i] = { file, result: failure };
    refused.push(i);
  }
  const failures = failuresOf(refused.flatMap((i) => codeResults[i] ?? []));
  warnings.push(...failureWarnings(failures, reportedFailures));
}
