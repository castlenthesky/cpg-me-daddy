// tools/lib/harness-ports.mjs (sprint 89h, owner decision 268: one FalkorDB test server per lane).
// Expected values come from the brief: CPG_TEST_FALKORDB_PORT picks from the closed list 6381 (the
// default, CI's, anything unset), 6383, 6384, 6385; any other value, 6379 (the owner's) and 6382
// (cpg-dev) above all, is refused, never mapped to a default; 6381 keeps the names it has today.
// The UI ports skip 3034 (cpg-dev's Browser, docker/falkordb.dev.yml). Nothing here dials anything.

import { TEST_HARNESS_PORT, TEST_HARNESS_PORTS } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HARNESS_PORT,
  HARNESS_PORT_ENV,
  HARNESS_PORTS,
  harnessInstance,
  harnessPortFrom,
} from './harness-ports.mjs';

const refusal = (shown) =>
  `CPG_TEST_FALKORDB_PORT=${shown} is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385`;

describe('the allowlist', () => {
  it('is 6381 (the default) then 6383, 6384, 6385, and equals the store list openCpgStore refuses', () => {
    expect(HARNESS_PORT_ENV).toBe('CPG_TEST_FALKORDB_PORT');
    expect(DEFAULT_HARNESS_PORT).toBe(6381);
    expect(HARNESS_PORTS).toEqual([6381, 6383, 6384, 6385]);
    // One list, two languages: the tools' copy and @cpg/store's must never drift apart.
    expect([TEST_HARNESS_PORT, [...TEST_HARNESS_PORTS]]).toEqual([6381, [6381, 6383, 6384, 6385]]);
  });
});

describe('harnessPortFrom', () => {
  it('unset is 6381; the exact digits of a listed port are that port', () => {
    expect(harnessPortFrom({})).toEqual({ port: 6381 });
    expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: undefined })).toEqual({ port: 6381 });
    expect(harnessPortFrom({ OTHER: '6383', CPG_TEST_FALKORDB_REQUIRED: '1' })).toEqual({
      port: 6381,
    });
    for (const port of [6381, 6383, 6384, 6385]) {
      expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: String(port) })).toEqual({ port });
    }
  });

  it('refuses every other value, shown as JSON, the owner and cpg-dev ports first', () => {
    expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: '6379' })).toEqual({
      error: refusal('"6379"'),
    });
    expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: '6382' })).toEqual({
      error: refusal('"6382"'),
    });
    expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: '' })).toEqual({ error: refusal('""') });
    expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: ' 6383' })).toEqual({
      error: refusal('" 6383"'),
    });
    const others = [
      '6380',
      '6386',
      '6383 ',
      '6383\n',
      '06383',
      '+6383',
      '6383.0',
      '6.383e3',
      '0x18ef',
      '6381,6383',
      'cpg-test',
    ];
    for (const value of others) {
      expect(harnessPortFrom({ CPG_TEST_FALKORDB_PORT: value })).toEqual({
        error: refusal(JSON.stringify(value)),
      });
    }
  });
});

describe('harnessInstance', () => {
  it('6381 keeps cpg-test, 3033 and falkordb-test.json; each other port has its own', () => {
    expect(HARNESS_PORTS.map((port) => harnessInstance(port))).toEqual([
      {
        project: 'cpg-test',
        uiPort: 3033,
        recordFile: 'node_modules/.cache/cpg/falkordb-test.json',
      },
      {
        project: 'cpg-test-6383',
        uiPort: 3035,
        recordFile: 'node_modules/.cache/cpg/falkordb-test-6383.json',
      },
      {
        project: 'cpg-test-6384',
        uiPort: 3036,
        recordFile: 'node_modules/.cache/cpg/falkordb-test-6384.json',
      },
      {
        project: 'cpg-test-6385',
        uiPort: 3037,
        recordFile: 'node_modules/.cache/cpg/falkordb-test-6385.json',
      },
    ]);
  });

  it('throws for any port off the list', () => {
    for (const port of [6379, 6380, 6382, 6386, 3033, 0]) {
      expect(() => harnessInstance(port)).toThrow(
        `${port} is not a harness port (6381, 6383, 6384, 6385)`,
      );
    }
  });
});
