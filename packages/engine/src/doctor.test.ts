// cpg doctor (U5.2.1 acceptance): "checks: node version, docker present, dev instance reachable,
// graph key exists, schema_version matches, grammar dir resolvable; every failing check has a remedy
// an INSTALLED user can act on (never 'run bun run x')". Every probe is a fake: nothing dials a port,
// runs docker or reads the real grammar package. Doctor opens the graph read-only only (I-17).

import { join } from 'node:path';
import { CPG_SCHEMA } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import type { CpgStoreConfig, FalkorStore, OpenCpgStoreOptions, OpenedCpgStore } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { checkNodeVersion, runDoctor, type DoctorProbes } from './doctor';
import { createEngine } from './engine';
import type { DoctorCheck, DoctorConfig, DoctorReport } from './port';

const CONFIG: DoctorConfig = {
  store: { host: '127.0.0.1', port: 6382, graph: 'cpg', mode: 'remote' },
  queryTimeoutMs: 30000,
};
const GRAMMAR_PKG = '/opt/cpg/node_modules/@vscode/tree-sitter-wasm';
const WASM = [
  'tree-sitter-python.wasm',
  'tree-sitter-typescript.wasm',
  'tree-sitter-tsx.wasm',
  'tree-sitter-javascript.wasm',
];

interface Recorded {
  readonly probes: DoctorProbes;
  readonly pings: { host: string; port: number; timeoutMs: number }[];
  readonly opens: { config: CpgStoreConfig; options: OpenCpgStoreOptions }[];
  readonly closes: () => number;
}

function probes(
  over: {
    docker?: string | undefined;
    reachable?: boolean;
    open?: 'ok' | Error;
    schemaVersion?: number | undefined | Error;
    packageJson?: string | Error;
    missing?: readonly string[];
  } = {},
): Recorded {
  const pings: Recorded['pings'] = [];
  const opens: Recorded['opens'] = [];
  let closes = 0;
  const version = 'schemaVersion' in over ? over.schemaVersion : CPG_SCHEMA.version;
  const fakes: DoctorProbes = {
    detectDocker: () => Promise.resolve('docker' in over ? over.docker : 'Docker version 27.1.1'),
    ping: (o) => {
      pings.push(o);
      return Promise.resolve(over.reachable ?? true);
    },
    openFalkor: (config, options) => {
      opens.push({ config, options });
      if (over.open instanceof Error) return Promise.reject(over.open);
      const store: FalkorStore = {
        ...createMemoryStore(),
        graphName: config.graph,
        read: () => Promise.reject(new Error('doctor does not read rows')),
        schemaVersion: () =>
          version instanceof Error ? Promise.reject(version) : Promise.resolve(version),
      };
      const opened: OpenedCpgStore = {
        store,
        bootstrapReport: undefined,
        endpoint: { host: config.host, port: config.port },
        close: () => Promise.resolve(void closes++),
      };
      return Promise.resolve(opened);
    },
    resolvePackageJson: (pkg) => {
      if (over.packageJson instanceof Error) throw over.packageJson;
      return over.packageJson ?? `/opt/cpg/node_modules/${pkg}/package.json`;
    },
    fileExists: (path) =>
      Promise.resolve(!(over.missing ?? []).some((m) => path === join(GRAMMAR_PKG, 'wasm', m))),
  };
  return { probes: fakes, pings, opens, closes: () => closes };
}

const byId = (report: DoctorReport, id: DoctorCheck['id']): DoctorCheck | undefined =>
  report.checks.find((c) => c.id === id);
const states = (report: DoctorReport): string[] => report.checks.map((c) => `${c.id} ${c.state}`);

describe('runDoctor', () => {
  it('all six checks, once each, in order; all pass on a healthy install', async () => {
    const p = probes();
    const report = await runDoctor(CONFIG, { nodeVersion: '24.3.0' }, p.probes);
    expect(states(report)).toEqual([
      'node-version pass',
      'docker pass',
      'store-reachable pass',
      'graph-key pass',
      'schema-version pass',
      'grammar-dir pass',
    ]);
    expect(report.checks.every((c) => c.remedy === undefined)).toBe(true);
    expect(byId(report, 'docker')?.detail).toBe('Docker version 27.1.1');
    expect(byId(report, 'grammar-dir')?.detail).toBe(
      `${join(GRAMMAR_PKG, 'wasm')} (via package-anchor)`,
    );
  });

  it('pings the configured store, never 6379, and on a budget of at most 2000 ms', async () => {
    const p = probes();
    await runDoctor(
      { store: { ...CONFIG.store, host: 'db', port: 7100 }, queryTimeoutMs: 30000 },
      { nodeVersion: '24.0.0' },
      p.probes,
    );
    expect(p.pings).toEqual([{ host: 'db', port: 7100, timeoutMs: 2000 }]);
    const short = probes();
    await runDoctor({ ...CONFIG, queryTimeoutMs: 500 }, { nodeVersion: '24.0.0' }, short.probes);
    expect(short.pings[0]?.timeoutMs).toBe(500);
  });

  it('opens the graph key READ-ONLY with the configured store, and closes it', async () => {
    const p = probes();
    await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(p.opens).toEqual([
      {
        config: {
          mode: 'remote',
          host: '127.0.0.1',
          port: 6382,
          graph: 'cpg',
          queryTimeoutMs: 30000,
        },
        options: { readOnly: true },
      },
    ]);
    expect(p.closes()).toBe(1);
  });

  it('an unreachable store fails with a remedy, and the graph checks are unavailable (nothing opened)', async () => {
    const p = probes({ reachable: false });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'store-reachable')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'store-reachable')?.remedy).toContain('store.falkor.port');
    expect([byId(report, 'graph-key')?.state, byId(report, 'schema-version')?.state]).toEqual([
      'unavailable',
      'unavailable',
    ]);
    expect(p.opens).toEqual([]);
  });

  it('port 6381 (the test harness) fails without a ping', async () => {
    const p = probes();
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, port: 6381 } },
      { nodeVersion: '24.0.0' },
      p.probes,
    );
    expect(byId(report, 'store-reachable')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'store-reachable')?.detail).toContain('6381');
    expect([p.pings, p.opens]).toEqual([[], []]);
  });

  it('docker mode: no ping and no open (that would start a container); docker missing fails', async () => {
    const p = probes({ docker: undefined });
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, mode: 'docker' } },
      { nodeVersion: '24.0.0' },
      p.probes,
    );
    expect(states(report).slice(1, 5)).toEqual([
      'docker fail',
      'store-reachable unavailable',
      'graph-key unavailable',
      'schema-version unavailable',
    ]);
    expect(byId(report, 'docker')?.remedy).toContain('https://docs.docker.com/get-docker/');
    expect([p.pings, p.opens]).toEqual([[], []]);
  });

  it('remote mode without docker: docker is unavailable, not a failure', async () => {
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({ docker: undefined }).probes,
    );
    expect(byId(report, 'docker')?.state).toBe('unavailable');
  });

  it('a graph key that does not open read-only fails, telling the user to index; schema is unavailable', async () => {
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({ open: new Error("graph key 'cpg' does not exist") }).probes,
    );
    expect(byId(report, 'graph-key')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'graph-key')?.remedy).toContain('cpg index <workspace> --store falkor');
    expect(byId(report, 'schema-version')?.state).toBe('unavailable');
  });

  it("an open error that carries a remedy (a ServerError's) passes that remedy on", async () => {
    const error = Object.assign(new Error('refused'), { remedy: 'start the cpg-dev container' });
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({ open: error }).probes,
    );
    expect(byId(report, 'graph-key')?.remedy).toBe('start the cpg-dev container');
  });

  it.each([
    [
      'a different schema_version',
      CPG_SCHEMA.version + 1,
      `schema_version ${CPG_SCHEMA.version + 1}`,
    ],
    ['no META_DATA', undefined, 'no META_DATA.schema_version'],
  ])('%s fails with the index remedy, and the store is still closed', async (_n, found, detail) => {
    const p = probes({ schemaVersion: found });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'graph-key')?.state).toBe('pass');
    expect(byId(report, 'schema-version')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'schema-version')?.detail).toContain(detail);
    expect(byId(report, 'schema-version')?.detail).toContain(String(CPG_SCHEMA.version));
    expect(byId(report, 'schema-version')?.remedy).toContain('cpg index');
    expect(p.closes()).toBe(1);
  });

  it('a schema read that throws fails the check and still closes the store', async () => {
    const p = probes({ schemaVersion: new Error('socket closed') });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'schema-version')?.state).toBe('fail');
    expect(byId(report, 'schema-version')?.detail).toContain('socket closed');
    expect(p.closes()).toBe(1);
  });

  it('a grammar package that does not resolve fails naming CPG_GRAMMAR_DIR', async () => {
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({ packageJson: new Error('Cannot find module') }).probes,
    );
    expect(byId(report, 'grammar-dir')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'grammar-dir')?.remedy).toContain('CPG_GRAMMAR_DIR');
  });

  it('a grammar directory missing a .wasm fails naming the file', async () => {
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({ missing: ['tree-sitter-tsx.wasm'] }).probes,
    );
    expect(byId(report, 'grammar-dir')?.state).toBe('fail');
    expect(byId(report, 'grammar-dir')?.detail).toContain('tree-sitter-tsx.wasm');
    expect(byId(report, 'grammar-dir')?.detail).not.toContain('tree-sitter-python.wasm');
  });

  it('the front door grammarDir wins (explicit), and must be absolute', async () => {
    const seen: string[] = [];
    const p = probes();
    const probesSeeing: DoctorProbes = {
      ...p.probes,
      fileExists: (path) => Promise.resolve(void seen.push(path)).then(() => true),
    };
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, probesSeeing, {
      grammarDir: '/g',
    });
    expect(byId(report, 'grammar-dir')?.detail).toBe('/g (via explicit)');
    expect(seen).toEqual(WASM.map((f) => join('/g', f)));
    const relative = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes, {
      grammarDir: 'g',
    });
    expect(byId(relative, 'grammar-dir')?.state).toBe('fail');
  });

  it('no remedy anywhere names a repo-local script', async () => {
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, mode: 'docker' } },
      { nodeVersion: '18.0.0' },
      probes({ docker: undefined, packageJson: new Error('x') }).probes,
    );
    const failing = report.checks.filter((c) => c.state === 'fail');
    expect(failing.length).toBeGreaterThanOrEqual(3);
    for (const check of [
      ...failing,
      ...(await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, probes({ reachable: false }).probes))
        .checks,
    ]) {
      // every failing check carries a remedy
      expect(check.state !== 'fail' || (check.remedy ?? '') !== '').toBe(true);
      expect(check.remedy ?? '').not.toMatch(/\bbun\b|\bnpm\b|\bnpx\b|tools\//);
    }
  });
});

describe('checkNodeVersion', () => {
  it.each([
    ['24.0.0', 'pass'],
    ['v24.11.1', 'pass'],
    ['25.1.0', 'pass'],
    ['23.9.9', 'fail'],
    ['2.40.0', 'fail'],
    ['garbage', 'fail'],
  ])('%s: %s', (version, state) => {
    expect(checkNodeVersion(version).state).toBe(state);
  });

  it('a front door that does not say: unavailable', () => {
    expect(checkNodeVersion(undefined).state).toBe('unavailable');
  });

  it('a failing version names the minimum in its remedy', () => {
    expect(checkNodeVersion('20.0.0').remedy).toContain('Node.js 24 or newer');
  });
});

describe('CpgEngine.doctor', () => {
  it('runs the injected probes with the front door grammarDir', async () => {
    const p = probes();
    const engine = createEngine(
      {
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
        grammarDir: '/gd',
      },
      { doctorProbes: p.probes },
    );
    const report = await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(states(report).every((s) => s.endsWith(' pass'))).toBe(true);
    expect(byId(report, 'grammar-dir')?.detail).toBe('/gd (via explicit)');
    expect(p.pings).toHaveLength(1);
  });

  it('the default grammar probes read the installed grammar package (no port is dialled)', async () => {
    const p = probes();
    const { resolvePackageJson: _r, fileExists: _f, ...rest } = p.probes;
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { doctorProbes: rest },
    );
    const report = await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(byId(report, 'grammar-dir')?.state).toBe('pass');
    expect(byId(report, 'grammar-dir')?.detail).toContain('tree-sitter-wasm');
    const missing = await createEngine(
      {
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
        grammarDir: '/nonexistent-cpg-grammar',
      },
      { doctorProbes: rest },
    ).doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(byId(missing, 'grammar-dir')?.state).toBe('fail');
  });

  it('EngineDeps.openFalkor is the graph probe when doctorProbes names none', async () => {
    const p = probes();
    const opened: string[] = [];
    const { openFalkor: _unused, ...rest } = p.probes;
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
      {
        doctorProbes: rest,
        openFalkor: (config, options) => {
          opened.push(`${config.graph} ${String(options.readOnly)}`);
          return p.probes.openFalkor(config, options);
        },
      },
    );
    await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(opened).toEqual(['cpg true']);
  });
});
