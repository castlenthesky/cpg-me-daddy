// defineFalkorConfig: defaults and refusals. Expected values come from its doc comment (the plan's
// contract), 03-architecture §12 (30000 / 60000) and C-STORE INV-19 (write socket >= 2 * timeout).

import { describe, expect, test } from 'vitest';
import {
  DEFAULT_BRANDING,
  DEFAULT_DOCKER_IMAGE,
  DEFAULT_QUERY_TIMEOUT_MS,
  defineFalkorConfig,
} from './config';
import { isServerError } from './server/types';

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('defineFalkorConfig defaults', () => {
  test('remote with a port and a graph resolves every other value to its default', () => {
    expect(defineFalkorConfig({ connection: { graph: 'g', port: 6382 } })).toEqual({
      branding: DEFAULT_BRANDING,
      connection: {
        host: '127.0.0.1',
        port: 6382,
        graph: 'g',
        queryTimeoutMs: 30_000,
        writeSocketTimeoutMs: 60_000,
      },
      server: {
        mode: 'remote',
        readyTimeoutMs: 30_000,
        connectTimeoutMs: 2_000,
        image: 'falkordb/falkordb:v4.20.4',
        dockerPath: 'docker',
        runArgs: [],
      },
    });
  });

  test('the constants are the documented ones', () => {
    expect(DEFAULT_DOCKER_IMAGE).toBe('falkordb/falkordb:v4.20.4');
    expect(DEFAULT_QUERY_TIMEOUT_MS).toBe(30_000);
  });

  test('docker mode with no port lets the OS pick (port 0)', () => {
    const c = defineFalkorConfig({ server: { mode: 'docker' }, connection: { graph: 'g' } });
    expect(c.server.mode).toBe('docker');
    expect(c.connection.port).toBe(0);
  });

  test('writeSocketTimeoutMs defaults to 2 * an overridden queryTimeoutMs', () => {
    const c = defineFalkorConfig({ connection: { graph: 'g', port: 1, queryTimeoutMs: 1_500 } });
    expect(c.connection.writeSocketTimeoutMs).toBe(3_000);
  });

  test('explicit values win, undefined ones fall back, and password appears only when given', () => {
    const c = defineFalkorConfig({
      branding: { productName: 'cpg', modeSetting: '`store.falkor.mode`', hostSetting: undefined },
      connection: {
        graph: 'g',
        port: 7000,
        host: 'db',
        password: 'pw',
        writeSocketTimeoutMs: 90_000,
      },
      server: { image: 'img:1', dockerPath: '/bin/docker', runArgs: ['--x'], readyTimeoutMs: 5 },
    });
    expect(c.branding).toEqual({
      ...DEFAULT_BRANDING,
      productName: 'cpg',
      modeSetting: '`store.falkor.mode`',
    });
    expect(c.connection).toMatchObject({
      host: 'db',
      port: 7000,
      password: 'pw',
      writeSocketTimeoutMs: 90_000,
    });
    expect(c.server).toMatchObject({
      image: 'img:1',
      dockerPath: '/bin/docker',
      runArgs: ['--x'],
      readyTimeoutMs: 5,
    });
    expect(
      'password' in defineFalkorConfig({ connection: { graph: 'g', port: 1 } }).connection,
    ).toBe(false);
  });

  test('runArgs is copied, not aliased', () => {
    const runArgs = ['--a'];
    const c = defineFalkorConfig({
      server: { mode: 'docker', runArgs },
      connection: { graph: 'g' },
    });
    runArgs.push('--b');
    expect(c.server.runArgs).toEqual(['--a']);
  });
});

describe('defineFalkorConfig refusals', () => {
  test('graph is required (missing or empty)', () => {
    expect(() => defineFalkorConfig({ connection: { port: 1 } })).toThrow(/graph is required/);
    expect(() => defineFalkorConfig({ connection: { port: 1, graph: '' } })).toThrow(
      /graph is required/,
    );
  });

  test('remote mode with no port is refused: 6379 is never a default', () => {
    expect(() => defineFalkorConfig({ connection: { graph: 'g' } })).toThrow(/explicit `port`/);
  });

  test('a port outside the range is refused; remote may not use 0', () => {
    expect(() => defineFalkorConfig({ connection: { graph: 'g', port: 0 } })).toThrow(/1\.\.65535/);
    expect(() => defineFalkorConfig({ connection: { graph: 'g', port: 70_000 } })).toThrow(/65535/);
    expect(() => defineFalkorConfig({ connection: { graph: 'g', port: 1.5 } })).toThrow(/integer/);
    expect(() =>
      defineFalkorConfig({ server: { mode: 'docker' }, connection: { graph: 'g', port: -1 } }),
    ).toThrow(/0\.\.65535/);
  });

  test('writeSocketTimeoutMs below 2 * queryTimeoutMs is refused; exactly 2x is accepted (INV-19)', () => {
    const base = { graph: 'g', port: 1, queryTimeoutMs: 1_000 };
    expect(() =>
      defineFalkorConfig({ connection: { ...base, writeSocketTimeoutMs: 1_999 } }),
    ).toThrow(/must be >= 2 \* queryTimeoutMs/);
    const ok = defineFalkorConfig({ connection: { ...base, writeSocketTimeoutMs: 2_000 } });
    expect(ok.connection.writeSocketTimeoutMs).toBe(2_000);
  });

  test('a non-positive or non-finite timeout is refused', () => {
    expect(() =>
      defineFalkorConfig({ connection: { graph: 'g', port: 1, queryTimeoutMs: 0 } }),
    ).toThrow(/queryTimeoutMs must be a positive/);
    expect(() =>
      defineFalkorConfig({
        connection: { graph: 'g', port: 1 },
        server: { connectTimeoutMs: Number.NaN },
      }),
    ).toThrow(/connectTimeoutMs must be a positive/);
  });

  test("'spawned' is ServerError('unsupported_mode') whose remedy names the mode setting, docker and remote", () => {
    const error = thrown(() =>
      defineFalkorConfig({
        branding: { productName: 'cpg', modeSetting: '`store.falkor.mode`' },
        server: { mode: 'spawned' },
        connection: { graph: 'g', port: 1 },
      }),
    );
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('unsupported_mode');
    expect(error.message).toContain('spawned');
    expect(error.remedy).toContain('`store.falkor.mode`');
    expect(error.remedy).toContain('`docker`');
    expect(error.remedy).toContain('`remote`');
    expect(error.remedy).not.toMatch(/bun run/);
  });

  test('any other unknown mode is refused the same way, before graph or port are checked', () => {
    const error = thrown(() => defineFalkorConfig({ server: { mode: 'wishful' } }));
    expect(isServerError(error) && error.code).toBe('unsupported_mode');
  });
});
