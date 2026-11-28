// resolveConfig, from BMO-38 ("pure; layers flag > env (CPG_*) > file > manifest (slot reserved,
// empty) > default; every key carries {value, layer, source}") and C-CLI (Provenanced, ResolvedConfig,
// I-25). Expected defaults come from the sources, never from the code:
//   - 03-architecture §9 sketch: watch 100/500/50, store.falkor 127.0.0.1:6382 graph cpg,
//     resolve 500/250, consumers.inspect false; C-WATCH trailingMs 100 / ceilingMs 500;
//     C-RESOLVE ResolveBudget perSiteMs 250 / perFileMs 500; C-CLI DEFAULT_STORE_PORT 6382 (I-16).
//   - include: the sketch's "." (the whole root), spelled `**/*` in the walker's glob dialect;
//     exclude and the 2 MiB size cap are the walker's defaults (U2a.2a).
//   - consumers.store memory (falkor is U5), vscode false (the CLI is headless), store mode remote
//     (the sketch's first alternative; the archive's defineCpgDevFalkorConfig).
//   - queryTimeoutMs 30000: FalkorDB's default query timeout (03-architecture §11, M-FALKOR-timeout).
// Owner decision 1A (2026-11-22, U2c.2): each consumer switch is its own key with its own provenance
// (consumers.inspect / consumers.store / consumers.vscode); the whole-object key is gone.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigLayer, ConfigLayerInput } from '../port';
import { DEFAULT_EXCLUDES } from '../walker/defaults';
import { ConfigError, resolveConfig, toCpgConfigInput } from './resolve';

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
        perFileMs: builtIn(500),
        perSiteMs: builtIn(250),
        python: { sourceRoots: builtIn('auto') },
      },
      watch: {
        trailingMs: builtIn(100),
        ceilingMs: builtIn(500),
        bulkThresholdFiles: builtIn(50),
        // Sprint 25 (controller decision 78): five minutes.
        rescanIntervalMs: builtIn(300000),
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
      'resolve.python.sourceRoots': ['a/src', 'b'],
      'watch.trailingMs': 14,
      'watch.ceilingMs': 15,
      'watch.bulkThresholdFiles': 16,
      'watch.rescanIntervalMs': 17,
    };
    expect(resolveConfig([at('file', 'F', values)])).toEqual({
      root: f('/r'),
      include: f(['a/**']),
      exclude: f(['b/**']),
      maxFileSizeBytes: f(10),
      consumers: { inspect: f(true), store: f('falkor'), vscode: f(true) },
      store: { host: f('h'), port: f(1), graph: f('g'), mode: f('docker') },
      queryTimeoutMs: f(11),
      resolve: { perFileMs: f(12), perSiteMs: f(13), python: { sourceRoots: f(['a/src', 'b']) } },
      watch: {
        trailingMs: f(14),
        ceilingMs: f(15),
        bulkThresholdFiles: f(16),
        rescanIntervalMs: f(17),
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
    ['watch.trailingMs', 0],
    ['watch.ceilingMs', null],
    ['watch.bulkThresholdFiles', 0],
    // Sprint 25 (decision 78): 0 turns the crawl off; otherwise a positive integer.
    ['watch.rescanIntervalMs', -1],
    ['watch.rescanIntervalMs', 1.5],
    ['watch.rescanIntervalMs', '300000'],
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
    ['resolve.python.sourceRoots', 'auto'],
    ['resolve.python.sourceRoots', []],
    ['resolve.python.sourceRoots', ['src', 'packages/a/src']],
  ])('%s = %j is accepted (the boundary is inclusive)', (key, ok) => {
    const r = resolveConfig([CWD, at('env', 'SRC', { [key]: ok })]);
    expect(leaf(r, key)).toEqual({ value: ok, layer: 'env', source: 'SRC' });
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
      at('file', 'F', { include: ['src/**'], 'watch.trailingMs': 5, 'consumers.store': 'falkor' }),
      at('flag', '--inspect', { 'consumers.inspect': true }),
    ]);
    expect(toCpgConfigInput(r)).toEqual({
      root: '/w',
      include: ['src/**'],
      exclude: [...DEFAULT_EXCLUDES],
      maxFileSizeBytes: 2 * 1024 * 1024,
      consumers: { inspect: true, store: 'falkor', vscode: false },
      store: { host: '127.0.0.1', port: 7000, graph: 'cpg', mode: 'remote' },
      queryTimeoutMs: 30000,
      resolve: { perFileMs: 500, perSiteMs: 250, python: { sourceRoots: 'auto' } },
      watch: { trailingMs: 5, ceilingMs: 500, bulkThresholdFiles: 50, rescanIntervalMs: 300000 },
    });
  });
});
