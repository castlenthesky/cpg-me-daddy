// cpg doctor (U5.2.1 acceptance): "checks: node version, docker present, dev instance reachable,
// graph key exists, schema_version matches, grammar dir resolvable; every failing check has a remedy
// an INSTALLED user can act on (never 'run bun run x')". Every probe is a fake: nothing dials a port,
// runs docker or loads the native addon, except the cases that name the real default. Doctor opens
// the graph read-only only (I-17). Sprint 82 (controller decision 199c): grammars are compiled into
// the native addon (BMO-154), so "grammar dir resolvable" is the `parser` check: the addon loads for
// this host and every builtin grammar is ready, as the code tier would find them.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_DOCKER_IMAGE } from '@cpg/falkordb-service';
import { CPG_SCHEMA } from '@cpg/model';
import {
  createParseService,
  NATIVE_ADDONS,
  type GrammarProvenance,
  type ParseError,
  type ParseService,
  type ParseServiceOptions,
} from '@cpg/parse';
import { createMemoryStore } from '@cpg/sink';
import type { CpgStoreConfig, FalkorStore, OpenCpgStoreOptions, OpenedCpgStore } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { checkNodeVersion, runDoctor, type DoctorProbes } from './doctor';
import { createEngine } from './engine';
import type { DoctorCheck, DoctorConfig, DoctorReport } from './port';

const CONFIG: DoctorConfig = {
  store: {
    host: '127.0.0.1',
    port: 6382,
    graph: 'cpg',
    mode: 'remote',
    maxRowsPerFile: 400000,
  },
  queryTimeoutMs: 30000,
};
/** The five grammars compiled into the addon, in registry order (C-PARSE, BMO-154 unit 2, NET-1). */
const LANGUAGES = ['python', 'typescript', 'tsx', 'javascript', 'csharp'];
const ADDON = '/opt/cpg/node_modules/@cpg/parse/native/dist/cpg_parse.linux-x64-gnu.node';
const HOST_ADDON = NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? 'no addon for this host';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const provenanceOf = (language: string, origin = ADDON): GrammarProvenance => ({
  language,
  packageName: `tree-sitter-${language}`,
  wasmFile: 'cpg_parse.linux-x64-gnu.node',
  origin,
  bytesSha256: 'ab'.repeat(32),
  abiVersion: 15,
  abiSupported: { minCompatible: 13, languageVersion: 15 },
});

/** What the fake parser did: how often it was started and disposed, and what it was asked. */
interface ParserLog {
  starts: number;
  disposes: number;
  readonly asked: (readonly string[])[];
}

/**
 * A ParseService whose ensureReady answers `errors` (or rejects with an Error). Ready, its provenance is
 * `provenance` (default: every language in registry order, each from ADDON).
 */
function fakeParser(
  log: ParserLog,
  errors: readonly ParseError[] | Error,
  provenance: readonly GrammarProvenance[] = LANGUAGES.map((l) => provenanceOf(l)),
): ParseService {
  return {
    ensureReady: (ids) => {
      log.asked.push([...ids]);
      return errors instanceof Error ? Promise.reject(errors) : Promise.resolve(errors);
    },
    parse: () => Promise.reject(new Error('doctor parses nothing')),
    retain: () => {},
    releaseDocument: () => {},
    provenance: () => (errors instanceof Error || errors.length > 0 ? [] : [...provenance]),
    stats: () => ({ liveHandles: 0, cachedTrees: 0, grammarLoads: 0, debugDumpsWritten: 0 }),
    dispose: () => {
      log.disposes++;
      return { leakedHandles: 0, cachedTreesReleased: 0 };
    },
  };
}

interface Recorded {
  readonly probes: DoctorProbes;
  readonly pings: { host: string; port: number; timeoutMs: number }[];
  readonly opens: { config: CpgStoreConfig; options: OpenCpgStoreOptions }[];
  readonly closes: () => number;
  readonly parser: ParserLog;
}

function probes(
  over: {
    docker?: string | undefined;
    reachable?: boolean;
    open?: 'ok' | Error;
    schemaVersion?: number | undefined | Error;
    /** META_DATA's row, read by the engine's own look at it (sprint 15D). */
    meta?: Record<string, unknown> | Error;
    /** ensureReady's answer (default: none, all ready), or an Error startParser throws. */
    parser?: readonly ParseError[] | { readonly throws: Error } | { readonly rejects: Error };
    /** the ready service's provenance (default: every language from ADDON, registry order) */
    provenance?: readonly GrammarProvenance[];
  } = {},
): Recorded {
  const pings: Recorded['pings'] = [];
  const opens: Recorded['opens'] = [];
  const parser: ParserLog = { starts: 0, disposes: 0, asked: [] };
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
        // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- FalkorStore.read's own signature
        async read<T>(cypher: string) {
          // Doctor reads no row but the graph's own mark.
          if (!cypher.includes('m.unfinished')) throw new Error('doctor does not read rows');
          if (over.meta instanceof Error) throw over.meta;
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake's one row
          const data = [over.meta ?? { created_at: 't' }] as readonly unknown[] as readonly T[];
          return { data, wallMs: 1, serverMs: 1, meta: [], columns: [] };
        },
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
    startParser: () => {
      parser.starts++;
      const answer = over.parser ?? [];
      if ('throws' in answer) throw answer.throws;
      return fakeParser(parser, 'rejects' in answer ? answer.rejects : answer, over.provenance);
    },
  };
  return { probes: fakes, pings, opens, closes: () => closes, parser };
}

const REINSTALL = 'reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only';

const runtimeUnavailable = (message: string): ParseError => ({
  code: 'runtime-unavailable',
  message,
});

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
      'parser pass',
    ]);
    expect(report.checks.every((c) => c.remedy === undefined)).toBe(true);
    expect(byId(report, 'docker')?.detail).toBe('Docker version 27.1.1');
    // the addon file once (every grammar's provenance names it), then the languages asked
    expect(byId(report, 'parser')?.detail).toBe(
      `${ADDON} (python, typescript, tsx, javascript, csharp)`,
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
          maxRowsPerFile: 400000,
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
    // sprint 82: the image cpg's docker mode runs (pinned), published on the loopback only
    expect(byId(report, 'store-reachable')?.remedy).toBe(
      `start FalkorDB on 127.0.0.1:6382 (e.g. docker run -d --name cpg-falkordb -p 127.0.0.1:6382:6379 ${DEFAULT_DOCKER_IMAGE}), or set store.falkor.host / store.falkor.port in cpg.config.yaml to a running instance`,
    );
    expect([byId(report, 'graph-key')?.state, byId(report, 'schema-version')?.state]).toEqual([
      'unavailable',
      'unavailable',
    ]);
    expect(p.opens).toEqual([]);
  });

  it('an unreachable store on another host: the pinned image on that host, no docker run here', async () => {
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, host: 'db', port: 7100 } },
      { nodeVersion: '24.0.0' },
      probes({ reachable: false }).probes,
    );
    expect(byId(report, 'store-reachable')?.remedy).toBe(
      `start FalkorDB (${DEFAULT_DOCKER_IMAGE}) on db:7100, or set store.falkor.host / store.falkor.port in cpg.config.yaml to a running instance`,
    );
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

  // Sprint 89h (owner decision 268): each lane's harness port is the harness too.
  it.each([6383, 6384, 6385])('harness port %i fails without a ping', async (port) => {
    const p = probes();
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, port } },
      { nodeVersion: '24.0.0' },
      p.probes,
    );
    expect(byId(report, 'store-reachable')).toMatchObject({
      state: 'fail',
      detail: `port ${port} is reserved for cpg's test harness`,
    });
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

  // Sprint 15D: every reader refuses such a graph, so doctor does not call it healthy.
  it('a graph no index has finished fails graph-key with the index remedy', async () => {
    const p = probes({ meta: { created_at: 't', unfinished: true } });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'graph-key')).toMatchObject({ state: 'fail' });
    expect(byId(report, 'graph-key')?.detail).toContain('not whole');
    expect(byId(report, 'graph-key')?.remedy).toContain('cpg index');
    expect(byId(report, 'schema-version')?.state).toBe('pass');
    expect(p.closes()).toBe(1);
  });

  it.each([
    { created_at: 't', unfinished: false },
    { created_at: 't', unfinished: null },
  ])('META_DATA %j: graph-key passes', async (meta) => {
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, probes({ meta }).probes);
    expect(byId(report, 'graph-key')?.state).toBe('pass');
  });

  it('a look at the mark that throws is said, and the store is still closed', async () => {
    const p = probes({ meta: new Error('socket closed') });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(report.checks.filter(({ state }) => state === 'fail')).toHaveLength(1);
    expect(byId(report, 'schema-version')?.detail).toContain('socket closed');
    expect(p.closes()).toBe(1);
  });

  it('the parser check asks for every builtin language once, in registry order, then disposes', async () => {
    const p = probes();
    await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(p.parser).toEqual({ starts: 1, disposes: 1, asked: [LANGUAGES] });
  });

  it('a runtime that does not start fails once per distinct reason, with a reinstall remedy', async () => {
    const why = `cpg native parser on linux-x64 (supported: linux-x64, darwin-arm64): ${ADDON}: Cannot find module`;
    const p = probes({ parser: LANGUAGES.map(() => runtimeUnavailable(why)) });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'parser')).toEqual({
      id: 'parser',
      state: 'fail',
      detail: `runtime-unavailable: ${why}`,
      remedy: REINSTALL,
    });
    expect(p.parser.disposes).toBe(1);
  });

  it('a pass names each addon file once, in the order provenance first gave it, then the languages asked', async () => {
    // origins out of alphabetical order and languages out of registry order: neither is sorted,
    // the first origin alone is not enough, and the languages are the ones asked, not provenance's
    const a = '/opt/a/cpg_parse.node';
    const b = '/opt/b/cpg_parse.node';
    const p = probes({
      provenance: [
        provenanceOf('javascript', b),
        provenanceOf('tsx', a),
        provenanceOf('typescript', b),
        provenanceOf('python', a),
      ],
    });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'parser')).toEqual({
      id: 'parser',
      state: 'pass',
      detail: `${b}, ${a} (python, typescript, tsx, javascript, csharp)`,
    });
  });

  it('grammar errors: each distinct one, in the order ensureReady gave them', async () => {
    const report = await runDoctor(
      CONFIG,
      { nodeVersion: '24.0.0' },
      probes({
        parser: [
          { code: 'grammar-unavailable', language: 'javascript', message: 'no javascript' },
          { code: 'grammar-rejected', language: 'tsx', message: 'tsx: nodeKindCount 1 != 2' },
          { code: 'grammar-unavailable', language: 'javascript', message: 'no javascript' },
          { code: 'grammar-rejected', language: 'python', message: 'python: abi 16 > 15' },
        ],
      }).probes,
    );
    // not sorted by code, not one per code: each distinct code-and-message, first-seen order
    expect(byId(report, 'parser')).toEqual({
      id: 'parser',
      state: 'fail',
      detail:
        'grammar-unavailable: no javascript; grammar-rejected: tsx: nodeKindCount 1 != 2; grammar-rejected: python: abi 16 > 15',
      remedy: REINSTALL,
    });
  });

  it('a parser that throws as it starts fails (doctor never throws); nothing to dispose', async () => {
    const p = probes({ parser: { throws: new Error('addon exploded') } });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'parser')).toEqual({
      id: 'parser',
      state: 'fail',
      detail: 'addon exploded',
      remedy: REINSTALL,
    });
    expect(p.parser).toEqual({ starts: 1, disposes: 0, asked: [] });
  });

  it('an ensureReady that rejects fails with its message and still disposes the service', async () => {
    const p = probes({ parser: { rejects: new Error('ensure blew up') } });
    const report = await runDoctor(CONFIG, { nodeVersion: '24.0.0' }, p.probes);
    expect(byId(report, 'parser')).toEqual({
      id: 'parser',
      state: 'fail',
      detail: 'ensure blew up',
      remedy: REINSTALL,
    });
    expect(p.parser.disposes).toBe(1);
  });

  it('no remedy anywhere names a repo-local script', async () => {
    const report = await runDoctor(
      { ...CONFIG, store: { ...CONFIG.store, mode: 'docker' } },
      { nodeVersion: '18.0.0' },
      probes({ docker: undefined, parser: [runtimeUnavailable('x')] }).probes,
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
  const CONSUMERS = { inspect: false, store: 'memory', vscode: false } as const;

  it('runs the injected probes', async () => {
    const p = probes();
    const engine = createEngine({ version: '0', consumers: CONSUMERS }, { doctorProbes: p.probes });
    const report = await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(states(report).every((s) => s.endsWith(' pass'))).toBe(true);
    expect(p.pings).toHaveLength(1);
    expect(p.parser.starts).toBe(1);
  });

  it('the default parser probe builds a fresh ParseService as the code tier does, with runtimeDir', async () => {
    const p = probes();
    const { startParser: _unused, ...rest } = p.probes;
    const built: ParseServiceOptions[] = [];
    const log: ParserLog = { starts: 0, disposes: 0, asked: [] };
    const createParse = (options: ParseServiceOptions): ParseService => {
      built.push(options);
      return fakeParser(log, []);
    };
    const engine = createEngine(
      { version: '0', consumers: CONSUMERS, runtimeDir: '/opt/cpg/addon' },
      { doctorProbes: rest, createParseService: createParse },
    );
    const report = await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    await engine.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(byId(report, 'parser')?.state).toBe('pass');
    expect(built.map((o) => o.runtimeDir)).toEqual(['/opt/cpg/addon', '/opt/cpg/addon']);
    // the engine's own frozen registry: every builtin, routed by extension
    expect(built[0]?.registry.frozen).toBe(true);
    expect(built[0]?.registry.ids()).toEqual(LANGUAGES);
    expect(log).toEqual({ starts: 0, disposes: 2, asked: [LANGUAGES, LANGUAGES] });
    const anchor = createEngine(
      { version: '0', consumers: CONSUMERS },
      { doctorProbes: rest, createParseService: createParse },
    );
    await anchor.doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(built.map((o) => Object.hasOwn(o, 'runtimeDir'))).toEqual([true, true, false]);
  });

  it('the real default loads the addon from @cpg/parse, and grammarDir changes nothing', async () => {
    const p = probes();
    const { startParser: _unused, ...rest } = p.probes;
    const report = await createEngine(
      { version: '0', consumers: CONSUMERS, grammarDir: '/nonexistent-cpg-grammar' },
      { doctorProbes: rest },
    ).doctor(CONFIG, { nodeVersion: '24.1.0' });
    const detail = byId(report, 'parser')?.detail ?? '';
    expect(byId(report, 'parser')?.state).toBe('pass');
    expect(detail.endsWith(`${HOST_ADDON} (python, typescript, tsx, javascript, csharp)`)).toBe(
      true,
    );
    expect(detail.split(HOST_ADDON)).toHaveLength(2);
  });

  it('a runtimeDir without the addon fails naming it, with the reinstall remedy', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'cpg-doctor-addon-'));
    dirs.push(empty);
    const p = probes();
    const { startParser: _unused, ...rest } = p.probes;
    const report = await createEngine(
      { version: '0', consumers: CONSUMERS, runtimeDir: empty },
      { doctorProbes: rest, createParseService },
    ).doctor(CONFIG, { nodeVersion: '24.1.0' });
    expect(byId(report, 'parser')?.state).toBe('fail');
    expect(byId(report, 'parser')?.detail).toContain(join(empty, HOST_ADDON));
    expect(byId(report, 'parser')?.detail.startsWith('runtime-unavailable: ')).toBe(true);
    expect(byId(report, 'parser')?.remedy).toBe(
      'reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only',
    );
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
