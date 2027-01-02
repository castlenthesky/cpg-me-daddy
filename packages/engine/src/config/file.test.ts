// cpg.config.yaml, from BMO-38 ("the sketch in 03-architecture §9 parses and round-trips"; Linear
// carries the sketch in full, copied verbatim below) and 03-architecture §9 (the file never sets the
// root: C-CLI workspace_root). The reading of "parses and round-trips" (an ambiguity, reported):
//   - the sketch writes alternatives inline (`store: memory | falkor`, `mode: remote | docker`);
//     as YAML those are the literal strings "memory | falkor" and "remote | docker";
//   - so the literal text is valid YAML that round-trips as YAML, but is NOT a valid config: the
//     loader fails loudly, naming the key;
//   - the sketch is a template: each instantiation of its alternatives (2 x 2) parses, validates,
//     and round-trips through stringifyConfigFile, and maps onto ResolvedConfig's keys.
// Owner decision 1A (U2c.2): each consumer switch maps to its own key, so the file may set any of
// them alone, and each carries the file's provenance.
// U6d.2 (BMO-145 acceptance 2, controller decision 157b): `analyze: { rules: { <id>: { enabled,
// severity, ...thresholds } } }`, in the file's snake_case like every other key (`min_count`,
// `max_params`, `max_class_members`, `max_module_declarations`; `top` is one word), mapped to
// `analyze.rules.<id>.<camelCase key>`. Every object is strict, so an unknown rule id or key is a
// ConfigError naming its path; a threshold is a positive integer, hub's top and min_count >= 0.
// L5a (U11.6.1 part 1): the flow rules `unreachable-code`, `constant-condition` and `always-raises` take
// `enabled` and `severity` only, written and mapped exactly as `unresolved-import`'s are
// (`analyze.rules.<id>.enabled|severity`, the six keys resolve.ts adds after size's).
// G1a (BMO-215): `centrality` takes `enabled`, `severity` and `top` (an integer >= 0, as hub's is),
// mapped to `analyze.rules.centrality.enabled|severity|top`.
// G1b (BMO-216): `community` takes `enabled`, `severity`, `top` (an integer >= 0), `members` (an integer
// >= 1) and `functions` (a boolean), mapped to `analyze.rules.community.<key>` (types.ts
// CommunitySettings).

import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXCLUDES } from '../walker/defaults';
import { ConfigError, resolveConfig } from './resolve';
import { configFileLayer, parseConfigFile, stringifyConfigFile } from './file';

const SKETCH = `version: 1
include: [apps/*, packages/*, services/*]        # default: discovered from manifests, else "."
exclude: ["**/node_modules", "**/dist", "**/__pycache__", "**/.venv"]   # merged with .gitignore
languages: { python: true, typescript: true }
watch: { debounce_ms: 100, ceiling_ms: 500, bulk_threshold_files: 50 }
consumers: { inspect: false, store: memory | falkor, vscode: auto }
store: { falkor: { mode: remote | docker, host: 127.0.0.1, port: 6382, graph: cpg } }
resolve: { per_file_ms: 500, per_site_ms: 250 }
`;
const SRC = '/r/cpg.config.yaml';
const STORES = ['memory', 'falkor'] as const;
const MODES = ['remote', 'docker'] as const;
const INSTANCES = STORES.flatMap((store) => MODES.map((mode) => [store, mode] as const));
const instantiate = (store: string, mode: string): string =>
  SKETCH.replace('memory | falkor', store).replace('remote | docker', mode);

/** The value at a dotted ResolvedConfig path (read untyped: `analyze` is U6d.2's). */
function leaf(r: unknown, key: string): unknown {
  let v: unknown = r;
  for (const k of key.split('.')) {
    v = typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined;
  }
  return v;
}

/** One row per line: what | the `analyze:` value | the key path the ConfigError names. */
function table(text: string): (readonly [string, string, string])[] {
  return text
    .trim()
    .split('\n')
    .map((row) => {
      const [what = '', value = '', key = ''] = row.split(' | ');
      return [what, value, key] as const;
    });
}

const ANALYZE_REJECTED = table(`
an unknown rule id | { rules: { cycles: { enabled: false } } } | analyze.rules.cycles
a rule id in another case | { rules: { Hub: {} } } | analyze.rules.Hub
an unknown key under analyze | { rule: {} } | analyze.rule
a key of another rule | { rules: { hub: { max_params: 3 } } } | analyze.rules.hub.max_params
a threshold on a rule with none | { rules: { import-cycle: { top: 1 } } } | analyze.rules.import-cycle.top
the camelCase spelling | { rules: { hub: { minCount: 1 } } } | analyze.rules.hub.minCount
analyze not a mapping | [hub] | analyze
analyze empty (null) |  | analyze
rules not a mapping | { rules: [hub] } | analyze.rules
a rule not a mapping | { rules: { hub: true } } | analyze.rules.hub
enabled not a boolean (YAML 1.2) | { rules: { hub: { enabled: yes } } } | analyze.rules.hub.enabled
a severity outside the three | { rules: { size: { severity: note } } } | analyze.rules.size.severity
a severity not a string | { rules: { size: { severity: 1 } } } | analyze.rules.size.severity
a quoted threshold | { rules: { size: { max_params: "7" } } } | analyze.rules.size.max_params
a zero max_params | { rules: { size: { max_params: 0 } } } | analyze.rules.size.max_params
a zero max_class_members | { rules: { size: { max_class_members: 0 } } } | analyze.rules.size.max_class_members
a negative max_module_declarations | { rules: { size: { max_module_declarations: -1 } } } | analyze.rules.size.max_module_declarations
a fractional max_module_declarations | { rules: { size: { max_module_declarations: 2.5 } } } | analyze.rules.size.max_module_declarations
a negative top | { rules: { hub: { top: -1 } } } | analyze.rules.hub.top
a fractional min_count | { rules: { hub: { min_count: 1.5 } } } | analyze.rules.hub.min_count
a negative min_count | { rules: { hub: { min_count: -2 } } } | analyze.rules.hub.min_count
a zero max_module_declarations (post-implementation, sabotage #14) | { rules: { size: { max_module_declarations: 0 } } } | analyze.rules.size.max_module_declarations
a hub threshold on unresolved-import (post-implementation, sabotage #16) | { rules: { unresolved-import: { top: 1 } } } | analyze.rules.unresolved-import.top
a fractional top (round two, review 10) | { rules: { hub: { top: 1.5 } } } | analyze.rules.hub.top
a fractional max_params (round two, review 10) | { rules: { size: { max_params: 2.5 } } } | analyze.rules.size.max_params
a fractional max_class_members (round two, review 10) | { rules: { size: { max_class_members: 3.5 } } } | analyze.rules.size.max_class_members
a threshold on a flow rule (L5a) | { rules: { unreachable-code: { max_params: 3 } } } | analyze.rules.unreachable-code.max_params
a hub threshold on constant-condition (L5a) | { rules: { constant-condition: { top: 1 } } } | analyze.rules.constant-condition.top
a severity outside the three on always-raises (L5a) | { rules: { always-raises: { severity: note } } } | analyze.rules.always-raises.severity
enabled not a boolean on unreachable-code (L5a) | { rules: { unreachable-code: { enabled: off } } } | analyze.rules.unreachable-code.enabled
a flow rule not a mapping (L5a) | { rules: { always-raises: true } } | analyze.rules.always-raises
a negative centrality top (G1a) | { rules: { centrality: { top: -1 } } } | analyze.rules.centrality.top
a fractional centrality top (G1a) | { rules: { centrality: { top: 0.5 } } } | analyze.rules.centrality.top
a quoted centrality top (G1a) | { rules: { centrality: { top: "5" } } } | analyze.rules.centrality.top
a min_resolved above 1 (loop 14 decision 657) | { rules: { hub: { min_resolved: 1.1 } } } | analyze.rules.hub.min_resolved
a negative min_resolved (loop 14 decision 657) | { rules: { hub: { min_resolved: -0.1 } } } | analyze.rules.hub.min_resolved
a quoted min_resolved (loop 14 decision 657) | { rules: { hub: { min_resolved: "0.8" } } } | analyze.rules.hub.min_resolved
min_resolved in camelCase (loop 14 decision 657) | { rules: { hub: { minResolved: 0.8 } } } | analyze.rules.hub.minResolved
a percentage for centrality's min_resolved (loop 14 decision 657) | { rules: { centrality: { min_resolved: 80 } } } | analyze.rules.centrality.min_resolved
min_resolved on community (loop 14 decision 657) | { rules: { community: { min_resolved: 0.8 } } } | analyze.rules.community.min_resolved
a hub threshold on centrality (G1a) | { rules: { centrality: { min_count: 1 } } } | analyze.rules.centrality.min_count
a severity outside the three on centrality (G1a) | { rules: { centrality: { severity: note } } } | analyze.rules.centrality.severity
enabled not a boolean on centrality (G1a) | { rules: { centrality: { enabled: no } } } | analyze.rules.centrality.enabled
centrality not a mapping (G1a) | { rules: { centrality: 5 } } | analyze.rules.centrality
a negative community top (G1b) | { rules: { community: { top: -1 } } } | analyze.rules.community.top
a fractional community top (G1b) | { rules: { community: { top: 2.5 } } } | analyze.rules.community.top
a negative community foundation (BMO-225) | { rules: { community: { foundation: -1 } } } | analyze.rules.community.foundation
a fractional community foundation (BMO-225) | { rules: { community: { foundation: 2.5 } } } | analyze.rules.community.foundation
zero community members (G1b) | { rules: { community: { members: 0 } } } | analyze.rules.community.members
a fractional community members (G1b) | { rules: { community: { members: 1.5 } } } | analyze.rules.community.members
a quoted community members (G1b) | { rules: { community: { members: "5" } } } | analyze.rules.community.members
functions not a boolean (G1b) | { rules: { community: { functions: yes } } } | analyze.rules.community.functions
a hub threshold on community (G1b) | { rules: { community: { min_count: 1 } } } | analyze.rules.community.min_count
a severity outside the three on community (G1b) | { rules: { community: { severity: note } } } | analyze.rules.community.severity
enabled not a boolean on community (G1b) | { rules: { community: { enabled: no } } } | analyze.rules.community.enabled
community not a mapping (G1b) | { rules: { community: [] } } | analyze.rules.community
a threshold on unused-dependency (ND-17, U7) | { rules: { unused-dependency: { top: 1 } } } | analyze.rules.unused-dependency.top
a severity outside the three on undeclared-dependency (ND-17, U7) | { rules: { undeclared-dependency: { severity: note } } } | analyze.rules.undeclared-dependency.severity
a threshold on duplicate-definition (BMO-226) | { rules: { duplicate-definition: { top: 1 } } } | analyze.rules.duplicate-definition.top
a severity outside the three on duplicate-definition (BMO-226) | { rules: { duplicate-definition: { severity: note } } } | analyze.rules.duplicate-definition.severity
enabled not a boolean on duplicate-definition (BMO-226) | { rules: { duplicate-definition: { enabled: no } } } | analyze.rules.duplicate-definition.enabled
a threshold on unused-function (loop 13 decision 625) | { rules: { unused-function: { top: 1 } } } | analyze.rules.unused-function.top
a severity outside the three on unused-function (loop 13 decision 625) | { rules: { unused-function: { severity: note } } } | analyze.rules.unused-function.severity
complexity in camelCase (loop 14 decision 647) | { rules: { complexity: { maxCognitive: 1 } } } | analyze.rules.complexity.maxCognitive
a floor of complexity below 0 (loop 14 decision 647) | { rules: { complexity: { max_cognitive: -1 } } } | analyze.rules.complexity.max_cognitive
a floor of complexity that is no integer (loop 14 decision 647) | { rules: { complexity: { max_cognitive: 1.5 } } } | analyze.rules.complexity.max_cognitive
a top of complexity below 0 (loop 14 decision 647) | { rules: { complexity: { top: -1 } } } | analyze.rules.complexity.top
a severity outside the three on complexity (loop 14 decision 647) | { rules: { complexity: { severity: note } } } | analyze.rules.complexity.severity
cd-depth in camelCase (loop 14 decision 651) | { rules: { cd-depth: { minHidden: 1 } } } | analyze.rules.cd-depth.minHidden
hidden conditions of cd-depth below 0 (loop 14 decision 651) | { rules: { cd-depth: { min_hidden: -1 } } } | analyze.rules.cd-depth.min_hidden
hidden conditions of cd-depth that are no integer (loop 14 decision 651) | { rules: { cd-depth: { min_hidden: 1.5 } } } | analyze.rules.cd-depth.min_hidden
buried exits of cd-depth below 0 (loop 14 decision 651) | { rules: { cd-depth: { min_buried: -1 } } } | analyze.rules.cd-depth.min_buried
a top of cd-depth below 0 (loop 14 decision 651) | { rules: { cd-depth: { top: -1 } } } | analyze.rules.cd-depth.top
a severity outside the three on cd-depth (loop 14 decision 651) | { rules: { cd-depth: { severity: note } } } | analyze.rules.cd-depth.severity
`);

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error('expected a ConfigError, nothing was thrown');
}

describe('the 03-architecture §9 sketch', () => {
  it('is valid YAML whose inline alternatives are literal strings, and round-trips as YAML', () => {
    const value: unknown = parse(SKETCH);
    expect(value).toMatchObject({
      consumers: { store: 'memory | falkor' },
      store: { falkor: { mode: 'remote | docker', host: '127.0.0.1', port: 6382 } },
    });
    expect(parse(stringify(value))).toEqual(value);
  });

  it('as written is not a valid config: the loader names consumers.store, then the mode', () => {
    const e = configError(() => parseConfigFile(SKETCH, SRC));
    expect([e.key, e.layer, e.source]).toEqual(['consumers.store', 'file', SRC]);
    expect(e.message).toContain('store.falkor.mode');
    expect(e.message).toContain(SRC);
  });

  it.each(INSTANCES)('store %s, mode %s: parses to the sketch and round-trips', (store, mode) => {
    const doc = parseConfigFile(instantiate(store, mode), SRC);
    expect(doc).toEqual({
      version: 1,
      include: ['apps/*', 'packages/*', 'services/*'],
      exclude: ['**/node_modules', '**/dist', '**/__pycache__', '**/.venv'],
      languages: { python: true, typescript: true },
      watch: { debounce_ms: 100, ceiling_ms: 500, bulk_threshold_files: 50 },
      consumers: { inspect: false, store, vscode: 'auto' },
      store: { falkor: { mode, host: '127.0.0.1', port: 6382, graph: 'cpg' } },
      resolve: { per_file_ms: 500, per_site_ms: 250 },
    });
    const text = stringifyConfigFile(doc);
    expect(parseConfigFile(text, SRC)).toEqual(doc);
    expect(parse(text)).toEqual(doc);
  });

  it.each(INSTANCES)('store %s, mode %s: maps onto ResolvedConfig keys', (store, mode) => {
    const { layer, warnings } = configFileLayer(
      parseConfigFile(instantiate(store, mode), SRC),
      SRC,
      { vscodeHost: false },
    );
    expect(layer).toEqual({
      layer: 'file',
      source: SRC,
      values: {
        include: ['apps/*', 'packages/*', 'services/*'],
        exclude: [...DEFAULT_EXCLUDES, '**/node_modules', '**/dist', '**/__pycache__', '**/.venv'],
        'consumers.inspect': false,
        'consumers.store': store,
        'consumers.vscode': false,
        'store.host': '127.0.0.1',
        'store.port': 6382,
        'store.graph': 'cpg',
        'store.mode': mode,
        'resolve.perFileMs': 500,
        'resolve.perSiteMs': 250,
        'watch.trailingMs': 100,
        'watch.ceilingMs': 500,
        'watch.bulkThresholdFiles': 50,
      },
    });
    // languages has no ResolvedConfig key: accepted, not applied, and said so.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/languages/);

    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    const file = { layer: 'file', source: SRC };
    expect(r.watch.trailingMs).toEqual({ value: 100, ...file });
    expect(r.store.mode).toEqual({ value: mode, ...file });
    expect(r.consumers).toEqual({
      inspect: { value: false, ...file },
      store: { value: store, ...file },
      vscode: { value: false, ...file },
    });
    expect(r.root).toEqual({ value: '/w', layer: 'default', source: 'cwd' });
  });
});

describe('parseConfigFile', () => {
  it('version alone is a valid file that sets nothing', () => {
    const doc = parseConfigFile('version: 1\n', SRC);
    expect(doc).toEqual({ version: 1 });
    const { layer, warnings } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(Object.values(layer.values).filter((v) => v !== undefined)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  // Sprint 25 (controller decision 78): the file key is watch.rescan_interval_ms; 0 turns it off.
  it.each([0, 60000])('watch.rescan_interval_ms %j maps to watch.rescanIntervalMs', (ms) => {
    const doc = parseConfigFile(`version: 1\nwatch: { rescan_interval_ms: ${String(ms)} }\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['watch.rescanIntervalMs']).toBe(ms);
  });

  // Controller decision 264 (sprint 89b): the file key is watch.cascade_budget_ms; 0 marks every
  // cascade file stale.
  it.each([0, 250])('watch.cascade_budget_ms %j maps to watch.cascadeBudgetMs', (ms) => {
    const doc = parseConfigFile(`version: 1\nwatch: { cascade_budget_ms: ${String(ms)} }\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['watch.cascadeBudgetMs']).toBe(ms);
  });

  // Controller decision 131: the file key is resolve.python.source_roots.
  it.each([
    ['auto', 'auto'],
    ['[]', []],
    ['[apps/api/src, src]', ['apps/api/src', 'src']],
  ])('resolve.python.source_roots %s maps to resolve.python.sourceRoots', (written, value) => {
    const doc = parseConfigFile(
      `version: 1\nresolve: { python: { source_roots: ${written} } }\n`,
      SRC,
    );
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['resolve.python.sourceRoots']).toEqual(value);
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    expect(r.resolve).toMatchObject({
      python: { sourceRoots: { value, layer: 'file', source: SRC } },
    });
  });

  // Loop 15 decision 676: the file key is resolve.python.checker.
  it.each([['off'], ['fill']])('resolve.python.checker %s maps to the same key', (value) => {
    const doc = parseConfigFile(`version: 1\nresolve: { python: { checker: ${value} } }\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['resolve.python.checker']).toBe(value);
  });

  it('a file that does not set it: ty fills (loop 15 decision 696)', () => {
    const doc = parseConfigFile('version: 1\nresolve: { python: { source_roots: auto } }\n', SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['resolve.python.checker']).toBeUndefined();
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    expect(r.resolve.python.checker).toEqual({
      value: 'fill',
      layer: 'default',
      source: 'built-in',
    });
  });

  // Loop 15 decisions 696 and 753: basedpyright is gone from cpg. A file that names it is refused, whatever
  // it says: read as nothing, `off` would bring ty and its download, which nobody asked for. The text says
  // what took its place and the two things to write instead, and that there is nothing to install.
  it.each([
    ['off'],
    ['auto'],
    ['fill'],
    ['on'],
    ['true'],
    ['null'],
    ['""'],
    ['{ path: /x }'],
    ['fill, checker: fill'],
    ['off, checker: off'],
  ])('resolve.python.basedpyright: %s is refused by name', (value) => {
    const text = `version: 1\nresolve: { python: { basedpyright: ${value} } }\n`;
    const e = configError(() => parseConfigFile(text, SRC));
    expect([e.key, e.layer, e.source]).toEqual(['resolve.python.basedpyright', 'file', SRC]);
    expect(e.message.startsWith(`${SRC}: resolve.python.basedpyright: `)).toBe(true);
    for (const part of [
      'ty replaced basedpyright',
      'resolve.python.checker: fill',
      'resolve.python.checker: off',
      'nothing has to be installed',
    ])
      expect(e.message).toContain(part);
    // One sentence of cpg's own: none of zod's about the value beside it.
    expect(e.message).not.toMatch(/invalid|expected|unrecognized/i);
  });

  it("resolve.checker.per_file_ms and per_site_ms are the checkers' budget (2026-12-22)", () => {
    const doc = parseConfigFile(
      'version: 1\nresolve: { checker: { per_file_ms: 1234, per_site_ms: 56 } }\n',
      SRC,
    );
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['resolve.checker.perFileMs']).toBe(1234);
    expect(layer.values['resolve.checker.perSiteMs']).toBe(56);
    expect(() =>
      parseConfigFile('version: 1\nresolve: { checker: { per_file_ms: 0 } }\n', SRC),
    ).toThrow('resolve.checker.per_file_ms');
    expect(() =>
      parseConfigFile('version: 1\nresolve: { checker: { per_site_ms: 0 } }\n', SRC),
    ).toThrow('resolve.checker.per_site_ms');
    expect(() => parseConfigFile('version: 1\nresolve: { checker: { budget: 1 } }\n', SRC)).toThrow(
      'resolve.checker.budget',
    );
  });

  // U9.1 (controller decision 542): the file key is resolve.typescript.checker.
  it.each(['off', 'fill'] as const)(
    'resolve.typescript.checker %s maps to the same key',
    (value) => {
      const doc = parseConfigFile(
        `version: 1\nresolve: { typescript: { checker: ${value} } }\n`,
        SRC,
      );
      const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
      expect(layer.values['resolve.typescript.checker']).toBe(value);
      const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
      expect(r.resolve.typescript.checker).toEqual({ value, layer: 'file', source: SRC });
    },
  );

  // Two rows, so no two leaves of one kind (the four switches, the four severities, the five
  // thresholds) hold the same value in both: a key read from the wrong rule fails one of them.
  it.each([
    [
      '{ import-cycle: { enabled: false, severity: error }, hub: { enabled: true, severity: warning, top: 3, min_count: 4 }, unresolved-import: { enabled: true, severity: info }, size: { enabled: false, severity: warning, max_params: 5, max_class_members: 6, max_module_declarations: 8 } }',
      [false, 'error', true, 'warning', 3, 4, true, 'info', false, 'warning', 5, 6, 8],
    ],
    [
      '{ import-cycle: { enabled: true, severity: warning }, hub: { enabled: false, severity: info, top: 0, min_count: 0 }, unresolved-import: { enabled: true, severity: error }, size: { enabled: false, severity: error, max_params: 11, max_class_members: 13, max_module_declarations: 12 } }',
      [true, 'warning', false, 'info', 0, 0, true, 'error', false, 'error', 11, 13, 12],
    ],
  ])('analyze.rules %s maps onto analyze.rules.<id>.<key>', (written, expected) => {
    const doc = parseConfigFile(`version: 1\nanalyze: { rules: ${written} }\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    const keys = [
      'import-cycle.enabled',
      'import-cycle.severity',
      'hub.enabled',
      'hub.severity',
      'hub.top',
      'hub.minCount',
      'unresolved-import.enabled',
      'unresolved-import.severity',
      'size.enabled',
      'size.severity',
      'size.maxParams',
      'size.maxClassMembers',
      'size.maxModuleDeclarations',
    ].map((k) => `analyze.rules.${k}`);
    expect(keys.map((k) => layer.values[k])).toEqual(expected);
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    expect(leaf(r, 'analyze.rules.hub.minCount')).toEqual({
      value: expected[5],
      layer: 'file',
      source: SRC,
    });
    expect(leaf(r, 'analyze.rules.size.maxModuleDeclarations')).toEqual({
      value: expected[12],
      layer: 'file',
      source: SRC,
    });
  });

  // Decision 157b: a partial override sets only what it names; resolveConfig fills the rest.
  it.each([
    ['analyze: {}', {}],
    ['analyze: { rules: {} }', {}],
    ['analyze: { rules: { hub: {} } }', {}],
    ['analyze: { rules: { hub: { top: 2 } } }', { 'analyze.rules.hub.top': 2 }],
    [
      'analyze: { rules: { size: { enabled: false }, import-cycle: { severity: error } } }',
      { 'analyze.rules.size.enabled': false, 'analyze.rules.import-cycle.severity': 'error' },
    ],
  ])('%s sets exactly %j', (line, set) => {
    const doc = parseConfigFile(`version: 1\n${line}\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    const given = Object.fromEntries(
      Object.entries(layer.values).filter(([, v]) => v !== undefined),
    );
    expect(given).toEqual(set);
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    expect(leaf(r, 'analyze.rules.hub.severity')).toEqual({
      value: 'info',
      layer: 'default',
      source: 'built-in',
    });
  });

  // L5a: three rows, so each pair of flow rules differs in `enabled` in some row and every row's three
  // severities differ: a leaf read from the wrong rule fails one of them.
  it.each([
    [
      '{ unreachable-code: { enabled: false, severity: error }, constant-condition: { enabled: true, severity: info }, always-raises: { enabled: false, severity: warning } }',
      [false, 'error', true, 'info', false, 'warning'],
    ],
    [
      '{ unreachable-code: { enabled: true, severity: info }, constant-condition: { enabled: false, severity: warning }, always-raises: { enabled: true, severity: error } }',
      [true, 'info', false, 'warning', true, 'error'],
    ],
    [
      '{ unreachable-code: { enabled: true, severity: warning }, constant-condition: { enabled: false, severity: error }, always-raises: { enabled: false, severity: info } }',
      [true, 'warning', false, 'error', false, 'info'],
    ],
  ])('the flow rules %s map onto analyze.rules.<id>.<key> (L5a)', (written, expected) => {
    const doc = parseConfigFile(`version: 1\nanalyze: { rules: ${written} }\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    const keys = [
      'unreachable-code.enabled',
      'unreachable-code.severity',
      'constant-condition.enabled',
      'constant-condition.severity',
      'always-raises.enabled',
      'always-raises.severity',
    ].map((k) => `analyze.rules.${k}`);
    expect(keys.map((k) => layer.values[k])).toEqual(expected);
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    for (const [i, key] of keys.entries()) {
      expect(leaf(r, key)).toEqual({ value: expected[i], layer: 'file', source: SRC });
    }
    expect(parseConfigFile(stringifyConfigFile(doc), SRC)).toEqual(doc);
  });

  // L5a: a partial override of a flow rule sets only what it names; the built-in default fills the rest.
  it.each([
    ['analyze: { rules: { always-raises: {} } }', {}],
    [
      'analyze: { rules: { always-raises: { enabled: false } } }',
      { 'analyze.rules.always-raises.enabled': false },
    ],
    [
      'analyze: { rules: { constant-condition: { severity: info }, size: { enabled: false } } }',
      { 'analyze.rules.constant-condition.severity': 'info', 'analyze.rules.size.enabled': false },
    ],
    // G1a: centrality's three keys, each from the file.
    [
      'analyze: { rules: { centrality: { enabled: false, severity: error, top: 0 } } }',
      {
        'analyze.rules.centrality.enabled': false,
        'analyze.rules.centrality.severity': 'error',
        'analyze.rules.centrality.top': 0,
      },
    ],
    ['analyze: { rules: { centrality: { top: 12 } } }', { 'analyze.rules.centrality.top': 12 }],
    // Loop 14 decision 657: a share from 0 to 1, on hub and on centrality.
    [
      'analyze: { rules: { hub: { min_resolved: 0.65 }, centrality: { min_resolved: 1 } } }',
      { 'analyze.rules.hub.minResolved': 0.65, 'analyze.rules.centrality.minResolved': 1 },
    ],
    // G1b: community's five keys, each from the file; top 0 and members 1 are the least each takes.
    [
      'analyze: { rules: { community: { enabled: false, severity: warning, top: 0, members: 1, functions: false } } }',
      {
        'analyze.rules.community.enabled': false,
        'analyze.rules.community.severity': 'warning',
        'analyze.rules.community.top': 0,
        'analyze.rules.community.members': 1,
        'analyze.rules.community.functions': false,
      },
    ],
    ['analyze: { rules: { community: { members: 9 } } }', { 'analyze.rules.community.members': 9 }],
    // BMO-225: community's foundation is an integer >= 0 (0 turns it off).
    [
      'analyze: { rules: { community: { foundation: 3 } } }',
      { 'analyze.rules.community.foundation': 3 },
    ],
    [
      'analyze: { rules: { community: { foundation: 0 } } }',
      { 'analyze.rules.community.foundation': 0 },
    ],
    // ND-17 (U7): the dependency rules' four keys, each from the file, every value distinct.
    [
      'analyze: { rules: { undeclared-dependency: { enabled: false, severity: error }, unused-dependency: { enabled: true, severity: warning } } }',
      {
        'analyze.rules.undeclared-dependency.enabled': false,
        'analyze.rules.undeclared-dependency.severity': 'error',
        'analyze.rules.unused-dependency.enabled': true,
        'analyze.rules.unused-dependency.severity': 'warning',
      },
    ],
    // BMO-226 (U-b): duplicate-definition's switch and severity from cpg.config.yaml.
    [
      'analyze: { rules: { duplicate-definition: { enabled: false } } }',
      { 'analyze.rules.duplicate-definition.enabled': false },
    ],
    [
      'analyze: { rules: { duplicate-definition: { enabled: false, severity: warning } } }',
      {
        'analyze.rules.duplicate-definition.enabled': false,
        'analyze.rules.duplicate-definition.severity': 'warning',
      },
    ],
    // Loop 13 decision 625: unused-function's switch and severity.
    [
      'analyze: { rules: { unused-function: { enabled: false, severity: error } } }',
      {
        'analyze.rules.unused-function.enabled': false,
        'analyze.rules.unused-function.severity': 'error',
      },
    ],
    // Loop 14 decision 647: complexity's four.
    [
      'analyze: { rules: { complexity: { enabled: false, severity: warning, max_cognitive: 0, top: 0 } } }',
      {
        'analyze.rules.complexity.enabled': false,
        'analyze.rules.complexity.severity': 'warning',
        'analyze.rules.complexity.maxCognitive': 0,
        'analyze.rules.complexity.top': 0,
      },
    ],
    // Loop 14 decision 651: cd-depth's five.
    [
      'analyze: { rules: { cd-depth: { enabled: false, severity: error, min_hidden: 0, min_buried: 2, top: 7 } } }',
      {
        'analyze.rules.cd-depth.enabled': false,
        'analyze.rules.cd-depth.severity': 'error',
        'analyze.rules.cd-depth.minHidden': 0,
        'analyze.rules.cd-depth.minBuried': 2,
        'analyze.rules.cd-depth.top': 7,
      },
    ],
  ])('%s sets exactly %j (L5a)', (line, set) => {
    const doc = parseConfigFile(`version: 1\n${line}\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    const given = Object.fromEntries(
      Object.entries(layer.values).filter(([, v]) => v !== undefined),
    );
    expect(given).toEqual(set);
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    expect(leaf(r, 'analyze.rules.unreachable-code.severity')).toEqual({
      value: 'warning',
      layer: 'default',
      source: 'built-in',
    });
  });

  it('max_file_size_bytes maps to maxFileSizeBytes', () => {
    const doc = parseConfigFile('version: 1\nmax_file_size_bytes: 1024\n', SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['maxFileSizeBytes']).toBe(1024);
  });

  // Issue 113.
  it('store.falkor.max_rows_per_file maps to store.maxRowsPerFile', () => {
    const doc = parseConfigFile('version: 1\nstore: { falkor: { max_rows_per_file: 900 } }\n', SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['store.maxRowsPerFile']).toBe(900);
  });

  it.each([
    ['auto', false, false],
    ['auto', true, true],
    ['true', false, true],
    ['false', true, false],
  ])('consumers.vscode %s with vscodeHost %s resolves to %s', (vscode, vscodeHost, expected) => {
    const doc = parseConfigFile(
      `version: 1\nconsumers: { inspect: true, store: memory, vscode: ${vscode} }\n`,
      SRC,
    );
    const { layer } = configFileLayer(doc, SRC, { vscodeHost });
    expect(layer.values['consumers.vscode']).toBe(expected);
    expect(layer.values['consumers.inspect']).toBe(true);
    expect(layer.values['consumers.store']).toBe('memory');
    expect(layer.values).not.toHaveProperty('consumers');
  });

  it.each([
    ['store', 'consumers: { store: falkor }', { store: 'falkor' }],
    ['inspect', 'consumers: { inspect: true }', { inspect: true }],
    ['vscode', 'consumers: { vscode: true }', { vscode: true }],
    ['none', 'consumers: {}', {}],
  ])('a file setting only %s sets that switch; the others fall through', (_name, line, set) => {
    const doc = parseConfigFile(`version: 1\n${line}\n`, SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    const r = resolveConfig([{ layer: 'default', source: 'cwd', values: { root: '/w' } }, layer]);
    const defaults = { inspect: false, store: 'memory', vscode: false };
    for (const key of ['inspect', 'store', 'vscode'] as const) {
      const fromFile = Object.hasOwn(set, key);
      expect(r.consumers[key]).toEqual(
        fromFile
          ? { value: Reflect.get(set, key), layer: 'file', source: SRC }
          : { value: defaults[key], layer: 'default', source: 'built-in' },
      );
    }
  });

  it.each([
    ['no version', 'include: [src]\n', 'version'],
    ['version 2', 'version: 2\n', 'version'],
    ['the file cannot set the root', 'version: 1\nroot: /elsewhere\n', 'root'],
    ['a misspelt key', 'version: 1\nincludes: [src]\n', 'includes'],
    ['a misspelt nested key', 'version: 1\nwatch: { debounce: 5 }\n', 'watch.debounce'],
    [
      'a consumers.store not in the enum',
      'version: 1\nconsumers: { store: none }\n',
      'consumers.store',
    ],
    [
      'a consumers.inspect not a boolean',
      'version: 1\nconsumers: { inspect: auto }\n',
      'consumers.inspect',
    ],
    ['host lives under store.falkor', 'version: 1\nstore: { host: x }\n', 'store.host'],
    [
      'a quoted port is a string',
      'version: 1\nstore: { falkor: { port: "6382" } }\n',
      'store.falkor.port',
    ],
    ['a port above 65535', 'version: 1\nstore: { falkor: { port: 70000 } }\n', 'store.falkor.port'],
    ['a zero debounce', 'version: 1\nwatch: { debounce_ms: 0 }\n', 'watch.debounce_ms'],
    [
      'a negative rescan interval',
      'version: 1\nwatch: { rescan_interval_ms: -1 }\n',
      'watch.rescan_interval_ms',
    ],
    // Round two (R7).
    [
      'a fractional rescan interval',
      'version: 1\nwatch: { rescan_interval_ms: 1.5 }\n',
      'watch.rescan_interval_ms',
    ],
    // Decision 264.
    [
      'a negative cascade budget',
      'version: 1\nwatch: { cascade_budget_ms: -1 }\n',
      'watch.cascade_budget_ms',
    ],
    [
      'a fractional cascade budget',
      'version: 1\nwatch: { cascade_budget_ms: 0.5 }\n',
      'watch.cascade_budget_ms',
    ],
    [
      'a cascade budget given as text',
      'version: 1\nwatch: { cascade_budget_ms: "1000" }\n',
      'watch.cascade_budget_ms',
    ],
    ['YAML 1.2: yes is a string', 'version: 1\nlanguages: { python: yes }\n', 'languages.python'],
    ['include not a list', 'version: 1\ninclude: src\n', 'include'],
    [
      'an extra consumers key',
      'version: 1\nconsumers: { inspect: true, store: memory, vscode: false, x: 1 }\n',
      'consumers.x',
    ],
    [
      'an extra store.falkor key',
      'version: 1\nstore: { falkor: { hots: h } }\n',
      'store.falkor.hots',
    ],
    ['an extra resolve key', 'version: 1\nresolve: { per_file: 5 }\n', 'resolve.per_file'],
    [
      'an extra resolve.python key',
      'version: 1\nresolve: { python: { roots: [src] } }\n',
      'resolve.python.roots',
    ],
    // U9.1.3 (decision 542): off or fill, no auto; no other key under typescript.
    [
      'a typescript checker of auto',
      'version: 1\nresolve: { typescript: { checker: auto } }\n',
      'resolve.typescript.checker',
    ],
    [
      'an extra resolve.typescript key',
      'version: 1\nresolve: { typescript: { tsserver: fill } }\n',
      'resolve.typescript.tsserver',
    ],
    [
      'source_roots neither auto nor a list',
      'version: 1\nresolve: { python: { source_roots: manual } }\n',
      'resolve.python.source_roots',
    ],
    [
      'a source_roots entry with a leading ./',
      'version: 1\nresolve: { python: { source_roots: [src, ./lib] } }\n',
      'resolve.python.source_roots.1',
    ],
    [
      'a source_roots entry that is the root itself',
      'version: 1\nresolve: { python: { source_roots: [.] } }\n',
      'resolve.python.source_roots.0',
    ],
    ['a zero per_file_ms', 'version: 1\nresolve: { per_file_ms: 0 }\n', 'resolve.per_file_ms'],
    // Loop 15 decision 676: off or fill, no auto.
    [
      'a Python checker switch that is neither off nor fill',
      'version: 1\nresolve: { python: { checker: auto } }\n',
      'resolve.python.checker',
    ],
    [
      'a fractional per_site_ms',
      'version: 1\nresolve: { per_site_ms: 1.5 }\n',
      'resolve.per_site_ms',
    ],
    ['a zero max_file_size_bytes', 'version: 1\nmax_file_size_bytes: 0\n', 'max_file_size_bytes'],
    ['an empty host', 'version: 1\nstore: { falkor: { host: "" } }\n', 'store.falkor.host'],
    [
      'a zero max_rows_per_file',
      'version: 1\nstore: { falkor: { max_rows_per_file: 0 } }\n',
      'store.falkor.max_rows_per_file',
    ],
    // Decision 157b, one row per rejected-input class, each naming the key path.
    ...ANALYZE_REJECTED.map(([name, rules, key]) => [name, `version: 1\nanalyze: ${rules}\n`, key]),
  ])('%s is a ConfigError on its key', (_name, text, key) => {
    const e = configError(() => parseConfigFile(text, SRC));
    expect([e.key, e.layer, e.source]).toEqual([key, 'file', SRC]);
    expect(e.message).toContain(SRC);
  });

  it.each([
    ['an empty file', ''],
    ['a list, not a mapping', '- a\n- b\n'],
    ['a YAML syntax error', 'version: 1\ninclude: [src\n'],
    ['a duplicate key', 'version: 1\nversion: 1\n'],
    // Post-implementation (sabotage): yaml reports an unresolved tag as a warning, not an error.
    ['an unresolved tag (a YAML warning)', 'version: 1\ninclude: [!foo src]\n'],
  ])('%s is a ConfigError on the document', (_name, text) => {
    const e = configError(() => parseConfigFile(text, SRC));
    expect([e.key, e.layer, e.source]).toEqual(['', 'file', SRC]);
    expect(e.message).toContain(SRC);
  });
});

// L2d (controller decisions 231 and 256): `tiers: { cfg: <boolean> }` switches the statement tier. The
// object is strict like every other, so a tier the file cannot switch (`expression`) or a misspelt one is
// a ConfigError naming its path; YAML 1.2 reads `off` and `no` as strings, never booleans. Absent, the
// built-in default true applies (the tier on, as L2c shipped it).
describe('tiers (L2d, decision 256)', () => {
  const root = { layer: 'default', source: 'cwd', values: { root: '/w' } } as const;

  it.each([true, false])('tiers.cfg %s maps to tiers.cfg with the file provenance', (cfg) => {
    const doc = parseConfigFile(`version: 1\ntiers: { cfg: ${String(cfg)} }\n`, SRC);
    expect(doc).toEqual({ version: 1, tiers: { cfg } });
    const { layer, warnings } = configFileLayer(doc, SRC, { vscodeHost: false });
    const given = Object.fromEntries(
      Object.entries(layer.values).filter(([, v]) => v !== undefined),
    );
    expect(given).toEqual({ 'tiers.cfg': cfg });
    expect(warnings).toEqual([]);
    expect(resolveConfig([root, layer]).tiers).toEqual({
      cfg: { value: cfg, layer: 'file', source: SRC },
    });
  });

  it.each(['tiers: {}', 'max_file_size_bytes: 1024'])(
    '%s sets no tier: tiers.cfg is the built-in true',
    (line) => {
      const doc = parseConfigFile(`version: 1\n${line}\n`, SRC);
      const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
      expect(layer.values['tiers.cfg']).toBeUndefined();
      expect(resolveConfig([root, layer]).tiers).toEqual({
        cfg: { value: true, layer: 'default', source: 'built-in' },
      });
    },
  );

  it('round-trips through stringifyConfigFile', () => {
    const doc = parseConfigFile('version: 1\ntiers: { cfg: false }\n', SRC);
    expect(parseConfigFile(stringifyConfigFile(doc), SRC)).toEqual(doc);
  });

  it.each([
    ['a quoted false is a string', 'version: 1\ntiers: { cfg: "false" }\n', 'tiers.cfg'],
    ['YAML 1.2: off is a string', 'version: 1\ntiers: { cfg: off }\n', 'tiers.cfg'],
    ['a number is not a boolean', 'version: 1\ntiers: { cfg: 0 }\n', 'tiers.cfg'],
    ['a null cfg', 'version: 1\ntiers: { cfg: null }\n', 'tiers.cfg'],
    [
      'the expression tier is not a file key',
      'version: 1\ntiers: { expression: true }\n',
      'tiers.expression',
    ],
    ['a misspelt tier', 'version: 1\ntiers: { cgf: false }\n', 'tiers.cgf'],
    ['tiers as a list', 'version: 1\ntiers: [cfg]\n', 'tiers'],
    ['tiers as a boolean', 'version: 1\ntiers: false\n', 'tiers'],
  ])('%s is a ConfigError on its key', (_name, text, key) => {
    const e = configError(() => parseConfigFile(text, SRC));
    expect([e.key, e.layer, e.source]).toEqual([key, 'file', SRC]);
    expect(e.message).toContain(SRC);
  });
});

// BMO-160 1a R1: `python: { requires_python: <value> }` maps to python.requiresPython. The file checks
// the value as resolveConfig does (releasesOf must read it as a range with a release 3.11 to 3.15), so
// a bad one is a ConfigError naming the file's own key path, the way every other file key fails.
describe('python.requires_python (BMO-160 1a R1)', () => {
  const root = { layer: 'default', source: 'cwd', values: { root: '/w' } } as const;

  it.each([
    ['auto', 'auto'],
    ['">=3.12"', '>=3.12'],
    ["'~=3.11'", '~=3.11'],
    ['">=3.9,<3.13"', '>=3.9,<3.13'],
  ])(
    'requires_python %s maps to python.requiresPython with the file provenance',
    (written, value) => {
      const doc = parseConfigFile(`version: 1\npython: { requires_python: ${written} }\n`, SRC);
      expect(doc).toEqual({ version: 1, python: { requires_python: value } });
      const { layer, warnings } = configFileLayer(doc, SRC, { vscodeHost: false });
      const given = Object.fromEntries(
        Object.entries(layer.values).filter(([, v]) => v !== undefined),
      );
      expect(given).toEqual({ 'python.requiresPython': value });
      expect(warnings).toEqual([]);
      expect(resolveConfig([root, layer]).python).toEqual({
        requiresPython: { value, layer: 'file', source: SRC },
      });
    },
  );

  it.each(['python: {}', 'tiers: { cfg: true }'])(
    '%s sets no range: python.requiresPython is the built-in auto',
    (line) => {
      const doc = parseConfigFile(`version: 1\n${line}\n`, SRC);
      const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
      expect(layer.values['python.requiresPython']).toBeUndefined();
      expect(resolveConfig([root, layer]).python).toEqual({
        requiresPython: { value: 'auto', layer: 'default', source: 'built-in' },
      });
    },
  );

  it('round-trips through stringifyConfigFile', () => {
    const doc = parseConfigFile('version: 1\npython: { requires_python: ">=3.12" }\n', SRC);
    expect(parseConfigFile(stringifyConfigFile(doc), SRC)).toEqual(doc);
  });

  it.each([
    // releasesOf reads it unread: its reason
    ['an unread specifier', '"===3.12"', 'specifier not read: ===3.12'],
    ['a pre-release', '">=3.12a1"', 'specifier not read: >=3.12a1'],
    ['an empty specifier', '""', 'specifier not read'],
    // a range with no release 3.11 to 3.15
    ['a range below 3.11 only', '"<3.11"', 'requires <3.11; no release 3.11 to 3.15 satisfies it'],
    [
      'a range above 3.15 only',
      '">=3.16"',
      'requires >=3.16; no release 3.11 to 3.15 satisfies it',
    ],
  ])('%s is a ConfigError on python.requires_python, with the reason', (_name, written, reason) => {
    const e = configError(() =>
      parseConfigFile(`version: 1\npython: { requires_python: ${written} }\n`, SRC),
    );
    expect([e.key, e.layer, e.source]).toEqual(['python.requires_python', 'file', SRC]);
    expect(e.message).toContain(SRC);
    expect(e.message).toContain(`python.requires_python: ${reason}`);
  });

  it.each([
    ['a number', 'version: 1\npython: { requires_python: 3.12 }\n', 'python.requires_python'],
    ['a list', 'version: 1\npython: { requires_python: [">=3.12"] }\n', 'python.requires_python'],
    ['a null', 'version: 1\npython: { requires_python: null }\n', 'python.requires_python'],
    [
      'the camelCase spelling',
      'version: 1\npython: { requiresPython: auto }\n',
      'python.requiresPython',
    ],
    ['an unknown python key', 'version: 1\npython: { version: "3.12" }\n', 'python.version'],
    ['python not a mapping', 'version: 1\npython: ">=3.12"\n', 'python'],
  ])('%s is a ConfigError on its key', (_name, text, key) => {
    const e = configError(() => parseConfigFile(text, SRC));
    expect([e.key, e.layer, e.source]).toEqual([key, 'file', SRC]);
    expect(e.message).toContain(SRC);
  });
});

// BMO-91 (decision 383): a config file's exclude adds to DEFAULT_EXCLUDES, keeping first occurrence
// in order; an omitted exclude leaves the default layer to win; exclude: [] keeps DEFAULT_EXCLUDES
// with the file's provenance.
describe('exclude adds to DEFAULT_EXCLUDES (BMO-91)', () => {
  const root = { layer: 'default', source: 'cwd', values: { root: '/w' } } as const;

  // BMO-91: an entry already built in, or written twice, appears once in file order.
  it('deduplicates built-in and repeated entries, keeping first occurrence (BMO-91)', () => {
    const doc = parseConfigFile(
      'version: 1\nexclude: ["b/**", "**/.git/**", "a/**", "b/**"]\n',
      SRC,
    );
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['exclude']).toEqual([...DEFAULT_EXCLUDES, 'b/**', 'a/**']);
  });

  // BMO-91: a file with no exclude leaves the built-in list, built in.
  it('a file with no exclude sets no exclude value so the built-in default wins (BMO-91)', () => {
    const doc = parseConfigFile('version: 1\n', SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['exclude']).toBeUndefined();
    expect(resolveConfig([root, layer]).exclude).toEqual({
      value: [...DEFAULT_EXCLUDES],
      layer: 'default',
      source: 'built-in',
    });
  });

  // BMO-91: an empty file exclude keeps every built-in, with the file's provenance.
  it('exclude: [] resolves to exactly DEFAULT_EXCLUDES with layer file (BMO-91)', () => {
    const doc = parseConfigFile('version: 1\nexclude: []\n', SRC);
    const { layer } = configFileLayer(doc, SRC, { vscodeHost: false });
    expect(layer.values['exclude']).toEqual([...DEFAULT_EXCLUDES]);
    expect(resolveConfig([root, layer]).exclude).toEqual({
      value: [...DEFAULT_EXCLUDES],
      layer: 'file',
      source: SRC,
    });
  });
});
