// resolveConfig, from BMO-38 ("pure; layers flag > env (CPG_*) > file > manifest (slot reserved,
// empty) > default; every key carries {value, layer, source}") and C-CLI (Provenanced, ResolvedConfig,
// I-25). Expected defaults come from the sources, never from the code:
//   - 03-architecture §9 sketch: watch 100/500/50, store.falkor 127.0.0.1:6382 graph cpg,
//     resolve 900/250, consumers.inspect false; C-WATCH trailingMs 100 / ceilingMs 500;
//     C-RESOLVE ResolveBudget perSiteMs 250 / perFileMs 900 (owner decision 3B, 2026-11-29: was
//     500); C-CLI DEFAULT_STORE_PORT 6382 (I-16).
//   - 2026-12-22 (owner): basedpyright fill by default (was off); the checkers' own index budget
//     resolve.checker.perSiteMs 30000 / perFileMs 600000 (a checker is never asked on a save).
//   - include: the sketch's "." (the whole root), spelled `**/*` in the walker's glob dialect;
//     exclude and the 2 MiB size cap are the walker's defaults (U2a.2a).
//   - consumers.store memory (falkor is U5), vscode false (the CLI is headless), store mode remote
//     (the sketch's first alternative; the archive's defineCpgDevFalkorConfig).
//   - queryTimeoutMs 30000: FalkorDB's default query timeout (03-architecture §11, M-FALKOR-timeout).
// Owner decision 1A (2026-11-22, U2c.2): each consumer switch is its own key with its own provenance
// (consumers.inspect / consumers.store / consumers.vscode); the whole-object key is gone.
// U6d.2 (BMO-145 acceptance 2, controller decision 157b): `analyze.rules.<id>.<key>`, one key per
// AnalyzeConfig leaf, so a layer's partial override merges per leaf onto the defaults. The defaults
// are decision 149's proposals with the owner's severity for size (decisions.tsv 2026-11-29,
// analyze severity option B): import-cycle on/warning, hub on/info top 10 minCount 5,
// unresolved-import on/warning, size on/info 7/30/50. Thresholds are positive integers; hub's
// top and minCount are integers >= 0.
// L5a (U11.6.1 part 1): six more keys, `analyze.rules.<id>.enabled|severity` for the flow rules, in
// ResolvedConfig order after size's (types.ts ANALYZE_DEFAULTS, resolve.ts): unreachable-code
// on/warning, constant-condition on/warning, always-raises on/info.
// G1a (BMO-215, controller decision 355d Q5, Q6): three more, `analyze.rules.centrality.enabled|severity|top`
// after always-raises's (types.ts ANALYZE_DEFAULTS): on/info, top 5, top an integer >= 0 as hub's is.
// G1b (BMO-216, controller decision 355f Q1, Q3): five more, `analyze.rules.community.enabled|severity|top|
// members|functions` after centrality's: on/info, top 5, members 5, functions true; top an integer >= 0,
// members an integer >= 1, functions a boolean (types.ts CommunitySettings).
// ND-17 (U7): four more, `analyze.rules.undeclared-dependency|unused-dependency.enabled|severity` after
// community's: undeclared on/warning, unused on/info.
// BMO-226 (U-b): two more, `analyze.rules.duplicate-definition.enabled|severity` after unused-dependency's:
// on/info.
// Loop 13 decision 625: two more, `analyze.rules.unused-function.enabled|severity`: on/info. Loop 14 decision
// 655: `exported` after them, on.
// Loop 14 decision 647: four more, `analyze.rules.complexity.enabled|severity|maxCognitive|top`:
// on/info/15/25.
// Loop 14 decision 651: five more, `analyze.rules.cd-depth.enabled|severity|minHidden|minBuried|top`, last:
// on/info/4/0/25.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigLayer, ConfigLayerInput } from '../port';
import { DEFAULT_EXCLUDES } from '../walker/defaults';
import { CHECKER_SWITCH, ConfigError, resolveConfig, toCpgConfigInput } from './resolve';

const at = (
  layer: ConfigLayer,
  source: string,
  values: Record<string, unknown>,
): ConfigLayerInput => ({ layer, source, values });
const CWD = at('default', 'cwd', { root: '/w' });
const builtIn = <T>(value: T) => ({ value, layer: 'default', source: 'built-in' });
const f = <T>(value: T) => ({ value, layer: 'file', source: 'F' });

/** The layers in contract order, written out (not imported from the code under test). */
const ORDER: readonly ConfigLayer[] = ['flag', 'env', 'file', 'manifest', 'default'];
const PAIRS = ORDER.flatMap((hi, i) => ORDER.slice(i + 1).map((lo) => [hi, lo] as const));

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error('expected a ConfigError, nothing was thrown');
}

/** The value at a dotted ResolvedConfig path. */
function leaf(r: unknown, key: string): unknown {
  let v: unknown = r;
  for (const k of key.split('.')) {
    v = typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined;
  }
  return v;
}

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('resolveConfig: built-in defaults', () => {
  it('every key but root comes from the built-in default layer, with the spec values', () => {
    expect(resolveConfig([CWD])).toEqual({
      root: { value: '/w', layer: 'default', source: 'cwd' },
      include: builtIn(['**/*']),
      exclude: builtIn([...DEFAULT_EXCLUDES]),
      maxFileSizeBytes: builtIn(2 * 1024 * 1024),
      // L2d (decision 256): the statement tier is on unless a layer turns it off.
      tiers: { cfg: builtIn(true) },
      consumers: {
        inspect: builtIn(false),
        store: builtIn('memory'),
        vscode: builtIn(false),
      },
      store: {
        host: builtIn('127.0.0.1'),
        port: builtIn(6382),
        graph: builtIn('cpg'),
        mode: builtIn('remote'),
      },
      queryTimeoutMs: builtIn(30000),
      // Controller decision 131: python-path's source roots default to auto.
      resolve: {
        perFileMs: builtIn(900),
        perSiteMs: builtIn(250),
        checker: { perFileMs: builtIn(600000), perSiteMs: builtIn(30000) },
        // Loop 15 decision 696: ty fills by default, and basedpyright is off unless a layer turns it on.
        python: {
          sourceRoots: builtIn('auto'),
          basedpyright: builtIn('off'),
          checker: builtIn('fill'),
        },
        // U9.1.3 (controller decision 542): the TypeScript checker is off unless a layer turns it on.
        typescript: { checker: builtIn('off') },
      },
      // BMO-160 1a R1: the Python range override is auto (each pyproject.toml governs).
      python: { requiresPython: builtIn('auto') },
      watch: {
        trailingMs: builtIn(100),
        ceilingMs: builtIn(500),
        bulkThresholdFiles: builtIn(50),
        // Sprint 25 (controller decision 78): five minutes.
        rescanIntervalMs: builtIn(300000),
        // Sprint 89b (controller decision 264): one second from the batch settling.
        cascadeBudgetMs: builtIn(1000),
      },
      analyze: {
        rules: {
          'import-cycle': { enabled: builtIn(true), severity: builtIn('warning') },
          hub: {
            enabled: builtIn(true),
            severity: builtIn('info'),
            top: builtIn(10),
            minCount: builtIn(5),
            minResolved: builtIn(0.8),
          },
          'unresolved-import': { enabled: builtIn(true), severity: builtIn('warning') },
          size: {
            enabled: builtIn(true),
            severity: builtIn('info'),
            maxParams: builtIn(7),
            maxClassMembers: builtIn(30),
            maxModuleDeclarations: builtIn(50),
          },
          'unreachable-code': { enabled: builtIn(true), severity: builtIn('warning') },
          'constant-condition': { enabled: builtIn(true), severity: builtIn('warning') },
          'always-raises': { enabled: builtIn(true), severity: builtIn('info') },
          centrality: {
            enabled: builtIn(true),
            severity: builtIn('info'),
            top: builtIn(5),
            minResolved: builtIn(0.8),
          },
          community: {
            enabled: builtIn(true),
            severity: builtIn('info'),
            top: builtIn(5),
            members: builtIn(5),
            functions: builtIn(true),
            foundation: builtIn(30),
          },
          'undeclared-dependency': { enabled: builtIn(true), severity: builtIn('warning') },
          'unused-dependency': { enabled: builtIn(true), severity: builtIn('info') },
          'duplicate-definition': { enabled: builtIn(true), severity: builtIn('info') },
          'unused-function': {
            enabled: builtIn(true),
            severity: builtIn('info'),
            exported: builtIn(true),
          },
          complexity: {
            enabled: builtIn(true),
            severity: builtIn('info'),
            maxCognitive: builtIn(15),
            top: builtIn(25),
          },
          'cd-depth': {
            enabled: builtIn(false),
            severity: builtIn('info'),
            minHidden: builtIn(4),
            minBuried: builtIn(1),
            top: builtIn(25),
          },
        },
      },
    });
  });

  it('root has no built-in default: no layer setting it is a ConfigError on root', () => {
    const e = configError(() => resolveConfig([at('env', 'CPG_HOST', { 'store.host': 'h' })]));
    expect(e.key).toBe('root');
  });

  it('a manifest layer with no values (the reserved slot) changes nothing', () => {
    expect(resolveConfig([CWD, at('manifest', 'manifests', {})])).toEqual(resolveConfig([CWD]));
  });
});

describe('resolveConfig: precedence flag > env > file > manifest > default', () => {
  it.each(PAIRS)('%s beats %s, in either array order', (hi, lo) => {
    const high = at(hi, `src-${hi}`, { 'store.host': `host-${hi}` });
    const low = at(lo, `src-${lo}`, { 'store.host': `host-${lo}` });
    for (const layers of [
      [CWD, high, low],
      [low, high, CWD],
    ]) {
      expect(resolveConfig(layers).store.host).toEqual({
        value: `host-${hi}`,
        layer: hi,
        source: `src-${hi}`,
      });
    }
  });

  it('within one layer the earlier entry wins (--workspace before the positional)', () => {
    const r = resolveConfig([
      at('flag', '--workspace', { root: '/flag' }),
      at('flag', '<root>', { root: '/pos' }),
      at('env', 'CPG_WORKSPACE', { root: '/env' }),
      CWD,
    ]);
    expect(r.root).toEqual({ value: '/flag', layer: 'flag', source: '--workspace' });
  });

  it('a caller default-layer entry beats the built-in default', () => {
    const r = resolveConfig([CWD, at('default', 'host-default', { 'store.graph': 'g' })]);
    expect(r.store.graph).toEqual({ value: 'g', layer: 'default', source: 'host-default' });
  });

  it('keys resolve independently, each with its own provenance', () => {
    const r = resolveConfig([
      CWD,
      at('file', '/r/cpg.config.yaml', {
        'store.host': 'fh',
        'store.port': 7001,
        include: ['src'],
      }),
      at('flag', '--host', { 'store.host': 'flagged' }),
      at('env', 'CPG_PORT', { 'store.port': 7002 }),
    ]);
    expect(r.store.host).toEqual({ value: 'flagged', layer: 'flag', source: '--host' });
    expect(r.store.port).toEqual({ value: 7002, layer: 'env', source: 'CPG_PORT' });
    expect(r.store.graph).toEqual(builtIn('cpg'));
    expect(r.include).toEqual({ value: ['src'], layer: 'file', source: '/r/cpg.config.yaml' });
    expect(r.exclude).toEqual(builtIn([...DEFAULT_EXCLUDES]));
  });

  it('an undefined value is unset: the key falls through to the next layer', () => {
    const r = resolveConfig([
      CWD,
      at('flag', '--host', { 'store.host': undefined }),
      at('env', 'CPG_HOST', { 'store.host': 'e' }),
    ]);
    expect(r.store.host).toEqual({ value: 'e', layer: 'env', source: 'CPG_HOST' });
  });

  it('every ResolvedConfig key can be set from a layer', () => {
    const values = {
      root: '/r',
      include: ['a/**'],
      exclude: ['b/**'],
      maxFileSizeBytes: 10,
      'tiers.cfg': false,
      'consumers.inspect': true,
      'consumers.store': 'falkor',
      'consumers.vscode': true,
      'store.host': 'h',
      'store.port': 1,
      'store.graph': 'g',
      'store.mode': 'docker',
      queryTimeoutMs: 11,
      'resolve.perFileMs': 12,
      'resolve.perSiteMs': 13,
      'resolve.checker.perFileMs': 21,
      'resolve.checker.perSiteMs': 22,
      'resolve.python.sourceRoots': ['a/src', 'b'],
      'resolve.python.basedpyright': 'auto',
      'resolve.python.checker': 'fill',
      'resolve.typescript.checker': 'fill',
      // BMO-160 1a R1: 'auto' from a layer (a specifier's check is the python.requiresPython block's).
      'python.requiresPython': 'auto',
      'watch.trailingMs': 14,
      'watch.ceilingMs': 15,
      'watch.bulkThresholdFiles': 16,
      'watch.rescanIntervalMs': 17,
      'watch.cascadeBudgetMs': 23,
      'analyze.rules.import-cycle.enabled': false,
      'analyze.rules.import-cycle.severity': 'error',
      'analyze.rules.hub.enabled': false,
      'analyze.rules.hub.severity': 'warning',
      'analyze.rules.hub.top': 18,
      'analyze.rules.hub.minCount': 19,
      'analyze.rules.hub.minResolved': 0.25,
      'analyze.rules.unresolved-import.enabled': false,
      'analyze.rules.unresolved-import.severity': 'info',
      'analyze.rules.size.enabled': false,
      'analyze.rules.size.severity': 'error',
      'analyze.rules.size.maxParams': 20,
      'analyze.rules.size.maxClassMembers': 21,
      'analyze.rules.size.maxModuleDeclarations': 22,
      'analyze.rules.unreachable-code.enabled': false,
      'analyze.rules.unreachable-code.severity': 'info',
      'analyze.rules.constant-condition.enabled': false,
      'analyze.rules.constant-condition.severity': 'error',
      'analyze.rules.always-raises.enabled': false,
      'analyze.rules.always-raises.severity': 'warning',
      'analyze.rules.centrality.enabled': false,
      'analyze.rules.centrality.severity': 'error',
      'analyze.rules.centrality.top': 24,
      'analyze.rules.centrality.minResolved': 0.75,
      'analyze.rules.community.enabled': false,
      'analyze.rules.community.severity': 'warning',
      'analyze.rules.community.top': 7,
      'analyze.rules.community.members': 3,
      'analyze.rules.community.functions': false,
      // BMO-225: distinct from every other value here (members already uses 3).
      'analyze.rules.community.foundation': 25,
      'analyze.rules.undeclared-dependency.enabled': false,
      'analyze.rules.undeclared-dependency.severity': 'error',
      'analyze.rules.unused-dependency.enabled': false,
      'analyze.rules.unused-dependency.severity': 'warning',
      'analyze.rules.duplicate-definition.enabled': false,
      'analyze.rules.duplicate-definition.severity': 'error',
      'analyze.rules.unused-function.enabled': false,
      'analyze.rules.unused-function.severity': 'warning',
      'analyze.rules.unused-function.exported': false,
      'analyze.rules.complexity.enabled': false,
      'analyze.rules.complexity.severity': 'error',
      'analyze.rules.complexity.maxCognitive': 21,
      'analyze.rules.complexity.top': 22,
      'analyze.rules.cd-depth.enabled': false,
      'analyze.rules.cd-depth.severity': 'warning',
      'analyze.rules.cd-depth.minHidden': 23,
      'analyze.rules.cd-depth.minBuried': 24,
      'analyze.rules.cd-depth.top': 26,
    };
    expect(resolveConfig([at('file', 'F', values)])).toEqual({
      root: f('/r'),
      include: f(['a/**']),
      exclude: f(['b/**']),
      maxFileSizeBytes: f(10),
      tiers: { cfg: f(false) },
      consumers: { inspect: f(true), store: f('falkor'), vscode: f(true) },
      store: { host: f('h'), port: f(1), graph: f('g'), mode: f('docker') },
      queryTimeoutMs: f(11),
      resolve: {
        perFileMs: f(12),
        perSiteMs: f(13),
        checker: { perFileMs: f(21), perSiteMs: f(22) },
        python: {
          sourceRoots: f(['a/src', 'b']),
          basedpyright: f('auto'),
          checker: f('fill'),
        },
        typescript: { checker: f('fill') },
      },
      python: { requiresPython: f('auto') },
      watch: {
        trailingMs: f(14),
        ceilingMs: f(15),
        bulkThresholdFiles: f(16),
        rescanIntervalMs: f(17),
        cascadeBudgetMs: f(23),
      },
      analyze: {
        rules: {
          'import-cycle': { enabled: f(false), severity: f('error') },
          hub: {
            enabled: f(false),
            severity: f('warning'),
            top: f(18),
            minCount: f(19),
            minResolved: f(0.25),
          },
          'unresolved-import': { enabled: f(false), severity: f('info') },
          size: {
            enabled: f(false),
            severity: f('error'),
            maxParams: f(20),
            maxClassMembers: f(21),
            maxModuleDeclarations: f(22),
          },
          'unreachable-code': { enabled: f(false), severity: f('info') },
          'constant-condition': { enabled: f(false), severity: f('error') },
          'always-raises': { enabled: f(false), severity: f('warning') },
          centrality: {
            enabled: f(false),
            severity: f('error'),
            top: f(24),
            minResolved: f(0.75),
          },
          community: {
            enabled: f(false),
            severity: f('warning'),
            top: f(7),
            members: f(3),
            functions: f(false),
            foundation: f(25),
          },
          'undeclared-dependency': { enabled: f(false), severity: f('error') },
          'unused-dependency': { enabled: f(false), severity: f('warning') },
          'duplicate-definition': { enabled: f(false), severity: f('error') },
          'unused-function': { enabled: f(false), severity: f('warning'), exported: f(false) },
          complexity: {
            enabled: f(false),
            severity: f('error'),
            maxCognitive: f(21),
            top: f(22),
          },
          'cd-depth': {
            enabled: f(false),
            severity: f('warning'),
            minHidden: f(23),
            minBuried: f(24),
            top: f(26),
          },
        },
      },
    });
  });

  // Decision 157b: a partial override merges per rule onto the defaults, each leaf with its own
  // provenance, and a higher layer wins only the leaves it sets.
  it('an analyze override sets only its leaves; the rest keep the defaults', () => {
    const r = resolveConfig([
      CWD,
      at('file', 'F', {
        'analyze.rules.hub.top': 3,
        'analyze.rules.hub.minCount': 6,
        // Loop 14 decision 657: hub's floor from the file, centrality's from a flag.
        'analyze.rules.hub.minResolved': 0.5,
        'analyze.rules.size.enabled': false,
        // L5a: a flow rule's leaf from the file, another's from a flag.
        'analyze.rules.always-raises.severity': 'warning',
        'analyze.rules.unreachable-code.enabled': false,
        // G1a: centrality's top from the file, its severity from a flag.
        'analyze.rules.centrality.top': 2,
        // G1b: community's members from the file, functions from a flag.
        'analyze.rules.community.members': 2,
        // ND-17 (U7): unused-dependency's severity from the file.
        'analyze.rules.unused-dependency.severity': 'warning',
        // BMO-226 (U-b): duplicate-definition's severity from the file.
        'analyze.rules.duplicate-definition.severity': 'warning',
        'analyze.rules.unused-function.severity': 'error',
        'analyze.rules.unused-function.exported': false,
        'analyze.rules.complexity.maxCognitive': 20,
        'analyze.rules.complexity.top': 5,
        'analyze.rules.cd-depth.minHidden': 6,
        'analyze.rules.cd-depth.minBuried': 2,
      }),
      at('flag', 'X', {
        'analyze.rules.unused-function.enabled': false,
        'analyze.rules.complexity.top': 0,
        'analyze.rules.cd-depth.minBuried': 0,
        'analyze.rules.centrality.severity': 'warning',
        'analyze.rules.centrality.minResolved': 0,
        'analyze.rules.community.functions': false,
        'analyze.rules.hub.top': 4,
        'analyze.rules.size.maxParams': 9,
        'analyze.rules.unreachable-code.enabled': true,
        'analyze.rules.constant-condition.severity': 'error',
      }),
    ]);
    expect(leaf(r, 'analyze.rules')).toEqual({
      'import-cycle': { enabled: builtIn(true), severity: builtIn('warning') },
      hub: {
        enabled: builtIn(true),
        severity: builtIn('info'),
        top: { value: 4, layer: 'flag', source: 'X' },
        minCount: f(6),
        minResolved: f(0.5),
      },
      'unresolved-import': { enabled: builtIn(true), severity: builtIn('warning') },
      size: {
        enabled: f(false),
        severity: builtIn('info'),
        maxParams: { value: 9, layer: 'flag', source: 'X' },
        maxClassMembers: builtIn(30),
        maxModuleDeclarations: builtIn(50),
      },
      'unreachable-code': {
        enabled: { value: true, layer: 'flag', source: 'X' },
        severity: builtIn('warning'),
      },
      'constant-condition': {
        enabled: builtIn(true),
        severity: { value: 'error', layer: 'flag', source: 'X' },
      },
      'always-raises': { enabled: builtIn(true), severity: f('warning') },
      centrality: {
        enabled: builtIn(true),
        severity: { value: 'warning', layer: 'flag', source: 'X' },
        top: f(2),
        minResolved: { value: 0, layer: 'flag', source: 'X' },
      },
      community: {
        enabled: builtIn(true),
        severity: builtIn('info'),
        top: builtIn(5),
        members: f(2),
        functions: { value: false, layer: 'flag', source: 'X' },
        foundation: builtIn(30),
      },
      'undeclared-dependency': { enabled: builtIn(true), severity: builtIn('warning') },
      'unused-dependency': { enabled: builtIn(true), severity: f('warning') },
      'duplicate-definition': { enabled: builtIn(true), severity: f('warning') },
      'unused-function': {
        enabled: { value: false, layer: 'flag', source: 'X' },
        severity: f('error'),
        exported: f(false),
      },
      complexity: {
        enabled: builtIn(true),
        severity: builtIn('info'),
        maxCognitive: f(20),
        top: { value: 0, layer: 'flag', source: 'X' },
      },
      'cd-depth': {
        enabled: builtIn(false),
        severity: builtIn('info'),
        minHidden: f(6),
        minBuried: { value: 0, layer: 'flag', source: 'X' },
        top: builtIn(25),
      },
    });
  });
});

describe('resolveConfig: validation (a failure is never swallowed)', () => {
  it('an unknown key is a ConfigError naming the key, layer and source', () => {
    const e = configError(() => resolveConfig([CWD, at('env', 'CPG_X', { 'store.hots': 'h' })]));
    expect([e.key, e.layer, e.source]).toEqual(['store.hots', 'env', 'CPG_X']);
  });

  it.each([
    ['root', ''],
    ['root', 7],
    ['include', 'src'],
    ['include', [1]],
    ['exclude', ['']],
    ['maxFileSizeBytes', 0],
    ['maxFileSizeBytes', 1.5],
    ['maxFileSizeBytes', '10'],
    ['consumers.inspect', 'yes'],
    ['consumers.inspect', 1],
    // L2d (decision 256): a boolean, nothing else.
    ['tiers.cfg', 'false'],
    ['tiers.cfg', 0],
    ['tiers.cfg', null],
    ['consumers.store', 'memory | falkor'],
    ['consumers.store', 'none'],
    ['consumers.vscode', 'auto'],
    ['store.host', ''],
    ['store.port', 0],
    ['store.port', 65536],
    ['store.port', '6382'],
    ['store.port', 1.5],
    ['store.graph', ''],
    ['store.mode', 'remote | docker'],
    ['queryTimeoutMs', -1],
    ['queryTimeoutMs', 0],
    ['resolve.perFileMs', 0],
    ['resolve.perSiteMs', 2.5],
    ['resolve.checker.perFileMs', 0],
    ['resolve.checker.perSiteMs', 2.5],
    // Decision 131: 'auto' or a list of root-relative directories (WorkspacePaths other than '.').
    ['resolve.python.sourceRoots', 'manual'],
    ['resolve.python.sourceRoots', 'src'],
    ['resolve.python.sourceRoots', [1]],
    ['resolve.python.sourceRoots', ['./src']],
    ['resolve.python.sourceRoots', ['/abs/src']],
    ['resolve.python.sourceRoots', ['a/../src']],
    ['resolve.python.sourceRoots', ['src/']],
    ['resolve.python.sourceRoots', ['.']],
    ['resolve.python.sourceRoots', ['']],
    ['resolve.python.sourceRoots', ['src', 'a//b']],
    // Sprint 91a (decision 301): off or auto, nothing else.
    ['resolve.python.basedpyright', 'on'],
    ['resolve.python.basedpyright', true],
    ['resolve.python.basedpyright', ''],
    ['resolve.python.basedpyright', null],
    // Loop 15 decision 676: off or fill, nothing else (no auto).
    ['resolve.python.checker', 'auto'],
    ['resolve.python.checker', 'on'],
    ['resolve.python.checker', true],
    // U9.1.3 (decision 542): off or fill, nothing else (no auto).
    ['resolve.typescript.checker', 'auto'],
    ['resolve.typescript.checker', 'on'],
    ['resolve.typescript.checker', true],
    ['resolve.typescript.checker', null],
    ['watch.trailingMs', 0],
    ['watch.ceilingMs', null],
    ['watch.bulkThresholdFiles', 0],
    // Sprint 25 (decision 78): 0 turns the crawl off; otherwise a positive integer.
    ['watch.rescanIntervalMs', -1],
    ['watch.rescanIntervalMs', 1.5],
    ['watch.rescanIntervalMs', '300000'],
    // Decision 264: 0 marks every cascade file stale; otherwise a positive integer.
    ['watch.cascadeBudgetMs', -1],
    ['watch.cascadeBudgetMs', 2.5],
    ['watch.cascadeBudgetMs', '1000'],
    ['watch.cascadeBudgetMs', null],
    // Decision 157b: a wrong type, a severity outside the three, a threshold that is not a
    // positive integer (hub's top and minCount: not an integer >= 0).
    ['analyze.rules.import-cycle.enabled', 'yes'],
    ['analyze.rules.hub.enabled', 1],
    ['analyze.rules.unresolved-import.enabled', null],
    ['analyze.rules.size.enabled', 'false'],
    ['analyze.rules.import-cycle.severity', 'fatal'],
    ['analyze.rules.hub.severity', 'note'],
    ['analyze.rules.unresolved-import.severity', 'Warning'],
    ['analyze.rules.size.severity', 2],
    ['analyze.rules.hub.top', -1],
    ['analyze.rules.hub.top', 1.5],
    ['analyze.rules.hub.top', '10'],
    ['analyze.rules.hub.minCount', -1],
    ['analyze.rules.hub.minCount', 2.5],
    ['analyze.rules.hub.minCount', '5'],
    ['analyze.rules.size.maxParams', 0],
    ['analyze.rules.size.maxParams', -7],
    ['analyze.rules.size.maxParams', 7.5],
    ['analyze.rules.size.maxParams', '7'],
    ['analyze.rules.size.maxClassMembers', 0],
    ['analyze.rules.size.maxClassMembers', 30.5],
    ['analyze.rules.size.maxModuleDeclarations', 0],
    ['analyze.rules.size.maxModuleDeclarations', null],
    // Round two (review 10): a fraction is not an integer.
    ['analyze.rules.size.maxModuleDeclarations', 2.5],
    // L5a: the flow rules' switches are booleans, their severities one of the three.
    ['analyze.rules.unreachable-code.enabled', 'true'],
    ['analyze.rules.constant-condition.enabled', 0],
    ['analyze.rules.always-raises.enabled', null],
    ['analyze.rules.unreachable-code.severity', 'note'],
    ['analyze.rules.constant-condition.severity', 'Warning'],
    ['analyze.rules.always-raises.severity', 1],
    // G1a: centrality's top is an integer >= 0, as hub's is.
    ['analyze.rules.centrality.top', -1],
    ['analyze.rules.centrality.top', 2.5],
    ['analyze.rules.centrality.top', '5'],
    // Loop 14 decision 657: a share from 0 to 1.
    ['analyze.rules.hub.minResolved', -0.1],
    ['analyze.rules.hub.minResolved', 1.1],
    ['analyze.rules.hub.minResolved', '0.8'],
    ['analyze.rules.centrality.minResolved', -1],
    ['analyze.rules.centrality.minResolved', 80],
    ['analyze.rules.centrality.minResolved', null],
    ['analyze.rules.centrality.enabled', 'yes'],
    ['analyze.rules.centrality.severity', 'note'],
    // G1b: community's top is an integer >= 0, members an integer >= 1, functions a boolean.
    ['analyze.rules.community.top', -1],
    ['analyze.rules.community.top', 1.5],
    ['analyze.rules.community.members', 0],
    ['analyze.rules.community.members', -3],
    ['analyze.rules.community.members', 2.5],
    ['analyze.rules.community.members', '5'],
    ['analyze.rules.community.functions', 'false'],
    ['analyze.rules.community.functions', 0],
    ['analyze.rules.community.enabled', 'yes'],
    ['analyze.rules.community.severity', 'note'],
    // BMO-225: community's foundation is an integer >= 0.
    ['analyze.rules.community.foundation', -1],
    ['analyze.rules.community.foundation', 2.5],
    ['analyze.rules.community.foundation', '30'],
    // BMO-226 (U-b): duplicate-definition's switch is a boolean, severity one of the three.
    ['analyze.rules.duplicate-definition.enabled', 'no'],
    ['analyze.rules.duplicate-definition.severity', 'note'],
    // Loop 13 decision 625: unused-function's too.
    ['analyze.rules.unused-function.enabled', 'no'],
    ['analyze.rules.unused-function.severity', 'note'],
    ['analyze.rules.unused-function.exported', 'yes'],
    // Loop 14 decision 647: complexity's switch, severity, floor and top.
    ['analyze.rules.complexity.enabled', 'no'],
    ['analyze.rules.complexity.severity', 'note'],
    ['analyze.rules.complexity.maxCognitive', -1],
    ['analyze.rules.complexity.maxCognitive', 1.5],
    ['analyze.rules.complexity.maxCognitive', '15'],
    ['analyze.rules.complexity.top', -1],
    ['analyze.rules.complexity.top', 2.5],
    // Loop 14 decision 651: cd-depth's switch, severity, thresholds and top.
    ['analyze.rules.cd-depth.enabled', 'no'],
    ['analyze.rules.cd-depth.severity', 'note'],
    ['analyze.rules.cd-depth.minHidden', -1],
    ['analyze.rules.cd-depth.minHidden', 1.5],
    ['analyze.rules.cd-depth.minBuried', -1],
    ['analyze.rules.cd-depth.minBuried', '1'],
    ['analyze.rules.cd-depth.top', -1],
    ['analyze.rules.cd-depth.top', 2.5],
  ])('%s = %j is a ConfigError on that key', (key, bad) => {
    const e = configError(() => resolveConfig([CWD, at('env', 'SRC', { [key]: bad })]));
    expect([e.key, e.layer, e.source]).toEqual([key, 'env', 'SRC']);
    expect(e.message).toContain(`invalid ${key}`);
  });

  it.each([
    ['store.port', 1],
    ['store.port', 65535],
    ['include', []],
    ['maxFileSizeBytes', 1],
    ['consumers.inspect', false],
    ['consumers.store', 'falkor'],
    ['consumers.vscode', true],
    ['watch.rescanIntervalMs', 0],
    ['watch.rescanIntervalMs', 1],
    ['watch.cascadeBudgetMs', 0],
    ['watch.cascadeBudgetMs', 1],
    ['resolve.python.sourceRoots', 'auto'],
    ['resolve.python.sourceRoots', []],
    ['resolve.python.sourceRoots', ['src', 'packages/a/src']],
    ['resolve.python.basedpyright', 'off'],
    ['resolve.python.basedpyright', 'auto'],
    // BMO-161 (decision 323): fill, a value of the same switch.
    ['resolve.python.basedpyright', 'fill'],
    ['resolve.python.checker', 'off'],
    ['resolve.python.checker', 'fill'],
    ['resolve.typescript.checker', 'off'],
    ['resolve.typescript.checker', 'fill'],
    ['analyze.rules.hub.top', 0],
    ['analyze.rules.hub.minCount', 0],
    ['analyze.rules.size.maxParams', 1],
    ['analyze.rules.size.maxClassMembers', 1],
    ['analyze.rules.size.maxModuleDeclarations', 1],
    ['analyze.rules.import-cycle.severity', 'error'],
    ['analyze.rules.hub.severity', 'warning'],
    ['analyze.rules.size.severity', 'info'],
    ['analyze.rules.unresolved-import.enabled', false],
    ['analyze.rules.unreachable-code.severity', 'error'],
    ['analyze.rules.constant-condition.severity', 'info'],
    ['analyze.rules.always-raises.severity', 'warning'],
    ['analyze.rules.always-raises.enabled', false],
    ['analyze.rules.centrality.top', 0],
    ['analyze.rules.hub.minResolved', 0],
    ['analyze.rules.hub.minResolved', 1],
    ['analyze.rules.centrality.minResolved', 0],
    ['analyze.rules.centrality.minResolved', 1],
    ['analyze.rules.centrality.enabled', false],
    ['analyze.rules.centrality.severity', 'error'],
    ['analyze.rules.community.top', 0],
    ['analyze.rules.community.members', 1],
    ['analyze.rules.community.functions', false],
    ['analyze.rules.community.enabled', false],
    ['analyze.rules.community.severity', 'warning'],
    ['analyze.rules.community.foundation', 0],
    ['analyze.rules.duplicate-definition.enabled', false],
    ['analyze.rules.duplicate-definition.severity', 'warning'],
    ['analyze.rules.unused-function.enabled', false],
    ['analyze.rules.unused-function.severity', 'error'],
    ['analyze.rules.unused-function.exported', false],
    ['analyze.rules.complexity.enabled', false],
    ['analyze.rules.complexity.severity', 'warning'],
    ['analyze.rules.complexity.maxCognitive', 0],
    ['analyze.rules.complexity.top', 0],
    ['analyze.rules.cd-depth.enabled', false],
    ['analyze.rules.cd-depth.severity', 'error'],
    ['analyze.rules.cd-depth.minHidden', 0],
    ['analyze.rules.cd-depth.minBuried', 0],
    ['analyze.rules.cd-depth.top', 0],
  ])('%s = %j is accepted (the boundary is inclusive)', (key, ok) => {
    const r = resolveConfig([CWD, at('env', 'SRC', { [key]: ok })]);
    expect(leaf(r, key)).toEqual({ value: ok, layer: 'env', source: 'SRC' });
  });

  // BMO-161 post (sabotage R2): the switch takes exactly off, auto and fill (decision 323).
  it('resolve.python.basedpyright takes exactly off, auto and fill', () => {
    expect(CHECKER_SWITCH.options).toEqual(['off', 'auto', 'fill']);
  });

  // Decision 157b: an unknown rule id or an unknown key is a ConfigError naming the key path.
  it.each([
    ['analyze.rules.cycles.enabled', true],
    ['analyze.rules.Hub.top', 3],
    ['analyze.rules.import-cycle.top', 3],
    ['analyze.rules.hub.maxParams', 3],
    ['analyze.rules.size.max_params', 3],
    // L5a: a flow rule has no threshold, and its id is spelt with hyphens.
    ['analyze.rules.always-raises.top', 3],
    ['analyze.rules.unreachable-code.maxParams', 3],
    ['analyze.rules.alwaysRaises.enabled', false],
    // G1a: centrality has no minCount, hub's.
    ['analyze.rules.centrality.minCount', 1],
    // Loop 14 decision 657: community has no floor.
    ['analyze.rules.community.minResolved', 0.8],
    // G1b: community has top, members and functions; no hub's minCount.
    ['analyze.rules.community.minCount', 1],
    // BMO-226 (U-b): duplicate-definition has no threshold.
    ['analyze.rules.duplicate-definition.top', 1],
    // Loop 13 decision 625: nor has unused-function.
    ['analyze.rules.unused-function.top', 1],
    // Loop 14 decision 647: the key is camelCase here, snake_case in the file.
    ['analyze.rules.complexity.max_cognitive', 1],
    ['analyze.rules.cd-depth.min_hidden', 1],
    ['analyze.rules.hub', { top: 3 }],
    ['analyze.rules', {}],
    ['analyze', {}],
  ])('%s is an unknown config key', (key, value) => {
    const e = configError(() => resolveConfig([CWD, at('file', 'F', { [key]: value })]));
    expect([e.key, e.layer, e.source]).toEqual([key, 'file', 'F']);
    expect(e.message).toContain(`unknown config key '${key}'`);
  });

  it('the whole-object consumers key is unknown now (owner decision 1A)', () => {
    const whole = { inspect: true, store: 'memory', vscode: false };
    const e = configError(() => resolveConfig([CWD, at('file', 'F', { consumers: whole })]));
    expect([e.key, e.layer, e.source]).toEqual(['consumers', 'file', 'F']);
    expect(e.message).toContain("unknown config key 'consumers'");
  });

  it('a malformed value in a shadowed layer still fails: a flag never hides a bad env var', () => {
    const e = configError(() =>
      resolveConfig([
        CWD,
        at('flag', '--port', { 'store.port': 7000 }),
        at('env', 'CPG_PORT', { 'store.port': 'abc' }),
      ]),
    );
    expect([e.key, e.layer, e.source]).toEqual(['store.port', 'env', 'CPG_PORT']);
  });
});

describe('resolveConfig: one provenance per consumer switch (owner decision 1A)', () => {
  // The case decision 1A exists for: `cpg index --inspect` over a file with `store: falkor`.
  it('--inspect over a file setting store: each switch keeps its own layer and source', () => {
    const r = resolveConfig([
      CWD,
      at('flag', '--inspect', { 'consumers.inspect': true }),
      at('file', '/r/cpg.config.yaml', { 'consumers.store': 'falkor' }),
    ]);
    expect(r.consumers).toEqual({
      inspect: { value: true, layer: 'flag', source: '--inspect' },
      store: { value: 'falkor', layer: 'file', source: '/r/cpg.config.yaml' },
      vscode: builtIn(false),
    });
  });

  it('a flag and a file setting the same switch: the flag wins that switch only', () => {
    const r = resolveConfig([
      at('file', 'F', {
        'consumers.inspect': false,
        'consumers.store': 'falkor',
        'consumers.vscode': true,
      }),
      at('flag', '--store', { 'consumers.store': 'memory' }),
      CWD,
    ]);
    expect(r.consumers).toEqual({
      inspect: f(false),
      store: { value: 'memory', layer: 'flag', source: '--store' },
      vscode: f(true),
    });
  });
});

describe('resolveConfig is pure', () => {
  it('reads no environment: CPG_* in process.env changes nothing', () => {
    const before = resolveConfig([CWD]);
    vi.stubEnv('CPG_HOST', 'from-env');
    vi.stubEnv('CPG_PORT', '7777');
    vi.stubEnv('CPG_WORKSPACE', '/elsewhere');
    expect(resolveConfig([CWD])).toEqual(before);
  });

  it('does not mutate its input and gives the same answer twice', () => {
    const layers = deepFreeze([
      CWD,
      at('file', 'F', {
        include: ['src'],
        'consumers.inspect': true,
      }),
      at('flag', '--host', { 'store.host': 'h' }),
    ]);
    const snapshot = JSON.stringify(layers);
    const a = resolveConfig(layers);
    expect(resolveConfig(layers)).toEqual(a);
    expect(JSON.stringify(layers)).toBe(snapshot);
  });
});

describe('toCpgConfigInput', () => {
  // Loop 15 decision 696: with nothing set, ty and nothing else. `off` leaves no Python checker: it does not
  // bring basedpyright back. A value of basedpyright's that the user set is handed on, and the engine then
  // says which one runs.
  it.each([
    [undefined, undefined, 'fill', 'off'],
    ['fill', undefined, 'fill', 'off'],
    ['off', undefined, 'off', 'off'],
    [undefined, 'fill', 'fill', 'fill'],
    [undefined, 'off', 'fill', 'off'],
    ['off', 'auto', 'off', 'auto'],
  ] as const)(
    'python.checker %s and basedpyright %s hand the engine %s and %s',
    (checker, basedpyright, handedChecker, handedBasedpyright) => {
      const r = resolveConfig([
        CWD,
        at('file', 'F', {
          ...(checker === undefined ? {} : { 'resolve.python.checker': checker }),
          ...(basedpyright === undefined ? {} : { 'resolve.python.basedpyright': basedpyright }),
        }),
      ]);
      expect(toCpgConfigInput(r).resolve?.python).toMatchObject({
        checker: handedChecker,
        basedpyright: handedBasedpyright,
      });
    },
  );

  // Review r2-6: a list of source roots (decision 131) is carried as given, in its order.
  it('keeps a source-roots list, in its order', () => {
    const r = resolveConfig([
      CWD,
      at('file', 'F', { 'resolve.python.sourceRoots': ['b/src', 'a/src'] }),
    ]);
    expect(toCpgConfigInput(r)).toMatchObject({
      resolve: { python: { sourceRoots: ['b/src', 'a/src'] } },
    });
  });

  it('drops provenance and keeps every value', () => {
    const r = resolveConfig([
      CWD,
      at('flag', '--port', { 'store.port': 7000 }),
      at('file', 'F', {
        include: ['src/**'],
        'watch.trailingMs': 5,
        'consumers.store': 'falkor',
        'tiers.cfg': false,
      }),
      at('flag', '--inspect', { 'consumers.inspect': true }),
    ]);
    expect(toCpgConfigInput(r)).toEqual({
      root: '/w',
      include: ['src/**'],
      exclude: [...DEFAULT_EXCLUDES],
      maxFileSizeBytes: 2 * 1024 * 1024,
      tiers: { cfg: false },
      consumers: { inspect: true, store: 'falkor', vscode: false },
      store: { host: '127.0.0.1', port: 7000, graph: 'cpg', mode: 'remote' },
      queryTimeoutMs: 30000,
      resolve: {
        perFileMs: 900,
        perSiteMs: 250,
        checker: { perFileMs: 600000, perSiteMs: 30000 },
        python: { sourceRoots: 'auto', basedpyright: 'off', checker: 'fill' },
        typescript: { checker: 'off' },
      },
      python: { requiresPython: 'auto' },
      watch: {
        trailingMs: 5,
        ceilingMs: 500,
        bulkThresholdFiles: 50,
        rescanIntervalMs: 300000,
        cascadeBudgetMs: 1000,
      },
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
          'unreachable-code': { enabled: true, severity: 'warning' },
          'constant-condition': { enabled: true, severity: 'warning' },
          'always-raises': { enabled: true, severity: 'info' },
          centrality: { enabled: true, severity: 'info', top: 5, minResolved: 0.8 },
          community: {
            enabled: true,
            severity: 'info',
            top: 5,
            members: 5,
            functions: true,
            foundation: 30,
          },
          'undeclared-dependency': { enabled: true, severity: 'warning' },
          'unused-dependency': { enabled: true, severity: 'info' },
          'duplicate-definition': { enabled: true, severity: 'info' },
          'unused-function': { enabled: true, severity: 'info', exported: true },
          complexity: { enabled: true, severity: 'info', maxCognitive: 15, top: 25 },
          'cd-depth': { enabled: false, severity: 'info', minHidden: 4, minBuried: 1, top: 25 },
        },
      },
    });
  });

  // Decision 157b: the AnalyzeConfig a front door hands analyze(), overrides merged per leaf.
  it('carries the analyze rules as an AnalyzeConfig, overrides merged per leaf', () => {
    const r = resolveConfig([
      CWD,
      at('file', 'F', {
        'analyze.rules.import-cycle.severity': 'error',
        'analyze.rules.hub.minCount': 0,
        'analyze.rules.hub.minResolved': 0.9,
        'analyze.rules.size.maxClassMembers': 12,
        'analyze.rules.unresolved-import.enabled': false,
        'analyze.rules.constant-condition.enabled': false,
        'analyze.rules.always-raises.severity': 'error',
        'analyze.rules.centrality.top': 0,
        'analyze.rules.centrality.minResolved': 0.6,
        'analyze.rules.community.functions': false,
        'analyze.rules.undeclared-dependency.severity': 'error',
        'analyze.rules.duplicate-definition.severity': 'warning',
        'analyze.rules.unused-function.enabled': false,
        'analyze.rules.unused-function.severity': 'error',
        'analyze.rules.complexity.maxCognitive': 30,
        'analyze.rules.cd-depth.minHidden': 3,
        'analyze.rules.cd-depth.minBuried': 2,
      }),
    ]);
    expect(leaf(toCpgConfigInput(r), 'analyze')).toEqual({
      rules: {
        'import-cycle': { enabled: true, severity: 'error' },
        hub: { enabled: true, severity: 'info', top: 10, minCount: 0, minResolved: 0.9 },
        'unresolved-import': { enabled: false, severity: 'warning' },
        size: {
          enabled: true,
          severity: 'info',
          maxParams: 7,
          maxClassMembers: 12,
          maxModuleDeclarations: 50,
        },
        'unreachable-code': { enabled: true, severity: 'warning' },
        'constant-condition': { enabled: false, severity: 'warning' },
        'always-raises': { enabled: true, severity: 'error' },
        centrality: { enabled: true, severity: 'info', top: 0, minResolved: 0.6 },
        community: {
          enabled: true,
          severity: 'info',
          top: 5,
          members: 5,
          functions: false,
          foundation: 30,
        },
        'undeclared-dependency': { enabled: true, severity: 'error' },
        'unused-dependency': { enabled: true, severity: 'info' },
        'duplicate-definition': { enabled: true, severity: 'warning' },
        'unused-function': { enabled: false, severity: 'error', exported: true },
        complexity: { enabled: true, severity: 'info', maxCognitive: 30, top: 25 },
        'cd-depth': { enabled: false, severity: 'info', minHidden: 3, minBuried: 2, top: 25 },
      },
    });
  });
});

// BMO-160 1a R1 (decisions 322, 322b): python.requiresPython is 'auto' by default; any other value is
// a requires-python specifier that releasesOf (python-versions.ts) must read as a range holding at
// least one of 3.11 to 3.15, else a ConfigError naming the key and the reason, as other keys fail.
// Expected ranges come from PEP 440 (final releases) and releasesOf's doc comment, never the code.
describe('python.requiresPython (BMO-160 1a R1)', () => {
  it('is auto by default, from the built-in layer', () => {
    expect(resolveConfig([CWD]).python).toEqual({ requiresPython: builtIn('auto') });
    expect(toCpgConfigInput(resolveConfig([CWD])).python).toEqual({ requiresPython: 'auto' });
  });

  it.each([
    // 3.12 to 3.15
    '>=3.12',
    // ~=3.11 is >=3.11, ==3.*: every release
    '~=3.11',
    // reaches below 3.11: still a range with releases (the clamp is a note, decision 308b)
    '>=3.8',
    // 3.13 alone
    '==3.13.*',
    // 3.11 to 3.13, blanks around the clauses
    ' >=3.11 , <3.14 ',
    // 3.11 alone (3.11.0 < 3.12)
    '<3.12',
  ])('%j is accepted with its layer, and carried to CpgConfigInput as written', (spec) => {
    const r = resolveConfig([CWD, at('env', 'SRC', { 'python.requiresPython': spec })]);
    expect(r.python.requiresPython).toEqual({ value: spec, layer: 'env', source: 'SRC' });
    expect(toCpgConfigInput(r).python).toEqual({ requiresPython: spec });
  });

  it.each([
    // releasesOf reads these unread: its reason is the message
    ['===3.12', 'specifier not read: ===3.12'],
    ['>=3.12a1', 'specifier not read: >=3.12a1'],
    ['3.12', 'specifier not read: 3.12'],
    ['==3.*', 'specifier not read: ==3.*'],
    // a range with no release 3.11 to 3.15
    ['<3.11', 'requires <3.11; no release 3.11 to 3.15 satisfies it'],
    ['>=3.16', 'requires >=3.16; no release 3.11 to 3.15 satisfies it'],
    ['==3.10.*', 'requires ==3.10.*; no release 3.11 to 3.15 satisfies it'],
  ])('%j is a ConfigError on the key, with the reason', (spec, reason) => {
    const e = configError(() =>
      resolveConfig([CWD, at('file', 'F', { 'python.requiresPython': spec })]),
    );
    expect([e.key, e.layer, e.source]).toEqual(['python.requiresPython', 'file', 'F']);
    expect(e.message).toContain('invalid python.requiresPython');
    expect(e.message).toContain(reason);
  });

  it('the empty string is an unread specifier: a ConfigError on the key', () => {
    const e = configError(() =>
      resolveConfig([CWD, at('env', 'SRC', { 'python.requiresPython': '' })]),
    );
    expect([e.key, e.layer, e.source]).toEqual(['python.requiresPython', 'env', 'SRC']);
    expect(e.message).toContain('specifier not read');
  });

  it.each([[3.12], [null], [['>=3.12']], [true]])(
    '%j is not a string: a ConfigError on the key',
    (bad) => {
      const e = configError(() =>
        resolveConfig([CWD, at('env', 'SRC', { 'python.requiresPython': bad })]),
      );
      expect([e.key, e.layer, e.source]).toEqual(['python.requiresPython', 'env', 'SRC']);
      expect(e.message).toContain('invalid python.requiresPython');
    },
  );

  it('a higher layer wins over a lower one, each checked', () => {
    const r = resolveConfig([
      CWD,
      at('file', 'F', { 'python.requiresPython': '>=3.12' }),
      at('flag', '--x', { 'python.requiresPython': '>=3.13' }),
    ]);
    expect(r.python.requiresPython).toEqual({ value: '>=3.13', layer: 'flag', source: '--x' });
    // Each checked: a lower layer no release satisfies is a ConfigError on that layer, though a
    // valid higher one would win.
    const e = configError(() =>
      resolveConfig([
        CWD,
        at('file', 'F', { 'python.requiresPython': '<3.11' }),
        at('flag', '--x', { 'python.requiresPython': '>=3.13' }),
      ]),
    );
    expect([e.key, e.layer, e.source]).toEqual(['python.requiresPython', 'file', 'F']);
    expect(e.message).toContain('requires <3.11; no release 3.11 to 3.15 satisfies it');
  });
});
