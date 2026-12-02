// cpg doctor (U5.2.1): six checks, each a probe the engine is handed (DoctorProbes), so a test fakes
// every one and nothing dials a port. Every failing check carries a remedy an INSTALLED user can act
// on: a cpg command, a config key, an install link; never a repo-local script (C-CLI may_not). REAL.

import { join } from 'node:path';
import { CPG_SCHEMA } from '@cpg/model';
import { BUILTIN_LANGUAGES, resolveGrammarDir } from '@cpg/parse';
import { TEST_HARNESS_PORT, type CpgStoreConfig, type OpenedCpgStore } from '@cpg/store';
import type { OpenFalkor } from './falkor-session';
import type { DoctorCheck, DoctorConfig, DoctorEnv, DoctorReport } from './port';

/** The oldest Node.js major cpg runs on (the root manifest's engines.node). */
const MIN_NODE_MAJOR = 24;

/** PING's own budget: a reachability probe never waits the full query budget. */
const PING_TIMEOUT_MS = 2000;

export interface DoctorProbes {
  /** `docker --version`'s first line, or undefined when docker is absent (never throws). */
  detectDocker(): Promise<string | undefined>;
  /** true iff PING answers on host:port within timeoutMs (never throws). */
  ping(options: {
    readonly host: string;
    readonly port: number;
    readonly timeoutMs: number;
  }): Promise<boolean>;
  /** openCpgStore. Called with readOnly: true only: doctor never creates a key. */
  openFalkor: OpenFalkor;
  /** `require.resolve(`${pkg}/package.json`)`; may throw. */
  readonly resolvePackageJson: (pkg: string) => string;
  readonly fileExists: (path: string) => Promise<boolean>;
}

export interface DoctorOptions {
  /** The grammar directory the front door chose (EngineConfig.grammarDir), absolute. */
  readonly grammarDir?: string;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const pass = (id: DoctorCheck['id'], detail: string): DoctorCheck => ({
  id,
  state: 'pass',
  detail,
});
const fail = (id: DoctorCheck['id'], detail: string, remedy: string): DoctorCheck => ({
  id,
  state: 'fail',
  detail,
  remedy,
});
const unavailable = (id: DoctorCheck['id'], detail: string): DoctorCheck => ({
  id,
  state: 'unavailable',
  detail,
});

export function checkNodeVersion(nodeVersion: string | undefined): DoctorCheck {
  if (nodeVersion === undefined) {
    return unavailable('node-version', 'the front door did not report a Node.js version');
  }
  const major = Number(/^v?(\d+)\./.exec(nodeVersion)?.[1]);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) {
    return pass('node-version', `node ${nodeVersion}`);
  }
  return fail(
    'node-version',
    `node ${nodeVersion}; cpg needs ${MIN_NODE_MAJOR} or newer`,
    `install Node.js ${MIN_NODE_MAJOR} or newer (https://nodejs.org)`,
  );
}

async function checkDocker(
  mode: DoctorConfig['store']['mode'],
  probes: DoctorProbes,
): Promise<DoctorCheck> {
  const version = await probes.detectDocker();
  if (version !== undefined) return pass('docker', version);
  if (mode === 'docker') {
    return fail(
      'docker',
      'docker not found, and store.falkor.mode is docker',
      'install Docker (https://docs.docker.com/get-docker/), or set store.falkor.mode to remote and store.falkor.host / store.falkor.port to a running FalkorDB',
    );
  }
  return unavailable('docker', 'docker not found; only store.falkor.mode docker needs it');
}

async function checkReachable(config: DoctorConfig, probes: DoctorProbes): Promise<DoctorCheck> {
  const { host, port, mode } = config.store;
  if (mode === 'docker') {
    return unavailable('store-reachable', 'docker mode starts its own FalkorDB when cpg connects');
  }
  if (port === TEST_HARNESS_PORT) {
    return fail(
      'store-reachable',
      `port ${port} is reserved for cpg's test harness`,
      'set store.falkor.port in cpg.config.yaml (or pass --port) to your FalkorDB; 6382 is the cpg default',
    );
  }
  const timeoutMs = Math.min(config.queryTimeoutMs, PING_TIMEOUT_MS);
  if (await probes.ping({ host, port, timeoutMs })) {
    return pass('store-reachable', `FalkorDB answers PING at ${host}:${port}`);
  }
  return fail(
    'store-reachable',
    `no FalkorDB answers PING at ${host}:${port} within ${timeoutMs} ms`,
    `start FalkorDB on ${host}:${port} (e.g. docker run -d --name cpg-dev -p ${port}:6379 falkordb/falkordb), or set store.falkor.host / store.falkor.port in cpg.config.yaml to a running instance`,
  );
}

const INDEX_REMEDY = (graph: string): string =>
  `run \`cpg index <workspace> --store falkor\`: it creates graph key '${graph}' and writes its schema`;

async function checkGraph(
  config: DoctorConfig,
  reachable: DoctorCheck,
  probes: DoctorProbes,
): Promise<readonly [DoctorCheck, DoctorCheck]> {
  const { graph } = config.store;
  if (reachable.state !== 'pass') {
    // Docker mode (unavailable): opening would start a container, a side effect doctor never has.
    const why = reachable.state === 'fail' ? 'the store is not reachable' : reachable.detail;
    return [unavailable('graph-key', why), unavailable('schema-version', why)];
  }
  const storeConfig: CpgStoreConfig = {
    mode: config.store.mode,
    host: config.store.host,
    port: config.store.port,
    graph,
    queryTimeoutMs: config.queryTimeoutMs,
  };
  let opened: OpenedCpgStore;
  try {
    opened = await probes.openFalkor(storeConfig, { readOnly: true });
  } catch (error: unknown) {
    const remedy =
      typeof error === 'object' &&
      error !== null &&
      'remedy' in error &&
      typeof error.remedy === 'string'
        ? error.remedy
        : INDEX_REMEDY(graph);
    return [
      fail('graph-key', `cannot open graph key '${graph}' read-only: ${messageOf(error)}`, remedy),
      unavailable('schema-version', `graph key '${graph}' did not open`),
    ];
  }
  try {
    const keyCheck = pass('graph-key', `graph key '${graph}' exists`);
    const expected = CPG_SCHEMA.version;
    let found: number | undefined;
    try {
      found = await opened.store.schemaVersion();
    } catch (error: unknown) {
      return [
        keyCheck,
        fail('schema-version', `cannot read META_DATA: ${messageOf(error)}`, INDEX_REMEDY(graph)),
      ];
    }
    if (found === expected) {
      return [keyCheck, pass('schema-version', `schema_version ${found}`)];
    }
    const what = found === undefined ? 'no META_DATA.schema_version' : `schema_version ${found}`;
    return [
      keyCheck,
      fail(
        'schema-version',
        `${what}; this cpg writes ${expected}`,
        `run \`cpg index <workspace> --store falkor\`: opening graph key '${graph}' for writing rebuilds it at schema_version ${expected} (its graph is dropped and re-indexed)`,
      ),
    ];
  } finally {
    await opened.close();
  }
}

async function checkGrammarDir(options: DoctorOptions, probes: DoctorProbes): Promise<DoctorCheck> {
  const remedy =
    'set CPG_GRAMMAR_DIR to an absolute directory holding the grammar .wasm files, or reinstall cpg';
  const byPackage = new Map<string, string[]>();
  for (const lang of BUILTIN_LANGUAGES) {
    const files = byPackage.get(lang.grammar.packageName) ?? [];
    files.push(lang.grammar.wasmFile);
    byPackage.set(lang.grammar.packageName, files);
  }
  const found: string[] = [];
  /* oxlint-disable no-await-in-loop */
  for (const [packageName, files] of byPackage) {
    const outcome = resolveGrammarDir({
      packageName,
      ...(options.grammarDir !== undefined ? { explicit: options.grammarDir } : {}),
      resolvePackageJson: (pkg) => probes.resolvePackageJson(pkg),
    });
    if (!outcome.ok) return fail('grammar-dir', outcome.message, remedy);
    const missing: string[] = [];
    for (const file of files) {
      if (!(await probes.fileExists(join(outcome.dir, file)))) missing.push(file);
    }
    if (missing.length > 0) {
      return fail(
        'grammar-dir',
        `${outcome.dir} (via ${outcome.via}) lacks ${missing.join(', ')}`,
        remedy,
      );
    }
    found.push(`${outcome.dir} (via ${outcome.via})`);
  }
  /* oxlint-enable no-await-in-loop */
  return pass('grammar-dir', found.join('; '));
}

/** All six checks in DoctorCheckId order; graph-key and schema-version need a reachable store. */
export async function runDoctor(
  config: DoctorConfig,
  env: DoctorEnv,
  probes: DoctorProbes,
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const node = checkNodeVersion(env.nodeVersion);
  const docker = await checkDocker(config.store.mode, probes);
  const reachable = await checkReachable(config, probes);
  const [graphKey, schemaVersion] = await checkGraph(config, reachable, probes);
  const grammar = await checkGrammarDir(options, probes);
  return { checks: [node, docker, reachable, graphKey, schemaVersion, grammar] };
}
