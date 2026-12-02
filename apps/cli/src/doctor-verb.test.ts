// `cpg doctor` (U5.2.1): the checks run in CpgEngine.doctor (doctor.test.ts in @cpg/engine); the
// verb loads the config, hands the engine its store settings and the front door's node version, and
// prints the report. C-CLI EXIT: 3 "the tool worked, the graph did not pass (verify/doctor only)", so
// a failing check exits 3 and an all-pass (or unavailable) report exits 0; --format=json is one
// cpg.doctor.report document (I-8); diagnostics on stderr (I-10).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CpgEngine, DoctorConfig, DoctorEnv, DoctorReport, EngineConfig } from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { doctorTextLines, failedChecks } from './doctor';
import { captureIo } from './io';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function workspace(file?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-doctor-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  if (file !== undefined) await writeFile(join(root, 'cpg.config.yaml'), file);
  return root;
}

const PASSING: DoctorReport = {
  checks: [
    { id: 'node-version', state: 'pass', detail: 'node 24.1.0' },
    { id: 'docker', state: 'unavailable', detail: 'docker not found' },
    { id: 'store-reachable', state: 'pass', detail: 'FalkorDB answers PING at 127.0.0.1:6382' },
    { id: 'graph-key', state: 'pass', detail: "graph key 'cpg' exists" },
    { id: 'schema-version', state: 'pass', detail: 'schema_version 1' },
    { id: 'grammar-dir', state: 'pass', detail: '/g (via explicit)' },
  ],
};
const FAILING: DoctorReport = {
  checks: [
    { id: 'node-version', state: 'pass', detail: 'node 24.1.0' },
    { id: 'store-reachable', state: 'fail', detail: 'no answer', remedy: 'start FalkorDB' },
    { id: 'graph-key', state: 'unavailable', detail: 'the store is not reachable' },
    { id: 'grammar-dir', state: 'fail', detail: 'lacks x.wasm', remedy: 'set CPG_GRAMMAR_DIR' },
  ],
};

function fakeEngine(report: DoctorReport) {
  const calls: { config: DoctorConfig; env: DoctorEnv }[] = [];
  let connects = 0;
  const engine: CpgEngine = {
    identity: { name: 'fake', version: '0', languages: [] },
    connect: () => {
      connects++;
      return Promise.reject(new Error('cpg doctor opens no session'));
    },
    doctor: (config, env) => {
      calls.push({ config, env });
      return Promise.resolve(report);
    },
    read: () => Promise.reject(new Error('cpg doctor never queries')),
    index: () => Promise.reject(new Error('cpg doctor never indexes')),
    verify: () => Promise.reject(new Error('cpg doctor never verifies')),
    inspect: () => Promise.reject(new Error('cpg doctor never inspects')),
    watch: () => Promise.reject(new Error('cpg doctor never watches')),
    schema: () => {
      throw new Error('cpg doctor never reads the schema');
    },
  };
  return { engine, calls, connects: () => connects };
}

async function cli(
  argv: string[],
  engine: CpgEngine,
  o: { cwd?: string; doctorEnv?: DoctorEnv; configs?: EngineConfig[] } = {},
) {
  const io = captureIo();
  const code = await run(argv, io, {
    manifest,
    createEngine: (config) => {
      o.configs?.push(config);
      return engine;
    },
    ...(o.cwd !== undefined && { cwd: o.cwd }),
    ...(o.doctorEnv !== undefined && { doctorEnv: o.doctorEnv }),
  });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

describe('cpg doctor', () => {
  it('all pass (unavailable is not a failure): one line per check, exit 0, no session opened', async () => {
    const f = fakeEngine(PASSING);
    const r = await cli(['doctor'], f.engine, { cwd: await workspace() });
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout).toEqual([
      'node-version pass node 24.1.0',
      'docker unavailable docker not found',
      'store-reachable pass FalkorDB answers PING at 127.0.0.1:6382',
      "graph-key pass graph key 'cpg' exists",
      'schema-version pass schema_version 1',
      'grammar-dir pass /g (via explicit)',
    ]);
    expect(r.stderr).toEqual(['cpg: doctor: 6 checks, 0 failed']);
    expect(f.connects()).toBe(0);
  });

  it('a failing check: exit 3, each failing check followed by its remedy, the failures named on stderr', async () => {
    const r = await cli(['doctor'], fakeEngine(FAILING).engine, { cwd: await workspace() });
    expect(r.code).toBe(3);
    expect(r.stdout).toEqual([
      'node-version pass node 24.1.0',
      'store-reachable fail no answer',
      '  remedy: start FalkorDB',
      'graph-key unavailable the store is not reachable',
      'grammar-dir fail lacks x.wasm',
      '  remedy: set CPG_GRAMMAR_DIR',
    ]);
    expect(r.stderr).toEqual([
      'cpg: doctor: 4 checks, 2 failed',
      'cpg: doctor failed: store-reachable, grammar-dir',
    ]);
  });

  it('--format=json: one cpg.doctor.report document whose body is the report, still exit 3 on a failure', async () => {
    const r = await cli(['doctor', '--format', 'json'], fakeEngine(FAILING).engine, {
      cwd: await workspace(),
    });
    expect(r.code).toBe(3);
    expect(r.stdout).toHaveLength(1);
    expect(JSON.parse(r.stdout[0] ?? '')).toEqual({
      v: 1,
      kind: 'cpg.doctor.report',
      tool: 'cpg@9.8.7',
      producedAt: new Date(0).toISOString(),
      body: FAILING,
    });
  });

  it('hands the engine the resolved store settings (flags over the file) and the front door node version', async () => {
    const f = fakeEngine(PASSING);
    const cwd = await workspace(
      'version: 1\nstore: { falkor: { host: fh, port: 7200, graph: fg } }\n',
    );
    await cli(['doctor', '--port', '7300'], f.engine, {
      cwd,
      doctorEnv: { nodeVersion: '24.9.0' },
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.config.store).toEqual({
      host: 'fh',
      port: 7300,
      graph: 'fg',
      mode: 'remote',
    });
    expect(f.calls[0]?.config.queryTimeoutMs).toBe(30000);
    expect(f.calls[0]?.env).toEqual({ nodeVersion: '24.9.0' });
  });

  it('no doctorEnv from the front door: the engine is told the node version is unknown', async () => {
    const f = fakeEngine(PASSING);
    await cli(['doctor'], f.engine, { cwd: await workspace() });
    expect(f.calls[0]?.env).toEqual({ nodeVersion: undefined });
  });

  it('a config error is exit 2 before the engine runs', async () => {
    const f = fakeEngine(PASSING);
    const r = await cli(['doctor', '--port', '0'], f.engine, { cwd: await workspace() });
    expect(r.code).toBe(EXIT.USAGE);
    expect(f.calls).toEqual([]);
  });
});

describe('the rendering', () => {
  it('failedChecks lists the failing ids in report order', () => {
    expect(failedChecks(FAILING)).toEqual(['store-reachable', 'grammar-dir']);
    expect(failedChecks(PASSING)).toEqual([]);
  });

  it('a check with a remedy is followed by it, whatever its state', () => {
    expect(
      doctorTextLines({
        checks: [{ id: 'docker', state: 'unavailable', detail: 'd', remedy: 'r' }],
      }),
    ).toEqual(['docker unavailable d', '  remedy: r']);
  });
});
