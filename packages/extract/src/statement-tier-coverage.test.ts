// The statement tier's rows in every adapter's CoverageManifest (controller decisions 220 and 221,
// BMO-159). Written after the implementation of sprint L1 (its sabotage: a TypeScript row with
// Python's reason, or another phase's, survived typescript.test.ts, whose table pins state and
// tracking id only). L2c (decision 231): Python emits its 4 labels and CFG, CONTAINS and HAS_CALL
// (python.test.ts pins the node types); CDG waits for phase 3. TypeScript's 8 rows wait for phase 5.
// DOMINATE and POST_DOMINATE are computed, never stored (owner decision 229a): no adapter has a row.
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
  'CDG',
];

const all = (manifest: CoverageManifest): Record<string, Disposition | undefined> => ({
  ...manifest.nodes,
  ...manifest.edges,
});

const rowsOf = (manifest: CoverageManifest): Record<string, Disposition | undefined> =>
  Object.fromEntries(TIER.map((key) => [key, all(manifest)[key]]));

const later = (reason: string): Disposition => ({
  state: 'declared-not-emitted',
  reason,
  trackingId: 'BMO-159',
});

describe("the statement tier's coverage rows (decisions 220, 221, 231)", () => {
  it('Python: emits the tier (L2c); CDG in CPG layers phase 3', () => {
    const rows = rowsOf(pythonAdapter.coverage());
    expect(Object.fromEntries(Object.entries(rows).map(([key, d]) => [key, d?.state]))).toEqual({
      STATEMENT: 'emits',
      CONTROL_STRUCTURE: 'emits',
      RETURN: 'emits',
      METHOD_RETURN: 'emits',
      CFG: 'emits',
      CONTAINS: 'emits',
      HAS_CALL: 'emits',
      CDG: 'declared-not-emitted',
    });
    expect(rows.CDG).toEqual(later('statement tier: Python CDG in CPG layers phase 3'));
  });

  it.each([
    ['typescript', typeScriptAdapter],
    ['tsx', tsxAdapter],
  ] as const)('%s: CPG layers phase 5', (_id, adapter) => {
    expect(rowsOf(adapter.coverage())).toEqual(
      Object.fromEntries(
        TIER.map((key) => [key, later('statement tier: TypeScript in CPG layers phase 5')]),
      ),
    );
  });

  it.each([
    ['python', pythonAdapter],
    ['typescript', typeScriptAdapter],
    ['tsx', tsxAdapter],
  ] as const)('%s: no DOMINATE or POST_DOMINATE row (owner decision 229a)', (_id, adapter) => {
    const keys = Object.keys(all(adapter.coverage()));
    expect(keys.filter((key) => key === 'DOMINATE' || key === 'POST_DOMINATE')).toEqual([]);
  });
});
