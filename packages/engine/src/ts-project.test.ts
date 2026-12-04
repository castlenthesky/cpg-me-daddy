// The engine's reading of TypeScript project configuration (sprint 87 part 1, controller decision
// 214 (a), (b), (c)). Expected values: ts-project.ts's doc comments applied by hand, the TypeScript
// handbook (Modules reference: "paths", "baseUrl"; TSConfig reference: "extends") and npm/bun
// `workspaces`. The first scenario is yggdrasil's own layout (tsconfig.base.json, apps/*/tsconfig.json
// with `paths: {"@/*": ["./src/*"]}`, packages with `exports` and `imports`). Nothing is captured from
// running the code.

import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  PackageJsonFields,
  TsConfigSettings,
  TsConfigUnknown,
  TsProjectConfig,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import {
  buildTsProject,
  decodeConfigText,
  isTsProjectFile,
  NO_ROOT_PACKAGE_JSON,
  parseJsonc,
  tsProjectWarnings,
} from './ts-project';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const ROOT = '/ws';
const j = (value: unknown): string => JSON.stringify(value);

function build(spec: Readonly<Record<string, string | undefined>>): TsProjectConfig {
  return buildTsProject(new Map(Object.entries(spec).map(([p, t]) => [wp(p), t])), ROOT);
}

const unknown = (reason: string) => ({ kind: 'unknown', reason }) as const;

/** The entry `buildTsProject` gives the tsconfig.json in `dir` of `spec`. */
const tsconfigOf = (spec: Readonly<Record<string, string | undefined>>, dir = '') =>
  build(spec).tsconfigs.get(dir);

const workspaceOf = (spec: Readonly<Record<string, string | undefined>>) =>
  build(spec).workspacePackages;

describe('isTsProjectFile: package.json and tsconfig*.json, by last segment', () => {
  it.each([
    ['package.json', true],
    ['packages/a/package.json', true],
    ['tsconfig.json', true],
    ['tsconfig.base.json', true],
    ['apps/x/tsconfig-build.json', true],
    ['jsconfig.json', false],
    ['package.json.bak', false],
    ['mypackage.json', false],
    ['tsconfig.ts', false],
    ['tsconfigs/base.json', false],
    ['configs/tsconfig', false],
    ['package.json/x.ts', false],
  ])('%s: %s', (path, expected) => {
    expect(isTsProjectFile(wp(path))).toBe(expected);
  });
});

describe('decodeConfigText: UTF-8, a byte order mark dropped', () => {
  it('decodes, drops a BOM, and refuses invalid UTF-8', () => {
    const text = '{"a":"é"}';
    expect(decodeConfigText(new TextEncoder().encode(text))).toBe(text);
    expect(decodeConfigText(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]))).toBe('{}');
    expect(decodeConfigText(new Uint8Array([0x7b, 0xff, 0x7d]))).toBeUndefined();
    expect(decodeConfigText(new Uint8Array([0x80]))).toBeUndefined();
  });
});

describe('parseJsonc: comments and trailing commas, nothing else', () => {
  it.each([
    ['{"a": 1}', { a: 1 }],
    ['// lead\n{"a": 1}', { a: 1 }],
    ['{"a": /* x */ 1}', { a: 1 }],
    ['{"a": 1,}', { a: 1 }],
    ['[1, 2,]', [1, 2]],
    ['{"a": [1,], "b": 2, /* t */ }', { a: [1], b: 2 }],
    ['{"a": 1, // last\n}', { a: 1 }],
    ['{"a": 1}\n// at the end', { a: 1 }],
    ['{"u": "http://x/*y*/"}', { u: 'http://x/*y*/' }],
    ['{"q": "a\\"//b", "c": 1}', { q: 'a"//b', c: 1 }],
    ['{"s": "a,}", "t": ",]"}', { s: 'a,}', t: ',]' }],
    ['{"e": "x\\\\"} // a comment after an escaped backslash', { e: 'x\\' }],
    ['/* a */ /* b */ 3', 3],
  ])('%j', (text, expected) => {
    expect(parseJsonc(text)).toEqual(expected);
  });

  it.each([
    ['{"a": 1 /* open'],
    ['{"a": 1,,}'],
    ['{a: 1}'],
    ["{'a': 1}"],
    [''],
    ['{"a": 1} trailing'],
  ])('refuses %j', (text) => {
    expect(parseJsonc(text)).toBeUndefined();
  });

  it('keeps object keys in source order', () => {
    expect(Object.keys(parseJsonc('{"b": 1, /* c */ "a": 2,}') ?? {})).toEqual(['b', 'a']);
  });
});

// ── yggdrasil's layout ──

const YGGDRASIL = {
  'package.json': j({
    name: 'yggdrasil-monorepo',
    private: true,
    workspaces: { packages: ['packages/*', 'apps/*'], catalog: { react: '^19.2.8' } },
  }),
  'tsconfig.base.json': `{
  // shared by every package
  "compilerOptions": { "moduleResolution": "Bundler", "strict": true, },
}`,
  'apps/yggdrasil/package.json': j({ name: '@ygg/app' }),
  'apps/yggdrasil/tsconfig.json': j({
    extends: '../../tsconfig.base.json',
    compilerOptions: { paths: { '@/*': ['./src/*'] } },
    include: ['**/*.ts', '**/*.tsx'],
  }),
  'packages/design-system/package.json': j({
    name: '@ygg/ds',
    exports: {
      './cn': { types: './src/cn.ts', import: './src/cn.ts' },
      './*': { types: './src/components/*/index.ts', import: './src/components/*/index.ts' },
    },
    imports: { '#cn': './src/cn.ts', '#*': './src/*.tsx' },
  }),
  'packages/design-system/tsconfig.json': j({
    extends: '../../tsconfig.base.json',
    compilerOptions: { rootDir: 'src' },
    include: ['src'],
  }),
  'packages/design-tokens/package.json': j({
    name: '@ygg/tokens',
    main: './src/index.ts',
    types: './src/index.ts',
    module: './src/index.ts',
  }),
};

describe("buildTsProject: yggdrasil's layout", () => {
  it('reads every tsconfig.json through its extends, every package.json, and the workspace', () => {
    const project = build(YGGDRASIL);
    expect(project).toStrictEqual({
      tsconfigs: new Map([
        [
          'apps/yggdrasil',
          {
            kind: 'tsconfig',
            paths: {
              base: 'apps/yggdrasil',
              entries: [{ pattern: '@/*', substitutions: ['./src/*'] }],
            },
          },
        ],
        ['packages/design-system', { kind: 'tsconfig' }],
      ]),
      packageJsons: new Map([
        ['', { kind: 'package', name: 'yggdrasil-monorepo' }],
        ['apps/yggdrasil', { kind: 'package', name: '@ygg/app' }],
        [
          'packages/design-system',
          {
            kind: 'package',
            name: '@ygg/ds',
            exports: {
              './cn': { types: './src/cn.ts', import: './src/cn.ts' },
              './*': {
                types: './src/components/*/index.ts',
                import: './src/components/*/index.ts',
              },
            },
            imports: { '#cn': './src/cn.ts', '#*': './src/*.tsx' },
          },
        ],
        [
          'packages/design-tokens',
          { kind: 'package', name: '@ygg/tokens', main: './src/index.ts', types: './src/index.ts' },
        ],
      ]),
      workspacePackages: new Map([
        ['@ygg/app', 'apps/yggdrasil'],
        ['@ygg/ds', 'packages/design-system'],
        ['@ygg/tokens', 'packages/design-tokens'],
      ]),
    });
    // Each map in `texts` order.
    expect([...project.packageJsons.keys()]).toEqual([
      '',
      'apps/yggdrasil',
      'packages/design-system',
      'packages/design-tokens',
    ]);
    expect([...project.tsconfigs.keys()]).toEqual(['apps/yggdrasil', 'packages/design-system']);
    const ws = project.workspacePackages;
    expect(ws instanceof Map ? [...ws.keys()] : ws).toEqual(['@ygg/app', '@ygg/ds', '@ygg/tokens']);
    expect(tsProjectWarnings(project)).toEqual([]);
  });
});

// ── package.json ──

describe('buildTsProject: packageJsons', () => {
  it('keeps the string fields and exports/imports as written (null included), at the directory', () => {
    const project = build({
      'a/b/package.json': j({
        name: 'a',
        version: '1.0.0',
        types: './t.d.ts',
        typings: './ty.d.ts',
        main: './m.js',
        exports: null,
        imports: { '#x': './x.ts' },
      }),
      'c/package.json': j({ name: 3, main: ['x'], types: null, typings: {} }),
    });
    expect(project.packageJsons).toStrictEqual(
      new Map([
        [
          'a/b',
          {
            kind: 'package',
            name: 'a',
            types: './t.d.ts',
            typings: './ty.d.ts',
            main: './m.js',
            exports: null,
            imports: { '#x': './x.ts' },
          },
        ],
        ['c', { kind: 'package' }],
      ]),
    );
  });

  it('keeps the key order of exports', () => {
    const entry = build({
      'package.json': j({ exports: { './b': './b.ts', './a': './a.ts' } }),
    }).packageJsons.get('');
    expect(entry?.kind === 'package' ? Object.keys(entry.exports ?? {}) : entry).toEqual([
      './b',
      './a',
    ]);
  });

  it.each([
    [undefined, 'p/package.json: could not be read as UTF-8 text'],
    ['{', 'p/package.json: not valid JSON'],
    ['[]', 'p/package.json: not a JSON object'],
    ['null', 'p/package.json: not a JSON object'],
    ['"x"', 'p/package.json: not a JSON object'],
  ])('%j: unknown', (text, reason) => {
    expect(build({ 'p/package.json': text }).packageJsons.get('p')).toStrictEqual(unknown(reason));
  });
});

// ── workspaces ──

const member = (name?: string) => j(name === undefined ? {} : { name });

describe('buildTsProject: workspacePackages', () => {
  it('no root package.json, or an unreadable one: unknown', () => {
    expect(workspaceOf({ 'p/package.json': member('p') })).toStrictEqual(
      unknown(NO_ROOT_PACKAGE_JSON),
    );
    expect(NO_ROOT_PACKAGE_JSON).toBe('no package.json at the workspace root was read');
    expect(workspaceOf({ 'package.json': '{' })).toStrictEqual(
      unknown('package.json: not valid JSON'),
    );
  });

  it('no workspaces, or { packages } absent: no workspace package', () => {
    const others = { 'packages/a/package.json': member('a') };
    expect(workspaceOf({ 'package.json': j({ name: 'r' }), ...others })).toStrictEqual(new Map());
    expect(
      workspaceOf({ 'package.json': j({ workspaces: { nohoist: ['x'] } }), ...others }),
    ).toStrictEqual(new Map());
  });

  it('an array or { packages }: members by the glob, in texts order; others are not members', () => {
    const tree = {
      'packages/b/package.json': member('@s/b'),
      'other/c/package.json': member('c'),
      'packages/a/package.json': member('a'),
      'packages/group/d/package.json': member('d'),
    };
    const expected = new Map([
      ['@s/b', 'packages/b'],
      ['a', 'packages/a'],
    ]);
    const asArray = workspaceOf({ 'package.json': j({ workspaces: ['packages/*'] }), ...tree });
    expect(asArray).toStrictEqual(expected);
    expect(asArray instanceof Map ? [...asArray.keys()] : asArray).toEqual(['@s/b', 'a']);
    expect(
      workspaceOf({ 'package.json': j({ workspaces: { packages: ['packages/*'] } }), ...tree }),
    ).toStrictEqual(expected);
  });

  it('negation, ./ and a trailing /, ** and ? patterns', () => {
    const tree = {
      'packages/a/package.json': member('a'),
      'packages/legacy/package.json': member('legacy'),
      'packages/group/d/package.json': member('d'),
      'tools/x/package.json': member('x'),
      'tools/xy/package.json': member('xy'),
    };
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['./packages/**/', '!packages/legacy', 'tools/?'] }),
        ...tree,
      }),
    ).toStrictEqual(
      new Map([
        ['a', 'packages/a'],
        ['d', 'packages/group/d'],
        ['x', 'tools/x'],
      ]),
    );
  });

  it.each([['"packages/*"'], ['[3]'], ['{ "packages": "x" }'], ['{ "packages": [1] }'], ['null']])(
    'workspaces %s: unknown',
    (workspaces) => {
      expect(workspaceOf({ 'package.json': `{ "workspaces": ${workspaces} }` })).toStrictEqual(
        unknown('package.json: workspaces is neither a list of strings nor { packages }'),
      );
    },
  );

  it.each([
    ['packages/{a,b}'],
    ['packages/[ab]'],
    ['packages/@(a|b)'],
    ['../outside/*'],
    ['packages/../x'],
    ['/packages/*'],
    [''],
    ['!'],
    ['./'],
    ['a!b'],
    ['packages\\a'],
  ])('a pattern the engine does not read: %j', (pattern) => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*', pattern] }),
        'packages/a/package.json': member('a'),
      }),
    ).toStrictEqual(unknown(`package.json: workspaces pattern ${pattern} is not read`));
  });

  it("a member's unknown entry makes the map unknown; a member with no name is passed over", () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*'] }),
        'packages/a/package.json': member('a'),
        'packages/b/package.json': '{',
      }),
    ).toStrictEqual(unknown('packages/b/package.json: not valid JSON'));
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*'] }),
        'packages/a/package.json': member(),
        'packages/b/package.json': member('b'),
      }),
    ).toStrictEqual(new Map([['b', 'packages/b']]));
  });

  it('two members with one name: unknown, naming both directories in texts order', () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*', 'apps/*'] }),
        'packages/y/package.json': member('dup'),
        'apps/x/package.json': member('dup'),
      }),
    ).toStrictEqual(unknown('two workspace packages are named dup: packages/y, apps/x'));
  });
});

// ── tsconfig.json ──

const tsconfig = (compilerOptions: unknown, more: Readonly<Record<string, unknown>> = {}) =>
  j({ compilerOptions, ...more });

describe('buildTsProject: tsconfigs, settings and the declaring directory', () => {
  it('baseUrl and paths in one file: base is baseUrl; patterns in key order, substitutions as written', () => {
    expect(
      tsconfigOf({
        'tsconfig.json': tsconfig({
          baseUrl: './src',
          paths: { '~/*': ['lib/*', 'vendor/*'], exact: ['x/exact.ts'] },
        }),
      }),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'src',
      paths: {
        base: 'src',
        entries: [
          { pattern: '~/*', substitutions: ['lib/*', 'vendor/*'] },
          { pattern: 'exact', substitutions: ['x/exact.ts'] },
        ],
      },
    });
  });

  it("baseUrl '.' at the root is ''; only an exact tsconfig.json has an entry", () => {
    const project = build({
      'tsconfig.json': tsconfig({ baseUrl: '.' }),
      'tsconfig.app.json': tsconfig({ baseUrl: 'app' }),
      'x/tsconfig.json': tsconfig({}),
    });
    expect(project.tsconfigs).toStrictEqual(
      new Map([
        ['', { kind: 'tsconfig', baseUrl: '' }],
        ['x', { kind: 'tsconfig' }],
      ]),
    );
  });

  it('a base declares baseUrl, the child paths: substitutions resolve against the baseUrl', () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ baseUrl: '.' }),
          'apps/x/tsconfig.json': j({
            extends: '../../tsconfig.base.json',
            compilerOptions: { paths: { '@/*': ['apps/x/src/*'] } },
          }),
        },
        'apps/x',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: '',
      paths: { base: '', entries: [{ pattern: '@/*', substitutions: ['apps/x/src/*'] }] },
    });
  });

  it('a base declares paths and no baseUrl: its own directory; a child baseUrl moves the base', () => {
    const SHARED = {
      'config/tsconfig.shared.json': tsconfig({ paths: { '@lib/*': ['../libs/*'] } }),
    };
    const entries = [{ pattern: '@lib/*', substitutions: ['../libs/*'] }];
    expect(
      tsconfigOf(
        { ...SHARED, 'apps/y/tsconfig.json': j({ extends: '../../config/tsconfig.shared.json' }) },
        'apps/y',
      ),
    ).toStrictEqual({ kind: 'tsconfig', paths: { base: 'config', entries } });
    expect(
      tsconfigOf(
        {
          ...SHARED,
          'apps/z/tsconfig.json': j({
            extends: '../../config/tsconfig.shared.json',
            compilerOptions: { baseUrl: './src' },
          }),
        },
        'apps/z',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'apps/z/src',
      paths: { base: 'apps/z/src', entries },
    });
  });

  it("a child's paths replace its base's whole", () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ paths: { 'a/*': ['a/*'], 'c/*': ['c/*'] } }),
          'p/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { paths: { 'b/*': ['b/*'] } },
          }),
        },
        'p',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      paths: { base: 'p', entries: [{ pattern: 'b/*', substitutions: ['b/*'] }] },
    });
  });

  it('extends a list: later bases override earlier ones, the file itself last', () => {
    expect(
      tsconfigOf({
        'tsconfig.a.json': tsconfig({ baseUrl: 'a', paths: { 'p/*': ['pa/*'] } }),
        'tsconfig.b.json': tsconfig({ baseUrl: 'b' }),
        'tsconfig.json': j({ extends: ['./tsconfig.a.json', './tsconfig.b.json'] }),
      }),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'b',
      paths: { base: 'b', entries: [{ pattern: 'p/*', substitutions: ['pa/*'] }] },
    });
    expect(
      tsconfigOf({
        'tsconfig.a.json': tsconfig({ baseUrl: 'a' }),
        'tsconfig.json': j({ extends: ['./tsconfig.a.json'], compilerOptions: { baseUrl: 'own' } }),
      }),
    ).toStrictEqual({ kind: 'tsconfig', baseUrl: 'own' });
  });

  it('extends without .json, and an absolute extends inside the root', () => {
    const BASE = { 'configs/tsconfig.base.json': tsconfig({ baseUrl: '.' }) };
    const expected = { kind: 'tsconfig', baseUrl: 'configs' };
    expect(
      tsconfigOf({ ...BASE, 'tsconfig.json': j({ extends: './configs/tsconfig.base' }) }),
    ).toStrictEqual(expected);
    expect(
      tsconfigOf({ ...BASE, 'tsconfig.json': j({ extends: '/ws/configs/tsconfig.base.json' }) }),
    ).toStrictEqual(expected);
  });

  it('a JSONC tsconfig with comments and trailing commas', () => {
    expect(
      tsconfigOf({
        'tsconfig.json': `{
  /* paths */
  "compilerOptions": {
    "paths": { "@/*": ["./src/*",], }, // alias
  },
}`,
      }),
    ).toStrictEqual({
      kind: 'tsconfig',
      paths: { base: '', entries: [{ pattern: '@/*', substitutions: ['./src/*'] }] },
    });
  });
});

describe('buildTsProject: tsconfigs extending a workspace package', () => {
  const WORKSPACE = {
    'package.json': j({ workspaces: ['packages/*'] }),
    'packages/tsconfig/package.json': member('@acme/tsconfig'),
    'packages/tsconfig/tsconfig.json': tsconfig({ baseUrl: '.' }),
    'packages/tsconfig/tsconfig.base.json': tsconfig({ paths: { '#lib/*': ['./lib/*'] } }),
    'packages/cfg/package.json': j({ name: '@acme/cfg', tsconfig: './tsconfig.lib.json' }),
    'packages/cfg/tsconfig.lib.json': tsconfig({ baseUrl: 'lib' }),
    'packages/exp/package.json': j({ name: '@acme/exp', exports: { './*': './*' } }),
    'packages/exp/tsconfig.json': tsconfig({}),
    'packages/plain/package.json': member('plain'),
    'packages/plain/sub/tsconfig.json': tsconfig({ baseUrl: '.' }),
  };
  const at = (extendsValue: string) =>
    tsconfigOf({ ...WORKSPACE, 'apps/a/tsconfig.json': j({ extends: extendsValue }) }, 'apps/a');

  it('N/S is S in the package; N alone is its tsconfig field, else its tsconfig.json', () => {
    const LIB = {
      kind: 'tsconfig',
      paths: {
        base: 'packages/tsconfig',
        entries: [{ pattern: '#lib/*', substitutions: ['./lib/*'] }],
      },
    };
    expect(at('@acme/tsconfig/tsconfig.base.json')).toStrictEqual(LIB);
    expect(at('@acme/tsconfig/tsconfig.base')).toStrictEqual(LIB);
    expect(at('@acme/tsconfig')).toStrictEqual({ kind: 'tsconfig', baseUrl: 'packages/tsconfig' });
    expect(at('@acme/cfg')).toStrictEqual({ kind: 'tsconfig', baseUrl: 'packages/cfg/lib' });
    expect(at('plain/sub/tsconfig.json')).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'packages/plain/sub',
    });
  });

  it('through exports, or a package the workspace does not hold: unknown', () => {
    expect(at('@acme/exp/tsconfig.json')).toStrictEqual(
      unknown(
        'apps/a/tsconfig.json: extends @acme/exp/tsconfig.json, through exports, which the engine does not read',
      ),
    );
    expect(at('@tsconfig/node20/tsconfig.json')).toStrictEqual(
      unknown(
        'apps/a/tsconfig.json: extends @tsconfig/node20/tsconfig.json, a package the workspace does not hold',
      ),
    );
    expect(
      tsconfigOf(
        {
          'packages/tsconfig/tsconfig.json': tsconfig({}),
          'apps/a/tsconfig.json': j({ extends: '@acme/tsconfig' }),
        },
        'apps/a',
      ),
    ).toStrictEqual(
      unknown(
        'apps/a/tsconfig.json: extends @acme/tsconfig, a package the workspace does not hold',
      ),
    );
    expect(at('@acme/tsconfig/missing.json')).toStrictEqual(
      unknown(
        'apps/a/tsconfig.json: extends @acme/tsconfig/missing.json, which the engine does not read',
      ),
    );
  });
});

describe('buildTsProject: tsconfigs that cannot be read whole are unknown', () => {
  it.each([
    [{ 'tsconfig.json': undefined }, 'tsconfig.json: could not be read as UTF-8 text'],
    [{ 'tsconfig.json': '{ "compilerOptions": ' }, 'tsconfig.json: not valid JSON'],
    [{ 'tsconfig.json': '[]' }, 'tsconfig.json: not a JSON object'],
    [
      { 'tsconfig.json': j({ compilerOptions: [] }) },
      'tsconfig.json: compilerOptions is not an object',
    ],
    [
      { 'tsconfig.json': j({ extends: 5 }) },
      'tsconfig.json: extends is not a string or a list of strings',
    ],
    [
      { 'tsconfig.json': j({ extends: '' }) },
      'tsconfig.json: extends is not a string or a list of strings',
    ],
    [
      { 'tsconfig.json': j({ extends: ['./tsconfig.a.json', 3] }) },
      'tsconfig.json: extends is not a string or a list of strings',
    ],
    [
      { 'tsconfig.json': j({ extends: './base.json' }) },
      'tsconfig.json: extends ./base.json, which the engine does not read',
    ],
    [
      { 'tsconfig.json': j({ extends: '../outside/tsconfig.json' }) },
      'tsconfig.json: extends ../outside/tsconfig.json, outside the workspace',
    ],
    [
      { 'tsconfig.json': j({ extends: '/etc/tsconfig.json' }) },
      'tsconfig.json: extends /etc/tsconfig.json, outside the workspace',
    ],
    [
      { 'tsconfig.json': j({ extends: '/wsx/tsconfig.json' }), 'wsx/tsconfig.json': '{}' },
      'tsconfig.json: extends /wsx/tsconfig.json, outside the workspace',
    ],
    [{ 'tsconfig.json': j({ extends: './tsconfig.json' }) }, 'tsconfig.json: extends cycle'],
    [{ 'tsconfig.json': tsconfig({ baseUrl: 3 }) }, 'tsconfig.json: baseUrl is not a string'],
    [
      { 'tsconfig.json': tsconfig({ baseUrl: '..' }) },
      'tsconfig.json: baseUrl lies outside the workspace',
    ],
    [
      { 'tsconfig.json': tsconfig({ baseUrl: '${configDir}/src' }) },
      'tsconfig.json: baseUrl uses ${configDir}, which the engine does not read',
    ],
    [{ 'tsconfig.json': tsconfig({ paths: ['x'] }) }, 'tsconfig.json: paths is not an object'],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*/*': ['a/*'] } }) },
      'tsconfig.json: paths pattern a/*/* holds more than one *',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': [] } }) },
      'tsconfig.json: paths a/* is not a non-empty list of strings',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': 'a/*' } }) },
      'tsconfig.json: paths a/* is not a non-empty list of strings',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': ['a/*', 3] } }) },
      'tsconfig.json: paths a/* is not a non-empty list of strings',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': ['${configDir}/a/*'] } }) },
      'tsconfig.json: paths a/* substitution ${configDir}/a/* uses ${configDir}, which the engine does not read',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': ['/abs/a/*'] } }) },
      'tsconfig.json: paths a/* substitution /abs/a/* is absolute, which the engine does not read',
    ],
    [
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': ['x/*/y/*'] } }) },
      'tsconfig.json: paths a/* substitution x/*/y/* holds more than one *',
    ],
  ])('%j', (spec, reason) => {
    expect(tsconfigOf(spec)).toStrictEqual(unknown(reason));
  });

  it("a base's unknown is its child's; a cycle is reported at the file repeated", () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': '{ nope }',
          'apps/x/tsconfig.json': j({ extends: '../../tsconfig.base.json' }),
        },
        'apps/x',
      ),
    ).toStrictEqual(unknown('tsconfig.base.json: not valid JSON'));
    const cycle = build({
      'a/tsconfig.json': j({ extends: '../b/tsconfig.json' }),
      'b/tsconfig.json': j({ extends: '../a/tsconfig.json' }),
    });
    expect(cycle.tsconfigs).toStrictEqual(
      new Map([
        ['a', unknown('a/tsconfig.json: extends cycle')],
        ['b', unknown('b/tsconfig.json: extends cycle')],
      ]),
    );
  });

  it('a solution-style config governs no file; files or include naming something does', () => {
    const NONE = unknown('tsconfig.json: governs no file (files and include empty)');
    const refs = [{ path: './tsconfig.app.json' }];
    expect(tsconfigOf({ 'tsconfig.json': j({ files: [], references: refs }) })).toStrictEqual(NONE);
    expect(tsconfigOf({ 'tsconfig.json': j({ include: [] }) })).toStrictEqual(NONE);
    expect(tsconfigOf({ 'tsconfig.json': j({ include: [], files: [] }) })).toStrictEqual(NONE);
    expect(tsconfigOf({ 'tsconfig.json': j({ files: [], include: ['src'] }) })).toStrictEqual({
      kind: 'tsconfig',
    });
    expect(tsconfigOf({ 'tsconfig.json': j({ include: [], files: ['a.ts'] }) })).toStrictEqual({
      kind: 'tsconfig',
    });
    // Inherited: a base's empty include governs the child's too, unless the child replaces it.
    const BASE = { 'tsconfig.base.json': j({ include: [] }) };
    expect(
      tsconfigOf({ ...BASE, 'tsconfig.json': j({ extends: './tsconfig.base.json' }) }),
    ).toStrictEqual(NONE);
    expect(
      tsconfigOf({
        ...BASE,
        'tsconfig.json': j({ extends: './tsconfig.base.json', include: ['src'] }),
      }),
    ).toStrictEqual({ kind: 'tsconfig' });
  });
});

describe('tsProjectWarnings', () => {
  it('one per distinct reason: package.jsons, the workspace (not NO_ROOT_PACKAGE_JSON), tsconfigs', () => {
    const project: TsProjectConfig = {
      tsconfigs: new Map<string, TsConfigSettings | TsConfigUnknown>([
        ['a', unknown('tsconfig.base.json: not valid JSON')],
        ['ok', { kind: 'tsconfig' }],
        ['b', unknown('tsconfig.base.json: not valid JSON')],
        ['c', unknown('c/tsconfig.json: compilerOptions is not an object')],
      ]),
      packageJsons: new Map<string, PackageJsonFields | TsConfigUnknown>([
        ['', { kind: 'package' }],
        ['p', unknown('p/package.json: not valid JSON')],
      ]),
      workspacePackages: unknown('package.json: workspaces pattern {a} is not read'),
    };
    expect(tsProjectWarnings(project)).toEqual([
      'ts config: p/package.json: not valid JSON',
      'ts config: package.json: workspaces pattern {a} is not read',
      'ts config: tsconfig.base.json: not valid JSON',
      'ts config: c/tsconfig.json: compilerOptions is not an object',
    ]);
    expect(
      tsProjectWarnings({
        ...project,
        workspacePackages: unknown('p/package.json: not valid JSON'),
      }),
    ).toEqual([
      'ts config: p/package.json: not valid JSON',
      'ts config: tsconfig.base.json: not valid JSON',
      'ts config: c/tsconfig.json: compilerOptions is not an object',
    ]);
    expect(
      tsProjectWarnings({
        tsconfigs: new Map(),
        packageJsons: new Map(),
        workspacePackages: unknown(NO_ROOT_PACKAGE_JSON),
      }),
    ).toEqual([]);
  });
});

// ── round two: the cross-model review's named defects (r2-N is the review's finding N) ──

describe('round two: isTsProjectFile, decodeConfigText and parseJsonc', () => {
  it.each([
    ['lib/tsconfiglib.json', true], // r2-1: any last segment starting tsconfig and ending .json
    ['nottsconfig.json', false],
  ])('%s: %s', (path, expected) => {
    expect(isTsProjectFile(wp(path))).toBe(expected);
  });

  it('r2-20: only a leading byte order mark is dropped', () => {
    expect(decodeConfigText(new Uint8Array([0x61, 0xef, 0xbb, 0xbf, 0x62]))).toBe('a﻿b');
  });

  it('r2-18: a line comment inside a block comment, and a block comment inside a line comment', () => {
    expect(parseJsonc('{ "a": /* // */ 1 }')).toEqual({ a: 1 });
    expect(parseJsonc('{ "a": 1 // /*\n */ }')).toBeUndefined();
  });
});

describe('round two: packageJsons', () => {
  it('r2-17: package.json is read as JSONC too', () => {
    expect(
      build({ 'package.json': '{ "name": "r", /* c */ }' }).packageJsons.get(''),
    ).toStrictEqual({ kind: 'package', name: 'r' });
  });

  it('r2-19: string exports and imports are kept as written', () => {
    expect(
      build({ 'package.json': j({ exports: './index.js', imports: './x.js' }) }).packageJsons.get(
        '',
      ),
    ).toStrictEqual({ kind: 'package', exports: './index.js', imports: './x.js' });
  });
});

describe('round two: workspacePackages', () => {
  it('r2-3: a pattern is anchored at the workspace root', () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*'] }),
        'packages/a/package.json': member('a'),
        'vendor/packages/a/package.json': member('nested'),
      }),
    ).toStrictEqual(new Map([['a', 'packages/a']]));
  });

  it('r2-4: a negation excludes a directory whatever the order of the patterns', () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['!packages/a', 'packages/*'] }),
        'packages/a/package.json': member('a'),
        'packages/b/package.json': member('b'),
      }),
    ).toStrictEqual(new Map([['b', 'packages/b']]));
  });

  it('r2-8: the ! goes first, then ./ and the trailing /', () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*', '!./packages/a/'] }),
        'packages/a/package.json': member('a'),
        'packages/b/package.json': member('b'),
      }),
    ).toStrictEqual(new Map([['b', 'packages/b']]));
  });

  it('r2-11: the first unknown wins: a pattern, then the members in texts order', () => {
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*', 'bad{'] }),
        'packages/a/package.json': '{',
      }),
    ).toStrictEqual(unknown('package.json: workspaces pattern bad{ is not read'));
    expect(
      workspaceOf({
        'package.json': j({ workspaces: ['packages/*'] }),
        'packages/a/package.json': member('dup'),
        'packages/b/package.json': '{',
        'packages/c/package.json': member('dup'),
      }),
    ).toStrictEqual(unknown('packages/b/package.json: not valid JSON'));
  });
});

describe('round two: tsconfigs', () => {
  it('r2-6: a bare extends names a package, even when a file of that name is beside it', () => {
    expect(
      tsconfigOf({
        'tsconfig.base.json': tsconfig({ baseUrl: 'base' }),
        'tsconfig.json': j({ extends: 'tsconfig.base.json' }),
      }),
    ).toStrictEqual(
      unknown('tsconfig.json: extends tsconfig.base.json, a package the workspace does not hold'),
    );
  });

  it('r2-7: an absolute baseUrl under the root is joined, one elsewhere is outside; ../ may stay inside', () => {
    expect(tsconfigOf({ 'tsconfig.json': tsconfig({ baseUrl: '/ws/src' }) })).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'src',
    });
    expect(tsconfigOf({ 'tsconfig.json': tsconfig({ baseUrl: '/etc/src' }) })).toStrictEqual(
      unknown('tsconfig.json: baseUrl lies outside the workspace'),
    );
    expect(tsconfigOf({ 'a/tsconfig.json': tsconfig({ baseUrl: '../src' }) }, 'a')).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'src',
    });
  });

  it('r2-9: one extends the engine cannot read makes the whole chain unknown', () => {
    expect(
      tsconfigOf({
        'tsconfig.a.json': tsconfig({ baseUrl: 'a' }),
        'tsconfig.json': j({ extends: ['./tsconfig.a.json', './missing.json'] }),
      }),
    ).toStrictEqual(
      unknown('tsconfig.json: extends ./missing.json, which the engine does not read'),
    );
  });

  it.each([
    // r2-10: compilerOptions (step 2) before extends (step 3) before the own settings (step 4),
    // and baseUrl before paths within step 4.
    [
      j({ compilerOptions: [], extends: './missing.json' }),
      'tsconfig.json: compilerOptions is not an object',
    ],
    [
      j({ extends: './missing.json', compilerOptions: { baseUrl: 3 } }),
      'tsconfig.json: extends ./missing.json, which the engine does not read',
    ],
    [tsconfig({ baseUrl: 3, paths: { 'a/*': [] } }), 'tsconfig.json: baseUrl is not a string'],
  ])('r2-10: the first unknown in step order: %s', (text, reason) => {
    expect(tsconfigOf({ 'tsconfig.json': text })).toStrictEqual(unknown(reason));
  });

  it('r2-12: files and include replace their bases independently', () => {
    const NONE = unknown('tsconfig.json: governs no file (files and include empty)');
    expect(
      tsconfigOf({
        'tsconfig.base.json': j({ files: [] }),
        'tsconfig.json': j({ extends: './tsconfig.base.json' }),
      }),
    ).toStrictEqual(NONE);
    expect(
      tsconfigOf({
        'tsconfig.base.json': j({ files: ['a.ts'] }),
        'tsconfig.json': j({ extends: './tsconfig.base.json', include: [] }),
      }),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it('r2-13: a solution-style entry is unknown, but a child extending that file gets its settings', () => {
    expect(
      build({
        'tsconfig.json': j({ include: [], compilerOptions: { baseUrl: 'src' } }),
        'apps/a/tsconfig.json': j({ extends: '../../tsconfig.json', include: ['src'] }),
      }).tsconfigs,
    ).toStrictEqual(
      new Map<string, TsConfigSettings | TsConfigUnknown>([
        ['', unknown('tsconfig.json: governs no file (files and include empty)')],
        ['apps/a', { kind: 'tsconfig', baseUrl: 'src' }],
      ]),
    );
  });

  it("r2-14: an empty paths object replaces the base's paths", () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ paths: { 'a/*': ['a/*'] } }),
          'p/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { paths: {} },
          }),
        },
        'p',
      ),
    ).toStrictEqual({ kind: 'tsconfig', paths: { base: 'p', entries: [] } });
  });

  it('r2-15: a base two extends branches share is no cycle', () => {
    expect(
      tsconfigOf({
        'tsconfig.d.json': tsconfig({ baseUrl: 'd' }),
        'tsconfig.b.json': j({ extends: './tsconfig.d.json', compilerOptions: { baseUrl: 'b' } }),
        'tsconfig.c.json': j({ extends: './tsconfig.d.json', compilerOptions: { baseUrl: 'c' } }),
        'tsconfig.json': j({ extends: ['./tsconfig.b.json', './tsconfig.c.json'] }),
      }),
    ).toStrictEqual({ kind: 'tsconfig', baseUrl: 'c' });
  });

  it('r2-5: a cycle names the file entered twice, which can be a base', () => {
    expect(
      build({
        'a/tsconfig.json': j({ extends: '../b/tsconfig.json' }),
        'b/tsconfig.json': j({ extends: '../c/tsconfig.json' }),
        'c/tsconfig.json': j({ extends: '../b/tsconfig.json' }),
      }).tsconfigs,
    ).toStrictEqual(
      new Map([
        ['a', unknown('b/tsconfig.json: extends cycle')],
        ['b', unknown('b/tsconfig.json: extends cycle')],
        ['c', unknown('c/tsconfig.json: extends cycle')],
      ]),
    );
  });

  it('r2-16: a package with exports is unknown with no subpath too', () => {
    expect(
      tsconfigOf(
        {
          'package.json': j({ workspaces: ['packages/*'] }),
          'packages/exp/package.json': j({ name: '@acme/exp', exports: { './*': './*' } }),
          'packages/exp/tsconfig.json': tsconfig({}),
          'apps/a/tsconfig.json': j({ extends: '@acme/exp' }),
        },
        'apps/a',
      ),
    ).toStrictEqual(
      unknown(
        'apps/a/tsconfig.json: extends @acme/exp, through exports, which the engine does not read',
      ),
    );
  });
});

// ── Sprint 87 part 2: localDependencies, the names a package.json installs from a local directory
// (buildTsProject's doc; ts-path never calls such a name external, C-RESOLVE may_not). ──

describe('buildTsProject: packageJsons localDependencies (sprint 87 part 2)', () => {
  it('file:, link: and portal: values of the four dependency lists, in list then key order', () => {
    const entry = build({
      'package.json': j({
        optionalDependencies: { opt: 'portal:../opt', z: '1.0.0' },
        peerDependencies: { peer: 'link:./peer' },
        devDependencies: { 'dev-b': 'file:./b', 'dev-a': 'file:./a', npm: 'npm:other@1' },
        dependencies: {
          lib: 'file:packages/lib',
          react: '^19',
          git: 'github:a/b',
          ws: 'workspace:*',
        },
      }),
    }).packageJsons.get('');
    expect(entry).toStrictEqual({
      kind: 'package',
      localDependencies: ['lib', 'dev-b', 'dev-a', 'peer', 'opt'],
    });
  });

  it('none: no field; a list that is not an object, or a value that is not a string, adds nothing', () => {
    const project = build({
      'a/package.json': j({ dependencies: { react: '^19' } }),
      'b/package.json': j({
        dependencies: ['file:./x'],
        devDependencies: 'file:./y',
        peerDependencies: { p: { path: 'file:./p' }, q: 'FILE:./q', r: ' file:./r' },
        optionalDependencies: null,
      }),
    });
    expect([...project.packageJsons.values()]).toStrictEqual([
      { kind: 'package' },
      { kind: 'package' },
    ]);
  });
});
