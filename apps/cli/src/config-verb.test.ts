// `cpg config` and the config loader, from BMO-38:
//   - "every key carries {value, layer, source}; `cpg config --format=json` prints it" (C-CLI I-25,
//     Document<'cpg.config.resolved', ResolvedConfig>);
//   - "the file is found at --config, else the nearest ancestor of the root containing
//     cpg.config.yaml, stopping at .git; finding it never relocates the root" (C-CLI workspace_root);
//   - "the loader produces one CpgConfigInput handed to the engine".
// The env vars: CPG_WORKSPACE (C-CLI workspace_root) and CPG_HOST / CPG_PORT / CPG_GRAPH (the
// archive's falkordb.config.ts names, 11-salvage). Sources: a flag as typed, `<root>` for the
// positional, the env var name, the file's absolute path, `cwd`, `built-in`.
// L5a (U11.6.1 part 1): six keys more, `analyze.rules.<id>.enabled|severity` for the flow rules
// unreachable-code, constant-condition and always-raises, after size's (resolve.ts), with the defaults
// of types.ts ANALYZE_DEFAULTS (on/warning, on/warning, on/info) that the rules' doc comments name.
// G1a (BMO-215, controller decision 355d): three keys more, `analyze.rules.centrality.enabled|severity|top`,
// after always-raises's, defaults on/info/5 (types.ts ANALYZE_DEFAULTS).
// G1b (BMO-216, controller decision 355f): five more, `analyze.rules.community.enabled|severity|top|members|
// functions`, after centrality's, defaults on/info/5/5/true (types.ts ANALYZE_DEFAULTS).

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type {
  CpgEngine,
  EngineConfig,
  EngineSession,
  IndexReport,
  IndexRequest,
  StoreTarget,
  VerifyConfig,
  VerifyReport,
} from '@cpg/engine';
import { DEFAULT_EXCLUDES, parseConfigFile, walkWorkspace } from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const KEYS = [
  'root',
  'include',
  'exclude',
  'maxFileSizeBytes',
  // L2d (controller decision 256): the statement tier's switch, after maxFileSizeBytes.
  'tiers.cfg',
  'consumers.inspect',
  'consumers.store',
  'consumers.vscode',
  'store.host',
  'store.port',
  'store.graph',
  'store.mode',
  'queryTimeoutMs',
  'resolve.perFileMs',
  'resolve.perSiteMs',
  // 2026-12-22: the checkers' own index budget.
  'resolve.checker.perFileMs',
  'resolve.checker.perSiteMs',
  'resolve.python.sourceRoots',
  // Sprint 91a (controller decision 301): the checker switch.
  'resolve.python.basedpyright',
  // Loop 15 decision 676: ty's switch.
  'resolve.python.checker',
  // U9.1.3 (controller decision 542): the TypeScript checker switch.
  'resolve.typescript.checker',
  // BMO-160 1a R1: the Python range override, its own group after resolve.
  'python.requiresPython',
  'watch.trailingMs',
  'watch.ceilingMs',
  'watch.bulkThresholdFiles',
  'watch.rescanIntervalMs',
  // Sprint 89b (controller decision 264): the per-save cascade budget.
  'watch.cascadeBudgetMs',
  // U6d.2 (controller decision 157b): one key per AnalyzeConfig leaf.
  'analyze.rules.import-cycle.enabled',
  'analyze.rules.import-cycle.severity',
  'analyze.rules.hub.enabled',
  'analyze.rules.hub.severity',
  'analyze.rules.hub.top',
  'analyze.rules.hub.minCount',
  // Loop 14 decision 657: the share under which a number is called a lower bound, last of hub's and centrality's.
  'analyze.rules.hub.minResolved',
  'analyze.rules.unresolved-import.enabled',
  'analyze.rules.unresolved-import.severity',
  'analyze.rules.size.enabled',
  'analyze.rules.size.severity',
  'analyze.rules.size.maxParams',
  'analyze.rules.size.maxClassMembers',
  'analyze.rules.size.maxModuleDeclarations',
  // L5a (resolve.ts): the flow rules' switches and severities, after size's.
  'analyze.rules.unreachable-code.enabled',
  'analyze.rules.unreachable-code.severity',
  'analyze.rules.constant-condition.enabled',
  'analyze.rules.constant-condition.severity',
  'analyze.rules.always-raises.enabled',
  'analyze.rules.always-raises.severity',
  // G1a (resolve.ts): centrality's switch, severity and top, after the flow rules'.
  'analyze.rules.centrality.enabled',
  'analyze.rules.centrality.severity',
  'analyze.rules.centrality.top',
  'analyze.rules.centrality.minResolved',
  // G1b (resolve.ts): community's switch, severity, top, members and functions, after centrality's.
  'analyze.rules.community.enabled',
  'analyze.rules.community.severity',
  'analyze.rules.community.top',
  'analyze.rules.community.members',
  'analyze.rules.community.functions',
  'analyze.rules.community.foundation',
  // ND-17 (U7): the dependency rules' switch and severity, after community's.
  'analyze.rules.undeclared-dependency.enabled',
  'analyze.rules.undeclared-dependency.severity',
  'analyze.rules.unused-dependency.enabled',
  'analyze.rules.unused-dependency.severity',
  // BMO-226 (U-b): duplicate-definition's switch and severity, after unused-dependency's.
  'analyze.rules.duplicate-definition.enabled',
  'analyze.rules.duplicate-definition.severity',
  // Loop 13 decision 625: unused-function's; loop 14 decision 655: `exported`.
  'analyze.rules.unused-function.enabled',
  'analyze.rules.unused-function.severity',
  'analyze.rules.unused-function.exported',
  // Loop 14 decision 647: complexity's four.
  'analyze.rules.complexity.enabled',
  'analyze.rules.complexity.severity',
  'analyze.rules.complexity.maxCognitive',
  'analyze.rules.complexity.top',
  // Loop 14 decision 651: cd-depth's five, last.
  'analyze.rules.cd-depth.enabled',
  'analyze.rules.cd-depth.severity',
  'analyze.rules.cd-depth.minHidden',
  'analyze.rules.cd-depth.minBuried',
  'analyze.rules.cd-depth.top',
];
const LAYERS = ['flag', 'env', 'file', 'manifest', 'default'];
const FILE = 'cpg.config.yaml';
const builtIn = (value: unknown) => ({ value, layer: 'default', source: 'built-in' });

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A temp tree: a key ending in `/` is a directory, anything else a file with that text. */
async function tree(entries: Record<string, string>): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), 'cpg-cli-config-'));
  dirs.push(top);
  for (const [path, text] of Object.entries(entries)) {
    const full = join(top, path);
    if (path.endsWith('/')) {
      await mkdir(full, { recursive: true });
    } else {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, text);
    }
  }
  return top;
}

async function cli(
  argv: string[],
  o: {
    env?: Record<string, string>;
    cwd?: string;
    engine?: CpgEngine;
    isTty?: boolean;
    configs?: EngineConfig[];
  } = {},
) {
  const io = captureIo({ isTty: o.isTty ?? false, ...(o.env && { env: o.env }) });
  const { engine } = o;
  const code = await run(argv, io, {
    manifest,
    ...(engine && {
      createEngine: (config: EngineConfig) => {
        o.configs?.push(config);
        return engine;
      },
    }),
    ...(o.cwd !== undefined && { cwd: o.cwd }),
  });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The one document on stdout. */
function doc(stdout: readonly string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  const d: unknown = JSON.parse(stdout[0] ?? '');
  if (!isRecord(d)) throw new Error(`not a document: ${stdout[0] ?? ''}`);
  return d;
}

/** The value at a dotted path of the resolved body. */
function leaf(body: unknown, key: string): unknown {
  let v: unknown = body;
  for (const k of key.split('.')) v = isRecord(v) ? v[k] : undefined;
  return v;
}

/** Every {value, layer, source} leaf of the body, by dotted path. */
function leaves(v: unknown, path = ''): string[] {
  if (!isRecord(v)) return [];
  if ('layer' in v) return [path];
  return Object.entries(v).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k));
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

async function configJson(
  argv: string[],
  o: { env?: Record<string, string>; cwd?: string } = {},
): Promise<Record<string, unknown>> {
  const r = await cli(['config', '--format=json', ...argv], o);
  expect(r.code).toBe(EXIT.OK);
  return doc(r.stdout);
}

/** The CpgConfigInput every value of which is built in, for a root. */
const plainDefaults = (root: string) => ({
  root,
  include: ['**/*'],
  exclude: [...DEFAULT_EXCLUDES],
  maxFileSizeBytes: 2 * 1024 * 1024,
  tiers: { cfg: true },
  consumers: { inspect: false, store: 'memory', vscode: false },
  store: { host: '127.0.0.1', port: 6382, graph: 'cpg', mode: 'remote' },
  queryTimeoutMs: 30000,
  // Owner decision 3B (2026-11-29): perFileMs 900, was 500.
  resolve: {
    perFileMs: 900,
    perSiteMs: 250,
    checker: { perFileMs: 600000, perSiteMs: 30000 },
    // Loop 15 decision 696: ty fills by default.
    python: { sourceRoots: 'auto', basedpyright: 'off', checker: 'fill' },
    typescript: { checker: 'off' },
  },
  // BMO-160 1a R1: auto, each file's range from its governing pyproject.toml.
  python: { requiresPython: 'auto' },
  // Decision 264: cascadeBudgetMs 1000.
  watch: {
    trailingMs: 100,
    ceilingMs: 500,
    bulkThresholdFiles: 50,
    rescanIntervalMs: 300000,
    cascadeBudgetMs: 1000,
  },
  // U6d.2: decision 149's proposed defaults (decision 157b), size at info (owner, analyze severity B).
  analyze: {
    rules: {
      'import-cycle': { enabled: true, severity: 'warning' },
      hub: { enabled: true, severity: 'info', top: 10, minCount: 5, minResolved: 0.8 },
      'unresolved-import': { enabled: true, severity: 'warning' },
      size: {
        enabled: true,
        severity: 'info',
        maxParams: 7,
        maxClassMembers: 30,
        maxModuleDeclarations: 50,
      },
      // L5a (types.ts ANALYZE_DEFAULTS): the flow rules on; always-raises at info.
      'unreachable-code': { enabled: true, severity: 'warning' },
      'constant-condition': { enabled: true, severity: 'warning' },
      'always-raises': { enabled: true, severity: 'info' },
      // G1a (decision 355d Q5, Q6): on, info, five per list.
      centrality: { enabled: true, severity: 'info', top: 5, minResolved: 0.8 },
      // G1b (decision 355f Q1, Q3): on, info, five communities of each graph, five members, functions too.
      community: {
        enabled: true,
        severity: 'info',
        top: 5,
        members: 5,
        functions: true,
        foundation: 30,
      },
      // ND-17 (U7): undeclared on at warning, unused on at info.
      'undeclared-dependency': { enabled: true, severity: 'warning' },
      'unused-dependency': { enabled: true, severity: 'info' },
      // BMO-226 (U-b): duplicate-definition on at info.
      'duplicate-definition': { enabled: true, severity: 'info' },
      // Loop 13 decision 625: unused-function on at info.
      'unused-function': { enabled: true, severity: 'info', exported: true },
      // Loop 14 decision 647: complexity on at info, above 15, 25 of them.
      complexity: { enabled: true, severity: 'info', maxCognitive: 15, top: 25 },
      // Loop 14 decision 651: cd-depth off; at info, from 4 hidden conditions and 1 buried exit, 25 of them.
      'cd-depth': { enabled: false, severity: 'info', minHidden: 4, minBuried: 1, top: 25 },
    },
  },
});

const REPORT: IndexReport = {
  root: '/w',
  walk: {
    filesSeen: 0,
    filesIndexed: 0,
    filesExcluded: 0,
    filesUnsupported: 0,
    filesTooLarge: 0,
    filesFailed: 0,
  },
  files: [],
  nodesWritten: 0,
  edgesWritten: 0,
  durationMs: 1,
  dryRun: true,
  interrupted: false,
  warnings: [],
  target: null,
  consumers: [],
  // BMO-160 1a R3: IndexReport.python is always present; no Python target here.
  python: {
    targets: [],
    newerSyntax: [],
    floorUnknown: [],
    validity: { state: 'off', releases: [] },
  },
  unreadable: [],
};
const VERIFIED: VerifyReport = { state: 'pass', checks: [], consumers: [], durationMs: 1 };

function fakeEngine() {
  const requests: IndexRequest[] = [];
  const verifies: VerifyConfig[] = [];
  const connects: StoreTarget[] = [];
  const engine: CpgEngine = {
    identity: { name: 'fake', version: '0', languages: [] },
    connect: (target): Promise<EngineSession> => {
      connects.push(target);
      return Promise.resolve({ target, close: () => Promise.resolve() });
    },
    index: (req) => {
      requests.push(req);
      return Promise.resolve(REPORT);
    },
    verify: (_session, config) => {
      verifies.push(config);
      return Promise.resolve(VERIFIED);
    },
    inspect: () => Promise.reject(new Error('fakeEngine.inspect is not driven by these tests')),
    watch: () => Promise.reject(new Error('fakeEngine.watch is not driven by these tests')),
    schema: () => {
      throw new Error('fakeEngine.schema is not driven by these tests');
    },
    read: () => Promise.reject(new Error('fakeEngine.read is not driven by these tests')),
    doctor: () => Promise.reject(new Error('fakeEngine.doctor is not driven by these tests')),
  };
  return { engine, requests, verifies, connects };
}

describe('cpg config --format=json (C-CLI I-25)', () => {
  it('prints one cpg.config.resolved document whose every key carries value, layer, source', async () => {
    const ws = await tree({ '.git/': '' });
    const d = await configJson([ws]);
    expect(d).toMatchObject({
      v: 1,
      kind: 'cpg.config.resolved',
      tool: 'cpg@9.8.7',
      producedAt: '1970-01-01T00:00:00.000Z',
    });
    const body = d['body'];
    expect(leaves(body).toSorted()).toEqual(KEYS.toSorted());
    for (const key of KEYS) {
      const p = leaf(body, key);
      expect(isRecord(p) && Object.keys(p).toSorted()).toEqual(['layer', 'source', 'value']);
      expect(LAYERS).toContain(isRecord(p) ? p['layer'] : undefined);
    }
    expect(leaf(body, 'root')).toEqual({ value: ws, layer: 'flag', source: '<root>' });
    expect(leaf(body, 'store.port')).toEqual(builtIn(6382));
    expect(leaf(body, 'include')).toEqual(builtIn(['**/*']));
    // Owner decision 3B (2026-11-29): the built-in perFileMs is 900 ms.
    expect(leaf(body, 'resolve.perFileMs')).toEqual(builtIn(900));
  });

  it('needs no engine', async () => {
    const ws = await tree({ '.git/': '' });
    const r = await cli(['config', '--format=json', ws]);
    expect(r.code).toBe(EXIT.OK);
    // round two (review b3): given a constructor, cpg config still builds no engine
    const configs: EngineConfig[] = [];
    const f = fakeEngine();
    const withEngine = await cli(['config', '--format=json', '--store', 'falkor', ws], {
      engine: f.engine,
      configs,
    });
    expect(withEngine.code).toBe(EXIT.OK);
    expect(configs).toEqual([]);
  });

  it.each([
    [
      'flag beats env and file',
      true,
      true,
      true,
      { value: 'flag-host', layer: 'flag', source: '--host' },
    ],
    ['env beats file', false, true, true, { value: 'env-host', layer: 'env', source: 'CPG_HOST' }],
    [
      'file beats the default',
      false,
      false,
      true,
      { value: 'file-host', layer: 'file', source: FILE },
    ],
    ['the default is last', false, false, false, builtIn('127.0.0.1')],
  ])('store.host: %s', async (_name, flag, env, file, expected) => {
    const ws = await tree({
      '.git/': '',
      ...(file && { [FILE]: 'version: 1\nstore: { falkor: { host: file-host } }\n' }),
    });
    const d = await configJson([ws, ...(flag ? ['--host', 'flag-host'] : [])], {
      env: env ? { CPG_HOST: 'env-host' } : {},
    });
    const source = expected.source === FILE ? join(ws, FILE) : expected.source;
    expect(leaf(d['body'], 'store.host')).toEqual({ ...expected, source });
  });

  it('CPG_PORT and CPG_GRAPH are read as the store port (a number) and graph; --port beats CPG_PORT', async () => {
    const ws = await tree({ '.git/': '' });
    const env = { CPG_PORT: '7001', CPG_GRAPH: 'g' };
    const d = await configJson([ws], { env });
    expect(leaf(d['body'], 'store.port')).toEqual({
      value: 7001,
      layer: 'env',
      source: 'CPG_PORT',
    });
    expect(leaf(d['body'], 'store.graph')).toEqual({
      value: 'g',
      layer: 'env',
      source: 'CPG_GRAPH',
    });
    const flagged = await configJson([ws, '--port', '7002', '--graph', 'fg'], { env });
    expect(leaf(flagged['body'], 'store.port')).toEqual({
      value: 7002,
      layer: 'flag',
      source: '--port',
    });
    expect(leaf(flagged['body'], 'store.graph')).toEqual({
      value: 'fg',
      layer: 'flag',
      source: '--graph',
    });
  });

  it('only CPG_WORKSPACE, CPG_HOST, CPG_PORT and CPG_GRAPH are read', async () => {
    const ws = await tree({ '.git/': '' });
    const env = {
      CPG_MODE: 'docker',
      CPG_INCLUDE: 'x',
      CPG_GRAMMAR_DIR: '/g',
      CPG_STORE_HOST: 'h',
    };
    const d = await configJson([ws], { env });
    expect(JSON.stringify(d['body'])).not.toContain('"layer":"env"');
  });

  it.each([
    ['CPG_PORT', 'abc'],
    ['CPG_PORT', '0'],
    ['CPG_PORT', '63.5'],
    ['CPG_PORT', '7000abc'],
    ['CPG_PORT', '70000'],
    ['CPG_HOST', ''],
  ])('%s=%j is a config error: exit 2, named, nothing on stdout', async (name, value) => {
    const ws = await tree({ '.git/': '' });
    for (const flags of [[], ['--port', '7000', '--host', 'h']]) {
      const r = await cli(['config', '--format=json', ws, ...flags], { env: { [name]: value } });
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.stdout).toEqual([]);
      expect(r.stderr.join('\n')).toContain(name);
    }
  });

  it('a config error is not a usage error: one cpg: line, no usage hint', async () => {
    const ws = await tree({ '.git/': '' });
    const r = await cli(['config', '--format=json', ws], { env: { CPG_PORT: 'abc' } });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr).toHaveLength(1);
    expect(r.stderr[0]).toMatch(/^cpg: .*CPG_PORT/);
    expect(r.stderr[0]).not.toMatch(/--help|usage/);
  });

  it.each([
    ['--workspace', ['--workspace', '/flag', '/pos'], { CPG_WORKSPACE: '/env' }, '/flag', 'flag'],
    ['<root>', ['/pos'], { CPG_WORKSPACE: '/env' }, '/pos', 'flag'],
    ['CPG_WORKSPACE', [], { CPG_WORKSPACE: '/env' }, '/env', 'env'],
    ['cwd', [], {}, '/cwd', 'default'],
  ])('root from %s', async (source, args, env, value, layer) => {
    const d = await configJson(args, { env, cwd: '/cwd' });
    expect(leaf(d['body'], 'root')).toEqual({ value, layer, source });
  });

  it('no root from any source is a usage error', async () => {
    const r = await cli(['config']);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr.join('\n')).toMatch(/no workspace root/);
  });
});

describe('cpg config: finding cpg.config.yaml', () => {
  it('in the root', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\ninclude: [src/**]\n' });
    const d = await configJson([ws]);
    expect(leaf(d['body'], 'include')).toEqual({
      value: ['src/**'],
      layer: 'file',
      source: join(ws, FILE),
    });
  });

  it('in the nearest ancestor, without relocating the root', async () => {
    const top = await tree({ '.git/': '', [FILE]: 'version: 1\ninclude: [top]\n', 'a/b/': '' });
    const root = join(top, 'a', 'b');
    const d = await configJson([root]);
    expect(leaf(d['body'], 'root')).toEqual({ value: root, layer: 'flag', source: '<root>' });
    expect(leaf(d['body'], 'include')).toEqual({
      value: ['top'],
      layer: 'file',
      source: join(top, FILE),
    });
  });

  // Post-implementation (sabotage): a search starting at cwd passed every case above.
  it('the search starts at the root, not at cwd', async () => {
    const top = await tree({
      '.git/': '',
      [`cwdside/${FILE}`]: 'version: 1\ninclude: [cwd]\n',
      'rootside/.git/': '',
    });
    const d = await configJson([join(top, 'rootside')], { cwd: join(top, 'cwdside') });
    expect(leaf(d['body'], 'include')).toEqual(builtIn(['**/*']));
  });

  it('the nearest one wins', async () => {
    const top = await tree({
      '.git/': '',
      [FILE]: 'version: 1\ninclude: [outer]\n',
      [`a/${FILE}`]: 'version: 1\ninclude: [inner]\n',
      'a/b/': '',
    });
    const d = await configJson([join(top, 'a', 'b')]);
    expect(leaf(d['body'], 'include')).toEqual({
      value: ['inner'],
      layer: 'file',
      source: join(top, 'a', FILE),
    });
  });

  it.each([
    ['a .git directory', { 'repo/.git/': '' }],
    ['a .git file (a worktree)', { 'repo/.git': 'gitdir: /elsewhere\n' }],
  ])('the search stops at %s', async (_name, git) => {
    const top = await tree({ [FILE]: 'version: 1\ninclude: [above]\n', ...git, 'repo/sub/': '' });
    const d = await configJson([join(top, 'repo', 'sub')]);
    expect(leaf(d['body'], 'include')).toEqual(builtIn(['**/*']));
    expect(JSON.stringify(d['body'])).not.toContain('"layer":"file"');
  });

  it.each([
    ['a .git directory', { 'repo/.git/': '' }],
    ['a .git file', { 'repo/.git': 'gitdir: /elsewhere\n' }],
  ])('the search stops at %s in the root itself', async (_name, git) => {
    const top = await tree({ [FILE]: 'version: 1\ninclude: [above]\n', ...git });
    const d = await configJson([join(top, 'repo')]);
    expect(leaf(d['body'], 'include')).toEqual(builtIn(['**/*']));
  });

  it('consumers.vscode: auto is false at the CLI, which is headless', async () => {
    const ws = await tree({
      '.git/': '',
      [FILE]: 'version: 1\nconsumers: { inspect: true, store: falkor, vscode: auto }\n',
    });
    const d = await configJson([ws]);
    const file = { layer: 'file', source: join(ws, FILE) };
    expect(leaf(d['body'], 'consumers')).toEqual({
      inspect: { value: true, ...file },
      store: { value: 'falkor', ...file },
      vscode: { value: false, ...file },
    });
  });

  // Owner decision 1A (U2c.2): the case it exists for, at the front door.
  it('--inspect over a file setting store: falkor keeps each switch its own provenance', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nconsumers: { store: falkor }\n' });
    const d = await configJson([ws, '--inspect']);
    expect(leaf(d['body'], 'consumers')).toEqual({
      inspect: { value: true, layer: 'flag', source: '--inspect' },
      store: { value: 'falkor', layer: 'file', source: join(ws, FILE) },
      vscode: builtIn(false),
    });
  });

  it('--store beats the file for that switch only', async () => {
    const ws = await tree({
      '.git/': '',
      [FILE]: 'version: 1\nconsumers: { inspect: true, store: falkor }\n',
    });
    const d = await configJson([ws, '--store', 'memory']);
    expect(leaf(d['body'], 'consumers')).toEqual({
      inspect: { value: true, layer: 'file', source: join(ws, FILE) },
      store: { value: 'memory', layer: 'flag', source: '--store' },
      vscode: builtIn(false),
    });
  });

  it('without --inspect the flag layer sets no switch (a boolean flag only switches on)', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nconsumers: { inspect: true }\n' });
    const d = await configJson([ws]);
    expect(leaf(d['body'], 'consumers.inspect')).toEqual({
      value: true,
      layer: 'file',
      source: join(ws, FILE),
    });
  });

  it('no CPG_* env var sets a consumer switch', async () => {
    const ws = await tree({ '.git/': '' });
    const d = await configJson([ws], {
      env: { CPG_STORE: 'falkor', CPG_INSPECT: 'true', CPG_CONSUMERS_STORE: 'falkor' },
    });
    expect(leaf(d['body'], 'consumers')).toEqual({
      inspect: builtIn(false),
      store: builtIn('memory'),
      vscode: builtIn(false),
    });
  });

  it('--config names the file, even when one is nearer; relative to cwd, not the root', async () => {
    const top = await tree({
      '.git/': '',
      [FILE]: 'version: 1\ninclude: [discovered]\n',
      'other/custom.yaml': 'version: 1\ninclude: [named]\n',
    });
    const d = await configJson(['--workspace', top, '--config', 'custom.yaml'], {
      cwd: join(top, 'other'),
    });
    expect(leaf(d['body'], 'include')).toEqual({
      value: ['named'],
      layer: 'file',
      source: join(top, 'other', 'custom.yaml'),
    });
    expect(leaf(d['body'], 'root')).toEqual({ value: top, layer: 'flag', source: '--workspace' });
  });

  it('--config is not bounded by .git', async () => {
    const top = await tree({ 'custom.yaml': 'version: 1\ninclude: [named]\n', 'repo/.git/': '' });
    const d = await configJson([join(top, 'repo'), '--config', join(top, 'custom.yaml')]);
    expect(leaf(d['body'], 'include')).toMatchObject({ value: ['named'], layer: 'file' });
  });

  it('a --config that cannot be read is a config error naming it', async () => {
    const ws = await tree({ '.git/': '' });
    const missing = join(ws, 'nope.yaml');
    const r = await cli(['config', '--format=json', ws, '--config', missing]);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain(missing);
  });

  it('an invalid file is a config error naming the file and the key', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nstore: { falkor: { port: 0 } }\n' });
    const r = await cli(['config', '--format=json', ws]);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain(join(ws, FILE));
    expect(r.stderr.join('\n')).toContain('store.falkor.port');
  });

  it('a file setting languages warns on stderr that it is not applied', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nlanguages: { python: false }\n' });
    const r = await cli(['config', '--format=json', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stderr.join('\n')).toMatch(/warning.*languages/);
    const plain = await tree({ '.git/': '', [FILE]: 'version: 1\n' });
    const quiet = await cli(['config', '--format=json', plain]);
    expect(quiet.stderr.join('\n')).not.toMatch(/warning/);
  });
});

describe('cpg config --format=text', () => {
  it('is the default: one line per key, `key value layer source`, in ResolvedConfig order', async () => {
    const ws = await tree({ '.git/': '' });
    const r = await cli(['config', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout.map((l) => l.split(' ')[0])).toEqual(KEYS);
    expect(r.stdout[0]).toBe(`root ${JSON.stringify(ws)} flag <root>`);
    expect(r.stdout).toContain('store.port 6382 default built-in');
    expect(r.stdout).toContain('consumers.inspect false default built-in');
    expect(r.stdout).toContain('consumers.store "memory" default built-in');
    expect(r.stdout).toContain('consumers.vscode false default built-in');
    // Controller decision 131.
    expect(r.stdout).toContain('resolve.python.sourceRoots "auto" default built-in');
    // Loop 15 decision 696: ty fills by default, in basedpyright's place.
    expect(r.stdout).toContain('resolve.python.basedpyright "off" default built-in');
    expect(r.stdout).toContain('resolve.python.checker "fill" default built-in');
    expect(r.stdout).toContain('resolve.checker.perFileMs 600000 default built-in');
    // BMO-160 1a R1: the range override is auto unless a layer sets a specifier.
    expect(r.stdout).toContain('python.requiresPython "auto" default built-in');
    // L2d (decision 256): the statement tier is on unless a layer turns it off.
    expect(r.stdout).toContain('tiers.cfg true default built-in');
    // L5a: the flow rules' defaults.
    expect(r.stdout).toContain(
      'analyze.rules.unreachable-code.severity "warning" default built-in',
    );
    expect(r.stdout).toContain('analyze.rules.constant-condition.enabled true default built-in');
    expect(r.stdout).toContain('analyze.rules.always-raises.severity "info" default built-in');
    // G1a: centrality's defaults.
    expect(r.stdout).toContain('analyze.rules.centrality.enabled true default built-in');
    expect(r.stdout).toContain('analyze.rules.centrality.top 5 default built-in');
    expect(r.stdout).toContain('analyze.rules.hub.minResolved 0.8 default built-in');
    // G1b: community's defaults.
    expect(r.stdout).toContain('analyze.rules.community.enabled true default built-in');
    expect(r.stdout).toContain('analyze.rules.community.members 5 default built-in');
    expect(r.stdout).toContain('analyze.rules.community.functions true default built-in');
    expect(r.stdout).toContain('analyze.rules.community.foundation 30 default built-in');
    // BMO-226 (U-b): duplicate-definition's defaults.
    expect(r.stdout).toContain('analyze.rules.duplicate-definition.enabled true default built-in');
    expect(r.stdout).toContain(
      'analyze.rules.duplicate-definition.severity "info" default built-in',
    );
    // Loop 13 decision 625: unused-function's defaults.
    expect(r.stdout).toContain('analyze.rules.unused-function.enabled true default built-in');
    expect(r.stdout).toContain('analyze.rules.unused-function.severity "info" default built-in');
    expect(r.stdout).toContain('analyze.rules.unused-function.exported true default built-in');
    // Loop 14 decision 647: complexity's.
    expect(r.stdout).toContain('analyze.rules.complexity.enabled true default built-in');
    expect(r.stdout).toContain('analyze.rules.complexity.severity "info" default built-in');
    expect(r.stdout).toContain('analyze.rules.complexity.maxCognitive 15 default built-in');
    expect(r.stdout).toContain('analyze.rules.complexity.top 25 default built-in');
    // Loop 14 decision 651: cd-depth's.
    expect(r.stdout).toContain('analyze.rules.cd-depth.enabled false default built-in');
    expect(r.stdout).toContain('analyze.rules.cd-depth.severity "info" default built-in');
    expect(r.stdout).toContain('analyze.rules.cd-depth.minHidden 4 default built-in');
    expect(r.stdout).toContain('analyze.rules.cd-depth.minBuried 1 default built-in');
    expect(r.stdout).toContain('analyze.rules.cd-depth.top 25 default built-in');
    const explicit = await cli(['config', '--format=text', ws]);
    expect(explicit.stdout).toEqual(r.stdout);
  });

  it('reports duplicate-definition overrides from cpg.config.yaml with file provenance (BMO-226)', async () => {
    const ws = await tree({
      '.git/': '',
      [FILE]:
        'version: 1\nanalyze:\n  rules:\n    duplicate-definition:\n      enabled: false\n      severity: warning\n',
    });
    const r = await cli(['config', ws]);
    expect(r.code).toBe(EXIT.OK);
    const cfgPath = join(ws, FILE);
    expect(r.stdout).toContain(`analyze.rules.duplicate-definition.enabled false file ${cfgPath}`);
    expect(r.stdout).toContain(
      `analyze.rules.duplicate-definition.severity "warning" file ${cfgPath}`,
    );
  });

  it.each([['json'], ['text']])('--format=%s stdout does not depend on isTty (I-9)', async (f) => {
    const ws = await tree({ '.git/': '' });
    const [tty, pipe] = [
      await cli(['config', `--format=${f}`, ws], { isTty: true }),
      await cli(['config', `--format=${f}`, ws], { isTty: false }),
    ];
    expect([tty.code, pipe.code]).toEqual([EXIT.OK, EXIT.OK]);
    expect(tty.stdout.length).toBeGreaterThan(0);
    expect(tty.stdout).toEqual(pipe.stdout);
  });
});

describe('the loader hands the engine one CpgConfigInput (BMO-38)', () => {
  const FILE_TEXT = [
    'version: 1',
    'include: [src/**]',
    'exclude: ["**/gen/**"]',
    'max_file_size_bytes: 4096',
    'watch: { debounce_ms: 7 }',
    'store: { falkor: { host: fh, port: 7100, graph: fg } }',
    '',
  ].join('\n');

  it('cpg index --dry-run passes the resolved values, provenance dropped', async () => {
    const ws = await tree({ '.git/': '', [FILE]: FILE_TEXT });
    const f = fakeEngine();
    const r = await cli(['index', '--dry-run', ws], { engine: f.engine });
    expect(r.code).toBe(EXIT.OK);
    expect(f.requests).toEqual([
      {
        config: {
          ...plainDefaults(ws),
          include: ['src/**'],
          exclude: [...DEFAULT_EXCLUDES, '**/gen/**'],
          maxFileSizeBytes: 4096,
          store: { host: 'fh', port: 7100, graph: 'fg', mode: 'remote' },
          watch: {
            trailingMs: 7,
            ceilingMs: 500,
            bulkThresholdFiles: 50,
            rescanIntervalMs: 300000,
            cascadeBudgetMs: 1000,
          },
        },
        session: null,
        resumeFrom: null,
      },
    ]);
  });

  it('cpg verify connects to the resolved store and passes the resolved values with strict', async () => {
    const ws = await tree({ '.git/': '', [FILE]: FILE_TEXT });
    const f = fakeEngine();
    const r = await cli(['verify', '--strict', ws], { engine: f.engine, env: { CPG_GRAPH: 'eg' } });
    expect(r.code).toBe(EXIT.OK);
    // index first, then verify (owner decision 2A): both sessions open on the resolved target
    const target = { host: 'fh', port: 7100, graph: 'eg' };
    expect(f.connects).toEqual([target, target]);
    expect(f.requests.map((q) => q.config)).toEqual([
      {
        ...plainDefaults(ws),
        include: ['src/**'],
        exclude: [...DEFAULT_EXCLUDES, '**/gen/**'],
        maxFileSizeBytes: 4096,
        store: { ...target, mode: 'remote' },
        watch: {
          trailingMs: 7,
          ceilingMs: 500,
          bulkThresholdFiles: 50,
          rescanIntervalMs: 300000,
          cascadeBudgetMs: 1000,
        },
      },
    ]);
    expect(f.verifies).toEqual([
      {
        ...plainDefaults(ws),
        include: ['src/**'],
        exclude: [...DEFAULT_EXCLUDES, '**/gen/**'],
        maxFileSizeBytes: 4096,
        store: { host: 'fh', port: 7100, graph: 'eg', mode: 'remote' },
        watch: {
          trailingMs: 7,
          ceilingMs: 500,
          bulkThresholdFiles: 50,
          rescanIntervalMs: 300000,
          cascadeBudgetMs: 1000,
        },
        strict: true,
      },
    ]);
  });

  it('cpg verify --host and --port beat the file', async () => {
    const ws = await tree({ '.git/': '', [FILE]: FILE_TEXT });
    const f = fakeEngine();
    await cli(['verify', ws, '--host', 'h', '--port', '7200'], { engine: f.engine });
    const target = { host: 'h', port: 7200, graph: 'fg' };
    expect(f.connects).toEqual([target, target]);
  });

  it('with no file and no env, cpg verify connects to the built-in store', async () => {
    const ws = await tree({ '.git/': '' });
    const f = fakeEngine();
    await cli(['verify', ws], { engine: f.engine });
    const target = { host: '127.0.0.1', port: 6382, graph: 'cpg' };
    expect(f.connects).toEqual([target, target]);
    expect(f.verifies).toEqual([{ ...plainDefaults(ws), strict: false }]);
  });

  it.each([
    ['verify', ['verify']],
    ['index --dry-run', ['index', '--dry-run']],
    ['index', ['index']],
  ])('%s: a config error exits 2 before any engine call (I-12)', async (_name, argv) => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nincludes: [typo]\n' });
    for (const env of [{}, { CPG_PORT: 'abc' }]) {
      const f = fakeEngine();
      const configs: EngineConfig[] = [];
      const bad = Object.keys(env).length > 0 ? await tree({ '.git/': '' }) : ws;
      const r = await cli([...argv, bad], { engine: f.engine, env, configs });
      expect(r.code).toBe(EXIT.USAGE);
      expect([f.connects, f.requests, f.verifies]).toEqual([[], [], []]);
      // round two (review b3): no engine is even built
      expect(configs).toEqual([]);
    }
  });

  // round two (review b2): the walk scope and the loader warnings reach index without --dry-run
  it('cpg index without --dry-run passes the same resolved values, and the loader warnings', async () => {
    const ws = await tree({
      '.git/': '',
      [FILE]: `${FILE_TEXT}languages: { python: false }\n`,
    });
    const f = fakeEngine();
    const r = await cli(['index', ws], { engine: f.engine });
    expect(r.code).toBe(EXIT.OK);
    expect(f.requests.map((q) => q.config)).toEqual([
      {
        ...plainDefaults(ws),
        include: ['src/**'],
        exclude: [...DEFAULT_EXCLUDES, '**/gen/**'],
        maxFileSizeBytes: 4096,
        store: { host: 'fh', port: 7100, graph: 'fg', mode: 'remote' },
        watch: {
          trailingMs: 7,
          ceilingMs: 500,
          bulkThresholdFiles: 50,
          rescanIntervalMs: 300000,
          cascadeBudgetMs: 1000,
        },
      },
    ]);
    expect(f.requests[0]?.session).not.toBeNull();
    expect(f.connects).toEqual([{ host: 'fh', port: 7100, graph: 'fg' }]);
    expect(r.stderr.join('\n')).toMatch(/warning.*languages/);
  });

  // L2d (controller decision 256): the file's tier switch is shown with its provenance, builds the
  // engine (EngineConfig.tiers: extraction and the FalkorDB bootstrap read the one value) and travels in
  // the walk's CpgConfigInput like every other key.
  it('a file turning the statement tier off: cpg config shows it; the engine and the index get it', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\ntiers: { cfg: false }\n' });
    const shown = await cli(['config', ws]);
    expect(shown.code).toBe(EXIT.OK);
    expect(shown.stdout).toContain(`tiers.cfg false file ${join(ws, FILE)}`);
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const r = await cli(['index', ws], { engine: f.engine, configs });
    expect(r.code).toBe(EXIT.OK);
    expect(configs.map((c) => c.tiers)).toEqual([{ cfg: false }]);
    expect(f.requests.map((q) => q.config)).toEqual([
      { ...plainDefaults(ws), tiers: { cfg: false } },
    ]);
  });

  it('--config reaches cpg index --dry-run', async () => {
    const ws = await tree({ '.git/': '', 'c.yaml': 'version: 1\ninclude: [named/**]\n' });
    const f = fakeEngine();
    await cli(['index', '--dry-run', ws, '--config', join(ws, 'c.yaml')], { engine: f.engine });
    expect(f.requests[0]?.config.include).toEqual(['named/**']);
  });

  it('--config reaches cpg verify', async () => {
    const ws = await tree({ '.git/': '', 'c.yaml': 'version: 1\ninclude: [named/**]\n' });
    const f = fakeEngine();
    await cli(['verify', ws, '--config', join(ws, 'c.yaml')], { engine: f.engine });
    expect(f.verifies[0]?.include).toEqual(['named/**']);
  });

  // query is built since U5 (query-verb.test.ts): it loads the config like every store verb, so a
  // config error exits 2 before any engine call (I-12).
  it('query: a config error exits 2 before any engine call (I-12)', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nincludes: [typo]\n' });
    for (const env of [{}, { CPG_PORT: 'abc' }]) {
      const f = fakeEngine();
      const configs: EngineConfig[] = [];
      const bad = Object.keys(env).length > 0 ? await tree({ '.git/': '' }) : ws;
      const r = await cli(['query', 'RETURN 1', '--workspace', bad], {
        engine: f.engine,
        env,
        configs,
      });
      expect(r.code).toBe(EXIT.USAGE);
      expect([f.connects, f.requests, f.verifies]).toEqual([[], [], []]);
      expect(configs).toEqual([]);
    }
  });

  it('the loader warnings reach stderr for index --dry-run too', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nlanguages: { python: false }\n' });
    const f = fakeEngine();
    const r = await cli(['index', '--dry-run', ws], { engine: f.engine });
    expect(r.code).toBe(EXIT.OK);
    expect(r.stderr.join('\n')).toMatch(/warning.*languages/);
  });
});

// BMO-222 (owner decision 371) and BMO-91 (decision 383): the repository indexes itself without its
// fixtures or its VS Code host tests. A file `exclude` is added to the built-in excludes (BMO-91), so
// the root cpg.config.yaml names only its own two entries instead of restating the built-ins. Its
// resolved exclude is EXACTLY the built-in excludes plus fixtures/** and apps/vscode/host-tests/**,
// read here from DEFAULT_EXCLUDES, never a copy. Exclude globs are root-relative, so an in-place run
// on a fixture finds the same file and walks as the built-in list would.
const REPO = resolve(__dirname, '../../..');
const sortedStrings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).toSorted() : []);
const SELF_EXCLUDES = sortedStrings([
  ...DEFAULT_EXCLUDES,
  'fixtures/**',
  'apps/vscode/host-tests/**',
]);

describe("the repository's own cpg.config.yaml (BMO-222)", () => {
  it('cpg config on the repo takes exclude from the root file', async () => {
    const body = (await configJson([REPO]))['body'];
    expect([leaf(body, 'exclude.layer'), leaf(body, 'exclude.source')]).toEqual([
      'file',
      join(REPO, FILE),
    ]);
  });

  it("the file's exclude is the built-in excludes plus fixtures/** and host-tests/**, exactly", async () => {
    const body = (await configJson([REPO]))['body'];
    expect(sortedStrings(leaf(body, 'exclude.value'))).toEqual(SELF_EXCLUDES);
  });

  it('an in-place run on a fixture finds the root file and keeps the built-in excludes', async () => {
    const ladder = join(REPO, 'fixtures', 'ladder');
    const body = (await configJson([ladder]))['body'];
    expect(leaf(body, 'exclude.source')).toBe(join(REPO, FILE));
    expect(leaf(body, 'root.value')).toBe(ladder);
    expect(sortedStrings(leaf(body, 'exclude.value'))).toEqual(SELF_EXCLUDES);
  });

  // BMO-91: the repository's own cpg.config.yaml names only its two entries, not the built-ins.
  it('parseConfigFile of the root file has exclude of only fixtures/** and apps/vscode/host-tests/** (BMO-91)', async () => {
    const file = join(REPO, FILE);
    const parsed = parseConfigFile(await readFile(file, 'utf8'), file);
    expect(parsed.exclude).toEqual(['fixtures/**', 'apps/vscode/host-tests/**']);
  });

  // BMO-91: the root file's comments say its entries are added to the built-in excludes, not restated.
  it('the file says its entries are added to the built-in excludes, not restated (BMO-91)', async () => {
    const text = await readFile(join(REPO, FILE), 'utf8');
    const comment = text
      .split('\n')
      .filter((line) => line.trimStart().startsWith('#'))
      .join(' ');
    expect(comment).toMatch(/added to the built-in excludes/i);
    expect(comment).not.toMatch(/restate/i);
  });
});

describe('cpg config: exclude adds to DEFAULT_EXCLUDES and stays root-relative (BMO-91)', () => {
  // BMO-91: the resolved exclude is DEFAULT_EXCLUDES followed by the file's entries, layer file.
  it('appends a file exclude to DEFAULT_EXCLUDES with layer file and the file source (BMO-91)', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nexclude: ["**/gen/**"]\n' });
    const body = (await configJson([ws]))['body'];
    expect(leaf(body, 'exclude')).toEqual({
      value: [...DEFAULT_EXCLUDES, '**/gen/**'],
      layer: 'file',
      source: join(ws, FILE),
    });
  });

  // BMO-91: an empty file exclude keeps every built-in, with the file's provenance.
  it('exclude: [] resolves to DEFAULT_EXCLUDES with layer file and the file source (BMO-91)', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\nexclude: []\n' });
    const body = (await configJson([ws]))['body'];
    expect(leaf(body, 'exclude')).toEqual({
      value: [...DEFAULT_EXCLUDES],
      layer: 'file',
      source: join(ws, FILE),
    });
  });

  // BMO-91: a file with no exclude leaves the built-in list, built in.
  it('a file with no exclude leaves DEFAULT_EXCLUDES with layer default and source built-in (BMO-91)', async () => {
    const ws = await tree({ '.git/': '', [FILE]: 'version: 1\n' });
    const body = (await configJson([ws]))['body'];
    expect(leaf(body, 'exclude')).toEqual(builtIn([...DEFAULT_EXCLUDES]));
  });

  // BMO-91: a walk under a file exclude still leaves the built-in excludes out.
  it('a walk under a file exclude still leaves the built-in excludes out (BMO-91)', async () => {
    const ws = await tree({
      '.git/': '',
      [FILE]: 'version: 1\nexclude: [gen/**]\n',
      'src/a.ts': '',
      'gen/b.ts': '',
      'src/a.test.ts': '',
      'node_modules/p/i.js': '',
      'dist/o.js': '',
      '.cpg/state.ts': '',
      'host-tests/h.ts': '',
    });
    const body = (await configJson([ws]))['body'];
    const walked = await walkWorkspace({
      root: ws,
      languageOf: () => undefined,
      include: strings(leaf(body, 'include.value')),
      exclude: strings(leaf(body, 'exclude.value')),
    });
    expect(walked.files.map((f) => f.path).toSorted()).toEqual(['cpg.config.yaml', 'src/a.ts']);
  });

  // BMO-91: patterns match paths relative to the workspace root, even from an ancestor file.
  it.each<[string, string, readonly string[]]>([
    ['exclude', '/gen/**', ['src/a.ts']],
    ['exclude', '/apps/web/gen/**', ['gen/b.ts', 'src/a.ts']],
    ['include', 'apps/**', []],
  ])(
    'ancestor file %s: [%s] matches paths relative to root apps/web (BMO-91)',
    async (key, pattern, expected) => {
      const repo = await tree({
        '.git/': '',
        [FILE]: `version: 1\n${key}: [${pattern}]\n`,
        'apps/web/src/a.ts': '',
        'apps/web/gen/b.ts': '',
      });
      const web = join(repo, 'apps', 'web');
      const body = (await configJson([web]))['body'];
      expect(leaf(body, 'root.value')).toBe(web);
      expect(leaf(body, `${key}.source`)).toBe(join(repo, FILE));
      expect(strings(leaf(body, `${key}.value`))).toContain(pattern);
      const walked = await walkWorkspace({
        root: web,
        languageOf: () => undefined,
        include: strings(leaf(body, 'include.value')),
        exclude: strings(leaf(body, 'exclude.value')),
      });
      expect(walked.files.map((f) => f.path).toSorted()).toEqual(expected);
    },
  );
});
