// The harness port the FalkorDB test support dials (sprint 89h, owner decision 268: one test server
// per lane). Expected values come from the brief: CPG_TEST_FALKORDB_PORT picks from 6381 (the
// default, anything unset), 6383, 6384, 6385; every other value is refused loudly, never mapped to a
// default; each port has its own instance record (6381 keeps falkordb-test.json) and a record
// vouches for its own port only. The refusal text is tools/lib/harness-ports.mjs's. Only the last
// case of 'records' dials anything: one GET on 6383, which passes whether that port is up or down.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertHarnessPort,
  assertNonce,
  HARNESS_PORT,
  harnessAvailable,
  harnessPort,
  harnessRecordFile,
  probeReason,
  readRecordedNonce,
} from '../../test/support/falkordb';

const SUPPORT = '../../test/support/falkordb';
const refusal = (shown: string): string =>
  `CPG_TEST_FALKORDB_PORT=${shown} is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385`;
const offList = (port: number): string =>
  `Refusing to run: the harness only dials 6381, 6383, 6384 or 6385, not ${port}.`;
const REQUIRED = { CPG_TEST_FALKORDB_REQUIRED: '1' } as const;
const CACHE = 'node_modules/.cache/cpg';
const noRecord = (file: string): string =>
  `CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: no instance record at ${CACHE}/${file}.`;

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A repo root holding the given instance records, by file name under node_modules/.cache/cpg. */
function rootWith(records: Readonly<Record<string, unknown>>): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-harness-port-'));
  roots.push(root);
  mkdirSync(join(root, CACHE), { recursive: true });
  for (const [file, body] of Object.entries(records)) {
    writeFileSync(join(root, CACHE, file), JSON.stringify(body));
  }
  return root;
}
const at = (port: number, nonce: string) => ({ nonce, host: '127.0.0.1', port });

describe('harnessPort', () => {
  it('unset is 6381; the exact digits of a listed port are that port', () => {
    expect(harnessPort({})).toBe(6381);
    expect(harnessPort({ CPG_TEST_FALKORDB_PORT: undefined, OTHER: '6383' })).toBe(6381);
    expect(
      ['6381', '6383', '6384', '6385'].map((v) => harnessPort({ CPG_TEST_FALKORDB_PORT: v })),
    ).toEqual([6381, 6383, 6384, 6385]);
  });

  it('refuses every other value, shown as JSON: the owner, cpg-dev, empty, padded, other notations', () => {
    const values = [
      '6379',
      '6382',
      '',
      ' 6383',
      '6383 ',
      '06383',
      '+6383',
      '6380',
      '6386',
      '6383.0',
    ];
    for (const value of values) {
      expect(() => harnessPort({ CPG_TEST_FALKORDB_PORT: value })).toThrow(
        refusal(JSON.stringify(value)),
      );
    }
  });
});

describe('HARNESS_PORT: read from the environment once, when the support loads', () => {
  it('is what this process environment picks', () => {
    expect(HARNESS_PORT).toBe(harnessPort(process.env));
  });

  it('a fresh load under CPG_TEST_FALKORDB_PORT=6384 dials 6384', async () => {
    vi.stubEnv('CPG_TEST_FALKORDB_PORT', '6384');
    vi.resetModules();
    const fresh = await import(SUPPORT);
    expect(fresh.HARNESS_PORT).toBe(6384);
  });

  it('a fresh load under a refused value fails, so every suite importing it fails before any dial', async () => {
    for (const [value, shown] of [
      ['6379', '"6379"'],
      ['', '""'],
    ] as const) {
      vi.stubEnv('CPG_TEST_FALKORDB_PORT', value);
      vi.resetModules();
      // oxlint-disable-next-line no-await-in-loop -- each load is checked on its own
      await expect(import(SUPPORT)).rejects.toThrow(refusal(shown));
    }
  });
});

describe('assertHarnessPort and harnessRecordFile', () => {
  it('accepts the four harness ports only', () => {
    for (const port of [6381, 6383, 6384, 6385]) {
      expect(() => assertHarnessPort(port)).not.toThrow();
    }
    for (const port of [6379, 6380, 6382, 6386]) {
      expect(() => assertHarnessPort(port)).toThrow(offList(port));
    }
  });

  it('6381 keeps falkordb-test.json; each other port has falkordb-test-<port>.json; others throw', () => {
    expect([6381, 6383, 6384, 6385].map((port) => harnessRecordFile(port))).toEqual([
      `${CACHE}/falkordb-test.json`,
      `${CACHE}/falkordb-test-6383.json`,
      `${CACHE}/falkordb-test-6384.json`,
      `${CACHE}/falkordb-test-6385.json`,
    ]);
    for (const port of [6379, 6382]) {
      expect(() => harnessRecordFile(port)).toThrow(offList(port));
    }
  });
});

describe('records: each vouches for its own port only', () => {
  it('reads the port own file, and only when the record inside names that port', () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6383.json': at(6383, 'n83'),
      // Copied from 6381's: it names 6381, so it is no record for 6384.
      'falkordb-test-6384.json': at(6381, 'n84'),
    });
    expect([6381, 6383, 6384, 6385].map((port) => readRecordedNonce(root, port))).toEqual([
      'n81',
      'n83',
      undefined,
      undefined,
    ]);
  });

  it('harnessAvailable looks for the picked port record: 6381 never vouches for 6385 or 6384', () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6384.json': at(6381, 'n84'),
    });
    expect(harnessAvailable(root, { CPG_TEST_FALKORDB_PORT: '6385' })).toBe(false);
    expect(() => harnessAvailable(root, { ...REQUIRED, CPG_TEST_FALKORDB_PORT: '6385' })).toThrow(
      noRecord('falkordb-test-6385.json'),
    );
    expect(() => harnessAvailable(root, { ...REQUIRED, CPG_TEST_FALKORDB_PORT: '6384' })).toThrow(
      noRecord('falkordb-test-6384.json'),
    );
  });

  it('harnessAvailable throws on a refused value, required or not: never a quiet false', () => {
    const root = rootWith({ 'falkordb-test.json': at(6381, 'n81') });
    expect(() => harnessAvailable(root, { CPG_TEST_FALKORDB_PORT: '6379' })).toThrow(
      refusal('"6379"'),
    );
    expect(() => harnessAvailable('/nonexistent-cpg-root', { CPG_TEST_FALKORDB_PORT: '' })).toThrow(
      refusal('""'),
    );
  });

  it('harnessAvailable on 6383 dials 6383: its answer names 127.0.0.1:6383', () => {
    const root = rootWith({ 'falkordb-test-6383.json': at(6383, 'not-any-instance-nonce') });
    expect(() => harnessAvailable(root, { ...REQUIRED, CPG_TEST_FALKORDB_PORT: '6383' })).toThrow(
      /^CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: (nothing at 127\.0\.0\.1:6383 answered GET cpg:harness:instance|cpg:harness:instance at 127\.0\.0\.1:6383 is not the recorded nonce)\./,
    );
  }, 15_000);
});

describe('messages name the port they are about', () => {
  it('probeReason and assertNonce', () => {
    expect([
      probeReason('n1', { status: 0, stdout: 'n1' }, 6384),
      probeReason('n1', { status: 1, stdout: '' }, 6384),
      probeReason('n1', { status: 0, stdout: 'n2' }, 6384),
    ]).toEqual([
      undefined,
      'nothing at 127.0.0.1:6384 answered GET cpg:harness:instance',
      'cpg:harness:instance at 127.0.0.1:6384 is not the recorded nonce',
    ]);
    expect(() => assertNonce('n1', 'n1', 6385)).not.toThrow();
    expect(() => assertNonce('n1', 'n2', 6385)).toThrow(
      'the FalkorDB at 127.0.0.1:6385 is NOT the instance db:test:up started',
    );
    expect(() => assertNonce(undefined, 'n1', 6385)).toThrow(
      `no instance record at ${CACHE}/falkordb-test-6385.json`,
    );
  });
});
