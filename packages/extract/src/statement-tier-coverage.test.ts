// The statement tier's rows in every adapter's CoverageManifest (controller decisions 220 and 221,
// BMO-159): each of its 4 labels and 6 edge types is declared-not-emitted with the reason the decision
// gives that language's phase. Written after the implementation (sprint L1's sabotage: a TypeScript row
// with Python's reason, or another phase's, survived typescript.test.ts, whose table pins state and
// tracking id only).
import { describe, expect, it } from 'vitest';
import type { CoverageManifest, Disposition } from './contract';
import { pythonAdapter } from './python';
import { tsxAdapter, typeScriptAdapter } from './typescript';

const TIER = [
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
  'CFG',
  'CONTAINS',
  'HAS_CALL',
  'DOMINATE',
  'POST_DOMINATE',
  'CDG',
];

const rowsOf = (manifest: CoverageManifest): Record<string, Disposition | undefined> => {
  const all: Record<string, Disposition> = { ...manifest.nodes, ...manifest.edges };
  return Object.fromEntries(TIER.map((key) => [key, all[key]]));
};

const later = (reason: string): Record<string, Disposition> =>
  Object.fromEntries(
    TIER.map((key) => [key, { state: 'declared-not-emitted', reason, trackingId: 'BMO-159' }]),
  );

describe("the statement tier's coverage rows (decisions 220, 221)", () => {
  it('Python: CPG layers phase 2', () => {
    expect(rowsOf(pythonAdapter.coverage())).toEqual(
      later('statement tier: Python in CPG layers phase 2'),
    );
  });

  it.each([
    ['typescript', typeScriptAdapter],
    ['tsx', tsxAdapter],
  ] as const)('%s: CPG layers phase 5', (_id, adapter) => {
    expect(rowsOf(adapter.coverage())).toEqual(
      later('statement tier: TypeScript in CPG layers phase 5'),
    );
  });
});
