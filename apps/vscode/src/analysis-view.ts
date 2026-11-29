// U6d.2b (BMO-145 acceptance 3; controller decision 162c): one analyze run's findings as the editor's
// diagnostics data, in plain node. extension.ts turns each entry into a vscode.Diagnostic with source
// 'cpg' and code the rule id, in the one DiagnosticCollection('cpg') beside verify's entries.

import type { AnalyzeResult, AnalyzeRuleId, FindingSeverity } from '@cpg/engine';
import { isWorkspacePath, WORKSPACE_ROOT, type SourceRange, type WorkspacePath } from '@cpg/model';

/** One finding as a diagnostic. */
export interface AnalysisDiagnostic {
  readonly filePath: WorkspacePath;
  /** The finding's range as it is: zero-based rows and UTF-16 columns, as vscode.Position counts. */
  readonly range: SourceRange;
  /** The vscode.DiagnosticSeverity member: error is Error, warning Warning, info Information. */
  readonly severity: 'Error' | 'Warning' | 'Information';
  /** The diagnostic's code. */
  readonly ruleId: AnalyzeRuleId;
  /** The finding's message as it is. */
  readonly message: string;
}

const SEVERITY: Record<FindingSeverity, AnalysisDiagnostic['severity']> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Information',
};

/**
 * One entry per finding, in the result's order. A finding whose file is not a well-formed workspace
 * path, or is the root, has no entry (verificationDiagnostics' rule): no file the human can open
 * holds it, so it is in the log's finding count and nowhere else.
 */
// REAL
export function analysisDiagnostics(result: AnalyzeResult): readonly AnalysisDiagnostic[] {
  const entries: AnalysisDiagnostic[] = [];
  for (const finding of result.findings) {
    if (!isWorkspacePath(finding.file) || finding.file === WORKSPACE_ROOT) continue;
    entries.push({
      filePath: finding.file,
      range: finding.range,
      severity: SEVERITY[finding.severity],
      ruleId: finding.ruleId,
      message: finding.message,
    });
  }
  return entries;
}
