// U6d.2b (BMO-145 acceptance 3; controller decision 162c): one analyze run's findings as the editor's
// diagnostics data, in plain node. extension.ts turns each entry into a vscode.Diagnostic with source
// 'cpg' and code the rule id, in the one DiagnosticCollection('cpg') beside verify's entries.

import type { AnalyzeResult, AnalyzeRuleId } from '@cpg/engine';
import type { SourceRange, WorkspacePath } from '@cpg/model';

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

/**
 * One entry per finding, in the result's order. A finding whose file is not a well-formed workspace
 * path, or is the root, has no entry (verificationDiagnostics' rule): no file the human can open
 * holds it, so it is in the log's finding count and nowhere else.
 */
// SEAT
export function analysisDiagnostics(_result: AnalyzeResult): readonly AnalysisDiagnostic[] {
  throw new Error('SEAT: analysisDiagnostics (U6d.2b)');
}
