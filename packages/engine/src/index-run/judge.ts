// The judging stage: the damage the parse trees show, then CPython's verdict on each Python file.
// A judged file replaces its extraction for every later stage.

import type { ExtractedFile } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { PythonValidityReport } from '../port';
import { validateFiles } from '../python-validity';
import type { PythonTargets } from '../python-versions';
import { extractedOf, type IndexContext, type IndexDeps } from './context';

export interface JudgedFiles {
  /** Every extracted file, in walk order, a judged one as CPython left it. */
  readonly extractedFiles: readonly ExtractedFile[];
  /** REAL (BMO-160 1a R7, R8): the tree's own damage, never CPython's text. */
  readonly treeDamage: ReadonlyMap<WorkspacePath, string>;
  readonly validity: PythonValidityReport;
}

/** The syntaxError of each file that has one, by path. */
export function syntaxErrorsOf(files: readonly ExtractedFile[]): Map<WorkspacePath, string> {
  const syntaxErrors = new Map<WorkspacePath, string>();
  for (const file of files) {
    if (file.syntaxError !== undefined) syntaxErrors.set(file.path, file.syntaxError);
  }
  return syntaxErrors;
}

/** REAL (PV1a): CPython judges the Python files before anything reads them. */
export async function judgeFiles(
  deps: IndexDeps,
  ctx: IndexContext,
  pythonTargets: PythonTargets,
): Promise<JudgedFiles> {
  const { codeResults, pythonBytes, warnings } = ctx;
  const { locatePython } = deps;
  const extractedFiles = extractedOf(codeResults);
  const treeDamage = syntaxErrorsOf(extractedFiles);
  if (locatePython === undefined) {
    return { extractedFiles, treeDamage, validity: { state: 'off', releases: [] } };
  }
  const toJudge = extractedFiles.flatMap((file) => {
    const bytes = pythonBytes.get(file.path);
    return bytes === undefined ? [] : [{ file, bytes }];
  });
  const validator = deps.createValidator(locatePython);
  try {
    const judged = await validateFiles(validator, pythonTargets, toJudge);
    const byFile = new Map(judged.files.map((file) => [file.path, file]));
    for (const [i, entry] of codeResults.entries()) {
      const file = byFile.get(entry.file.path);
      if (file !== undefined && entry.result.kind === 'extracted') {
        codeResults[i] = { file: entry.file, result: { ...entry.result, file } };
      }
    }
    warnings.push(...judged.warnings);
    return {
      extractedFiles: extractedFiles.map((file) => byFile.get(file.path) ?? file),
      treeDamage,
      validity: judged.report,
    };
  } finally {
    validator.dispose();
    pythonBytes.clear();
  }
}
