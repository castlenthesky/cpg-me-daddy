// cpg doctor's rendering (U5.2.1). The checks run in the engine (CpgEngine.doctor); this file only
// prints them and decides whether any failed. REAL.

import type { DoctorReport } from '@cpg/engine';

/** One `<id> <state> <detail>` line per check, each failing one followed by `  remedy: <remedy>`. */
export function doctorTextLines(report: DoctorReport): string[] {
  const lines: string[] = [];
  for (const check of report.checks) {
    lines.push(`${check.id} ${check.state} ${check.detail}`);
    if (check.remedy !== undefined) lines.push(`  remedy: ${check.remedy}`);
  }
  return lines;
}

/** The ids of the failing checks, in report order (any one makes cpg doctor exit 3). */
export const failedChecks = (report: DoctorReport): readonly string[] =>
  report.checks.filter((c) => c.state === 'fail').map((c) => c.id);
