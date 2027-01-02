// defineCpgFalkorConfig hands defineFalkorConfig exactly the CLI's resolved values with cpg's
// branding: no env, no default endpoint. defineFalkorConfig (the service module's) is mocked to
// capture its input; its own defaults and refusals are tested in @cpg/falkordb-service.

import { defineFalkorConfig } from '@cpg/falkordb-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CPG_BRANDING,
  CPG_DEV_ENDPOINT,
  defineCpgFalkorConfig,
  TEST_HARNESS_GRAPH_PREFIX,
  TEST_HARNESS_PORT,
  TEST_HARNESS_PORTS,
} from './falkordb.config';
import type { CpgStoreConfig } from './types';

vi.mock('@cpg/falkordb-service', () => ({
  defineFalkorConfig: vi.fn<(input: unknown) => unknown>((input) => ({ resolved: input })),
}));

const base: CpgStoreConfig = {
  mode: 'remote',
  host: '127.0.0.1',
  port: 6382,
  graph: 'cpg',
  queryTimeoutMs: 30_000,
  maxRowsPerFile: 400_000,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('defineCpgFalkorConfig', () => {
  it('passes the resolved store keys through with cpg branding and writeSocketTimeoutMs = 2x (INV-19)', () => {
    const result = defineCpgFalkorConfig({
      ...base,
      mode: 'docker',
      host: 'db',
      port: 7000,
      queryTimeoutMs: 1500,
    });
    expect(vi.mocked(defineFalkorConfig)).toHaveBeenCalledWith({
      branding: CPG_BRANDING,
      connection: {
        host: 'db',
        port: 7000,
        graph: 'cpg',
        queryTimeoutMs: 1500,
        writeSocketTimeoutMs: 3000,
      },
      server: { mode: 'docker' },
    });
    expect(result).toEqual({ resolved: vi.mocked(defineFalkorConfig).mock.calls[0]?.[0] });
  });

  it('carries a password only when one is given', () => {
    defineCpgFalkorConfig({ ...base, password: 's3cret' });
    defineCpgFalkorConfig(base);
    const [withPassword, without] = vi.mocked(defineFalkorConfig).mock.calls.map((call) => call[0]);
    expect(withPassword?.connection?.password).toBe('s3cret');
    expect(without?.connection !== undefined && 'password' in without.connection).toBe(false);
  });

  it('reads no environment: CPG_* variables change nothing', () => {
    vi.stubEnv('CPG_PORT', '9999');
    vi.stubEnv('CPG_GRAPH', 'other');
    try {
      defineCpgFalkorConfig(base);
      const input = vi.mocked(defineFalkorConfig).mock.calls[0]?.[0];
      expect(input?.connection?.port).toBe(6382);
      expect(input?.connection?.graph).toBe('cpg');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('constants', () => {
  it('branding names the cpg.config.yaml store.falkor keys', () => {
    expect(CPG_BRANDING).toEqual({
      productName: 'cpg',
      modeSetting: '`store.falkor.mode`',
      hostSetting: '`store.falkor.host`',
      portSetting: '`store.falkor.port`',
    });
  });

  it('the dev endpoint is 127.0.0.1:6382: never 6379 (the owner), 6380 or 6381 (the harness)', () => {
    expect(CPG_DEV_ENDPOINT).toEqual({ host: '127.0.0.1', port: 6382 });
    expect([6379, 6380, 6381]).not.toContain(CPG_DEV_ENDPOINT.port);
  });

  it('the harness is port 6381 and graph prefix cpg_test_', () => {
    expect(TEST_HARNESS_PORT).toBe(6381);
    expect(TEST_HARNESS_GRAPH_PREFIX).toBe('cpg_test_');
  });

  // Sprint 89h (owner decision 268): one harness port per lane, the default (CI's) first; never the
  // owner's 6379 or the cpg-dev endpoint, which openCpgStore must keep opening.
  it('the harness ports are 6381, 6383, 6384, 6385: never 6379 or the dev endpoint', () => {
    expect(TEST_HARNESS_PORTS).toEqual([6381, 6383, 6384, 6385]);
    expect(TEST_HARNESS_PORTS[0]).toBe(TEST_HARNESS_PORT);
    expect(TEST_HARNESS_PORTS).not.toContain(6379);
    expect(TEST_HARNESS_PORTS).not.toContain(CPG_DEV_ENDPOINT.port);
  });
});
