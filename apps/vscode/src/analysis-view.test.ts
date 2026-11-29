// U6d.2b (BMO-145 acceptance 3; controller decision 162c): one analyze run's findings as diagnostics
// data. The findings are built by hand, so nothing here depends on which rules analyze() runs. Expected
// values: decision 162c and analysis-view.ts's doc comments.

import type { AnalyzeResult, Finding } from '@cpg/engine';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { analysisDiagnostics } from './analysis-view';

const range = (startRow: number, startColumn: number, endRow: number, endColumn: number) =>
  ({ startRow, startColumn, endRow, endColumn }) satisfies SourceRange;
/** Accepts any object, so a test can hand in a finding whose file the model would never mint. */
const isFinding = (value: unknown): value is Finding => typeof value === 'object' && value !== null;
function finding(file: string, over: Partial<Omit<Finding, 'file'>> = {}): Finding {
  const made: unknown = {
    ruleId: 'size',
    severity: 'info',
    message: `a finding in ${file}`,
    range: range(1, 2, 3, 4),
    nodeIds: [`file:${file}:MODULE:$root`, 'counted'],
    ...over,
    file,
  };
  if (!isFinding(made)) throw new Error('not an object');
  return made;
}
const result = (...findings: Finding[]): AnalyzeResult => ({ findings, skipped: { size: {} } });
/** An expected entry. */
const entry = (
  filePath: string,
  at: SourceRange,
  severity: string,
  ruleId: string,
  message: string,
) => ({ filePath, range: at, severity, ruleId, message });

describe('analysisDiagnostics', () => {
  it("one entry per finding in the result's order: its file, range, severity's member, rule id, message", () => {
    // An order no sort by file, row, rule or message gives; no severity is its rule's default.
    const cycle = finding('z/b.py', {
      ruleId: 'import-cycle',
      severity: 'error',
      message: 'import cycle: z/b.py -> a.py -> z/b.py',
      range: range(0, 0, 0, 8),
    });
    const hub = finding('a.py', {
      ruleId: 'hub',
      severity: 'warning',
      message: 'hub: a.py is imported by 9 modules',
      range: range(7, 4, 7, 11),
    });
    const size = finding('a.py', {
      message: 'long parameter list: wide has 8 parameters (more than 7)',
      range: range(3, 0, 4, 12),
    });
    expect(analysisDiagnostics(result(cycle, hub, size))).toStrictEqual([
      entry('z/b.py', range(0, 0, 0, 8), 'Error', 'import-cycle', cycle.message),
      entry('a.py', range(7, 4, 7, 11), 'Warning', 'hub', hub.message),
      entry('a.py', range(3, 0, 4, 12), 'Information', 'size', size.message),
    ]);
  });

  it('a finding at the root or at a path that is not a workspace path has no entry; the rest keep their order', () => {
    const bad = ['', '/abs.py', '../up.py', 'a//b.py', 'a/./b.py'];
    // Anti-vacuity: none of them is a workspace path.
    expect(bad.filter((file) => isWorkspacePath(file))).toEqual([]);
    const entries = analysisDiagnostics(
      result(
        finding('.'),
        finding('m.py', { message: 'one' }),
        ...bad.map((file) => finding(file)),
        finding('b/n.py', { message: 'two' }),
      ),
    );
    expect(entries.map(({ filePath, message }) => `${filePath} ${message}`)).toEqual([
      'm.py one',
      'b/n.py two',
    ]);
  });

  it('no findings, no entries', () => {
    expect(analysisDiagnostics({ findings: [], skipped: {} })).toStrictEqual([]);
  });
});
