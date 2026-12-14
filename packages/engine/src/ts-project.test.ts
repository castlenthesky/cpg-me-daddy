// The engine's reading of TypeScript project configuration (sprint 87 part 1, controller decision
// 214 (a), (b), (c)). Expected values: ts-project.ts's doc comments applied by hand, the TypeScript
// handbook (Modules reference: "paths", "baseUrl"; TSConfig reference: "extends") and npm/bun
// `workspaces`. The first scenario is yggdrasil's own layout (tsconfig.base.json, apps/*/tsconfig.json
// with `paths: {"@/*": ["./src/*"]}`, packages with `exports` and `imports`). Nothing is captured from
// running the code.

import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  PackageJsonFields,
  PackageLink,
  TsConfigSettings,
  TsConfigUnknown,
  TsProjectConfig,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import {
  BOTH_MANIFESTS,
  buildTsProject,
  decodeConfigText,
  isTsProjectFile,
  LINKER_FILES,
  type LinkerFileLook,
  NO_ROOT_PACKAGE_JSON,
  parseJsonc,
  tsProjectWarnings,
  unreadLinkerFiles,
  workspaceRangeSatisfied,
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
/** 9J rework: a solution-style config governs no file, and carries the mark. */
const governsNone = (reason: string): TsConfigUnknown => ({
  kind: 'unknown',
  reason,
  governsNoFile: true,
});

/** The entry `buildTsProject` gives the tsconfig.json in `dir` of `spec`. */
const tsconfigOf = (spec: Readonly<Record<string, string | undefined>>, dir = '') =>
  build(spec).tsconfigs.get(dir);

const workspaceOf = (spec: Readonly<Record<string, string | undefined>>) =>
  build(spec).workspacePackages;

describe('isTsProjectFile: package.json, tsconfig*.json and jsconfig*.json, by last segment', () => {
  it.each([
    ['package.json', true],
    ['packages/a/package.json', true],
    ['tsconfig.json', true],
    ['tsconfig.base.json', true],
    ['apps/x/tsconfig-build.json', true],
    ['jsconfig.json', true], // 9J rework: a jsconfig.json is configuration (decision 407)
    ['web/jsconfig.base.json', true],
    ['jsconfig.ts', false],
    ['myjsconfig.json', false],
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
        // Its rootDir 'src', read for the output redirect (it sets no outDir).
        ['packages/design-system', { kind: 'tsconfig', rootDir: 'packages/design-system/src' }],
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

// TSConfig reference, "outDir" and "rootDir": a relative path resolves against the config that sets
// it, an extending config inherits it, and its own replaces it. The engine reads them only for ts-path's
// output redirect, so one it cannot read is left out and never makes the tsconfig unknown.
describe('buildTsProject: outDir and rootDir (the output redirect)', () => {
  it('each a workspace directory, resolved against the declaring config', () => {
    expect(
      tsconfigOf(
        { 'packages/a/tsconfig.json': tsconfig({ outDir: 'dist', rootDir: './src' }) },
        'packages/a',
      ),
    ).toStrictEqual({ kind: 'tsconfig', outDir: 'packages/a/dist', rootDir: 'packages/a/src' });
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ outDir: '.', rootDir: '/ws/lib' }) }),
    ).toStrictEqual({ kind: 'tsconfig', outDir: '', rootDir: 'lib' });
  });

  it("a base's outDir is relative to the base; the child's own rootDir replaces the base's", () => {
    expect(
      tsconfigOf(
        {
          'config/tsconfig.base.json': tsconfig({ outDir: '../out', rootDir: 'src' }),
          'p/tsconfig.json': j({
            extends: '../config/tsconfig.base.json',
            compilerOptions: { rootDir: 'lib' },
          }),
        },
        'p',
      ),
    ).toStrictEqual({ kind: 'tsconfig', outDir: 'out', rootDir: 'p/lib' });
  });

  it('one it cannot read is left out, and the tsconfig stays known', () => {
    expect(
      tsconfigOf({
        'tsconfig.json': tsconfig({
          outDir: '../../elsewhere',
          // Sprint 11G rework (decision 470 (d)): a leading ${configDir} is read now, so this one
          // holds it where TypeScript does not substitute it either.
          rootDir: 'src/${configDir}',
          baseUrl: '.',
        }),
      }),
    ).toStrictEqual({ kind: 'tsconfig', baseUrl: '' });
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ outDir: 3, rootDir: '/elsewhere/src' }) }),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it('a solution-style config still governs no file, whatever its outDir', () => {
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ outDir: 'dist' }, { files: [] }) }),
    ).toStrictEqual(governsNone('tsconfig.json: governs no file (files and include empty)')); // 9J rework
  });
});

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
      // Sprint 11G rework (decision 470 (d)): a leading ${configDir} is read now.
      { 'tsconfig.json': tsconfig({ baseUrl: 'src/${configDir}' }) },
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
      // Sprint 11G rework (decision 470 (d)): a leading ${configDir} is read now.
      { 'tsconfig.json': tsconfig({ paths: { 'a/*': ['a/${configDir}/*'] } }) },
      'tsconfig.json: paths a/* substitution a/${configDir}/* uses ${configDir}, which the engine does not read',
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
    // 9J rework: the mark is part of the unknown entry.
    const NONE = governsNone('tsconfig.json: governs no file (files and include empty)');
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

  it('an unknown jsconfig is "ts config: <reason>", after the tsconfigs, a reason said once', () => {
    const project: TsProjectConfig = {
      tsconfigs: new Map([['a', unknown('tsconfig.json: not valid JSON')]]),
      packageJsons: new Map([['', { kind: 'package' }]]),
      workspacePackages: new Map(),
      jsconfigs: new Map<string, TsConfigSettings | TsConfigUnknown>([
        ['web', unknown('web/jsconfig.json: not valid JSON')],
        ['app', unknown('tsconfig.json: not valid JSON')],
        ['lib', { kind: 'tsconfig' }],
      ]),
    };
    expect(tsProjectWarnings(project)).toEqual([
      'ts config: tsconfig.json: not valid JSON',
      'ts config: web/jsconfig.json: not valid JSON',
    ]);
  });
});

describe('buildTsProject: jsconfig.json (sprint 9J, decision 407)', () => {
  it('reads baseUrl as a tsconfig.json in that directory would', () => {
    // r2-6: the whole config. A jsconfig.json is never filed under tsconfigs. With no
    // package.json, packageJsons is empty and workspacePackages is unknown NO_ROOT_PACKAGE_JSON
    // (the same answer build gives any spec that reads no root package.json).
    expect(
      build({ 'web/jsconfig.json': j({ compilerOptions: { baseUrl: 'src' } }) }),
    ).toStrictEqual({
      tsconfigs: new Map(),
      packageJsons: new Map(),
      workspacePackages: unknown(NO_ROOT_PACKAGE_JSON),
      jsconfigs: new Map([['web', { kind: 'tsconfig', baseUrl: 'web/src' }]]),
    });
  });

  it('extends ./jsconfig.base.json and inherits its paths', () => {
    expect(
      build({
        'web/jsconfig.base.json': j({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        'web/jsconfig.json': j({ extends: './jsconfig.base.json' }),
      }).jsconfigs,
    ).toStrictEqual(
      new Map([
        [
          'web',
          {
            kind: 'tsconfig',
            paths: { base: 'web', entries: [{ pattern: '@/*', substitutions: ['./src/*'] }] },
          },
        ],
      ]),
    );
  });

  it('a solution-style jsconfig governs no file', () => {
    expect(build({ 'web/jsconfig.json': j({ files: [] }) }).jsconfigs).toStrictEqual(
      new Map([
        ['web', governsNone('web/jsconfig.json: governs no file (files and include empty)')],
      ]),
    );
  });

  it('no jsconfig.json walked: the config has no jsconfigs key', () => {
    expect(build({ 'package.json': j({ name: 'w' }), 'tsconfig.json': '{}' })).toStrictEqual({
      tsconfigs: new Map([['', { kind: 'tsconfig' }]]),
      packageJsons: new Map([['', { kind: 'package', name: 'w' }]]),
      workspacePackages: new Map(),
    });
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
    // 9J rework: the mark is part of the unknown entry.
    const NONE = governsNone('tsconfig.json: governs no file (files and include empty)');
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
        ['', governsNone('tsconfig.json: governs no file (files and include empty)')], // 9J rework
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

/** The root package.json's link for a `file:`, `link:` or `portal:` spec (sprint W1). */
const rootLocalLink = (spec: string): PackageLink => ({
  kind: 'unread',
  reason: `package.json: ${spec}: a local directory the engine does not link`,
});

describe('buildTsProject: packageJsons localDependencies (sprint 87 part 2)', () => {
  // Sprint W1 (controller decision 349 d) changes this test's expected value. Old:
  // `localDependencies: ['lib', 'dev-b', 'dev-a', 'peer', 'opt']`, `ws: 'workspace:*'` left out, and no
  // `links`. New: `ws` is a local dependency (pnpm.io/workspaces, "Workspace protocol": with
  // `workspace:`, pnpm "will refuse to resolve to anything other than a local workspace package"), and
  // `links` maps every key of the four lists. This root declares no workspace, so `ws` names no
  // workspace package: `missing`.
  it('file:, link:, portal: and workspace: values of the four dependency lists, in list then key order', () => {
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
    const local = rootLocalLink;
    expect(entry).toStrictEqual({
      kind: 'package',
      localDependencies: ['lib', 'ws', 'dev-b', 'dev-a', 'peer', 'opt'],
      links: new Map<string, PackageLink>([
        ['lib', local('lib file:packages/lib')],
        ['react', { kind: 'remote' }],
        ['git', { kind: 'remote' }],
        [
          'ws',
          {
            kind: 'missing',
            reason: 'package.json: ws workspace:* names no workspace package the walk read',
          },
        ],
        ['dev-b', local('dev-b file:./b')],
        ['dev-a', local('dev-a file:./a')],
        ['npm', { kind: 'remote' }],
        ['peer', local('peer link:./peer')],
        ['opt', local('opt portal:../opt')],
        ['z', { kind: 'remote' }],
      ]),
    });
    // Round two (review defect 6): toStrictEqual reads a Map in any order; the four lists' order.
    expect(entry?.kind === 'package' ? [...(entry.links?.keys() ?? [])] : entry).toEqual([
      'lib',
      'react',
      'git',
      'ws',
      'dev-b',
      'dev-a',
      'npm',
      'peer',
      'opt',
      'z',
    ]);
  });

  // Sprint W1 (decision 349 d) changes this test's expected value. Old: `[{ kind: 'package' },
  // { kind: 'package' }]`. New: each string value of a list that is an object is a link; a registry
  // range, and a spec that only looks local (`FILE:`, ` file:`), is `remote`.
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
      { kind: 'package', links: new Map([['react', { kind: 'remote' }]]) },
      {
        kind: 'package',
        links: new Map([
          ['q', { kind: 'remote' }],
          ['r', { kind: 'remote' }],
        ]),
      },
    ]);
  });
});

// ── Sprint W1 (BMO-190, controller decision 349): pnpm workspaces, bun's linker, links. Expected
// values: buildTsProject's doc applied by hand, cited against pnpm.io/workspaces ("Workspace
// protocol", "Publishing workspace packages", "Workspace-related settings"), pnpm.io/settings,
// bun.com/docs/pm/isolated-installs, and the W1 checkpoint's pnpm 12 and bun oracle runs
// (reports/W1-checkpoint.md section 3). Nothing is captured from running the code. ──

/**
 * A YAML document `parseDocument` reads with no error or warning, whose `toJS()` throws: 1,000
 * aliases, over yaml's default maxAliasCount (measured with the repo's yaml before RED round two).
 */
const ALIAS_BOMB = [
  'a: &a [x, x, x, x, x, x, x, x, x, x]',
  'b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]',
  'c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]',
  "packages: ['packages/*']",
  '',
].join('\n');

/** A pnpm-workspace.yaml whose `packages` lists `patterns`, quoted. */
const pnpmYaml = (patterns: readonly string[], more = '') =>
  `packages:\n${patterns.map((p) => `  - '${p}'\n`).join('')}${more}`;

describe('isTsProjectFile: the root package-manager files (sprint W1)', () => {
  it.each([
    ['pnpm-workspace.yaml', true],
    ['.npmrc', true],
    ['.pnpmfile.cjs', true],
    ['.pnpmfile.mjs', true],
    ['bun.lock', true],
    ['bunfig.toml', true],
    ['packages/a/pnpm-workspace.yaml', false],
    ['packages/a/.npmrc', false],
    ['apps/.pnpmfile.cjs', false],
    ['packages/a/bun.lock', false],
    ['packages/a/bunfig.toml', false],
    ['pnpm-workspace.yml', false],
    ['pnpm-lock.yaml', false],
    ['bun.lockb', false],
    ['.npmrc.bak', false],
    ['.pnpmfile.js', false],
  ])('%s: %s', (path, expected) => {
    expect(isTsProjectFile(wp(path))).toBe(expected);
  });
});

describe('buildTsProject: membership tests <pattern>/package.json as a file (sprint W1, D-b)', () => {
  const TREE = {
    'packages/package.json': member('group'),
    'packages/a/package.json': member('a'),
    'packages/a/b/package.json': member('ab'),
  };

  it('packages/* admits packages/a, never packages itself; packages/** admits both (pnpm and npm)', () => {
    const star = new Map([['a', 'packages/a']]);
    expect(
      workspaceOf({ 'package.json': j({ workspaces: ['packages/*'] }), ...TREE }),
    ).toStrictEqual(star);
    expect(
      workspaceOf({
        'package.json': member('r'),
        'pnpm-workspace.yaml': pnpmYaml(['packages/*']),
        ...TREE,
      }),
    ).toStrictEqual(star);
    expect(
      workspaceOf({ 'package.json': j({ workspaces: ['packages/**'] }), ...TREE }),
    ).toStrictEqual(
      new Map([
        ['group', 'packages'],
        ['a', 'packages/a'],
        ['ab', 'packages/a/b'],
      ]),
    );
  });

  it('a negation excludes the directory it names, not the directories below it', () => {
    expect(
      workspaceOf({ 'package.json': j({ workspaces: ['packages/**', '!packages/a'] }), ...TREE }),
    ).toStrictEqual(
      new Map([
        ['group', 'packages'],
        ['ab', 'packages/a/b'],
      ]),
    );
  });

  it('nothing under node_modules is a member, whatever the pattern', () => {
    const tree = {
      'packages/a/package.json': member('a'),
      'packages/node_modules/x/package.json': member('x'),
      'packages/a/node_modules/y/package.json': member('y'),
    };
    const only = new Map([['a', 'packages/a']]);
    expect(
      workspaceOf({ 'package.json': j({ workspaces: ['packages/**'] }), ...tree }),
    ).toStrictEqual(only);
    expect(
      workspaceOf({
        'package.json': member('r'),
        'pnpm-workspace.yaml': pnpmYaml(['packages/**']),
        ...tree,
      }),
    ).toStrictEqual(only);
  });
});

describe('MEMBERS: node_modules, round two (review defect 9)', () => {
  it('a node_modules segment anywhere in the directory, and only that segment, keeps a package.json out', () => {
    const tree = {
      'node_modules/x/package.json': member('x'),
      'packages/node_modules/package.json': member('nm'),
      'packages/my_node_modules/package.json': member('my'),
      'packages/a/package.json': member('a'),
    };
    const want = new Map([
      ['my', 'packages/my_node_modules'],
      ['a', 'packages/a'],
    ]);
    for (const workspaces of [['**'], ['packages/*']]) {
      expect(workspaceOf({ 'package.json': j({ workspaces }), ...tree })).toStrictEqual(want);
    }
  });
});

const PNPM_TREE: Readonly<Record<string, string | undefined>> = {
  'package.json': j({ name: 'root' }),
  'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*']),
  'packages/a/package.json': member('@w/a'),
  'packages/b/package.json': member('b'),
  'apps/web/package.json': member(),
  'tools/x/package.json': member('x'),
};

describe('buildTsProject: pnpm-workspace.yaml (sprint W1)', () => {
  it('packages names the projects; isolated is the root and every project, named or not', () => {
    const project = build(PNPM_TREE);
    expect(project.workspacePackages).toStrictEqual(
      new Map([
        ['@w/a', 'packages/a'],
        ['b', 'packages/b'],
      ]),
    );
    expect(project.isolated).toStrictEqual(new Set(['', 'packages/a', 'packages/b', 'apps/web']));
  });

  it('round two (review defect 6): the map and isolated in texts order, the root first in isolated', () => {
    const project = build({
      'apps/web/package.json': member(),
      'packages/b/package.json': member('b'),
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*']),
      'packages/a/package.json': member('@w/a'),
      'package.json': j({ name: 'root' }),
    });
    const map = project.workspacePackages;
    expect('kind' in map ? map : [...map]).toEqual([
      ['b', 'packages/b'],
      ['@w/a', 'packages/a'],
    ]);
    expect([...(project.isolated ?? [])]).toEqual(['', 'apps/web', 'packages/b', 'packages/a']);
  });

  it('a negation applies whatever its order; an excluded directory is no project', () => {
    const project = build({
      ...PNPM_TREE,
      'pnpm-workspace.yaml': pnpmYaml(['!packages/b', 'packages/*']),
    });
    expect(project.workspacePackages).toStrictEqual(new Map([['@w/a', 'packages/a']]));
    expect(project.isolated).toStrictEqual(new Set(['', 'packages/a']));
  });

  it.each([
    ['an empty file', ''],
    ['only a comment', '# nothing yet\n'],
    ['packages: null', 'packages:\n'],
    ['packages: []', 'packages: []\n'],
    ['no packages key', 'onlyBuiltDependencies:\n  - esbuild\n'],
    ['a catalog', "catalog:\n  react: '^19.0.0'\n"],
  ])('%s: the root alone', (_, yaml) => {
    const project = build({ ...PNPM_TREE, 'pnpm-workspace.yaml': yaml });
    expect(project.workspacePackages).toStrictEqual(new Map());
    expect(project.isolated).toStrictEqual(new Set(['']));
  });

  it('a hoisted workspace has no isolated: no pnpm-workspace.yaml and no bun.lock', () => {
    const project = build({
      'package.json': j({ workspaces: ['packages/*'] }),
      'packages/a/package.json': member('a'),
    });
    expect(project.workspacePackages).toStrictEqual(new Map([['a', 'packages/a']]));
    expect(project.isolated).toBeUndefined();
    expect('isolated' in project).toBe(false);
  });

  it.each([[['packages/*']], [[]], [{ packages: [] }], ['x'], [null]])(
    'package.json workspaces %j beside it: unknown BOTH_MANIFESTS (Q4)',
    (workspaces) => {
      const project = build({ ...PNPM_TREE, 'package.json': j({ name: 'root', workspaces }) });
      expect(project.workspacePackages).toStrictEqual(unknown(BOTH_MANIFESTS));
      expect(project.isolated).toBeUndefined();
    },
  );

  it('BOTH_MANIFESTS says why', () => {
    expect(BOTH_MANIFESTS).toBe(
      'pnpm-workspace.yaml and package.json workspaces are both present: the engine cannot tell which manager links the workspace',
    );
  });

  it('no root package.json, or an unreadable one, wins over everything the yaml says', () => {
    const { 'package.json': _root, ...rest } = PNPM_TREE;
    expect(workspaceOf({ ...rest, 'pnpm-workspace.yaml': '{' })).toStrictEqual(
      unknown(NO_ROOT_PACKAGE_JSON),
    );
    expect(
      workspaceOf({ ...PNPM_TREE, 'package.json': '{', 'pnpm-workspace.yaml': '{' }),
    ).toStrictEqual(unknown('package.json: not valid JSON'));
  });

  it.each([
    ['a duplicate key', "packages: ['packages/*']\npackages: ['apps/*']\n"],
    ['an unclosed flow sequence', 'packages: [packages/*\n'],
    ['two documents', "packages: ['packages/*']\n---\nnodeLinker: hoisted\n"],
    ['a tab indent', 'packages:\n\t- packages/*\n'],
    ['an unresolved tag (a warning)', 'packages: !custom [packages/*]\n'],
    // Round two (review defect 12): parseDocument reports nothing; toJS() throws (yaml's maxAliasCount).
    ['an alias expansion toJS() refuses', ALIAS_BOMB],
  ])('%s: unknown, not valid YAML', (_, yaml) => {
    const project = build({ ...PNPM_TREE, 'pnpm-workspace.yaml': yaml });
    expect(project.workspacePackages).toStrictEqual(unknown('pnpm-workspace.yaml: not valid YAML'));
    expect(project.isolated).toBeUndefined();
  });

  it.each([['- packages/*\n'], ['packages/*\n'], ['3\n']])(
    '%j: unknown, not a YAML mapping',
    (yaml) => {
      expect(workspaceOf({ ...PNPM_TREE, 'pnpm-workspace.yaml': yaml })).toStrictEqual(
        unknown('pnpm-workspace.yaml: not a YAML mapping'),
      );
    },
  );

  it('a text that is not UTF-8: unknown', () => {
    expect(workspaceOf({ ...PNPM_TREE, 'pnpm-workspace.yaml': undefined })).toStrictEqual(
      unknown('pnpm-workspace.yaml: could not be read as UTF-8 text'),
    );
  });

  it.each([
    ["packages: 'packages/*'"],
    ['packages: [3]'],
    ['packages: [packages/*, null]'],
    ['packages: { a: packages/* }'],
    ['packages: true'],
  ])('%s: unknown, packages is not a list of strings', (yaml) => {
    expect(workspaceOf({ ...PNPM_TREE, 'pnpm-workspace.yaml': `${yaml}\n` })).toStrictEqual(
      unknown('pnpm-workspace.yaml: packages is not a list of strings'),
    );
  });

  it.each([['packages/{a,b}'], ['../outside/*'], ['/packages/*'], ['packages/[ab]'], ['']])(
    'a pattern the engine does not read: %j',
    (pattern) => {
      expect(
        workspaceOf({ ...PNPM_TREE, 'pnpm-workspace.yaml': pnpmYaml(['packages/*', pattern]) }),
      ).toStrictEqual(unknown(`pnpm-workspace.yaml: packages pattern ${pattern} is not read`));
    },
  );

  it('two projects with one name: unknown, as for workspaces', () => {
    expect(
      workspaceOf({
        ...PNPM_TREE,
        'packages/b/package.json': member('dup'),
        'apps/web/package.json': member('dup'),
      }),
    ).toStrictEqual(unknown('two workspace packages are named dup: packages/b, apps/web'));
  });
});

/** PNPM_TREE's workspacePackages with `spec`'s files added or replaced. */
const pnpmWorkspaceWith = (spec: Readonly<Record<string, string | undefined>>) =>
  workspaceOf({ ...PNPM_TREE, ...spec });

/** apps/web's links when it declares `@w/a` with `workspace:*` and `react` with `^19.0.0`. */
const webLinks = (spec: Readonly<Record<string, string | undefined>>) => {
  const entry = build({
    ...PNPM_TREE,
    'apps/web/package.json': j({
      dependencies: { '@w/a': 'workspace:*', react: '^19.0.0' },
    }),
    ...spec,
  }).packageJsons.get('apps/web');
  return entry?.kind === 'package' ? entry.links : entry;
};

describe('buildTsProject: pnpm settings are read for what they do to the map (sprint 11F, decision 467)', () => {
  const PLAIN_MAP = new Map([
    ['@w/a', 'packages/a'],
    ['b', 'packages/b'],
  ]);
  const PLAIN_ISOLATED = new Set(['', 'packages/a', 'packages/b', 'apps/web']);

  it.each([
    ['nodeLinker: hoisted', 'nodeLinker is set'],
    ['nodeLinker: pnp', 'nodeLinker is set'],
    ['nodeLinker: true', 'nodeLinker is set'],
    ['modulesDir: vendor', 'modulesDir is set'],
    ['modulesDir: node_modules', 'modulesDir is set'],
    ['pnpmfile: hooks/pnpmfile.cjs', 'pnpmfile is set'],
    ['shamefullyHoist: yes', 'shamefullyHoist is neither true nor false'],
    ['hoistWorkspacePackages: 1', 'hoistWorkspacePackages is neither true nor false'],
    ['linkWorkspacePackages: shallow', 'linkWorkspacePackages is neither true nor false'],
    ['preferWorkspacePackages: deep', 'preferWorkspacePackages is neither true nor false'],
    ['autoInstallPeers: null', 'autoInstallPeers is neither true nor false'],
    ['publicHoistPattern: { a: b }', 'publicHoistPattern is not a list of strings'],
    ['publicHoistPattern: [a, 1]', 'publicHoistPattern is not a list of strings'],
    ['overrides: [react]', 'overrides is not a mapping of strings'],
    ['overrides: { react: 18 }', 'overrides is not a mapping of strings'],
    ["overrides: { 'a>b>c': '1.0.0' }", 'overrides a>b>c, a selector the engine does not read'],
    ['packageExtensions: [react]', 'packageExtensions is not a mapping of package manifests'],
    [
      'packageExtensions: { react: { bin: {} } }',
      'packageExtensions is not a mapping of package manifests',
    ],
  ])('pnpm-workspace.yaml %s: unknown, naming the key', (line, why) => {
    const project = build({
      ...PNPM_TREE,
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], `${line}\n`),
    });
    const tail = why.includes('selector') ? '' : ', which the engine does not read';
    expect(project.workspacePackages).toStrictEqual(unknown(`pnpm-workspace.yaml: ${why}${tail}`));
    expect(project.isolated).toBeUndefined();
  });

  it.each([
    ['nodeLinker: isolated'],
    ['shamefullyHoist: false'],
    ["publicHoistPattern: ['*eslint*', '*prettier*']"],
    ['hoistWorkspacePackages: false'],
    ['linkWorkspacePackages: false'],
    ['preferWorkspacePackages: true'],
    ['injectWorkspacePackages: true'],
    ['dedupeInjectedDeps: false'],
    ['autoInstallPeers: false'],
    ["overrides:\n  react: '18.2.0'\n  'b>react': '-'"],
    ["packageExtensions:\n  react-redux:\n    peerDependencies:\n      react: '*'"],
    ["hoistPattern: ['*']\nonlyBuiltDependencies: [esbuild]\ncatalog: {}"],
  ])('pnpm-workspace.yaml %s: the map, isolated and these links as without it', (line) => {
    const spec = { 'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], `${line}\n`) };
    const project = build({ ...PNPM_TREE, ...spec });
    expect(project.workspacePackages).toStrictEqual(PLAIN_MAP);
    expect(project.isolated).toStrictEqual(PLAIN_ISOLATED);
    expect(webLinks(spec)).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', { kind: 'workspace', dir: 'packages/a' }],
        ['react', { kind: 'remote' }],
      ]),
    );
  });

  it('the first unknown setting in key order names it', () => {
    expect(
      workspaceOf({
        ...PNPM_TREE,
        'pnpm-workspace.yaml': pnpmYaml(['packages/*'], 'autoInstallPeers: 3\nmodulesDir: x\n'),
      }),
    ).toStrictEqual(
      unknown(
        'pnpm-workspace.yaml: autoInstallPeers is neither true nor false, which the engine does not read',
      ),
    );
    expect(
      workspaceOf({
        ...PNPM_TREE,
        'pnpm-workspace.yaml': pnpmYaml(
          ['packages/*'],
          "overrides: { 'a b': '1' }\nnodeLinker: hoisted\n",
        ),
      }),
    ).toStrictEqual(
      unknown('pnpm-workspace.yaml: overrides a b, a selector the engine does not read'),
    );
  });

  it.each([
    ['node-linker=hoisted', 'node-linker is set'],
    ['modules-dir=vendor', 'modules-dir is set'],
    ['pnpmfile=hooks.cjs', 'pnpmfile is set'],
    ['auto-install-peers=maybe', 'auto-install-peers is neither true nor false'],
    ['  shamefully-hoist = 1  ', 'shamefully-hoist is neither true nor false'],
    ['prefer-workspace-packages=deep', 'prefer-workspace-packages is neither true nor false'],
  ])('.npmrc %j: unknown, naming it', (line, why) => {
    expect(
      workspaceOf({ ...PNPM_TREE, '.npmrc': `registry=https://r.example/\n${line}\n` }),
    ).toStrictEqual(unknown(`.npmrc: ${why}, which the engine does not read`));
  });

  it.each([
    ['node-linker=isolated'],
    ['shamefully-hoist=false'],
    ['public-hoist-pattern[]=*types*'],
    // W1 round two (review defect 10): the key is trimmed before its `[]` goes.
    ['public-hoist-pattern[] = *types*'],
    ['hoist-workspace-packages=false'],
    ['link-workspace-packages=false'],
    ['prefer-workspace-packages=true'],
    ['inject-workspace-packages=true'],
    ['dedupe-injected-deps=false'],
    ['auto-install-peers=true'],
  ])('.npmrc %j: the map, isolated and these links as without it', (line) => {
    const spec = { '.npmrc': `registry=https://r.example/\n${line}\n` };
    const project = build({ ...PNPM_TREE, ...spec });
    expect(project.workspacePackages).toStrictEqual(PLAIN_MAP);
    expect(project.isolated).toStrictEqual(PLAIN_ISOLATED);
    expect(webLinks(spec)).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', { kind: 'workspace', dir: 'packages/a' }],
        ['react', { kind: 'remote' }],
      ]),
    );
  });

  it('.npmrc: comments, blank lines and keys that change no link are read past; the first key wins', () => {
    const harmless = [
      '# node-linker=hoisted',
      '; modules-dir=x',
      '',
      'registry=https://r.example/',
      '//r.example/:_authToken=abc123',
      'hoist-pattern[]=*',
      'strict-peer-dependencies=false',
    ].join('\n');
    expect(workspaceOf({ ...PNPM_TREE, '.npmrc': harmless })).toStrictEqual(PLAIN_MAP);
    expect(
      workspaceOf({ ...PNPM_TREE, '.npmrc': `${harmless}\nmodules-dir=x\nnode-linker=hoisted\n` }),
    ).toStrictEqual(unknown('.npmrc: modules-dir is set, which the engine does not read'));
  });

  it('W1 round two (review defect 10): a key is the whole text before =; an indented comment is a comment', () => {
    const harmless = [
      '  # node-linker=hoisted',
      '\t; modules-dir=x',
      'registry=https://r.example/node-linker/',
      'my-node-linker=true',
      'node-linker-extra=1',
      'x=modules-dir',
    ].join('\n');
    expect(workspaceOf({ ...PNPM_TREE, '.npmrc': harmless })).toStrictEqual(PLAIN_MAP);
  });

  it('.npmrc that is not UTF-8: unknown', () => {
    expect(workspaceOf({ ...PNPM_TREE, '.npmrc': undefined })).toStrictEqual(
      unknown('.npmrc: could not be read as UTF-8 text'),
    );
  });

  it('a root .pnpmfile.cjs or .pnpmfile.mjs, whatever it holds: unknown; .cjs first', () => {
    expect(
      workspaceOf({ ...PNPM_TREE, '.pnpmfile.mjs': 'export const hooks = {};\n' }),
    ).toStrictEqual(unknown('.pnpmfile.mjs: a pnpmfile, which the engine does not read'));
    expect(
      workspaceOf({ ...PNPM_TREE, '.pnpmfile.mjs': '', '.pnpmfile.cjs': undefined }),
    ).toStrictEqual(unknown('.pnpmfile.cjs: a pnpmfile, which the engine does not read'));
  });

  it("the root package.json's pnpm.overrides, then pnpm.packageExtensions, then resolutions: unknown", () => {
    const rootWith = (fields: Readonly<Record<string, unknown>>) =>
      workspaceOf({ ...PNPM_TREE, 'package.json': j({ name: 'root', ...fields }) });
    expect(rootWith({ pnpm: { packageExtensions: {}, overrides: {} } })).toStrictEqual(
      unknown('package.json: pnpm.overrides is set, which the engine does not read'),
    );
    expect(rootWith({ pnpm: { packageExtensions: {} } })).toStrictEqual(
      unknown('package.json: pnpm.packageExtensions is set, which the engine does not read'),
    );
    expect(rootWith({ resolutions: { b: '1.0.0' } })).toStrictEqual(
      unknown('package.json: resolutions is set, which the engine does not read'),
    );
    // W1 round two (review defect 13): pnpm's fields before resolutions.
    expect(
      rootWith({ resolutions: { b: '1.0.0' }, pnpm: { packageExtensions: {} } }),
    ).toStrictEqual(
      unknown('package.json: pnpm.packageExtensions is set, which the engine does not read'),
    );
    expect(rootWith({ pnpm: { onlyBuiltDependencies: ['esbuild'] } })).toStrictEqual(PLAIN_MAP);
    expect(rootWith({ pnpm: 'overrides' })).toStrictEqual(PLAIN_MAP);
    // pnpm reads these at the root only.
    expect(
      workspaceOf({
        ...PNPM_TREE,
        'packages/b/package.json': j({ name: 'b', pnpm: { overrides: {} } }),
      }),
    ).toStrictEqual(PLAIN_MAP);
  });

  it('dependenciesMeta injected (a hard-linked copy of the same directory) is read as the link it copies', () => {
    const project = build({
      ...PNPM_TREE,
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], 'injectWorkspacePackages: true\n'),
      'package.json': j({ name: 'root', dependenciesMeta: { r: { injected: true } } }),
      'packages/b/package.json': j({
        name: 'b',
        dependencies: { '@w/a': 'workspace:*' },
        dependenciesMeta: { '@w/a': { injected: true } },
      }),
    });
    expect(project.workspacePackages).toStrictEqual(PLAIN_MAP);
    expect(project.isolated).toStrictEqual(PLAIN_ISOLATED);
    const b = project.packageJsons.get('packages/b');
    expect(b?.kind === 'package' ? b.links : b).toStrictEqual(
      new Map<string, PackageLink>([['@w/a', { kind: 'workspace', dir: 'packages/a' }]]),
    );
  });

  it('W1 round two (review defect 8): a map unknown at the patterns or the members has no isolated', () => {
    for (const spec of [
      { 'pnpm-workspace.yaml': pnpmYaml(['packages/{a,b}']) },
      { 'packages/b/package.json': '{' },
    ]) {
      const project = build({ ...PNPM_TREE, ...spec });
      expect('kind' in project.workspacePackages).toBe(true);
      expect(project.isolated).toBeUndefined();
    }
  });

  it('the first unknown wins, in the order the doc lists', () => {
    const at = pnpmWorkspaceWith;
    const NODE_LINKER = "packages: ['packages/*']\nnodeLinker: hoisted\n";
    expect(
      at({ 'package.json': j({ name: 'root', workspaces: [] }), 'pnpm-workspace.yaml': undefined }),
    ).toStrictEqual(unknown(BOTH_MANIFESTS));
    expect(
      at({ 'pnpm-workspace.yaml': `${NODE_LINKER}nodeLinker: isolated\n`, '.npmrc': undefined }),
    ).toStrictEqual(unknown('pnpm-workspace.yaml: not valid YAML'));
    // .npmrc's text before any setting: READING reads it.
    expect(
      at({ 'pnpm-workspace.yaml': `${NODE_LINKER}modulesDir: x\n`, '.npmrc': undefined }),
    ).toStrictEqual(unknown('.npmrc: could not be read as UTF-8 text'));
    // pnpm-workspace.yaml's keys before .npmrc's lines.
    expect(at({ 'pnpm-workspace.yaml': NODE_LINKER, '.npmrc': 'modules-dir=x' })).toStrictEqual(
      unknown('pnpm-workspace.yaml: nodeLinker is set, which the engine does not read'),
    );
    expect(at({ '.npmrc': 'modules-dir=x', '.pnpmfile.cjs': '' })).toStrictEqual(
      unknown('.npmrc: modules-dir is set, which the engine does not read'),
    );
    expect(
      at({ '.pnpmfile.cjs': '', 'package.json': j({ name: 'root', pnpm: { overrides: {} } }) }),
    ).toStrictEqual(unknown('.pnpmfile.cjs: a pnpmfile, which the engine does not read'));
    expect(
      at({
        'package.json': j({ name: 'root', pnpm: { overrides: {} } }),
        'pnpm-workspace.yaml': 'packages: 3\n',
      }),
    ).toStrictEqual(unknown('package.json: pnpm.overrides is set, which the engine does not read'));
    expect(at({ 'pnpm-workspace.yaml': 'packages: 3\nmodulesDir: x\n' })).toStrictEqual(
      unknown('pnpm-workspace.yaml: modulesDir is set, which the engine does not read'),
    );
    expect(
      at({
        'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'bad{']),
        'packages/a/package.json': '{',
      }),
    ).toStrictEqual(unknown('pnpm-workspace.yaml: packages pattern bad{ is not read'));
  });
});

describe("buildTsProject: bun's linker, from bun.lock and bunfig.toml (sprint W1, Q7 B)", () => {
  const BUN_TREE: Readonly<Record<string, string | undefined>> = {
    'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
    'packages/a/package.json': member('@w/a'),
    'packages/b/package.json': member(),
  };
  const MAP = new Map([['@w/a', 'packages/a']]);
  /** A bun.lock (JSONC: a comment, trailing commas) with this configVersion, absent when undefined. */
  const lock = (configVersion?: unknown) =>
    `{\n  // bun's text lockfile\n  "lockfileVersion": 1,\n${
      configVersion === undefined ? '' : `  "configVersion": ${j(configVersion)},\n`
    }  "workspaces": { "": { "name": "root" }, },\n}\n`;

  it('no bun.lock, or configVersion absent or 0: hoisted (bun.com/docs/pm/isolated-installs)', () => {
    for (const spec of [
      BUN_TREE,
      { ...BUN_TREE, 'bun.lock': lock() },
      { ...BUN_TREE, 'bun.lock': lock(0) },
    ]) {
      const project = build(spec);
      expect(project.workspacePackages).toStrictEqual(MAP);
      expect(project.isolated).toBeUndefined();
    }
  });

  it('configVersion 1: isolated, the root and every member, named or not', () => {
    const project = build({ ...BUN_TREE, 'bun.lock': lock(1) });
    expect(project.workspacePackages).toStrictEqual(MAP);
    expect(project.isolated).toStrictEqual(new Set(['', 'packages/a', 'packages/b']));
  });

  it.each([
    [2, 'bun.lock: configVersion 2 is not read'],
    ['1', 'bun.lock: configVersion "1" is not read'],
    [null, 'bun.lock: configVersion null is not read'],
    [1.5, 'bun.lock: configVersion 1.5 is not read'],
  ])('configVersion %j: unknown', (configVersion, reason) => {
    const project = build({ ...BUN_TREE, 'bun.lock': lock(configVersion) });
    expect(project.workspacePackages).toStrictEqual(unknown(reason));
    expect(project.isolated).toBeUndefined();
  });

  it('a bun.lock that cannot be read: its READ unknown', () => {
    expect(workspaceOf({ ...BUN_TREE, 'bun.lock': '{' })).toStrictEqual(
      unknown('bun.lock: not valid JSON'),
    );
    expect(workspaceOf({ ...BUN_TREE, 'bun.lock': '[1]' })).toStrictEqual(
      unknown('bun.lock: not a JSON object'),
    );
    expect(workspaceOf({ ...BUN_TREE, 'bun.lock': undefined })).toStrictEqual(
      unknown('bun.lock: could not be read as UTF-8 text'),
    );
  });

  it('bunfig.toml mentioning linker outside a comment: unknown, before bun.lock', () => {
    const reason = unknown('bunfig.toml: sets linker, which the engine does not read');
    for (const toml of [
      '[install]\nlinker = "isolated"\n',
      '[install]\nlinker="hoisted"\n',
      'install.linker = "isolated"\n',
    ]) {
      expect(workspaceOf({ ...BUN_TREE, 'bunfig.toml': toml, 'bun.lock': lock(1) })).toStrictEqual(
        reason,
      );
    }
    expect(workspaceOf({ ...BUN_TREE, 'bunfig.toml': undefined })).toStrictEqual(
      unknown('bunfig.toml: could not be read as UTF-8 text'),
    );
  });

  it('bunfig.toml without linker, or with it only in a comment: bun.lock decides', () => {
    const toml =
      '# linker = "hoisted"\n[install]\nexact = true # no linker here\nregistry = "https://r.example/"\n';
    const project = build({ ...BUN_TREE, 'bunfig.toml': toml, 'bun.lock': lock(1) });
    expect(project.workspacePackages).toStrictEqual(MAP);
    expect(project.isolated).toStrictEqual(new Set(['', 'packages/a', 'packages/b']));
  });

  it('round two (review defect 7): bunfig.toml before an unreadable bun.lock; a comment on an earlier line hides nothing', () => {
    const reason = unknown('bunfig.toml: sets linker, which the engine does not read');
    expect(
      workspaceOf({
        ...BUN_TREE,
        'bunfig.toml': '[install]\nlinker = "hoisted"\n',
        'bun.lock': '{',
      }),
    ).toStrictEqual(reason);
    expect(
      workspaceOf({
        ...BUN_TREE,
        'bunfig.toml': '# install settings\n[install]\nlinker = "isolated"\n',
        'bun.lock': lock(1),
      }),
    ).toStrictEqual(reason);
  });

  it('round two (review defects 6, 8): isolated in texts order, the root first; none when the patterns or members fail', () => {
    const project = build({
      'packages/b/package.json': member(),
      'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
      'packages/a/package.json': member('@w/a'),
      'bun.lock': lock(1),
    });
    expect([...(project.isolated ?? [])]).toEqual(['', 'packages/b', 'packages/a']);
    const badPattern = build({
      ...BUN_TREE,
      'package.json': j({ name: 'root', workspaces: ['packages/{a,b}'] }),
      'bun.lock': lock(1),
    });
    expect(badPattern.workspacePackages).toStrictEqual(
      unknown('package.json: workspaces pattern packages/{a,b} is not read'),
    );
    expect(badPattern.isolated).toBeUndefined();
    const badMember = build({ ...BUN_TREE, 'packages/b/package.json': '{', 'bun.lock': lock(1) });
    expect(badMember.workspacePackages).toStrictEqual(
      unknown('packages/b/package.json: not valid JSON'),
    );
    expect(badMember.isolated).toBeUndefined();
  });

  it('no workspace patterns: neither file is read', () => {
    for (const workspaces of [undefined, [], { packages: [] }]) {
      const project = build({
        'package.json': j({ name: 'root', workspaces }),
        'bun.lock': lock(7),
        'bunfig.toml': 'linker = "isolated"\n',
      });
      expect(project.workspacePackages).toStrictEqual(new Map());
      expect(project.isolated).toBeUndefined();
    }
  });

  it('the workspaces shape is checked first; bun is read before the patterns', () => {
    expect(
      workspaceOf({ 'package.json': j({ workspaces: 'packages/*' }), 'bun.lock': '{' }),
    ).toStrictEqual(
      unknown('package.json: workspaces is neither a list of strings nor { packages }'),
    );
    expect(
      workspaceOf({ 'package.json': j({ workspaces: ['packages/{a,b}'] }), 'bun.lock': '{' }),
    ).toStrictEqual(unknown('bun.lock: not valid JSON'));
  });

  it("each manager's files are read only in its own mode", () => {
    // A package.json workspace reads no pnpm setting ...
    const bun = build({
      ...BUN_TREE,
      '.npmrc': 'node-linker=hoisted\n',
      '.pnpmfile.cjs': '',
      'package.json': j({ name: 'root', workspaces: ['packages/*'], pnpm: { overrides: {} } }),
    });
    expect(bun.workspacePackages).toStrictEqual(MAP);
    expect(bun.isolated).toBeUndefined();
    // ... and a pnpm workspace reads neither bun.lock nor bunfig.toml.
    const pnpm = build({ ...PNPM_TREE, 'bun.lock': '{', 'bunfig.toml': 'linker = "hoisted"\n' });
    expect(pnpm.workspacePackages).toStrictEqual(
      new Map([
        ['@w/a', 'packages/a'],
        ['b', 'packages/b'],
      ]),
    );
    expect(pnpm.isolated).toStrictEqual(new Set(['', 'packages/a', 'packages/b', 'apps/web']));
  });
});

const wsLink = (dir: string): PackageLink => ({ kind: 'workspace', dir });

describe('buildTsProject: links (sprint W1, pnpm.io/workspaces "Workspace protocol")', () => {
  const APP = 'apps/app/package.json';
  const TREE: Readonly<Record<string, string | undefined>> = {
    'package.json': j({ name: 'root', version: '0.0.0' }),
    'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*']),
    'packages/a/package.json': j({ name: '@w/a', version: '1.2.3' }),
    'packages/b/package.json': j({ name: 'b', version: '0.2.5' }),
    'packages/c/package.json': j({ name: 'c', version: '0.0.3' }),
    'packages/n/package.json': j({ name: 'n' }),
    'packages/v/package.json': j({ name: 'v', version: 1 }),
    'tools/x/package.json': j({ name: 'x', version: '1.0.0' }),
  };
  const linksOf = (
    fields: Readonly<Record<string, unknown>>,
    extra: Readonly<Record<string, string | undefined>> = {},
  ): ReadonlyMap<string, PackageLink> | TsConfigUnknown | undefined => {
    const entry = build({ ...TREE, ...extra, [APP]: j(fields) }).packageJsons.get('apps/app');
    return entry?.kind === 'package' ? entry.links : entry;
  };
  const linkOf = (name: string, spec: string, extra = {}) => {
    const links = linksOf({ dependencies: { [name]: spec } }, extra);
    return links === undefined || 'kind' in links ? links : links.get(name);
  };
  const W = wsLink;
  const missing = (why: string): PackageLink => ({ kind: 'missing', reason: `${APP}: ${why}` });
  const unread = (why: string): PackageLink => ({ kind: 'unread', reason: `${APP}: ${why}` });
  const REMOTE: PackageLink = { kind: 'remote' };

  it('workspace:*, ^, ~ and a bare workspace: link the project of that name, whatever its version; the root by its name', () => {
    expect(
      linksOf({
        dependencies: {
          '@w/a': 'workspace:*',
          b: 'workspace:^',
          c: 'workspace:~',
          n: 'workspace:',
        },
        peerDependencies: { root: 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map([
        ['@w/a', W('packages/a')],
        ['b', W('packages/b')],
        ['c', W('packages/c')],
        ['n', W('packages/n')],
        ['root', W('')],
      ]),
    );
  });

  it.each([
    ['aa', 'workspace:@w/a@*', W('packages/a')],
    ['bb', 'workspace:b@^0.2.0', W('packages/b')],
    ['cc', 'workspace:@w/a@^1.0.0', W('packages/a')],
    ['dd', 'workspace:b@^0.3.0', missing('dd workspace:b@^0.3.0: b 0.2.5 does not satisfy ^0.3.0')],
    [
      'ee',
      'workspace:nope@*',
      missing('ee workspace:nope@* names no workspace package the walk read'),
    ],
    ['ff', 'workspace:@w/a@1.x', unread('ff workspace:@w/a@1.x: the range is not read')],
  ])('an alias %s: %s', (name, spec, expected) => {
    expect(linkOf(name, spec)).toStrictEqual(expected);
  });

  it.each([
    ['@w/a', 'workspace:1.2.3', W('packages/a')],
    ['@w/a', 'workspace:^1.0.0', W('packages/a')],
    ['@w/a', 'workspace:~1.2.0', W('packages/a')],
    [
      '@w/a',
      'workspace:^2.0.0',
      missing('@w/a workspace:^2.0.0: @w/a 1.2.3 does not satisfy ^2.0.0'),
    ],
    ['@w/a', 'workspace:9.9.9', missing('@w/a workspace:9.9.9: @w/a 1.2.3 does not satisfy 9.9.9')],
    ['@w/a', 'workspace:1.x', unread('@w/a workspace:1.x: the range is not read')],
    ['@w/a', 'workspace:>=1.0.0', unread('@w/a workspace:>=1.0.0: the range is not read')],
    ['b', 'workspace:^0.2.0', W('packages/b')],
    ['b', 'workspace:^0.3.0', missing('b workspace:^0.3.0: b 0.2.5 does not satisfy ^0.3.0')],
    ['c', 'workspace:^0.0.3', W('packages/c')],
    ['c', 'workspace:^0.0.2', missing('c workspace:^0.0.2: c 0.0.3 does not satisfy ^0.0.2')],
    ['n', 'workspace:^1.0.0', unread('n workspace:^1.0.0: the range is not read')],
    ['v', 'workspace:^1.0.0', unread('v workspace:^1.0.0: the range is not read')],
    ['root', 'workspace:0.0.0', W('')],
    ['zz', 'workspace:*', missing('zz workspace:* names no workspace package the walk read')],
    ['zz', 'workspace:1.x', missing('zz workspace:1.x names no workspace package the walk read')],
    ['x', 'workspace:*', missing('x workspace:* names no workspace package the walk read')],
    // Round two (review defect 11): an `@` at the first character only is no alias.
    ['b', 'workspace:@w/a', unread('b workspace:@w/a: the range is not read')],
  ])('a range: %s %s', (name, spec, expected) => {
    expect(linkOf(name, spec)).toStrictEqual(expected);
  });

  it.each([
    ['x', 'workspace:../../tools/x', W('tools/x')],
    ['lib', 'workspace:../../packages/a', W('packages/a')],
    ['tr', 'workspace:../../tools/x/', W('tools/x')],
    ['self', 'workspace:.', W('apps/app')],
    ['top', 'workspace:../..', W('')],
    ['me', 'workspace:./', W('apps/app')],
    ['up', 'workspace:..', missing('up workspace:.. names no package.json the walk read')],
    [
      'gone',
      'workspace:../nope',
      missing('gone workspace:../nope names no package.json the walk read'),
    ],
    [
      'out',
      'workspace:../../../outside',
      unread('out workspace:../../../outside: a directory outside the workspace'),
    ],
  ])('a relative path: %s %s', (name, spec, expected) => {
    expect(linkOf(name, spec)).toStrictEqual(expected);
  });

  it.each([
    ['f', 'file:../f', unread('f file:../f: a local directory the engine does not link')],
    ['l', 'link:../l', unread('l link:../l: a local directory the engine does not link')],
    ['p', 'portal:../p', unread('p portal:../p: a local directory the engine does not link')],
    ['react', '^19.0.0', REMOTE],
    ['@w/a', '^1.2.3', REMOTE],
    ['cat', 'catalog:', REMOTE],
    ['al', 'npm:react@19', REMOTE],
    ['g', 'github:a/b', REMOTE],
    ['u', 'https://r.example/u.tgz', REMOTE],
    ['@w/a', 'Workspace:*', REMOTE],
  ])('any other spec: %s %s', (name, spec, expected) => {
    expect(linkOf(name, spec)).toStrictEqual(expected);
  });

  it("an unknown map: every workspace: link is unread with the map's reason; the rest as always", () => {
    const extra = {
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], 'nodeLinker: hoisted\n'),
    };
    expect(
      linksOf({ dependencies: { '@w/a': 'workspace:*', react: '^19', f: 'file:../f' } }, extra),
    ).toStrictEqual(
      new Map([
        [
          '@w/a',
          {
            kind: 'unread',
            reason: 'pnpm-workspace.yaml: nodeLinker is set, which the engine does not read',
          },
        ],
        ['react', REMOTE],
        ['f', unread('f file:../f: a local directory the engine does not link')],
      ]),
    );
  });

  it('a name declared again keeps its first place; a different link makes it unread', () => {
    expect(
      linksOf({
        dependencies: { b: 'workspace:*', '@w/a': 'workspace:*' },
        devDependencies: { b: '^0.1.0', z: '1.0.0' },
        peerDependencies: { '@w/a': 'workspace:^' },
        optionalDependencies: { zz: 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map([
        ['b', unread('b is declared more than once with different links')],
        ['@w/a', W('packages/a')],
        ['z', REMOTE],
        ['zz', missing('zz workspace:* names no workspace package the walk read')],
      ]),
    );
  });

  it('round two (review defect 6): a repeat keeps its first place, and any difference in the link counts', () => {
    const links = linksOf({
      dependencies: {
        b: 'workspace:*',
        q: 'workspace:../../packages/a',
        f: 'file:../f',
        e: 'file:../e',
      },
      devDependencies: { b: '^0.1.0', z: '1.0.0', q: 'workspace:../../tools/x' },
      peerDependencies: { f: 'link:../f', e: 'file:../e' },
    });
    // Sprint 11F (decision 467 (d)): with pnpm-workspace.yaml the dependencies declaration of f
    // decides; its peer declaration plays no part.
    expect(links === undefined || 'kind' in links ? links : [...links]).toEqual([
      ['b', unread('b is declared more than once with different links')],
      ['q', unread('q is declared more than once with different links')],
      ['f', unread('f file:../f: a local directory the engine does not link')],
      ['e', unread('e file:../e: a local directory the engine does not link')],
      ['z', REMOTE],
    ]);
  });

  it('round two (review defect 11): a relative path to an unread package.json, a member named as the root, an unknown map', () => {
    expect(linkOf('y', 'workspace:../../tools/y', { 'tools/y/package.json': '{' })).toStrictEqual(
      W('tools/y'),
    );
    expect(
      linkOf('root', 'workspace:*', {
        'packages/r/package.json': j({ name: 'root', version: '0.0.0' }),
      }),
    ).toStrictEqual(W('packages/r'));
    const extra = {
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], 'nodeLinker: hoisted\n'),
    };
    expect(linkOf('rel', 'workspace:../../packages/a', extra)).toStrictEqual({
      kind: 'unread',
      reason: 'pnpm-workspace.yaml: nodeLinker is set, which the engine does not read',
    });
  });

  it('no list declares a string value: no links', () => {
    expect(
      linksOf({ dependencies: {}, devDependencies: { p: { x: 1 } }, peerDependencies: 'x' }),
    ).toBeUndefined();
  });

  it('a hoisted workspace places links by the same rules, for every package.json', () => {
    const project = build({
      'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
      'packages/a/package.json': j({ name: '@w/a', version: '1.0.0' }),
      'tools/t/package.json': j({
        dependencies: {
          '@w/a': 'workspace:*',
          al: 'workspace:@w/a@^1.0.0',
          root: 'workspace:*',
          zz: 'workspace:*',
        },
      }),
    });
    const entry = project.packageJsons.get('tools/t');
    expect(entry?.kind === 'package' ? entry.links : entry).toStrictEqual(
      new Map([
        ['@w/a', W('packages/a')],
        ['al', W('packages/a')],
        ['root', W('')],
        [
          'zz',
          {
            kind: 'missing',
            reason: 'tools/t/package.json: zz workspace:* names no workspace package the walk read',
          },
        ],
      ]),
    );
    expect(entry).toMatchObject({ localDependencies: ['@w/a', 'al', 'root', 'zz'] });
  });
});

/** The links of `project`'s package.json in `dir` (its unknown, or undefined). */
const linksAt = (project: TsProjectConfig, dir: string) => {
  const entry = project.packageJsons.get(dir);
  return entry?.kind === 'package' ? entry.links : entry;
};

/** The root's link for a name a hoist setting may place in its node_modules. */
const hoistLink = (source: string, name: string): PackageLink => ({
  kind: 'unread',
  reason: `${source} may hoist ${name} into the root node_modules`,
});

/** The root package.json, named root, with `deps`. */
const rootFile = (deps: Readonly<Record<string, unknown>>) => ({
  'package.json': j({ name: 'root', version: '0.0.0', ...deps }),
});

describe('buildTsProject: links under pnpm settings (sprint 11F, decision 467)', () => {
  const APP = 'apps/app/package.json';
  const TREE: Readonly<Record<string, string | undefined>> = {
    'package.json': j({ name: 'root', version: '0.0.0' }),
    'packages/a/package.json': j({ name: '@w/a', version: '1.2.3' }),
    'packages/b/package.json': j({ name: 'b', version: '0.2.5' }),
    'packages/n/package.json': j({ name: 'n' }),
    'packages/p/package.json': j({ name: 'p', version: '2.0.0-rc.1' }),
    'tools/x/package.json': j({ name: 'x', version: '1.0.0' }),
  };
  /** TREE with pnpm-workspace.yaml's `more` (YAML lines), `extra` files and apps/app's `fields`. */
  const projectWith = (
    more: string,
    fields: Readonly<Record<string, unknown>>,
    extra: Readonly<Record<string, string | undefined>> = {},
  ) =>
    build({
      ...TREE,
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*'], more),
      [APP]: j(fields),
      ...extra,
    });
  const linksOf = (
    more: string,
    fields: Readonly<Record<string, unknown>>,
    extra: Readonly<Record<string, string | undefined>> = {},
  ) => linksAt(projectWith(more, fields, extra), 'apps/app');
  const W = wsLink;
  const unread = (why: string, file = APP): PackageLink => ({
    kind: 'unread',
    reason: `${file}: ${why}`,
  });
  const REMOTE: PackageLink = { kind: 'remote' };
  const LINK_PREFER = 'linkWorkspacePackages: true\npreferWorkspacePackages: true\n';
  const notPreferred = (name: string, spec: string, target = name) =>
    unread(
      `${name} ${spec}: pnpm links ${target} only when the registry holds no newer version in range (preferWorkspacePackages is false)`,
    );

  it('linkWorkspacePackages false (the default): a plain spec or an npm: alias is remote', () => {
    expect(
      linksOf('', {
        dependencies: { '@w/a': '^1.0.0', al: 'npm:@w/a@^1.0.0', b: '*', w: 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', REMOTE],
        ['al', REMOTE],
        ['b', REMOTE],
        [
          'w',
          {
            kind: 'missing',
            reason: `${APP}: w workspace:* names no workspace package the walk read`,
          },
        ],
      ]),
    );
  });

  it.each([
    ['@w/a', '^1.0.0', W('packages/a')],
    ['@w/a', '1.2.3', W('packages/a')],
    ['@w/a', '~1.2.0', W('packages/a')],
    ['@w/a', '*', W('packages/a')],
    ['@w/a', '', W('packages/a')],
    ['@w/a', '^2.0.0', REMOTE],
    ['@w/a', '1.x', unread('@w/a 1.x: the range is not read')],
    ['@w/a', 'catalog:', unread('@w/a catalog:: the range is not read')],
    ['b', '^0.2.0', W('packages/b')],
    ['b', '^0.3.0', REMOTE],
    ['n', '^1.0.0', unread('n ^1.0.0: the range is not read')],
    ['n', '*', unread('n *: the range is not read')],
    ['p', '*', unread('p *: the range is not read')],
    ['p', '', unread('p : the range is not read')],
    ['x', '^1.0.0', REMOTE],
    ['root', '0.0.0', W('')],
    ['react', '^19.0.0', REMOTE],
    ['al', 'npm:@w/a@^1.0.0', W('packages/a')],
    ['al', 'npm:@w/a', W('packages/a')],
    ['al', 'npm:b@^0.3.0', REMOTE],
    ['al', 'npm:react@19.0.0', REMOTE],
    ['al', 'npm:@w/a@latest', unread('al npm:@w/a@latest: the range is not read')],
    ['al', 'npm:p', unread('al npm:p: the range is not read')],
  ])('linkWorkspacePackages and preferWorkspacePackages true: %s %j', (name, spec, expected) => {
    const links = linksOf(LINK_PREFER, { dependencies: { [name]: spec } });
    expect(links === undefined || 'kind' in links ? links : links.get(name)).toStrictEqual(
      expected,
    );
  });

  it('linkWorkspacePackages deep links an importer as true does', () => {
    const links = linksOf('linkWorkspacePackages: deep\npreferWorkspacePackages: true\n', {
      dependencies: { '@w/a': '^1.0.0', b: '^0.3.0' },
    });
    expect(links).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', W('packages/a')],
        ['b', REMOTE],
      ]),
    );
  });

  it('linkWorkspacePackages without preferWorkspacePackages: a satisfied spec is unread, an unsatisfied one remote', () => {
    expect(
      linksOf('linkWorkspacePackages: true\n', {
        dependencies: {
          '@w/a': '^1.0.0',
          al: 'npm:@w/a@~1.2.0',
          b: '^0.3.0',
          w: 'workspace:^',
          react: '^19.0.0',
        },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', notPreferred('@w/a', '^1.0.0')],
        ['al', notPreferred('al', 'npm:@w/a@~1.2.0', '@w/a')],
        ['b', REMOTE],
        [
          'w',
          {
            kind: 'missing',
            reason: `${APP}: w workspace:^ names no workspace package the walk read`,
          },
        ],
        ['react', REMOTE],
      ]),
    );
  });

  it('decision 467 (d): a dependencies, devDependencies or optionalDependencies declaration decides; a peer range beside it plays no part', () => {
    expect(
      linksOf('', {
        devDependencies: { '@w/a': 'workspace:*' },
        peerDependencies: { '@w/a': '>=1.0.0 || ^2.0.0', b: '^0.2.0' },
        dependencies: { b: 'workspace:*' },
        optionalDependencies: { b: 'workspace:^' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['b', W('packages/b')],
        ['@w/a', W('packages/a')],
      ]),
    );
    expect(
      linksOf('', {
        dependencies: { b: 'workspace:*' },
        devDependencies: { b: '^0.1.0' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['b', unread('b is declared more than once with different links')],
      ]),
    );
  });

  it('autoInstallPeers true (the default): a peer-only workspace name links for workspace:, else is unread; an optional one is unread', () => {
    expect(
      linksOf('', {
        peerDependencies: {
          '@w/a': 'workspace:^',
          b: '^0.2.0',
          react: '^19.0.0',
          root: 'workspace:*',
          n: 'workspace:*',
          'react-dom': '^19.0.0',
        },
        peerDependenciesMeta: {
          n: { optional: true },
          root: { optional: 'true' },
          'react-dom': { optional: true },
        },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', W('packages/a')],
        [
          'b',
          unread(
            'b ^0.2.0: a peer dependency pnpm installs itself, which the engine does not place',
          ),
        ],
        ['react', REMOTE],
        ['root', W('')],
        [
          'n',
          unread(
            'n workspace:*: an optional peer dependency, which pnpm installs only when a version in range is already there',
          ),
        ],
        ['react-dom', REMOTE],
      ]),
    );
  });

  it('autoInstallPeers false: a peer-only workspace name gets no link; a non-workspace name keeps its own', () => {
    expect(
      linksOf('autoInstallPeers: false\n', {
        dependencies: { z: '1.0.0' },
        peerDependencies: { '@w/a': 'workspace:^', react: '^19.0.0' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['z', REMOTE],
        ['react', REMOTE],
      ]),
    );
    expect(
      linksOf('autoInstallPeers: false\n', { peerDependencies: { b: 'workspace:*' } }),
    ).toBeUndefined();
  });

  /** The root's links with `more` in pnpm-workspace.yaml, the root declaring `root`, and `npmrc`. */
  const rootLinks = (more: string, root: Readonly<Record<string, unknown>> = {}, npmrc?: string) =>
    linksAt(
      projectWith(
        more,
        {},
        {
          'package.json': j({ name: 'root', version: '0.0.0', ...root }),
          ...(npmrc === undefined ? {} : { '.npmrc': npmrc }),
        },
      ),
      '',
    );

  it('HOIST: a workspace name a public hoist pattern matches is unread on the root when the root does not declare it', () => {
    expect(rootLinks("publicHoistPattern: ['@w/*', '*eslint*']\n")).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', hoistLink('pnpm-workspace.yaml: publicHoistPattern', '@w/a')],
      ]),
    );
    expect(
      rootLinks("publicHoistPattern: ['@w/*']\n", { devDependencies: { '@w/a': 'workspace:*' } }),
    ).toStrictEqual(new Map<string, PackageLink>([['@w/a', W('packages/a')]]));
    expect(rootLinks('shamefullyHoist: true\n')).toStrictEqual(
      new Map(
        ['@w/a', 'b', 'n', 'p', 'root'].map((name): [string, PackageLink] => [
          name,
          hoistLink('pnpm-workspace.yaml: shamefullyHoist', name),
        ]),
      ),
    );
    expect(rootLinks('shamefullyHoist: true\nhoistWorkspacePackages: false\n')).toBeUndefined();
    expect(rootLinks('', {}, 'public-hoist-pattern[]=b\n')).toStrictEqual(
      new Map<string, PackageLink>([['b', hoistLink('.npmrc: public-hoist-pattern', 'b')]]),
    );
    expect(rootLinks("publicHoistPattern: ['!@w/a']\n")).toBeUndefined();
    // A member's links are not the root's.
    expect(
      linksOf("publicHoistPattern: ['*']\n", { dependencies: { react: '^19.0.0' } }),
    ).toStrictEqual(new Map<string, PackageLink>([['react', REMOTE]]));
  });

  it('an override that changes no link of a project changes nothing; one that may is unread, naming it', () => {
    expect(
      linksOf("overrides:\n  '@w/a': 'workspace:*'\n  react: '18.2.0'\n", {
        dependencies: { '@w/a': 'workspace:*', react: '^19.0.0' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', W('packages/a')],
        ['react', REMOTE],
      ]),
    );
    expect(
      linksOf("overrides:\n  '@w/a': '^1.0.0'\n", {
        dependencies: { '@w/a': 'workspace:*', b: 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', unread('@w/a: the link depends on pnpm-workspace.yaml overrides @w/a')],
        ['b', W('packages/b')],
      ]),
    );
    expect(
      linksOf("overrides:\n  '@w/*': '-'\n  'b@^0.2.0': '^0.3.0'\n", {
        devDependencies: { '@w/a': 'workspace:*', b: 'workspace:*' },
        peerDependencies: { '@w/a': 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', unread('@w/a: the link depends on pnpm-workspace.yaml overrides @w/*')],
        ['b', unread('b: the link depends on pnpm-workspace.yaml overrides b@^0.2.0')],
      ]),
    );
    // No project declares b: the override adds nothing.
    expect(
      linksOf("overrides:\n  b: 'workspace:*'\n", { dependencies: { react: '^19.0.0' } }),
    ).toStrictEqual(new Map<string, PackageLink>([['react', REMOTE]]));
  });

  it('every entry that may apply is named, in key order', () => {
    expect(
      linksOf("overrides:\n  '@w/a': '^1.0.0'\n  'x>@w/a': '-'\n  '@w/*': '-'\n", {
        dependencies: { '@w/a': 'workspace:*' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        [
          '@w/a',
          unread(
            '@w/a: the link depends on pnpm-workspace.yaml overrides @w/a, pnpm-workspace.yaml overrides @w/*',
          ),
        ],
      ]),
    );
  });

  it('a parent selector reaches only the project of that name; * reaches every named project', () => {
    const project = projectWith(
      "overrides:\n  'b>@w/a': '-'\n  '*>root': '-'\n",
      { dependencies: { '@w/a': 'workspace:*', root: 'workspace:*' } },
      {
        'packages/b/package.json': j({
          name: 'b',
          version: '0.2.5',
          dependencies: { '@w/a': 'workspace:*', root: 'workspace:*' },
        }),
      },
    );
    expect(linksAt(project, 'apps/app')).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', W('packages/a')],
        ['root', W('')],
      ]),
    );
    const B = 'packages/b/package.json';
    expect(linksAt(project, 'packages/b')).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', unread('@w/a: the link depends on pnpm-workspace.yaml overrides b>@w/a', B)],
        ['root', unread('root: the link depends on pnpm-workspace.yaml overrides *>root', B)],
      ]),
    );
  });

  it("$name writes the root's spec of name (dependencies first); a $ the root does not declare is unread", () => {
    const fields = { dependencies: { '@w/a': 'workspace:*' } };
    expect(
      linksOf(
        "overrides:\n  '@w/a': '$@w/a'\n",
        fields,
        rootFile({ devDependencies: { '@w/a': 'workspace:*' } }),
      ),
    ).toStrictEqual(new Map<string, PackageLink>([['@w/a', W('packages/a')]]));
    const both = rootFile({
      devDependencies: { '@w/a': 'workspace:*' },
      dependencies: { '@w/a': '^1.0.0' },
    });
    const DEPENDS = '@w/a: the link depends on pnpm-workspace.yaml overrides @w/a';
    expect(linksOf("overrides:\n  '@w/a': '$@w/a'\n", fields, both)).toStrictEqual(
      new Map<string, PackageLink>([['@w/a', unread(DEPENDS)]]),
    );
    expect(linksOf("overrides:\n  '@w/a': '$nope'\n", fields)).toStrictEqual(
      new Map<string, PackageLink>([['@w/a', unread(DEPENDS)]]),
    );
  });

  it('a setting .npmrc gives a second value: a link that differs between them is unread, naming the key', () => {
    expect(
      linksOf(
        '',
        { dependencies: { '@w/a': '^1.0.0', b: 'workspace:*', react: '^19.0.0' } },
        { '.npmrc': 'link-workspace-packages=true\nprefer-workspace-packages=true\n' },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        [
          '@w/a',
          unread(
            '@w/a: the link depends on .npmrc link-workspace-packages, .npmrc prefer-workspace-packages',
          ),
        ],
        ['b', W('packages/b')],
        ['react', REMOTE],
      ]),
    );
    expect(
      linksOf(
        '',
        { peerDependencies: { '@w/a': 'workspace:*' } },
        { '.npmrc': 'auto-install-peers=false\n' },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', unread('@w/a: the link depends on .npmrc auto-install-peers')],
      ]),
    );
    // The same value in both: settled.
    expect(
      linksOf(
        LINK_PREFER,
        { dependencies: { '@w/a': '^1.0.0' } },
        { '.npmrc': 'link-workspace-packages=true\n' },
      ),
    ).toStrictEqual(new Map<string, PackageLink>([['@w/a', W('packages/a')]]));
    // Overrides first, then .npmrc.
    expect(
      linksOf(
        "overrides:\n  '@w/a': '^1.0.0'\n",
        { dependencies: { '@w/a': 'workspace:*' } },
        { '.npmrc': 'link-workspace-packages=true\n' },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        [
          '@w/a',
          unread(
            '@w/a: the link depends on pnpm-workspace.yaml overrides @w/a, .npmrc link-workspace-packages',
          ),
        ],
      ]),
    );
  });

  it('round two (review defect 2): links keep the declared keys in list order, then extension names, then HOIST', () => {
    const keys = (links: ReturnType<typeof linksAt>) =>
      links === undefined || 'kind' in links ? links : [...links.keys()];
    expect(
      keys(
        linksOf('', {
          devDependencies: { '@w/a': 'workspace:*' },
          peerDependencies: { '@w/a': '>=1.0.0 || ^2.0.0', b: '^0.2.0' },
          dependencies: { b: 'workspace:*' },
          optionalDependencies: { b: 'workspace:^' },
        }),
      ),
    ).toStrictEqual(['b', '@w/a']);
    const B = 'packages/b/package.json';
    expect(
      keys(
        linksAt(
          projectWith(
            "packageExtensions:\n  b:\n    dependencies:\n      root: '*'\n      '@w/a': '*'\n",
            {},
            { [B]: j({ name: 'b', version: '0.2.5', devDependencies: { react: '^19.0.0' } }) },
          ),
          'packages/b',
        ),
      ),
    ).toStrictEqual(['react', 'root', '@w/a']);
    expect(
      keys(
        rootLinks('shamefullyHoist: true\n', {
          devDependencies: { b: 'workspace:*' },
          dependencies: { react: '^19.0.0' },
        }),
      ),
    ).toStrictEqual(['react', 'b', '@w/a', 'n', 'p', 'root']);
  });

  it('round two (review defect 3): the root and a package.json that is no project read PLINKS too', () => {
    const fields = {
      devDependencies: { '@w/a': 'workspace:*' },
      peerDependencies: { '@w/a': '^1.0.0' },
    };
    const project = projectWith(
      '',
      {},
      {
        'package.json': j({ name: 'root', version: '0.0.0', ...fields }),
        'tools/x/package.json': j({ name: 'x', version: '1.0.0', ...fields }),
      },
    );
    expect(linksAt(project, '')).toStrictEqual(
      new Map<string, PackageLink>([['@w/a', W('packages/a')]]),
    );
    expect(linksAt(project, 'tools/x')).toStrictEqual(
      new Map<string, PackageLink>([['@w/a', W('packages/a')]]),
    );
  });

  it("round two (review defects 4, 5): the root's name is a workspace name; autoInstallPeers false comes before optional", () => {
    expect(
      linksOf('', {
        peerDependencies: { root: '^0.0.0' },
      }),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        [
          'root',
          unread(
            'root ^0.0.0: a peer dependency pnpm installs itself, which the engine does not place',
          ),
        ],
      ]),
    );
    expect(
      linksOf('autoInstallPeers: false\n', {
        dependencies: { z: '1.0.0' },
        peerDependencies: { root: 'workspace:*', '@w/a': 'workspace:*' },
        peerDependenciesMeta: { '@w/a': { optional: true } },
      }),
    ).toStrictEqual(new Map<string, PackageLink>([['z', REMOTE]]));
  });

  it('round two (review defects 4, 6, 7): EXTENDED comes before overrides, takes the first entry of the name whose names hold K, and reads the root as a workspace name', () => {
    const B = 'packages/b/package.json';
    const project = projectWith(
      [
        'packageExtensions:',
        '  b:',
        '    dependencies:',
        "      react: '*'",
        "  'b@^0.2.0':",
        '    dependencies:',
        "      '@w/a': '*'",
        "      root: '*'",
        '  b@0:',
        '    dependencies:',
        "      '@w/a': '*'",
        'overrides:',
        "  '@w/a': '^1.0.0'",
        '',
      ].join('\n'),
      {},
      { [B]: j({ name: 'b', version: '0.2.5', dependencies: { '@w/a': 'workspace:*' } }) },
    );
    expect(linksAt(project, 'packages/b')).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', unread('@w/a: pnpm-workspace.yaml packageExtensions b@^0.2.0 extends it', B)],
        ['root', unread('root: pnpm-workspace.yaml packageExtensions b@^0.2.0 extends it', B)],
      ]),
    );
  });

  it('round two (review defect 8): SOURCES names every override that may apply, then every unsettled .npmrc key', () => {
    expect(
      linksOf(
        "overrides:\n  '@w/a': '^1.0.0'\n",
        { dependencies: { '@w/a': 'workspace:*' } },
        { '.npmrc': 'auto-install-peers=false\n' },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        [
          '@w/a',
          unread(
            '@w/a: the link depends on pnpm-workspace.yaml overrides @w/a, .npmrc auto-install-peers',
          ),
        ],
      ]),
    );
  });

  it("packageExtensions: a project's extension listing a workspace name makes that link unread; any other changes nothing", () => {
    const B = 'packages/b/package.json';
    const extended = (key: string) =>
      unread(`@w/a: pnpm-workspace.yaml packageExtensions ${key} extends it`, B);
    const bWith = (more: string, deps: Readonly<Record<string, unknown>> = {}) =>
      linksAt(
        projectWith(more, {}, { [B]: j({ name: 'b', version: '0.2.5', ...deps }) }),
        'packages/b',
      );
    expect(
      bWith("packageExtensions:\n  b:\n    dependencies:\n      '@w/a': '^1.0.0'\n"),
    ).toStrictEqual(new Map<string, PackageLink>([['@w/a', extended('b')]]));
    expect(
      bWith(
        "packageExtensions:\n  'b@^0.2.0':\n    peerDependenciesMeta:\n      '@w/a':\n        optional: true\n",
        {
          dependencies: { '@w/a': 'workspace:*', react: '^19.0.0' },
        },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', extended('b@^0.2.0')],
        ['react', REMOTE],
      ]),
    );
    // A name that is no workspace package, or an extension of a package that is no project: no change.
    expect(
      bWith(
        "packageExtensions:\n  b:\n    dependencies:\n      react: '^18.0.0'\n  react-redux:\n    dependencies:\n      '@w/a': '*'\n",
        { dependencies: { '@w/a': 'workspace:*', react: '^19.0.0' } },
      ),
    ).toStrictEqual(
      new Map<string, PackageLink>([
        ['@w/a', W('packages/a')],
        ['react', REMOTE],
      ]),
    );
  });
});

const notHeldFromApp = (e: string) =>
  unknown(`apps/a/tsconfig.json: extends ${e}, a package the workspace does not hold`);

describe('buildTsProject: extends through a package name follows isolated links (sprint W1)', () => {
  const TREE: Readonly<Record<string, string | undefined>> = {
    'package.json': j({ name: 'root', devDependencies: { '@w/base': 'workspace:*' } }),
    'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*']),
    'packages/base/package.json': j({ name: '@w/base', version: '1.0.0' }),
    'packages/base/tsconfig.json': tsconfig({ baseUrl: '.' }),
    'packages/strict/package.json': j({ name: '@w/strict', version: '1.0.0' }),
    'packages/strict/tsconfig.json': tsconfig({ baseUrl: 'src' }),
  };
  const at = (dependencies: Readonly<Record<string, string>>, extendsValue: string, extra = {}) =>
    tsconfigOf(
      {
        ...TREE,
        ...extra,
        'apps/a/package.json': j({ name: 'a', dependencies }),
        'apps/a/tsconfig.json': j({ extends: extendsValue }),
      },
      'apps/a',
    );
  const STRICT = { kind: 'tsconfig', baseUrl: 'packages/strict/src' };
  const BASE = { kind: 'tsconfig', baseUrl: 'packages/base' };
  const NOT_HELD = notHeldFromApp;

  it('the nearest project declaring N decides: its own, else the root; an alias is followed', () => {
    expect(at({ '@w/strict': 'workspace:*' }, '@w/strict')).toStrictEqual(STRICT);
    expect(at({ cfg: 'workspace:@w/strict@*' }, 'cfg/tsconfig.json')).toStrictEqual(STRICT);
    expect(at({}, '@w/base')).toStrictEqual(BASE);
  });

  it('undeclared, declared from the registry nearer, or missing: the workspace does not hold it', () => {
    expect(at({}, '@w/strict')).toStrictEqual(NOT_HELD('@w/strict'));
    expect(at({ '@w/base': '^1.0.0' }, '@w/base')).toStrictEqual(NOT_HELD('@w/base'));
    expect(at({ '@w/strict': 'workspace:^2.0.0' }, '@w/strict')).toStrictEqual(
      NOT_HELD('@w/strict'),
    );
  });

  it('a tsconfig in a directory that is no project walks up to the root', () => {
    expect(
      tsconfigOf(
        { ...TREE, 'tools/tsconfig.json': j({ extends: '@w/base/tsconfig.json' }) },
        'tools',
      ),
    ).toStrictEqual(BASE);
    expect(
      tsconfigOf({ ...TREE, 'tools/tsconfig.json': j({ extends: '@w/strict' }) }, 'tools'),
    ).toStrictEqual(
      unknown('tools/tsconfig.json: extends @w/strict, a package the workspace does not hold'),
    );
  });
});

describe('tsProjectWarnings: missing links (sprint W1, Q5 A)', () => {
  it('after the package.json unknowns, before the workspace unknown; workspace, unread and remote links say nothing', () => {
    const X_MISSING = 'package.json: x workspace:* names no workspace package the walk read';
    const project: TsProjectConfig = {
      tsconfigs: new Map<string, TsConfigSettings | TsConfigUnknown>([
        ['c', unknown('c/tsconfig.json: not valid JSON')],
      ]),
      packageJsons: new Map<string, PackageJsonFields | TsConfigUnknown>([
        [
          '',
          {
            kind: 'package',
            links: new Map<string, PackageLink>([
              ['x', { kind: 'missing', reason: X_MISSING }],
              ['y', { kind: 'workspace', dir: 'p' }],
              [
                'z',
                { kind: 'unread', reason: 'package.json: z workspace:1.x: the range is not read' },
              ],
              ['r', { kind: 'remote' }],
            ]),
          },
        ],
        ['p', unknown('p/package.json: not valid JSON')],
        [
          'q',
          {
            kind: 'package',
            links: new Map<string, PackageLink>([
              [
                'w',
                {
                  kind: 'missing',
                  reason: 'q/package.json: w workspace:../w names no package.json the walk read',
                },
              ],
              ['v', { kind: 'missing', reason: X_MISSING }],
            ]),
          },
        ],
      ]),
      workspacePackages: unknown('pnpm-workspace.yaml: not valid YAML'),
    };
    expect(tsProjectWarnings(project)).toEqual([
      'ts config: p/package.json: not valid JSON',
      `ts config: ${X_MISSING}`,
      'ts config: q/package.json: w workspace:../w names no package.json the walk read',
      'ts config: pnpm-workspace.yaml: not valid YAML',
      'ts config: c/tsconfig.json: not valid JSON',
    ]);
  });

  it('from a built project: one warning per missing declaration', () => {
    expect(
      tsProjectWarnings(
        build({
          ...PNPM_TREE,
          'apps/web/package.json': j({
            dependencies: { zz: 'workspace:*', '@w/a': 'workspace:*' },
          }),
        }),
      ),
    ).toEqual([
      'ts config: apps/web/package.json: zz workspace:* names no workspace package the walk read',
    ]);
  });
});

describe('workspaceRangeSatisfied: X.Y.Z, ~X.Y.Z and ^X.Y.Z, numerically (sprint W1, Q3 A; node-semver)', () => {
  it.each([
    ['1.2.3', '1.2.3', true],
    ['1.2.3', '1.2.4', false],
    ['1.2.4', '1.2.3', false],
    ['1.2.3', '~1.2.0', true],
    ['1.2.3', '~1.2.3', true],
    ['1.2.3', '~1.2.4', false],
    ['1.3.0', '~1.2.0', false],
    ['1.10.0', '~1.9.0', false],
    ['0.0.9', '~0.0.3', true],
    ['0.1.0', '~0.0.3', false],
    ['1.2.3', '^1.0.0', true],
    ['1.10.0', '^1.9.0', true],
    ['1.0.0', '^1.2.0', false],
    ['2.0.0', '^1.0.0', false],
    ['10.0.0', '^9.0.0', false],
    ['0.2.5', '^0.2.0', true],
    ['0.2.0', '^0.2.1', false],
    ['0.3.0', '^0.2.0', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['0.0.0', '^0.0.0', true],
    ['0.0.1', '^0.0.0', false],
    ['9007199254740991.0.0', '^9007199254740991.0.0', true],
    // Round two (review defect 5): a lower patch beside a higher minor, and a lower patch alone; another
    // MAJOR under `~` and `^0.Y.Z`, another MAJOR or MINOR under `^0.0.Z`; parts of two digits.
    ['1.3.0', '^1.2.5', true],
    ['1.2.0', '^1.2.3', false],
    ['2.2.5', '~1.2.0', false],
    ['1.2.3', '^0.2.0', false],
    ['1.0.3', '^0.0.3', false],
    ['0.1.3', '^0.0.3', false],
    ['1.2.10', '~1.2.9', true],
    ['1.2.9', '^1.2.10', false],
    ['1.2.10', '1.2.10', true],
  ])('%s in %s: %s', (version, range, expected) => {
    expect(workspaceRangeSatisfied(version, range)).toBe(expected);
  });

  it.each([
    ['1.2', '^1.0.0'],
    ['01.2.3', '^1.0.0'],
    ['1.2.3-beta.1', '^1.0.0'],
    ['1.2.3+build', '1.2.3'],
    ['v1.2.3', '1.2.3'],
    ['', '1.2.3'],
    ['9007199254740992.0.0', '^9007199254740992.0.0'],
    // Round two (review defect 5): one side past Number.MAX_SAFE_INTEGER, in any part.
    ['9007199254740992.0.0', '^1.0.0'],
    ['1.2.3', '^9007199254740992.0.0'],
    ['1.9007199254740992.0', '^1.0.0'],
    ['1.2.3', '~1.2.9007199254740992'],
    ['1.2.3', '1.x'],
    ['1.2.3', '*'],
    ['1.2.3', '>=1.0.0'],
    ['1.2.3', '1.2.3 || 2.0.0'],
    ['1.2.3', '1.0.0 - 2.0.0'],
    ['1.2.3', '=1.2.3'],
    ['1.2.3', 'v1.2.3'],
    ['1.2.3', '^1.2'],
    ['1.2.3', '~1'],
    ['1.2.3', '^01.2.3'],
    ['1.2.3', ' ^1.2.3'],
    ['1.2.3', '^1.2.3-rc.1'],
    ['1.2.3', '^^1.2.3'],
    ['1.2.3', ''],
  ])('%j in %j: not read (undefined)', (version, range) => {
    expect(workspaceRangeSatisfied(version, range)).toBeUndefined();
  });
});

// ── Sprint W1 round two (controller decision 349b). Q10: a plain spec on a project's name in a
// package.json workspace links the project when its version satisfies it (bun 1.4.5, offline, both
// linkers, 02:31: `"@b/utils": "*"` and `"@b/core": "^1.0.0"` link packages/utils and packages/core,
// `"@b/core": "^2.0.0"` goes to the registry). (a): a linker file present on disk that the walk did
// not read makes the map unknown, never hoisted or settings-free silently. ──

const BUN_APP = 'apps/w/package.json';
const BUN_LINK_TREE: Readonly<Record<string, string | undefined>> = {
  'package.json': j({ name: 'root', version: '0.0.0', workspaces: ['packages/*', 'apps/*'] }),
  'packages/utils/package.json': j({ name: '@b/utils', version: '1.2.3' }),
  'packages/core/package.json': j({ name: '@b/core', version: '1.2.3' }),
  'packages/n/package.json': j({ name: 'n' }),
};
/** apps/w's link for `name` declared `spec` in `tree` with `extra`. */
function bunAppLink(
  name: string,
  spec: string,
  extra: Readonly<Record<string, string | undefined>> = {},
  tree: Readonly<Record<string, string | undefined>> = BUN_LINK_TREE,
): PackageLink | TsConfigUnknown | undefined {
  const entry = build({
    ...tree,
    ...extra,
    [BUN_APP]: j({ dependencies: { [name]: spec } }),
  }).packageJsons.get('apps/w');
  return entry?.kind === 'package' ? entry.links?.get(name) : entry;
}
const bunUnread = (why: string): PackageLink => ({ kind: 'unread', reason: `${BUN_APP}: ${why}` });

describe('round two: a plain spec on a project name in a package.json workspace (Q10)', () => {
  it.each([
    ['@b/utils', '*', wsLink('packages/utils')],
    ['@b/core', '^1.0.0', wsLink('packages/core')],
    ['@b/core', '', wsLink('packages/core')],
    ['@b/core', '1.2.3', wsLink('packages/core')],
    ['@b/core', '~1.2.0', wsLink('packages/core')],
    ['@b/core', '^2.0.0', { kind: 'remote' }],
    ['@b/core', '1.2.4', { kind: 'remote' }],
    ['@b/core', '1.x', bunUnread('@b/core 1.x: the range is not read')],
    ['@b/core', 'catalog:', bunUnread('@b/core catalog:: the range is not read')],
    ['@b/core', 'latest', bunUnread('@b/core latest: the range is not read')],
    ['@b/core', 'npm:@b/core@1.2.3', bunUnread('@b/core npm:@b/core@1.2.3: the range is not read')],
    ['n', '*', wsLink('packages/n')],
    ['n', '^1.0.0', bunUnread('n ^1.0.0: the range is not read')],
    ['root', '*', wsLink('')],
    ['root', '^0.0.0', wsLink('')],
    ['react', '^19.0.0', { kind: 'remote' }],
    ['react', '*', { kind: 'remote' }],
  ])('%s %j', (name, spec, expected) => {
    expect(bunAppLink(name, spec)).toStrictEqual(expected);
  });

  it('the same specs in a pnpm workspace stay remote (pnpm 12 sends a plain range to the registry)', () => {
    const pnpm = {
      ...BUN_LINK_TREE,
      'package.json': j({ name: 'root', version: '0.0.0' }),
      'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'apps/*']),
    };
    for (const [name, spec] of [
      ['@b/utils', '*'],
      ['@b/core', '^1.0.0'],
      ['@b/core', '1.x'],
      ['root', '*'],
    ] as const) {
      expect(bunAppLink(name, spec, {}, pnpm)).toStrictEqual({ kind: 'remote' });
    }
  });

  it('an unknown map: a plain spec is remote', () => {
    expect(
      bunAppLink('@b/core', '^1.0.0', { 'bunfig.toml': 'linker = "hoisted"\n' }),
    ).toStrictEqual({
      kind: 'remote',
    });
  });
});

type Disk = Readonly<Record<string, LinkerFileLook>>;
const WALK_MAX = 2_097_152;
/** unreadLinkerFiles over `disk`; check excludes `excluded`; `ignored` is .gitignore's; the paths looked at. */
async function unreadOn(
  disk: Disk,
  texts: Readonly<Record<string, string | undefined>> = {},
  rules: { readonly excluded?: readonly string[]; readonly ignored?: readonly string[] } = {},
): Promise<{ unread: [string, string][]; looked: string[] }> {
  const looked: string[] = [];
  const unread = await unreadLinkerFiles(
    new Map(Object.entries(texts).map(([p, t]) => [wp(p), t])),
    async (path) => {
      looked.push(path);
      return disk[path];
    },
    {
      check: (path, sizeBytes) =>
        rules.excluded?.includes(path) === true
          ? 'excluded'
          : sizeBytes > WALK_MAX
            ? 'too-large'
            : 'admitted',
      ignored: (path) => rules.ignored?.includes(path) === true,
      maxFileSizeBytes: WALK_MAX,
    },
  );
  return { unread: [...unread], looked };
}
/** An unreadLinkerFiles entry: `path` and its reason. */
const unreadEntry = (path: string, reason: string): [string, string] => [
  path,
  `${path}: present but not read (${reason})`,
];
/** The reason an ignored linker file is not read. */
const ignoredReason = (path: string) => `${path}: present but not read (ignored by .gitignore)`;
/** buildTsProject of `spec` with each of `unreadPaths` unread as ignored by .gitignore. */
const buildUnread = (
  spec: Readonly<Record<string, string | undefined>>,
  unreadPaths: readonly string[],
): TsProjectConfig =>
  buildTsProject(
    new Map(Object.entries(spec).map(([p, t]) => [wp(p), t])),
    ROOT,
    new Map(unreadPaths.map((p) => [wp(p), ignoredReason(p)])),
  );

describe('round two: LINKER_FILES and unreadLinkerFiles (decision 349b (a))', () => {
  it('LINKER_FILES: the six root files, in this order', () => {
    expect(LINKER_FILES).toEqual([
      'pnpm-workspace.yaml',
      '.npmrc',
      '.pnpmfile.cjs',
      '.pnpmfile.mjs',
      'bun.lock',
      'bunfig.toml',
    ]);
  });

  it('each linker file looked at once, in order; absent or read: nothing', async () => {
    const got = await unreadOn(
      {
        'bun.lock': { kind: 'file', sizeBytes: 100 },
        'package.json': { kind: 'file', sizeBytes: 9 },
      },
      { 'bun.lock': '{}', 'package.json': '{}' },
    );
    expect(got).toEqual({ unread: [], looked: [...LINKER_FILES] });
  });

  it('a symlink, a .gitignore match, an exclude, a file over the limit, a file the walk did not read', async () => {
    const got = await unreadOn(
      {
        'pnpm-workspace.yaml': { kind: 'file', sizeBytes: 40 },
        '.npmrc': { kind: 'symlink' },
        '.pnpmfile.cjs': { kind: 'file', sizeBytes: 10 },
        '.pnpmfile.mjs': undefined,
        'bun.lock': { kind: 'file', sizeBytes: 3_000_000 },
        'bunfig.toml': { kind: 'file', sizeBytes: 3_000_000 },
      },
      {},
      { excluded: ['pnpm-workspace.yaml'], ignored: ['bunfig.toml'] },
    );
    expect(got.unread).toEqual([
      unreadEntry('pnpm-workspace.yaml', "excluded by the walk's include or exclude patterns"),
      unreadEntry('.npmrc', 'a symlink, which the walk does not follow'),
      unreadEntry('.pnpmfile.cjs', 'the walk could not read it'),
      unreadEntry('bun.lock', "3000000 bytes, over the walk's 2097152-byte limit"),
      unreadEntry('bunfig.toml', 'ignored by .gitignore'),
    ]);
  });

  it('a held text whose file has grown past the limit (a watch): unread all the same', async () => {
    const got = await unreadOn(
      { 'bun.lock': { kind: 'file', sizeBytes: WALK_MAX + 1 } },
      { 'bun.lock': '{}' },
    );
    expect(got.unread).toEqual([
      unreadEntry('bun.lock', `${String(WALK_MAX + 1)} bytes, over the walk's 2097152-byte limit`),
    ]);
  });
});

describe('round two: buildTsProject reads unread linker files where they matter (decision 349b (a))', () => {
  const BUN: Readonly<Record<string, string | undefined>> = {
    'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
    'packages/a/package.json': member('@w/a'),
  };
  const { 'pnpm-workspace.yaml': _pnpmYaml, ...PNPM_NO_YAML } = PNPM_TREE;

  it('pnpm-workspace.yaml unread: pnpm mode, unknown with its reason (both manifests first)', () => {
    const project = buildUnread(PNPM_NO_YAML, ['pnpm-workspace.yaml']);
    expect(project.workspacePackages).toStrictEqual(unknown(ignoredReason('pnpm-workspace.yaml')));
    expect(project.isolated).toBeUndefined();
    expect(
      buildUnread({ ...PNPM_NO_YAML, 'package.json': j({ workspaces: ['packages/*'] }) }, [
        'pnpm-workspace.yaml',
      ]).workspacePackages,
    ).toStrictEqual(unknown(BOTH_MANIFESTS));
  });

  it('pnpm: .npmrc unread is unknown before the yaml settings (sprint 11F step 3); a pnpmfile unread is a pnpmfile', () => {
    expect(buildUnread(PNPM_TREE, ['.npmrc']).workspacePackages).toStrictEqual(
      unknown(ignoredReason('.npmrc')),
    );
    // Round two (sprint 11F review defect 1): READING reads .npmrc, so its unread reason comes first.
    expect(
      buildUnread(
        { ...PNPM_TREE, 'pnpm-workspace.yaml': pnpmYaml(['packages/*'], 'nodeLinker: hoisted\n') },
        ['.npmrc'],
      ).workspacePackages,
    ).toStrictEqual(unknown(ignoredReason('.npmrc')));
    expect(buildUnread(PNPM_TREE, ['.pnpmfile.mjs']).workspacePackages).toStrictEqual(
      unknown('.pnpmfile.mjs: a pnpmfile, which the engine does not read'),
    );
  });

  it('pnpm: an unread bun.lock or bunfig.toml does not matter', () => {
    const project = buildUnread(PNPM_TREE, ['bun.lock', 'bunfig.toml']);
    expect(project.workspacePackages).toStrictEqual(
      new Map([
        ['@w/a', 'packages/a'],
        ['b', 'packages/b'],
      ]),
    );
    expect(project.isolated).toStrictEqual(new Set(['', 'packages/a', 'packages/b', 'apps/web']));
  });

  it('bun: bunfig.toml unread, then bun.lock unread: unknown; an unread .npmrc or pnpmfile does not matter', () => {
    expect(buildUnread(BUN, ['bun.lock', 'bunfig.toml']).workspacePackages).toStrictEqual(
      unknown(ignoredReason('bunfig.toml')),
    );
    expect(buildUnread(BUN, ['bun.lock']).workspacePackages).toStrictEqual(
      unknown(ignoredReason('bun.lock')),
    );
    const project = buildUnread(BUN, ['.npmrc', '.pnpmfile.cjs']);
    expect(project.workspacePackages).toStrictEqual(new Map([['@w/a', 'packages/a']]));
    expect(project.isolated).toBeUndefined();
  });

  it('a path in both texts and unread (a watch keeps its text): unread is read', () => {
    expect(
      buildUnread({ ...BUN, 'bun.lock': '{ "configVersion": 0 }' }, ['bun.lock']).workspacePackages,
    ).toStrictEqual(unknown(ignoredReason('bun.lock')));
    expect(buildUnread(PNPM_TREE, ['pnpm-workspace.yaml']).workspacePackages).toStrictEqual(
      unknown(ignoredReason('pnpm-workspace.yaml')),
    );
    expect(
      buildUnread({ ...PNPM_TREE, '.npmrc': 'shamefully-hoist=false\n' }, ['.npmrc'])
        .workspacePackages,
    ).toStrictEqual(unknown(ignoredReason('.npmrc')));
  });

  it('no workspace patterns: an unread bun.lock does not matter', () => {
    expect(
      buildUnread({ 'package.json': j({ name: 'root' }) }, ['bun.lock', 'bunfig.toml'])
        .workspacePackages,
    ).toStrictEqual(new Map());
  });
});

// ── Sprint 11G (BMO-246 part 2, controller decision 470 (a), (c), (d), (e)): the settings ts-path's
// SOURCE and TARGET read. Expected values: the S1 checkpoint's C1-C5 applied by hand, cited
// against the TSConfig reference ("declarationDir", "composite", "jsx", "customConditions",
// "extends") and TypeScript 5.5's `${configDir}` template (release notes, "The ${configDir}
// Template Variable for Configuration Files"). Nothing is captured from running the code. ──

describe('buildTsProject: declarationDir, composite and jsx (decision 470 (a))', () => {
  it('declarationDir is read like outDir: against the declaring config, inherited, replaced', () => {
    expect(
      tsconfigOf(
        {
          'config/tsconfig.base.json': tsconfig({ declarationDir: '../types' }),
          'p/tsconfig.json': j({ extends: '../config/tsconfig.base.json' }),
          'q/tsconfig.json': j({
            extends: '../config/tsconfig.base.json',
            compilerOptions: { declarationDir: './decl' },
          }),
        },
        'p',
      ),
    ).toStrictEqual({ kind: 'tsconfig', declarationDir: 'types' });
    expect(
      tsconfigOf(
        {
          'config/tsconfig.base.json': tsconfig({ declarationDir: '../types' }),
          'q/tsconfig.json': j({
            extends: '../config/tsconfig.base.json',
            compilerOptions: { declarationDir: './decl' },
          }),
        },
        'q',
      ),
    ).toStrictEqual({ kind: 'tsconfig', declarationDir: 'q/decl' });
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ declarationDir: '../../out', outDir: 3 }) }),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it('composite true is kept, through the chain; false, or not a boolean, is not', () => {
    const base = { 'tsconfig.base.json': tsconfig({ composite: true }) };
    expect(
      tsconfigOf({ ...base, 'a/tsconfig.json': j({ extends: '../tsconfig.base.json' }) }, 'a'),
    ).toStrictEqual({ kind: 'tsconfig', composite: true });
    expect(
      tsconfigOf(
        {
          ...base,
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { composite: false },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig' });
    expect(tsconfigOf({ 'tsconfig.json': tsconfig({ composite: 'true' }) })).toStrictEqual({
      kind: 'tsconfig',
    });
  });

  it("round two (A7): jsx preserve set by a base is the extending config's too", () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ jsx: 'preserve' }),
          'a/tsconfig.json': j({ extends: '../tsconfig.base.json' }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig', jsxPreserve: true });
  });

  it('jsx preserve, in any case, marks jsxPreserve; any other jsx does not', () => {
    for (const jsx of ['preserve', 'Preserve']) {
      expect(tsconfigOf({ 'tsconfig.json': tsconfig({ jsx }) })).toStrictEqual({
        kind: 'tsconfig',
        jsxPreserve: true,
      });
    }
    for (const jsx of ['react-jsx', 'react', 'react-native', 3]) {
      expect(tsconfigOf({ 'tsconfig.json': tsconfig({ jsx }) })).toStrictEqual({
        kind: 'tsconfig',
      });
    }
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ jsx: 'preserve' }),
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { jsx: 'react-jsx' },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig' });
  });
});

describe('buildTsProject: customConditions, where TypeScript reads them (decision 470 (c))', () => {
  it('read through the chain; a later list replaces an earlier one whole; an empty list is none', () => {
    const base = {
      'tsconfig.base.json': tsconfig({ moduleResolution: 'bundler', customConditions: ['src'] }),
    };
    expect(
      tsconfigOf({ ...base, 'a/tsconfig.json': j({ extends: '../tsconfig.base.json' }) }, 'a'),
    ).toStrictEqual({ kind: 'tsconfig', customConditions: ['src'] });
    expect(
      tsconfigOf(
        {
          ...base,
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { customConditions: ['x', 'y'] },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig', customConditions: ['x', 'y'] });
    expect(
      tsconfigOf(
        {
          ...base,
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { customConditions: [] },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it.each([
    [{ moduleResolution: 'bundler' }, true],
    [{ moduleResolution: 'Bundler' }, true],
    [{ moduleResolution: 'node16' }, true],
    [{ moduleResolution: 'NodeNext' }, true],
    [{ moduleResolution: 'node10' }, false],
    [{ moduleResolution: 'node' }, false],
    [{ moduleResolution: 'classic' }, false],
    [{ module: 'node16' }, true],
    [{ module: 'node18' }, true],
    [{ module: 'node20' }, true],
    [{ module: 'NodeNext' }, true],
    [{ module: 'preserve' }, true],
    [{ module: 'commonjs' }, false],
    [{ module: 'esnext' }, false],
    [{ module: 'es2022' }, false],
    [{}, false],
    [{ moduleResolution: 'node10', module: 'nodenext' }, false],
  ])('%j: customConditions kept %s (getEmitModuleResolutionKind)', (options, kept) => {
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ ...options, customConditions: ['src'] }) }),
    ).toStrictEqual(kept ? { kind: 'tsconfig', customConditions: ['src'] } : { kind: 'tsconfig' });
  });

  it('module and moduleResolution come through the chain too', () => {
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ module: 'nodenext' }),
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { customConditions: ['src'] },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig', customConditions: ['src'] });
    expect(
      tsconfigOf(
        {
          'tsconfig.base.json': tsconfig({ module: 'nodenext', customConditions: ['src'] }),
          'a/tsconfig.json': j({
            extends: '../tsconfig.base.json',
            compilerOptions: { moduleResolution: 'node10' },
          }),
        },
        'a',
      ),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it.each([['src'], [['src', 3]], [{ src: true }], [null]])(
    'customConditions %j: the tsconfig is unknown',
    (customConditions) => {
      expect(
        tsconfigOf({
          'tsconfig.json': tsconfig({ moduleResolution: 'bundler', customConditions }),
        }),
      ).toStrictEqual(unknown('tsconfig.json: customConditions is not a list of strings'));
    },
  );
});

describe('buildTsProject: ${configDir} is the directory of the tsconfig being read (decision 470 (d))', () => {
  const BASE = {
    'config/tsconfig.base.json': tsconfig({
      baseUrl: '${configDir}',
      outDir: '${configDir}/dist',
      rootDir: '${configDir}/src',
      declarationDir: '${configDir}/types',
    }),
  };

  it("every directory option starting with it: the extending config's directory, not the base's", () => {
    expect(
      tsconfigOf(
        { ...BASE, 'p/q/tsconfig.json': j({ extends: '../../config/tsconfig.base.json' }) },
        'p/q',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'p/q',
      outDir: 'p/q/dist',
      rootDir: 'p/q/src',
      declarationDir: 'p/q/types',
    });
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ outDir: '${configDir}/./a/../dist' }) }),
    ).toStrictEqual({ kind: 'tsconfig', outDir: 'dist' });
  });

  it('outside the workspace: baseUrl makes the tsconfig unknown; a directory option is left out', () => {
    expect(
      tsconfigOf({ 'a/tsconfig.json': tsconfig({ baseUrl: '${configDir}/../..' }) }, 'a'),
    ).toStrictEqual(unknown('a/tsconfig.json: baseUrl lies outside the workspace'));
    expect(
      tsconfigOf({ 'a/tsconfig.json': tsconfig({ outDir: '${configDir}/../../out' }) }, 'a'),
    ).toStrictEqual({ kind: 'tsconfig' });
  });

  it('a paths substitution starting with it, relative to the paths base', () => {
    const paths = { '@/*': ['${configDir}/src/*', 'shared/*'] };
    expect(
      tsconfigOf(
        {
          'config/tsconfig.base.json': tsconfig({ paths }),
          'p/tsconfig.json': j({ extends: '../config/tsconfig.base.json' }),
        },
        'p',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      paths: {
        base: 'config',
        entries: [{ pattern: '@/*', substitutions: ['../p/src/*', 'shared/*'] }],
      },
    });
    expect(
      tsconfigOf(
        {
          'config/tsconfig.base.json': tsconfig({ paths }),
          'p/tsconfig.json': j({
            extends: '../config/tsconfig.base.json',
            compilerOptions: { baseUrl: '.' },
          }),
        },
        'p',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'p',
      paths: {
        base: 'p',
        entries: [{ pattern: '@/*', substitutions: ['src/*', 'shared/*'] }],
      },
    });
    expect(
      tsconfigOf(
        { 'a/tsconfig.json': tsconfig({ paths: { 'x/*': ['${configDir}/../../x/*'] } }) },
        'a',
      ),
    ).toStrictEqual(
      unknown(
        'a/tsconfig.json: paths x/* substitution ${configDir}/../../x/* lies outside the workspace',
      ),
    );
  });

  it('round two (A6): through two bases, still the leaf being built', () => {
    expect(
      tsconfigOf(
        {
          ...BASE,
          'config/mid/tsconfig.json': j({ extends: '../tsconfig.base.json' }),
          'p/q/tsconfig.json': j({ extends: '../../config/mid/tsconfig.json' }),
        },
        'p/q',
      ),
    ).toStrictEqual({
      kind: 'tsconfig',
      baseUrl: 'p/q',
      outDir: 'p/q/dist',
      rootDir: 'p/q/src',
      declarationDir: 'p/q/types',
    });
  });

  it('held anywhere but the start, or twice, it is unread as before', () => {
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ baseUrl: '${configDir}/a/${configDir}' }) }),
    ).toStrictEqual(
      unknown('tsconfig.json: baseUrl uses ${configDir}, which the engine does not read'),
    );
    expect(
      tsconfigOf({ 'tsconfig.json': tsconfig({ rootDir: 'src/${configDir}', outDir: 'dist' }) }),
    ).toStrictEqual({ kind: 'tsconfig', outDir: 'dist' });
  });
});

const BASE_TEXT = tsconfig({ moduleResolution: 'bundler', customConditions: ['src'] });
const READ = { kind: 'tsconfig', customConditions: ['src'] } as const;
/** packages/a extends `spec`; tools/tsconfig/base.json, workspace package @x/tsconfig, under npm. */
const npm = (spec: string) => ({
  'package.json': j({ name: 'root', workspaces: ['packages/*', 'tools/*'] }),
  'tools/tsconfig/package.json': j({ name: '@x/tsconfig' }),
  'tools/tsconfig/base.json': BASE_TEXT,
  'packages/a/package.json': j({ name: 'a' }),
  'packages/a/tsconfig.json': j({ extends: spec }),
});
const notHeld = (spec: string) =>
  unknown(`packages/a/tsconfig.json: extends ${spec}, a package the workspace does not hold`);
/** The wanted set buildTsProject fills for `spec`, sorted. */
const wantedOf = (spec: Readonly<Record<string, string | undefined>>) => {
  const wanted = new Set<WorkspacePath>();
  buildTsProject(
    new Map(Object.entries(spec).map(([p, t]) => [wp(p), t])),
    ROOT,
    new Map(),
    wanted,
  );
  return [...wanted].toSorted();
};

/** The same under pnpm (isolated): the root and, with `aDeps`, packages/a declare @x/tsconfig. */
const pnpm = (aDeps: Readonly<Record<string, string>>, extendsSpec: string) => ({
  'package.json': j({ name: 'root', devDependencies: { '@x/tsconfig': 'workspace:*' } }),
  'pnpm-workspace.yaml': pnpmYaml(['packages/*', 'tools/*']),
  'tools/tsconfig/package.json': j({ name: '@x/tsconfig' }),
  'tools/tsconfig/base.json': BASE_TEXT,
  'packages/a/package.json': j({ name: 'a', devDependencies: aDeps }),
  'packages/a/tsconfig.json': j({ extends: extendsSpec }),
});

describe('buildTsProject: an extends through node_modules follows the workspace link (decision 470 (e))', () => {
  it('isolated: the owner project links the name to a workspace package', () => {
    const linked = { '@x/tsconfig': 'workspace:*' };
    expect(
      tsconfigOf(pnpm(linked, './node_modules/@x/tsconfig/base.json'), 'packages/a'),
    ).toStrictEqual(READ);
    expect(tsconfigOf(pnpm(linked, './node_modules/@x/tsconfig/base'), 'packages/a')).toStrictEqual(
      READ,
    );
    // The root links it too: ../../node_modules is the root's.
    expect(
      tsconfigOf(pnpm({}, '../../node_modules/@x/tsconfig/base.json'), 'packages/a'),
    ).toStrictEqual(READ);
  });

  it('isolated: no link in the owner, a name outside the workspace, no file part, or a second node_modules: unknown', () => {
    for (const [deps, spec] of [
      [{}, './node_modules/@x/tsconfig/base.json'],
      [{ '@x/tsconfig': 'workspace:*' }, './node_modules/@tsconfig/node20/tsconfig.json'],
      [{ '@x/tsconfig': 'workspace:*' }, './node_modules/@x/tsconfig'],
      [{ '@x/tsconfig': 'workspace:*' }, './node_modules/@x/tsconfig/node_modules/y/base.json'],
    ] as const) {
      expect(tsconfigOf(pnpm(deps, spec), 'packages/a')).toStrictEqual(notHeld(spec));
    }
  });

  it('round two (B3): an absolute extends through the root node_modules follows the link too', () => {
    expect(tsconfigOf(npm('/ws/node_modules/@x/tsconfig/base.json'), 'packages/a')).toStrictEqual(
      READ,
    );
  });

  it('hoisted: only the root node_modules holds workspace packages', () => {
    expect(tsconfigOf(npm('../../node_modules/@x/tsconfig/base.json'), 'packages/a')).toStrictEqual(
      READ,
    );
    expect(tsconfigOf(npm('./node_modules/@x/tsconfig/base.json'), 'packages/a')).toStrictEqual(
      notHeld('./node_modules/@x/tsconfig/base.json'),
    );
  });

  it('a linked file the texts lack is unread, as any other', () => {
    const spec: Record<string, string> = pnpm(
      { '@x/tsconfig': 'workspace:*' },
      './node_modules/@x/tsconfig/base.json',
    );
    delete spec['tools/tsconfig/base.json'];
    expect(tsconfigOf(spec, 'packages/a')).toStrictEqual(
      unknown(
        'packages/a/tsconfig.json: extends ./node_modules/@x/tsconfig/base.json, which the engine does not read',
      ),
    );
  });
});

describe('buildTsProject: wanted, the extends targets a chain names (decision 470 (e), S1 C5)', () => {
  it('each target X, and X.json when X does not end .json, whether the texts hold it or not', () => {
    expect(
      wantedOf({
        'package.json': j({ name: 'root', workspaces: ['tools/*'] }),
        'tools/cfg/package.json': j({ name: '@x/cfg' }),
        'tools/cfg/lib.json': tsconfig({}),
        'a/tsconfig.json': j({ extends: '../tools/base' }),
        'c/tsconfig.json': j({ extends: '@x/cfg/lib.json' }),
        // Round two (A8): each route names its own target.
        'b/tsconfig.json': j({ extends: '../node_modules/@x/cfg/other.json' }),
      }),
    ).toStrictEqual([
      'tools/base',
      'tools/base.json',
      'tools/cfg/lib.json',
      'tools/cfg/other.json',
    ]);
  });

  it('a target that is outside, or a package the workspace does not hold, is not wanted', () => {
    expect(
      wantedOf({
        'package.json': j({ name: 'root' }),
        'a/tsconfig.json': j({ extends: '../../outside.json' }),
        'b/tsconfig.json': j({ extends: '@tsconfig/node20/tsconfig.json' }),
        'c/tsconfig.json': j({ extends: './node_modules/x/base.json' }),
      }),
    ).toStrictEqual([]);
  });
});
