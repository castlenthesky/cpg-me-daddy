// cpg doctor (U5.2.1): six checks, each a probe the engine is handed (DoctorProbes), so a test fakes
// every one and nothing dials a port. Every failing check carries a remedy an INSTALLED user can act
// on: a cpg command, a config key, an install link; never a repo-local script (C-CLI may_not). REAL.

import { DEFAULT_DOCKER_IMAGE } from '@cpg/falkordb-service';
import { CPG_SCHEMA, errorMessage } from '@cpg/model';
import { BUILTIN_LANGUAGES, type ParseService } from '@cpg/parse';
import { TEST_HARNESS_PORTS, type CpgStoreConfig, type OpenedCpgStore } from '@cpg/store';
import { PARSER_REMEDY } from './code-tier';
import { graphMark, type OpenFalkor } from './falkor-session';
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
  /**
   * A new ParseService built as the code tier builds its own (sprint 82, controller decision 199c):
   * the engine's frozen registry and EngineConfig.runtimeDir (absent: @cpg/parse's package anchor),
   * through EngineDeps.createParseService. The parser check owns it and disposes it. May throw.
   */
  readonly startParser: () => ParseService;
}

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

/**
 * store-reachable. Docker mode: unavailable. A port in TEST_HARNESS_PORTS (every harness port,
 * sprint 89h): fail without a ping, `port <port> is reserved for cpg's test harness`. Otherwise a
 * PING within min(queryTimeoutMs, PING_TIMEOUT_MS).
 */
async function checkReachable(config: DoctorConfig, probes: DoctorProbes): Promise<DoctorCheck> {
  const { host, port, mode } = config.store;
  if (mode === 'docker') {
    return unavailable('store-reachable', 'docker mode starts its own FalkorDB when cpg connects');
  }
  if (TEST_HARNESS_PORTS.includes(port)) {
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
  // The image cpg's docker mode runs, published on the loopback as that mode does.
  const remedy =
    host === '127.0.0.1'
      ? `start FalkorDB on 127.0.0.1:${port} (e.g. docker run -d --name cpg-falkordb -p 127.0.0.1:${port}:6379 ${DEFAULT_DOCKER_IMAGE}), or set store.falkor.host / store.falkor.port in cpg.config.yaml to a running instance`
      : `start FalkorDB (${DEFAULT_DOCKER_IMAGE}) on ${host}:${port}, or set store.falkor.host / store.falkor.port in cpg.config.yaml to a running instance`;
  return fail(
    'store-reachable',
    `no FalkorDB answers PING at ${host}:${port} within ${timeoutMs} ms`,
    remedy,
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
    maxRowsPerFile: config.store.maxRowsPerFile,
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
      fail(
        'graph-key',
        `cannot open graph key '${graph}' read-only: ${errorMessage(error)}`,
        remedy,
      ),
      unavailable('schema-version', `graph key '${graph}' did not open`),
    ];
  }
  try {
    let keyCheck = pass('graph-key', `graph key '${graph}' exists`);
    const expected = CPG_SCHEMA.version;
    let found: number | undefined;
    try {
      found = await opened.store.schemaVersion();
      // Sprint 15D: every reader refuses such a graph, so it is not healthy.
      if ((await graphMark(opened.store, config.queryTimeoutMs))?.unfinished === true) {
        keyCheck = fail(
          'graph-key',
          `graph key '${graph}' is not whole: no index has finished on it since it was created. One may be running`,
          INDEX_REMEDY(graph),
        );
      }
    } catch (error: unknown) {
      return [
        keyCheck,
        fail(
          'schema-version',
          `cannot read META_DATA: ${errorMessage(error)}`,
          INDEX_REMEDY(graph),
        ),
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

/**
 * REAL (sprint 82, controller decision 199c): the `parser` check. It starts the parser through
 * `probes.startParser()`, calls `ensureReady` with every BUILTIN_LANGUAGES id (registry order), and
 * disposes the service it started whatever happens. All ready: pass, the detail naming the addon file(s) its
 * provenance() reports and the languages. Otherwise fail, the detail each distinct `<code>: <message>`
 * of the errors (a throw from startParser or ensureReady is its message), and a remedy an installed
 * user can act on: reinstall cpg, naming the platforms its native parser ships for (NATIVE_ADDONS).
 */
async function checkParser(probes: DoctorProbes): Promise<DoctorCheck> {
  const languages = BUILTIN_LANGUAGES.map((lang) => lang.id);
  let service: ParseService;
  try {
    service = probes.startParser();
  } catch (error: unknown) {
    return fail('parser', errorMessage(error), PARSER_REMEDY);
  }
  try {
    const errors = await service.ensureReady(languages);
    if (errors.length > 0) {
      const reasons = [...new Set(errors.map((e) => `${e.code}: ${e.message}`))];
      return fail('parser', reasons.join('; '), PARSER_REMEDY);
    }
    const files = [...new Set(service.provenance().map((p) => p.origin))].join(', ');
    return pass('parser', `${files} (${languages.join(', ')})`);
  } catch (error: unknown) {
    return fail('parser', errorMessage(error), PARSER_REMEDY);
  } finally {
    service.dispose();
  }
}

/** All six checks in DoctorCheckId order; graph-key and schema-version need a reachable store. */
export async function runDoctor(
  config: DoctorConfig,
  env: DoctorEnv,
  probes: DoctorProbes,
): Promise<DoctorReport> {
  const node = checkNodeVersion(env.nodeVersion);
  const docker = await checkDocker(config.store.mode, probes);
  const reachable = await checkReachable(config, probes);
  const [graphKey, schemaVersion] = await checkGraph(config, reachable, probes);
  const parser = await checkParser(probes);
  return { checks: [node, docker, reachable, graphKey, schemaVersion, parser] };
}
