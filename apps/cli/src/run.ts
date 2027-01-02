// run(argv, io, opts): everything between argv and the first engine call, and between the last
// engine return and stdout. Pure w.r.t. ambient state: no process.*, no clock outside io.now (I-30).

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  analyzeWorkspace,
  changeSeeds,
  CONFIG_DEFAULTS,
  ConfigError,
  declarationAt,
  declarationsNamed,
  engineFailureOf,
  impactOf,
  indexOf,
  toCpgConfigInput,
  type ChangeSeeds,
  type CheckResult,
  type ConfigLayer,
  type ConfigLayerInput,
  type ConsumerSwitches,
  type CpgConfigInput,
  type CpgEngine,
  type AskGit,
  type DoctorEnv,
  type DoctorReport,
  type EngineConfig,
  type EngineSession,
  type IndexProgress,
  type IndexReport,
  type Provenanced,
  type QueryResult,
  type RescanTrigger,
  type ResolvedConfig,
  type StoreTarget,
  type VerifyReport,
} from '@cpg/engine';
import { checkSchemaDoc, type GraphPayload } from '@cpg/model';
import { analyzeSarif, analyzeTextLines, failsRun } from './analyze-report';
import { loadConfig } from './config';
import { doctorTextLines, failedChecks } from './doctor';
import { GitError, workingTreeChanges, type Git, type WorkingTreeChanges } from './git-changes';
import { impactTextLines, type ImpactBody } from './impact-report';
import type { StartInspector } from './inspector-process';
import type { Io, Manifest } from './io';
import { parsePayloadDocument, savedPayloadChecks, serveLive, type LiveEnd } from './live';
import { formatTable, parseTimeoutMs, queryStatusLine } from './query';
import { COMMANDS, RESERVED_VERBS, flagsOf, renderUsage, type CommandSpec } from './spec';
import { streamWatch, type WatchEnd } from './watch';

// FINDINGS (U6d.2): `cpg analyze` found a warning or an error (03-architecture §10, decision 157a).
export const EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  VERIFY_FAILED: 3,
  FINDINGS: 3,
  INTERRUPTED: 130,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

// The C-CLI CliError kinds this skeleton can raise, plus CLI-local kinds: 'not-built' for reserved
// verbs and SEAT handlers (exit 2; its message tells it apart from the 'unknown command' error),
// 'schema-check' for `cpg schema --check` failures (exit 1), 'payload' for invalid or unreadable
// saved payload inputs (exit 2), and 'inspector' for inspector start or unexpected exit failures
// (exit 1). 'workspace' and 'engine-rejected' are the two a watch's error event carries (C-CLI
// WatchEvent; decision 66): both exit 1, as C-CLI states no code for 'workspace' (stop-list 25).
// 'findings' is `cpg analyze` when a finding is a warning or an error (exit 3, decision 157a).
// 'engine-timeout' (U5.2.1) is a query past its budget, as the engine classified it (I-18); 'doctor'
// is `cpg doctor` with a failing check (exit 3, C-CLI EXIT: verify/doctor only).
export type CliError =
  | { kind: 'usage'; verb?: string; message: string }
  | { kind: 'config'; key: string; layer: ConfigLayer; message: string }
  | { kind: 'not-built'; verb: string; message: string }
  | { kind: 'payload'; message: string }
  | { kind: 'workspace'; path: string; message: string }
  | { kind: 'engine-unavailable'; endpoint: string; message: string }
  | { kind: 'engine-timeout'; budgetMs: number; elapsedMs: number; message: string }
  | { kind: 'engine-rejected'; message: string; query?: string }
  | { kind: 'inspector'; message: string }
  | { kind: 'verification'; failures: readonly CheckResult[] }
  | { kind: 'findings'; message: string }
  | { kind: 'doctor'; failures: readonly string[]; message: string }
  | { kind: 'schema-check'; message: string }
  | { kind: 'interrupted'; committed: number; pending: number };

// Total (the compiler rejects a kind with no row); the ONLY exit-code decision site.
const EXIT_FOR: { readonly [K in CliError['kind']]: ExitCode } = {
  usage: EXIT.USAGE,
  config: EXIT.USAGE,
  'not-built': EXIT.USAGE,
  payload: EXIT.USAGE,
  workspace: EXIT.FAILED,
  'engine-unavailable': EXIT.FAILED,
  'engine-timeout': EXIT.FAILED,
  'engine-rejected': EXIT.FAILED,
  inspector: EXIT.FAILED,
  verification: EXIT.VERIFY_FAILED,
  findings: EXIT.FINDINGS,
  doctor: EXIT.VERIFY_FAILED,
  'schema-check': EXIT.FAILED,
  interrupted: EXIT.INTERRUPTED,
};
export const exitCodeFor = (error: CliError): ExitCode => EXIT_FOR[error.kind];

export interface RunOptions {
  readonly manifest: Manifest;
  /**
   * The composition root's engine constructor (owner decision 5a). run calls it once the config has
   * resolved, so the engine builds only the sinks the resolved consumer switches enable.
   */
  readonly createEngine?: (config: EngineConfig) => CpgEngine;
  /**
   * The composition root's inspector launcher (owner decision 9a): main.ts spawns the cpg-inspector
   * bin. `cpg inspect` and `cpg index --inspect` call it once they hold a payload.
   */
  readonly startInspector?: StartInspector;
  /** How to ask git which ignored files it tracks, as `createEngine`'s engine asks: `cpg analyze` reads files too. */
  readonly trackedIgnored?: AskGit;
  /** The composition root's git, which `cpg impact` reads the uncommitted changes with. */
  readonly git?: Git;
  readonly signal?: AbortSignal;
  /**
   * The composition root's rescan command (controller decision 79): main.ts listens for SIGHUP only
   * while `cpg watch` is subscribed.
   */
  readonly rescan?: RescanTrigger;
  /** The process working directory, read in main.ts: the last workspace-root fallback (C-CLI). */
  readonly cwd?: string;
  /**
   * What only main.ts can read for cpg doctor (`process.versions.node`). Absent: the node-version
   * check is unavailable.
   */
  readonly doctorEnv?: DoctorEnv;
}

class Fail extends Error {
  constructor(readonly error: CliError) {
    super(error.kind);
  }
}

/** An EngineError as its CliError (the engine classified it; I-18), or the error unchanged. */
function asFail(caught: unknown): unknown {
  const failure = engineFailureOf(caught);
  if (failure === undefined) return caught;
  if (failure.kind === 'engine-unavailable') {
    return new Fail({ kind: failure.kind, endpoint: failure.endpoint, message: failure.message });
  }
  return new Fail(failure);
}

export async function run(argv: readonly string[], io: Io, opts: RunOptions): Promise<ExitCode> {
  try {
    return await dispatch(argv, io, opts);
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    const { error } = e;
    if (error.kind === 'interrupted') io.err('cpg: interrupted');
    else if (error.kind === 'verification')
      io.err(`cpg: verify failed: ${error.failures.map((f) => f.id).join(', ')}`);
    else io.err(`cpg: ${error.message}`);
    if (error.kind === 'usage')
      io.err(error.verb ? `run 'cpg ${error.verb} --help'` : renderUsage());
    return exitCodeFor(error);
  }
}

async function dispatch(argv: readonly string[], io: Io, opts: RunOptions): Promise<ExitCode> {
  const [verb, ...rest] = argv;
  if (verb === undefined) throw new Fail({ kind: 'usage', message: 'no command given' });
  if (verb === '--version' && rest.length === 0) {
    io.out(`${opts.manifest.bin} ${opts.manifest.version}`);
    return EXIT.OK;
  }
  if ((verb === '--help' || verb === '-h') && rest.length === 0) {
    io.out(renderUsage());
    return EXIT.OK;
  }
  if (RESERVED_VERBS.includes(verb))
    throw new Fail({ kind: 'not-built', verb, message: `'${verb}' is reserved: not built yet` });
  const spec = COMMANDS.find((c) => c.verb === verb);
  if (!spec) throw new Fail({ kind: 'usage', message: `unknown command '${verb}'` });

  const { values, positionals } = parseFlags(spec, rest);
  if (values['help'] === true) {
    io.out(renderUsage(spec));
    return EXIT.OK;
  }
  // Every flag is validated before anything touches the engine (I-12).
  if (spec.verb === 'schema') return runSchema(spec, values, io, opts);
  if (spec.verb === 'config') return runConfig(spec, values, positionals, io, opts);
  if (spec.verb === 'inspect') return runInspect(spec, positionals, io, opts);
  // Every verb past here needs the composition root's engine: without one it is a SEAT.
  const seat = new Fail({ kind: 'not-built', verb, message: `'${verb}' is not built yet` });
  if (opts.createEngine === undefined) throw seat;
  if (opts.signal?.aborted) throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });
  if (spec.verb === 'index') {
    return runIndex(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'verify') {
    return runVerify(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'watch') {
    return runWatch(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'analyze') {
    return runAnalyze(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'impact') {
    return runImpact(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'query') {
    return runQuery(spec, opts.createEngine, values, positionals, io, opts);
  }
  if (spec.verb === 'doctor') {
    return runDoctor(spec, opts.createEngine, values, io, opts);
  }
  throw seat;
}

/**
 * The EngineConfig a verb builds its engine with: the manifest version and the resolved switches,
 * plus the store settings when consumers.store is 'falkor' (the engine reads them only then).
 */
/** The front door's CpgConfigInput as an index run's config: `python.requires_python` other than `auto` is the override. */
function indexConfigOf(
  config: CpgConfigInput,
): CpgConfigInput & { readonly pythonRequiresPython?: string } {
  return config.python.requiresPython === 'auto'
    ? config
    : { ...config, pythonRequiresPython: config.python.requiresPython };
}

function engineConfigOf(config: CpgConfigInput, manifest: Manifest): EngineConfig {
  return {
    version: manifest.version,
    consumers: config.consumers,
    tiers: config.tiers,
    ...(config.consumers.store === 'falkor'
      ? {
          store: {
            mode: config.store.mode,
            maxRowsPerFile: config.store.maxRowsPerFile,
            queryTimeoutMs: config.queryTimeoutMs,
          },
        }
      : {}),
  };
}

const DEFAULT_CONSUMERS: ConsumerSwitches = {
  inspect: CONFIG_DEFAULTS['consumers.inspect'],
  store: CONFIG_DEFAULTS['consumers.store'],
  vscode: CONFIG_DEFAULTS['consumers.vscode'],
};

const noop = (): void => {};

function describeConsumer(
  key: 'store' | 'inspect' | 'vscode',
  entry: Provenanced<unknown>,
  what: string,
): string {
  return `consumers.${key} ${JSON.stringify(entry.value)} from ${entry.layer} ${entry.source} (${what})`;
}

function refuseUnbuiltConsumers(verb: string, resolved: ResolvedConfig): void {
  const { inspect, vscode } = resolved.consumers;
  const parts: string[] = [];
  // consumers.store falkor is built (U5): the engine opens FalkorDB on connect.
  if ((verb === 'verify' || verb === 'analyze') && inspect.value) {
    parts.push(
      describeConsumer(
        'inspect',
        inspect,
        `cpg ${verb} does not start the inspector; use cpg index --inspect`,
      ),
    );
  }
  if (vscode.value) {
    parts.push(
      describeConsumer(
        'vscode',
        vscode,
        'the VS Code extension turns this on itself; nothing in the CLI does',
      ),
    );
  }
  if (parts.length > 0) {
    throw new Fail({
      kind: 'not-built',
      verb,
      message: `not built yet: ${parts.join('; ')}`,
    });
  }
}

function rootLayers(
  spec: CommandSpec,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): readonly ConfigLayerInput[] {
  const layers: ConfigLayerInput[] = [];
  const add = (layer: ConfigLayer, source: string, raw: string | undefined): void => {
    if (raw === undefined) return;
    const root = opts.cwd !== undefined ? resolve(opts.cwd, raw) : raw;
    layers.push({ layer, source, values: { root } });
  };
  add(
    'flag',
    '--workspace',
    typeof values['workspace'] === 'string' ? values['workspace'] : undefined,
  );
  if (spec.positionals[0]?.name === 'root') {
    add('flag', '<root>', positionals[0]);
  }
  add('env', 'CPG_WORKSPACE', io.env['CPG_WORKSPACE']);
  add('default', 'cwd', opts.cwd);
  if (layers.length === 0) {
    throw new Fail({
      kind: 'usage',
      verb: spec.verb,
      message: 'no workspace root: pass --workspace or a root',
    });
  }
  return layers;
}

// The winning root: rootLayers lists the sources in precedence order, so it is the first.
function resolveWorkspaceRoot(
  spec: CommandSpec,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): string {
  return String(rootLayers(spec, values, positionals, io, opts)[0]?.values['root']);
}

async function load(
  spec: CommandSpec,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<{ readonly resolved: ResolvedConfig; readonly file: string | null }> {
  const roots = rootLayers(spec, values, positionals, io, opts);
  try {
    const result = await loadConfig({
      rootLayers: roots,
      values,
      env: io.env,
      cwd: opts.cwd,
    });
    for (const w of result.warnings) {
      io.err(`cpg: warning: ${w}`);
    }
    return { resolved: result.resolved, file: result.file };
  } catch (e: unknown) {
    if (e instanceof ConfigError) {
      throw new Fail({
        kind: 'config',
        key: e.key,
        layer: e.layer,
        message: e.message,
      });
    }
    throw e;
  }
}

const targetOf = (resolved: ResolvedConfig): StoreTarget => ({
  host: resolved.store.host.value,
  port: resolved.store.port.value,
  graph: resolved.store.graph.value,
});

async function connectStore(
  engine: CpgEngine,
  target: StoreTarget,
  readOnly: boolean,
  rebuild = false,
): Promise<EngineSession> {
  const opened = engine.connect(target, { readOnly, ...(rebuild ? { rebuild } : {}) });
  return opened.catch((e: unknown) => {
    const endpoint = `${target.host}:${target.port}/${target.graph}`;
    // An EngineError already names its endpoint and remedy (U5); anything else is described here.
    const failure = engineFailureOf(e);
    const message =
      failure !== undefined
        ? failure.message
        : `cannot reach the graph store at ${endpoint}: ${String(e)}`;
    throw new Fail({ kind: 'engine-unavailable', endpoint, message });
  });
}

function formatDocument(kind: string, body: unknown, io: Io, manifest: Manifest): string {
  return JSON.stringify({
    v: 1,
    kind,
    tool: `${manifest.bin}@${manifest.version}`,
    producedAt: new Date(io.now()).toISOString(),
    body,
  });
}

// One `key value layer source` line per Provenanced leaf, in ResolvedConfig declaration order.
function configLines(v: unknown, prefix = ''): string[] {
  if (typeof v !== 'object' || v === null) return [];
  if ('layer' in v && 'source' in v && 'value' in v)
    return [`${prefix} ${JSON.stringify(v.value)} ${String(v.layer)} ${String(v.source)}`];
  return Object.entries(v).flatMap(([k, x]) => configLines(x, prefix ? `${prefix}.${k}` : k));
}

async function runConfig(
  spec: CommandSpec,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const { resolved, file } = await load(spec, values, positionals, io, opts);
  if (values['format'] === 'json') {
    io.out(formatDocument('cpg.config.resolved', resolved, io, opts.manifest));
  } else {
    for (const line of configLines(resolved)) io.out(line);
  }
  io.err(file !== null ? `cpg: config file: ${file}` : 'cpg: config file: none');
  return EXIT.OK;
}

async function runVerify(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const { resolved } = await load(spec, values, positionals, io, opts);
  refuseUnbuiltConsumers(spec.verb, resolved);
  await requireDirectory(resolved.root.value);
  const config = toCpgConfigInput(resolved);
  const engine = buildEngine(engineConfigOf(config, opts.manifest));
  const target = targetOf(resolved);
  const writeSession = await connectStore(engine, target, false);
  let indexed: IndexReport;
  try {
    indexed = await engine.index(
      // It says which ty is used or that there is none yet, and downloads none (sprint 15D).
      { config: indexConfigOf(config), session: writeSession, resumeFrom: null, download: false },
      noop,
      opts.signal ?? new AbortController().signal,
    );
  } catch (e: unknown) {
    throw asFail(e);
  } finally {
    await writeSession.close();
  }
  for (const w of indexed.warnings) {
    io.err(`cpg: warning: ${w}`);
  }
  if (indexed.interrupted) {
    throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });
  }

  const session = await connectStore(engine, target, true);
  let report: VerifyReport;
  try {
    report = await engine.verify(session, { ...config, strict: values['strict'] === true }, null);
  } catch (e: unknown) {
    throw asFail(e);
  } finally {
    await session.close();
  }

  if (values['format'] === 'json') {
    const body = { ...report, warnings: indexed.warnings };
    io.out(formatDocument('cpg.verify.report', body, io, opts.manifest));
  } else {
    io.out(`verify ${report.state}`);
    for (const check of report.checks) {
      const where = check.localisedTo.length > 0 ? ` at ${check.localisedTo.join(', ')}` : '';
      const detail = check.detail !== undefined ? `: ${check.detail}` : '';
      io.out(
        `${check.id} ${check.state} observed=${check.observed} expected=${check.expected}${where}${detail}`,
      );
    }
  }

  io.err(
    `cpg: verify ${report.state} in ${Math.round(report.durationMs)} ms; consumers: ${report.consumers.join(', ') || 'none'}`,
  );

  if (report.state === 'fail') {
    throw new Fail({
      kind: 'verification',
      failures: report.checks.filter((c) => c.state === 'fail'),
    });
  }

  return EXIT.OK;
}

async function runSchema(
  spec: CommandSpec,
  values: Values,
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const print = values['print'] === true;
  const check = values['check'] === true;
  if (print === check) {
    throw new Fail({
      kind: 'usage',
      verb: 'schema',
      message: 'pass exactly one of --print or --check',
    });
  }
  if (opts.createEngine === undefined) {
    throw new Fail({ kind: 'not-built', verb: 'schema', message: "'schema' is not built yet" });
  }
  const engine = opts.createEngine({
    version: opts.manifest.version,
    consumers: DEFAULT_CONSUMERS,
  });
  if (print) {
    io.out(formatDocument('cpg.schema', engine.schema(), io, opts.manifest));
    return EXIT.OK;
  }

  const root = resolveWorkspaceRoot(spec, values, [], io, opts);
  const file = join(root, 'docs', 'outline', '04-schema.yaml');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new Fail({ kind: 'schema-check', message: `schema: cannot read ${file}` });
  }

  let firstDifferentLine: number | null;
  try {
    firstDifferentLine = checkSchemaDoc(text, engine.schema()).firstDifferentLine;
  } catch (e: unknown) {
    throw new Fail({
      kind: 'schema-check',
      message: e instanceof Error ? e.message : String(e),
    });
  }

  if (firstDifferentLine === null) {
    io.err(`cpg: schema: ${file} is up to date`);
    return EXIT.OK;
  }
  throw new Fail({
    kind: 'schema-check',
    message: `schema: ${file} generated region is stale (first difference at line ${firstDifferentLine})`,
  });
}

function readErrorDetail(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
  return error instanceof Error ? error.message : String(error);
}

async function runLive(
  payload: GraphPayload,
  checks: readonly CheckResult[],
  io: Io,
  opts: RunOptions,
  start: StartInspector,
): Promise<ExitCode> {
  let end: LiveEnd;
  try {
    end = await serveLive({
      payload,
      checks,
      start,
      io,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Fail({ kind: 'inspector', message: `cannot start the inspector: ${message}` });
  }
  if (end.kind === 'interrupted') {
    throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });
  }
  const { code, signal } = end.exit;
  const how = signal !== null ? `signal ${signal}` : `code ${String(code)}`;
  throw new Fail({ kind: 'inspector', message: `the inspector exited unexpectedly (${how})` });
}

async function runInspect(
  spec: CommandSpec,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const arg = positionals[0];
  if (arg === undefined) {
    throw new Fail({
      kind: 'usage',
      verb: spec.verb,
      message: 'pass a cpg.graph.payload file, or - for stdin',
    });
  }
  if (opts.startInspector === undefined) {
    throw new Fail({ kind: 'not-built', verb: spec.verb, message: "'inspect' is not built yet" });
  }
  const source = arg === '-' ? 'stdin' : opts.cwd !== undefined ? resolve(opts.cwd, arg) : arg;
  let text: string;
  if (arg === '-') {
    text = await io.stdin.readText();
  } else {
    try {
      text = await readFile(source, 'utf8');
    } catch (e: unknown) {
      throw new Fail({
        kind: 'payload',
        message: `payload: cannot read ${source} (${readErrorDetail(e)})`,
      });
    }
  }
  const parsed = parsePayloadDocument(text);
  if (!parsed.ok) {
    throw new Fail({ kind: 'payload', message: `payload: ${source}: ${parsed.reason}` });
  }
  for (const w of parsed.warnings) {
    io.err(`cpg: warning: ${w}`);
  }
  if (opts.signal?.aborted === true) {
    throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });
  }
  return runLive(
    parsed.payload,
    savedPayloadChecks(parsed.payload.seq),
    io,
    opts,
    opts.startInspector,
  );
}

async function runIndex(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const { resolved } = await load(spec, values, positionals, io, opts);
  const dryRun = values['dry-run'] === true;
  const inspect = resolved.consumers.inspect;
  if (dryRun && inspect.value) {
    throw new Fail({
      kind: 'usage',
      verb: spec.verb,
      message: describeConsumer(
        'inspect',
        inspect,
        'the inspector reads the indexed store, and --dry-run has none',
      ),
    });
  }
  const rebuild = values['rebuild'] === true;
  const { store } = resolved.consumers;
  if (rebuild && (dryRun || store.value !== 'falkor')) {
    const why = dryRun
      ? '--rebuild drops the graph, and --dry-run writes nothing; use one of them'
      : `--rebuild drops a stored graph, and there is none: ${describeConsumer('store', store, 'it lives for one run, so every cpg index starts empty')}; add --store falkor, or leave out --rebuild`;
    throw new Fail({ kind: 'usage', verb: spec.verb, message: why });
  }
  if (!dryRun) {
    refuseUnbuiltConsumers(spec.verb, resolved);
  }
  const startInspector = inspect.value ? opts.startInspector : undefined;
  if (inspect.value && startInspector === undefined) {
    throw new Fail({
      kind: 'not-built',
      verb: spec.verb,
      message: "'index --inspect' is not built yet",
    });
  }
  // A root that is not a directory is a `workspace` CliError, exit 1, before any engine (controller
  // decision 165a), with and without --dry-run, after the refusals above.
  await requireDirectory(resolved.root.value);
  const config = toCpgConfigInput(resolved);
  // --dry-run opens no store, so it never needs the store settings.
  const engine = buildEngine(
    dryRun
      ? { version: opts.manifest.version, consumers: config.consumers, tiers: config.tiers }
      : engineConfigOf(config, opts.manifest),
  );
  const quiet = values['quiet'] === true;
  const onProgress = (p: IndexProgress): void => {
    if (!quiet) io.status(`index: ${p.phase} ${p.filesTotal} files`);
  };
  const signal = opts.signal ?? new AbortController().signal;

  let report: IndexReport;
  if (dryRun) {
    try {
      report = await engine.index(
        { config: indexConfigOf(config), session: null, resumeFrom: null },
        onProgress,
        signal,
      );
    } catch (e: unknown) {
      throw asFail(e);
    }
  } else {
    const target = targetOf(resolved);
    const session = await connectStore(engine, target, false, rebuild);
    if (rebuild) {
      const { host, port, graph } = session.target;
      io.err(`cpg: dropped and recreated the graph ${graph} at ${host}:${port}`);
    }
    try {
      report = await engine.index(
        { config: indexConfigOf(config), session, resumeFrom: null },
        onProgress,
        signal,
      );
    } catch (e: unknown) {
      throw asFail(e);
    } finally {
      await session.close();
    }
  }

  if (values['format'] === 'json') {
    io.out(formatDocument('cpg.index.report', report, io, opts.manifest));
  } else {
    const { walk } = report;
    io.out(`root ${report.root}`);
    io.out(
      `files seen=${walk.filesSeen} indexed=${walk.filesIndexed} excluded=${walk.filesExcluded} unsupported=${walk.filesUnsupported} tooLarge=${walk.filesTooLarge} failed=${walk.filesFailed}`,
    );
    io.out(
      `node writes=${report.nodesWritten} edge writes=${report.edgesWritten} dryRun=${report.dryRun}`,
    );
    for (const file of report.files) {
      if (file.syntaxError !== undefined) io.out(`damaged ${file.path} ${file.syntaxError}`);
      else if (file.errorReason !== undefined) io.out(`failed ${file.path} ${file.errorReason}`);
    }
    for (const entry of report.unreadable) {
      io.out(`unreadable ${entry.entry} ${entry.path} ${entry.reason}`);
    }
    for (const t of report.python.targets) {
      const first = t.releases[0];
      const last = t.releases[t.releases.length - 1];
      const range = first === last ? `${first}` : `${first}-${last}`;
      io.out(
        `python ${t.source} ${range} files=${t.files}${t.note !== null ? ` note=${t.note}` : ''}`,
      );
    }
    for (const n of report.python.newerSyntax) {
      io.out(`newer-syntax ${n.path} ${n.floor} ${n.form} ${n.at} (range from ${n.lowest})`);
    }
    for (const u of report.python.floorUnknown) {
      io.out(`floor-unknown ${u.path} file damaged at ${u.damagedAt}`);
    }
    // REAL (PV1a): one line per CPython release asked.
    if (report.python.validity.state === 'on') {
      for (const row of report.python.validity.releases) {
        io.out(
          `cpython ${row.release} ${row.interpreter ?? 'none'} judged=${row.judged} not-judged=${row.notJudged} unchecked=${row.unchecked}` +
            (row.reason !== null ? ` reason=${row.reason}` : ''),
        );
      }
    }
  }

  for (const w of report.warnings) {
    io.err(`cpg: warning: ${w}`);
  }
  io.err(
    `cpg: indexed in ${Math.round(report.durationMs)} ms; consumers: ${report.consumers.join(', ') || 'none'}`,
  );

  if (report.interrupted) {
    return EXIT.INTERRUPTED;
  }

  if (startInspector !== undefined) {
    const readSession = await connectStore(engine, targetOf(resolved), true);
    let verified: VerifyReport;
    let payload: GraphPayload;
    try {
      verified = await engine.verify(readSession, config, null);
      payload = await engine.inspect(readSession, config);
    } catch (e: unknown) {
      throw asFail(e);
    } finally {
      await readSession.close();
    }
    return runLive(payload, verified.checks, io, opts, startInspector);
  }

  return EXIT.OK;
}

/**
 * `cpg watch` (U4.2.1 part b, decisions 64-66, 78-79): the same `load()` as index, then
 * `refuseUnbuiltConsumers`, and `--inspect` with no inspector wired is `not-built`, all before any
 * engine is built. A root that is not a directory is a `workspace` CliError, exit 1, before any
 * engine (controller decision 165a). One write session (`connectStore`) carries the watch and every
 * inspector refresh, and closes after `streamWatch` resolves. The request's config is
 * `toCpgConfigInput(resolved)` plus `trailingMs`/`ceilingMs`/`rescanIntervalMs` from the resolved
 * `watch.*`, and `streamWatch` gets `opts.rescan` when provided. The end: `signal` is `interrupted`
 * (130), `error` its CliError (exit 1), `inspector` an `inspector` CliError (exit 1), and `eof`
 * exits 0.
 */
async function runWatch(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const { resolved } = await load(spec, values, positionals, io, opts);
  refuseUnbuiltConsumers(spec.verb, resolved);
  const inspect = resolved.consumers.inspect.value;
  const startInspector = inspect ? opts.startInspector : undefined;
  if (inspect && startInspector === undefined) {
    throw new Fail({
      kind: 'not-built',
      verb: spec.verb,
      message: "'watch --inspect' is not built yet",
    });
  }
  await requireDirectory(resolved.root.value);
  const config = toCpgConfigInput(resolved);
  const engine = buildEngine(engineConfigOf(config, opts.manifest));
  const session = await connectStore(engine, targetOf(resolved), false);
  let end: WatchEnd;
  try {
    end = await streamWatch({
      engine,
      request: {
        config: {
          ...indexConfigOf(config),
          trailingMs: config.watch.trailingMs,
          ceilingMs: config.watch.ceilingMs,
          rescanIntervalMs: config.watch.rescanIntervalMs,
          cascadeBudgetMs: config.watch.cascadeBudgetMs,
        },
        session,
      },
      io,
      quiet: values['quiet'] === true,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.rescan !== undefined ? { rescan: opts.rescan } : {}),
      ...(startInspector !== undefined ? { inspector: { start: startInspector, config } } : {}),
    });
  } finally {
    await session.close();
  }
  if (end.kind === 'signal') {
    throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });
  }
  if (end.kind === 'error') {
    throw new Fail(end.error);
  }
  if (end.kind === 'inspector') {
    throw new Fail({ kind: 'inspector', message: end.message });
  }
  return EXIT.OK;
}

async function requireDirectory(root: string): Promise<void> {
  let directory = false;
  try {
    directory = (await stat(root)).isDirectory();
  } catch {
    directory = false;
  }
  if (!directory) {
    throw new Fail({
      kind: 'workspace',
      path: root,
      message: `workspace root is not a directory: ${root}`,
    });
  }
}

function analyzeFailure(caught: unknown): Fail {
  const detail = caught instanceof Error ? caught.message : String(caught);
  return new Fail({ kind: 'engine-rejected', message: `analyze failed: ${detail}` });
}

/**
 * The graph of `config`'s workspace: one write session that indexes it, then one read session that
 * reads it back, each closed after use. The index's warnings go to stderr; an interrupted index is
 * `interrupted`, and a throw is `failure` of what was thrown. The graph is the store's own where the engine
 * can give it (`inspectShared`), since a copy takes as much memory again: the caller must change nothing in it.
 */
async function indexedGraph(
  engine: CpgEngine,
  target: StoreTarget,
  config: CpgConfigInput,
  io: Io,
  opts: RunOptions,
  failure: (caught: unknown) => Fail,
): Promise<GraphPayload> {
  const signal = opts.signal ?? new AbortController().signal;
  const writeSession = await connectStore(engine, target, false);
  let indexed: IndexReport;
  try {
    indexed = await engine.index(
      { config: indexConfigOf(config), session: writeSession, resumeFrom: null },
      noop,
      signal,
    );
  } catch (e: unknown) {
    throw failure(e);
  } finally {
    await writeSession.close();
  }
  for (const w of indexed.warnings) io.err(`cpg: warning: ${w}`);
  if (indexed.interrupted) throw new Fail({ kind: 'interrupted', committed: 0, pending: 0 });

  const readSession = await connectStore(engine, target, true);
  try {
    return await (engine.inspectShared?.(readSession, config) ??
      engine.inspect(readSession, config));
  } catch (e: unknown) {
    throw failure(e);
  } finally {
    await readSession.close();
  }
}

/**
 * `cpg analyze` (U6d.2, BMO-145; controller decision 157). In order:
 * 1. `load()` (a config error exits 2), then `refuseUnbuiltConsumers` (exit 2): as for verify,
 *    `consumers.inspect` is refused too, since analyze starts no inspector;
 * 2. the root must be a directory: anything else (missing, a file) is a `workspace` CliError
 *    naming it (exit 1), before any engine is built;
 * 3. verify's in-memory path (157e): one engine built with the resolved switches, one write session
 *    that indexes the workspace, then one read session that reads the graph back
 *    (`indexedGraph`: the store's own graph, which nothing here changes), each closed after use; the
 *    index's warnings go to stderr as `cpg: warning: <w>`, and an interrupted index is `interrupted` (130);
 * 4. `analyzeWorkspace(payload, config.analyze, root, ..)` (@cpg/engine): every enabled rule (157e), with what
 *    the files the graph holds no code of say of the exported functions (loop 14 decision 665);
 * 5. stdout: `--format=text` (the default) `analyzeTextLines`; `json` one `cpg.analyze.report`
 *    document whose body is `{ root, version, findings, skipped }` (157d); `sarif` one line, the
 *    `analyzeSarif` log as JSON;
 * 6. stderr: `cpg: analyze: <n> findings (<e> error, <w> warning, <i> info)`;
 * 7. exit 3 (a `findings` CliError, `cpg: analyze: <e + w> findings at warning or above`) when
 *    `failsRun`, else 0.
 * An index, read or analyze that throws is an `engine-rejected` CliError (exit 1),
 * `cpg: analyze failed: <message>`, after the sessions it opened are closed.
 */
// REAL
async function runAnalyze(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  const { resolved } = await load(spec, values, positionals, io, opts);
  refuseUnbuiltConsumers(spec.verb, resolved);
  const root = resolved.root.value;
  await requireDirectory(root);

  const config = toCpgConfigInput(resolved);
  const engine = buildEngine(engineConfigOf(config, opts.manifest));
  const payload = await indexedGraph(engine, targetOf(resolved), config, io, opts, analyzeFailure);

  let result;
  try {
    result = await analyzeWorkspace(payload, config.analyze, root, { askGit: opts.trackedIgnored });
  } catch (e: unknown) {
    throw analyzeFailure(e);
  }

  const format = values['format'];
  if (format === 'json') {
    io.out(
      formatDocument(
        'cpg.analyze.report',
        {
          root,
          version: opts.manifest.version,
          findings: result.findings,
          skipped: result.skipped,
        },
        io,
        opts.manifest,
      ),
    );
  } else if (format === 'sarif') {
    io.out(JSON.stringify(analyzeSarif(result, opts.manifest.version)));
  } else {
    for (const line of analyzeTextLines(result)) io.out(line);
  }

  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const finding of result.findings) {
    if (finding.severity === 'error') errors += 1;
    else if (finding.severity === 'warning') warnings += 1;
    else infos += 1;
  }
  io.err(
    `cpg: analyze: ${result.findings.length} findings (${errors} error, ${warnings} warning, ${infos} info)`,
  );
  if (failsRun(result)) {
    throw new Fail({
      kind: 'findings',
      message: `analyze: ${errors + warnings} findings at warning or above`,
    });
  }
  return EXIT.OK;
}

const NOTHING: ChangeSeeds = {
  changed: [],
  removed: [],
  notIndexed: [],
  damaged: [],
  importsOnly: [],
};

/**
 * `cpg impact [target]`: what the uncommitted changes, or one named target, could break. In order:
 * 1. `load()` (exit 2 on a config error); the root must be a directory (exit 1), as for analyze;
 * 2. with no target, the changes since HEAD (`workingTreeChanges`): no git, or a root outside a work
 *    tree, is a `workspace` CliError (exit 1) that says a target needs none; no change at all prints
 *    `no changes since HEAD` and indexes nothing;
 * 3. the workspace is indexed in memory whatever `consumers.store` says, so asking never writes to a
 *    store; the changed files' HEAD texts are indexed apart, in a temporary directory removed after,
 *    so a deleted line is read in the code it was deleted from (`changeSeeds`);
 * 4. a target is a `file:line` (the declaration there), else a file (everything it declares), each
 *    relative to the working directory or else to the root, else a name (`declarationsNamed`). One
 *    that names nothing, or several declarations, is a usage error (exit 2) that lists them;
 * 5. stdout: `impactTextLines`, or one `cpg.impact.report` document whose body is
 *    `{ root, target, ...ImpactBody }` (target null for the changes).
 * Exit 0 whatever is found: this reports, it does not judge. An index that throws is
 * `engine-rejected` (exit 1).
 */
// REAL
async function runImpact(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  const { resolved } = await load(spec, values, [], io, opts);
  const root = resolved.root.value;
  await requireDirectory(root);
  const given = toCpgConfigInput(resolved);
  const config: CpgConfigInput = { ...given, consumers: DEFAULT_CONSUMERS };
  const graphOf = (of: CpgConfigInput, on: Io): Promise<GraphPayload> =>
    indexedGraph(
      buildEngine(engineConfigOf(of, opts.manifest)),
      targetOf(resolved),
      of,
      on,
      opts,
      impactFailure,
    );

  const target = positionals[0];
  let seeds: ChangeSeeds;
  let payload: GraphPayload;
  let within = '';
  if (target === undefined) {
    const tree = await readChanges(root, opts.git);
    ({ within } = tree);
    if (tree.changes.length === 0) {
      if (values['format'] !== 'json') {
        io.out('no changes since HEAD');
        return EXIT.OK;
      }
    }
    io.status('cpg: indexing');
    // The old files' warnings are about code that is no longer there.
    const quiet: Io = { ...io, err: noop };
    [payload, seeds] = await withFiles(tree.before, async (dir) => {
      const now = await graphOf(config, io);
      const before = await graphOf({ ...config, root: dir }, quiet);
      return [now, changeSeeds(now, before, tree.changes)] as const;
    });
  } else {
    io.status('cpg: indexing');
    payload = await graphOf(config, io);
    seeds = targetSeeds(spec, payload, root, opts.cwd ?? root, target);
  }
  io.status('');

  const report = impactOf(payload, seeds);
  const body: ImpactBody = {
    ...seeds,
    ...report,
    within: within === '' ? null : within,
    complete: report.complete && within === '',
  };
  if (values['format'] === 'json') {
    io.out(
      formatDocument(
        'cpg.impact.report',
        { root, target: target ?? null, ...body },
        io,
        opts.manifest,
      ),
    );
  } else {
    for (const line of impactTextLines(body, target !== undefined)) io.out(line);
  }
  return EXIT.OK;
}

function impactFailure(caught: unknown): Fail {
  const detail = caught instanceof Error ? caught.message : String(caught);
  return new Fail({ kind: 'engine-rejected', message: `impact failed: ${detail}` });
}

async function readChanges(root: string, git: Git | undefined): Promise<WorkingTreeChanges> {
  try {
    if (git === undefined) throw new GitError('no git to read the changes with');
    return await workingTreeChanges(root, git);
  } catch (e: unknown) {
    if (!(e instanceof GitError)) throw e;
    const message = `${e.message}; name a declaration or a file to ask about it without git`;
    throw new Fail({ kind: 'workspace', path: root, message });
  }
}

/** Runs `use` on a private temporary directory holding `files`, and removes it whatever happens. */
async function withFiles<T>(
  files: ReadonlyMap<string, Buffer>,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cpg-impact-'));
  try {
    await Promise.all(
      [...files].map(async ([path, text]) => {
        const at = join(dir, path);
        await mkdir(dirname(at), { recursive: true });
        await writeFile(at, text);
      }),
    );
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What `target` names (runImpact's step 4), as if it had changed. */
function targetSeeds(
  spec: CommandSpec,
  payload: GraphPayload,
  root: string,
  cwd: string,
  target: string,
): ChangeSeeds {
  const { files } = indexOf(payload);
  const fileOf = (path: string): string | undefined =>
    [resolve(cwd, path), resolve(root, path)]
      .map((at) => relative(root, at).split(sep).join('/'))
      .find((at) => files.has(at));
  const usage = (message: string): Fail => new Fail({ kind: 'usage', verb: spec.verb, message });

  const place = /^(.+?):(\d+)(?::\d+)?$/.exec(target);
  const placed = place === null ? undefined : fileOf(place[1] ?? '');
  if (placed !== undefined) {
    const found = declarationAt(payload, placed, Number(place?.[2]));
    if (found === null) throw usage(`the graph holds no code at ${target}`);
    return { ...NOTHING, changed: [found] };
  }
  const file = fileOf(target);
  if (file !== undefined) {
    const seeds = changeSeeds(payload, payload, [{ path: file, before: [], after: 'all' }]);
    if (seeds.changed.length === 0) throw usage(`the graph holds no code for ${target}`);
    return seeds;
  }
  const found = declarationsNamed(payload, target);
  if (found.length > 1) {
    const listed = found.slice(0, 10).map((d) => `  ${d.file}:${d.line} ${d.name} (${d.kind})`);
    if (found.length > listed.length) listed.push(`  ... ${found.length - listed.length} more`);
    throw usage(
      `'${target}' names ${found.length} declarations; pass one as file:line\n${listed.join('\n')}`,
    );
  }
  if (found.length === 0) {
    throw usage(`nothing in the graph is named '${target}', and it is no indexed file`);
  }
  return { ...NOTHING, changed: found };
}

type Values = Record<string, string | boolean | undefined>;

function parseFlags(
  spec: CommandSpec,
  args: readonly string[],
): { readonly values: Values; readonly positionals: readonly string[] } {
  const flags = flagsOf(spec);
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: Object.fromEntries(
        flags.map((f) => [f.name, { type: f.type === 'boolean' ? 'boolean' : 'string' }] as const),
      ),
    });
  } catch (e) {
    throw new Fail({
      kind: 'usage',
      verb: spec.verb,
      message: e instanceof Error ? e.message : String(e),
    });
  }
  const usage = (message: string) => new Fail({ kind: 'usage', verb: spec.verb, message });
  if (parsed.positionals.length > spec.positionals.length)
    throw usage(`unexpected argument '${parsed.positionals[spec.positionals.length]}'`);
  for (const f of flags) {
    const v = parsed.values[f.name];
    if (typeof v !== 'string') continue;
    if (f.values && !f.values.includes(v))
      throw usage(`--${f.name} must be one of ${f.values.join(', ')}, got '${v}'`);
    if (f.type === 'port' && !isPort(v))
      throw usage(`--${f.name} must be an integer in 1..65535, got '${v}'`);
  }
  return { values: parsed.values, positionals: parsed.positionals };
}

const isPort = (v: string): boolean => /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535;

/**
 * `cpg query "<cypher>"` (U5.2.1; 27361a3 query-cmd.ts, adapted). In order: exactly one cypher
 * positional and a positive-integer `--timeout` (both usage errors, exit 2, before any config or
 * engine; I-12); `load()`; one engine built with consumers.store forced to 'falkor' (a query is
 * Cypher over FalkorDB, C-CLI Q6) and the resolved store settings; one READ-ONLY session (a missing
 * graph key fails the connect, never created: I-17; engine-unavailable, exit 1); `engine.read`
 * with `--timeout`, else queryTimeoutMs. stdout: the table (formatTable), or one cpg.query.result
 * document under --format=json; stderr: `-- <n> row(s) in <ms> ms`. A refused statement (a write
 * clause) is engine-rejected and a timeout engine-timeout, both exit 1, as the engine classified them.
 */
async function runQuery(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  positionals: readonly string[],
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const cypher = positionals[0];
  if (cypher === undefined || cypher.trim() === '') {
    throw new Fail({
      kind: 'usage',
      verb: spec.verb,
      message: 'cpg query needs one <cypher> argument; quote it if it has spaces',
    });
  }
  let timeoutMs: number | undefined;
  if (typeof values['timeout'] === 'string') {
    timeoutMs = parseTimeoutMs(values['timeout']);
    if (timeoutMs === undefined) {
      throw new Fail({
        kind: 'usage',
        verb: spec.verb,
        message: `--timeout must be a positive integer of ms, got '${values['timeout']}'`,
      });
    }
  }
  const { resolved } = await load(spec, values, [], io, opts);
  const config = toCpgConfigInput(resolved);
  const engine = buildEngine(
    engineConfigOf(
      { ...config, consumers: { ...config.consumers, store: 'falkor' } },
      opts.manifest,
    ),
  );
  const session = await connectStore(engine, targetOf(resolved), true);
  let result: QueryResult;
  try {
    result = await engine.read(session, cypher, timeoutMs ?? config.queryTimeoutMs);
  } catch (e: unknown) {
    throw asFail(e);
  } finally {
    await session.close();
  }
  if (values['format'] === 'json') {
    io.out(formatDocument('cpg.query.result', result, io, opts.manifest));
  } else {
    io.out(formatTable(result.rows, result.columns));
  }
  io.err(queryStatusLine(result));
  return EXIT.OK;
}

/**
 * `cpg doctor` (U5.2.1): `load()` for the store settings, then `engine.doctor(config, doctorEnv)`.
 * stdout: one `<id> <state> <detail>` line per check (a failing one followed by its remedy), or one
 * cpg.doctor.report document under --format=json; stderr: `cpg: doctor: <n> checks, <f> failed`.
 * Exit 0 when no check fails (unavailable is not a failure), 3 (a `doctor` CliError) when one does.
 */
async function runDoctor(
  spec: CommandSpec,
  buildEngine: (config: EngineConfig) => CpgEngine,
  values: Values,
  io: Io,
  opts: RunOptions,
): Promise<ExitCode> {
  // REAL
  const { resolved } = await load(spec, values, [], io, opts);
  const config = toCpgConfigInput(resolved);
  const engine = buildEngine(engineConfigOf(config, opts.manifest));
  const report: DoctorReport = await engine.doctor(
    config,
    opts.doctorEnv ?? { nodeVersion: undefined },
  );
  if (values['format'] === 'json') {
    io.out(formatDocument('cpg.doctor.report', report, io, opts.manifest));
  } else {
    for (const line of doctorTextLines(report)) io.out(line);
  }
  const failures = failedChecks(report);
  io.err(`cpg: doctor: ${report.checks.length} checks, ${failures.length} failed`);
  if (failures.length > 0) {
    throw new Fail({
      kind: 'doctor',
      failures,
      message: `doctor failed: ${failures.join(', ')}`,
    });
  }
  return EXIT.OK;
}
