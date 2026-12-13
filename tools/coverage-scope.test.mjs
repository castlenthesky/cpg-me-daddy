// Coverage measures every shipped source tree. The thresholds count an untested file as 0% only
// if coverage.include reaches it, so a narrowed include would let untested code in unseen. The
// prove-gates coverage case narrows the scope on its command line, so this is where the config's
// own scope is pinned. Expected values: the shipped trees, packages/*/src and apps/*/src.

import { describe, expect, it } from 'vitest';
import config from '../vitest.config.mts';

describe('coverage scope', () => {
  it('includes every package and app source tree', () => {
    expect(config.test?.coverage?.include).toEqual(
      expect.arrayContaining(['packages/*/src/**', 'apps/*/src/**']),
    );
  });
});
