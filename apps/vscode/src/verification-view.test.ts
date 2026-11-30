// A verify report as data for the status bar and the diagnostics (08-verification §3.3: "a status-bar
// glyph (worst state plus failing count) and a DiagnosticCollection('cpg') entry on each offending
// file"). Expected values come from there and from the doc comments. Controller decision 165b
// (sprint 62, BMO-149): identity-invariants' offenders that carry a node id are entries on that
// node's file, like id-uniqueness's; its virtual root ids have no file, so no entry.

import {
  isWorkspacePath,
  makeNodeId,
  VIRTUAL_ROOT_ID,
  type CheckResult,
  type CheckState,
  type VerificationReport,
  type VerifyCheckId,
} from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { statusBarView, verificationDiagnostics, verificationStatus } from './verification-view';

const IDS: readonly VerifyCheckId[] = [
  'filesystem-reconciliation',
  'identity-invariants',
  'id-uniqueness',
  'render-reconciliation',
  'revision-reconciliation',
  'resolution-health',
];

/** All six checks passing, except those in `over`. */
function report(
  state: CheckState,
  over: Partial<Record<VerifyCheckId, Partial<CheckResult>>> = {},
): VerificationReport {
  return {
    epoch: 1,
    seq: 4,
    state,
    checks: IDS.map((id) => ({
      id,
      state: 'pass',
      observed: 1,
      expected: 1,
      localisedTo: [],
      asOfSeq: 4,
      ...over[id],
    })),
  };
}

const path = (value: string) => {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
};

describe('verificationStatus: one glyph for the worst state, and the failing count', () => {
  it.each([
    ['pass', 'check'],
    ['fail', 'error'],
    ['stale', 'history'],
    ['unavailable', 'question'],
  ] as const)('%s is %s', (state, glyph) => {
    expect(verificationStatus(report(state))).toStrictEqual({ state, glyph, failing: 0 });
  });

  it('counts the failing checks only: stale and unavailable are not failures', () => {
    const mixed = report('fail', {
      'filesystem-reconciliation': { state: 'fail' },
      'identity-invariants': { state: 'unavailable' },
      'render-reconciliation': { state: 'stale' },
      'revision-reconciliation': { state: 'fail', localisedTo: ['a.ts', 'b.ts', 'c.ts'] },
      'resolution-health': { state: 'unavailable' },
    });
    expect(verificationStatus(mixed)).toStrictEqual({ state: 'fail', glyph: 'error', failing: 2 });
  });

  it('shows the state the report says, the worst of the six', () => {
    const stale = report('stale', { 'render-reconciliation': { state: 'stale' } });
    expect(verificationStatus(stale)).toStrictEqual({
      state: 'stale',
      glyph: 'history',
      failing: 0,
    });
  });
});

describe('verificationDiagnostics: each offender on the file it is in', () => {
  it('revision-reconciliation names files: one entry each, in order, with the check and its detail', () => {
    const stale = report('fail', {
      'revision-reconciliation': {
        state: 'fail',
        // Round two (review a10): the order is localisedTo's, not sorted.
        localisedTo: ['src/odd:%name.ts', 'src/a.ts'],
        detail: '2 revision mismatches',
      },
    });
    const entry = {
      checkId: 'revision-reconciliation',
      message: 'revision-reconciliation: 2 revision mismatches',
    };
    expect(verificationDiagnostics(stale)).toStrictEqual([
      { ...entry, filePath: 'src/odd:%name.ts' },
      { ...entry, filePath: 'src/a.ts' },
    ]);
  });

  it.each(['identity-invariants', 'id-uniqueness', 'render-reconciliation'] as const)(
    '%s names node ids: each on the file its id is addressed in, escapes undone, naming the id',
    (checkId) => {
      const fileId = makeNodeId({ form: 'file', path: path('src/odd:%name.ts') });
      const methodId = makeNodeId({
        form: 'scoped',
        path: path('src/a.ts'),
        kind: 'METHOD',
        scope: ['C', 'm'],
      });
      const made = verificationDiagnostics(
        report('fail', {
          // Round two (review a): neither path nor id order, so a sort cannot pass.
          [checkId]: { state: 'fail', localisedTo: [fileId, methodId], detail: 'two of them' },
        }),
      );
      expect(made).toStrictEqual([
        { filePath: 'src/odd:%name.ts', checkId, message: `${checkId}: two of them (${fileId})` },
        { filePath: 'src/a.ts', checkId, message: `${checkId}: two of them (${methodId})` },
      ]);
    },
  );

  it('has no entry for what is not inside a file', () => {
    const made = verificationDiagnostics(
      report('fail', {
        'filesystem-reconciliation': { state: 'fail', localisedTo: ['.', 'src'], detail: 'd' },
        // Decision 165b: a virtual root id, a directory's id, a path and ids parseNodeId refuses.
        'identity-invariants': {
          state: 'fail',
          localisedTo: [VIRTUAL_ROOT_ID, 'dir:src', 'a.ts', 'file:a.ts:bad'],
        },
        'resolution-health': { state: 'fail', localisedTo: ['file:a.ts', 'a.ts'] },
        'render-reconciliation': {
          state: 'fail',
          localisedTo: ['file:.', 'file:../x', 'file:a.ts:bad', 'file:a%2Fb.ts', 'file:'],
        },
        'id-uniqueness': { state: 'fail', localisedTo: ['dir:src', 'sym', 'file:b.ts'] },
        'revision-reconciliation': { state: 'fail', localisedTo: ['.', '../x', '/abs', 'c.ts'] },
      }),
    );
    expect(made.map((entry) => entry.filePath)).toEqual(['b.ts', 'c.ts']);
  });

  it('follows the report order across checks; a check with no detail says its state', () => {
    const made = verificationDiagnostics(
      report('fail', {
        'id-uniqueness': { state: 'fail', localisedTo: ['file:z.ts'] },
        // Decision 165b: identity-invariants comes before id-uniqueness in the report.
        'identity-invariants': { state: 'fail', localisedTo: ['file:w.ts'] },
        'render-reconciliation': { state: 'fail', localisedTo: ['file:y.ts'], detail: 'd' },
        // Round two (review a9): the state that stands in is the check's own.
        'revision-reconciliation': { state: 'stale', localisedTo: ['a.ts'] },
      }),
    );
    expect(made.map((entry) => entry.message)).toEqual([
      'identity-invariants: fail (file:w.ts)',
      'id-uniqueness: fail (file:z.ts)',
      'render-reconciliation: d (file:y.ts)',
      'revision-reconciliation: stale',
    ]);
  });

  // Decision 165b: what identityInvariants (@cpg/engine) names, the source of each offending CALLS
  // or IMPORTS edge and each virtual root id, with its three-part detail.
  // Round two (review a, b): localisedTo in neither path nor id order, and two ids on one file, so
  // a sort or one entry per file cannot pass.
  it('identity-invariants: each offending edge source on its file, in order; the virtual root has none', () => {
    const callId = makeNodeId({
      form: 'scoped',
      path: path('src/main.py'),
      kind: 'CALL',
      scope: ['main'],
      ordinal: 0,
    });
    const laterCallId = makeNodeId({
      form: 'scoped',
      path: path('src/main.py'),
      kind: 'CALL',
      scope: ['main'],
      ordinal: 1,
    });
    const importId = makeNodeId({
      form: 'scoped',
      path: path('pkg/__init__.py'),
      kind: 'IMPORT',
      scope: ['$root'],
      ordinal: 1,
    });
    const detail = '2 missing targets, 1 undefined target, 1 virtual root id';
    const made = verificationDiagnostics(
      report('fail', {
        'identity-invariants': {
          state: 'fail',
          observed: 4,
          expected: 0,
          localisedTo: [VIRTUAL_ROOT_ID, laterCallId, importId, callId],
          detail,
        },
      }),
    );
    const checkId = 'identity-invariants';
    expect(made).toStrictEqual([
      { filePath: 'src/main.py', checkId, message: `${checkId}: ${detail} (${laterCallId})` },
      { filePath: 'pkg/__init__.py', checkId, message: `${checkId}: ${detail} (${importId})` },
      { filePath: 'src/main.py', checkId, message: `${checkId}: ${detail} (${callId})` },
    ]);
  });

  it('a report with no offenders has none', () => {
    expect(verificationDiagnostics(report('pass'))).toEqual([]);
  });
});

describe('statusBarView: the glyph and the failing count, with every check in the tooltip', () => {
  it.each([
    ['pass', '$(check) CPG'],
    ['stale', '$(history) CPG'],
    ['unavailable', '$(question) CPG'],
  ] as const)('%s', (state, text) => {
    expect(statusBarView(report(state)).text).toBe(text);
  });

  // Sabotage: one failing check is counted too.
  it('counts a single failing check', () => {
    const one = report('fail', { 'revision-reconciliation': { state: 'fail' } });
    expect(statusBarView(one).text).toBe('$(error) CPG 1');
  });

  it('counts the failing checks, and says why each is what it is', () => {
    const mixed = report('fail', {
      'filesystem-reconciliation': { state: 'fail', detail: 'sources differ' },
      'identity-invariants': { state: 'unavailable', detail: 'until U6c' },
      'revision-reconciliation': { state: 'fail' },
    });
    expect(statusBarView(mixed)).toStrictEqual({
      text: '$(error) CPG 2',
      tooltip: [
        'CPG verify at seq 4: fail',
        'filesystem-reconciliation: fail: sources differ',
        'identity-invariants: unavailable: until U6c',
        'id-uniqueness: pass',
        'render-reconciliation: pass',
        'revision-reconciliation: fail',
        'resolution-health: pass',
      ].join('\n'),
    });
  });
});
