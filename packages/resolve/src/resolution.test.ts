import { describe, expect, it } from 'vitest';
import { callSite, wsPath } from '../test/chain-contract';
import { ambiguous, statusRank, unresolved } from './resolution';

const t = (fqn: string, file: string) => ({ fqn, filePath: wsPath(file) });

describe('resolution helpers', () => {
  it('unresolved(): the one spelling of "could not answer", with no definition or target', () => {
    expect(unresolved(callSite('s1', 3), 'python-path', 'module-not-found')).toStrictEqual({
      refId: 's1',
      status: 'unresolved',
      resolvedBy: 'python-path',
      confidence: 0,
      reason: 'module-not-found',
    });
  });

  // C-RESOLVE INV-31 (BMO-266, controller decision 510). Code units: 'B' (66) < '_' (95) < 'a' (97).
  const ONE = {
    refId: 's1',
    status: 'ambiguous',
    target: { fqn: 'a', filePath: 'x.py' },
    resolvedBy: 'python-path',
    confidence: 0.5,
  };

  it('ambiguous(): one known target has no candidates key, alone or repeated', () => {
    const site = callSite('s1', 3);
    expect(ambiguous(site, 'python-path', t('a', 'x.py'))).toStrictEqual(ONE);
    expect(ambiguous(site, 'python-path', t('a', 'x.py'), [])).toStrictEqual(ONE);
    expect(ambiguous(site, 'python-path', t('a', 'x.py'), [t('a', 'y.py')])).toStrictEqual(ONE);
  });

  it('ambiguous(): several are all candidates, each fqn once as first given, in code-unit order; target is the first', () => {
    const others = [t('b', 'y.py'), t('_', 'z.py'), t('a', 'w.py'), t('B', 'y.py'), t('b', 'v.py')];
    expect(ambiguous(callSite('s1', 3), 'python-path', t('a', 'x.py'), others)).toStrictEqual({
      ...ONE,
      candidates: [t('B', 'y.py'), t('_', 'z.py'), t('a', 'x.py'), t('b', 'y.py')],
    });
  });

  it('statusRank: shared_vocabulary.status_rank', () => {
    const statuses = ['unresolved', 'dynamic', 'external', 'ambiguous', 'resolved'] as const;
    expect(statuses.map((s) => statusRank(s))).toEqual([0, 1, 2, 3, 4]);
  });
});
