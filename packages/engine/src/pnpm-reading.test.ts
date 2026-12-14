// Sprint 11F (BMO-246 part 1, controller decision 467): readPnpmSettings and globMatches, from
// their doc comments and pnpm.io. Expected values come from the spec, never from running code.
import type { TsConfigUnknown } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { globMatches, readPnpmSettings, type PnpmReading } from './pnpm-reading';

const YAML = 'pnpm-workspace.yaml';
const unknown = (reason: string): TsConfigUnknown => ({ kind: 'unknown', reason });

/** readPnpmSettings of `yaml`, `npmrc` and a root declaring `root`'s specs. */
const read = (
  yaml: Readonly<Record<string, unknown>> = {},
  npmrc?: string,
  root: Readonly<Record<string, string>> = {},
) => readPnpmSettings(yaml, npmrc, (name) => root[name]);

/** The reading, failing the test when it is unknown. */
const reading = (...args: Parameters<typeof read>): PnpmReading => {
  const result = read(...args);
  if ('kind' in result) throw new Error(`unexpected unknown: ${result.reason}`);
  return result;
};

/** The three boolean settings and unsettled, in one object. */
const flags = (r: PnpmReading) => ({
  link: r.linkWorkspacePackages,
  prefer: r.preferWorkspacePackages,
  peers: r.autoInstallPeers,
  unsettled: r.unsettled,
});

describe('readPnpmSettings: the boolean settings (pnpm.io/workspaces, pnpm.io/settings)', () => {
  it('nothing set: the defaults, settled, no overrides, no extensions, nothing hoisted', () => {
    const r = reading();
    expect(flags(r)).toStrictEqual({
      link: [false],
      prefer: [false],
      peers: [true],
      unsettled: [],
    });
    expect(r.overrides).toStrictEqual([]);
    expect(r.extensions).toStrictEqual([]);
    expect(r.hoisted('@w/a')).toBeUndefined();
  });

  it('pnpm-workspace.yaml values replace the defaults; linkWorkspacePackages deep reads as true', () => {
    expect(
      flags(
        reading({
          linkWorkspacePackages: true,
          preferWorkspacePackages: true,
          autoInstallPeers: false,
        }),
      ),
    ).toStrictEqual({ link: [true], prefer: [true], peers: [false], unsettled: [] });
    expect(reading({ linkWorkspacePackages: 'deep' }).linkWorkspacePackages).toStrictEqual([true]);
  });

  it('.npmrc adds its values after the yaml value or default, each value once; unsettled lists the twins with two', () => {
    expect(
      flags(reading({}, 'auto-install-peers=false\nlink-workspace-packages=deep\n')),
    ).toStrictEqual({
      link: [false, true],
      prefer: [false],
      peers: [true, false],
      unsettled: ['link-workspace-packages', 'auto-install-peers'],
    });
    expect(
      flags(
        reading(
          { linkWorkspacePackages: true },
          'link-workspace-packages=false\nlink-workspace-packages=true\nprefer-workspace-packages=false\n',
        ),
      ),
    ).toStrictEqual({
      link: [true, false],
      prefer: [false],
      peers: [true],
      unsettled: ['link-workspace-packages'],
    });
    expect(
      flags(reading({}, 'prefer-workspace-packages=true\nlink-workspace-packages=true\n')),
    ).toStrictEqual({
      link: [false, true],
      prefer: [false, true],
      peers: [true],
      unsettled: ['link-workspace-packages', 'prefer-workspace-packages'],
    });
  });

  it('an .npmrc line: trimmed, a bare key is true, comments and other keys pass', () => {
    expect(
      flags(
        reading(
          {},
          [
            '# auto-install-peers=false',
            '  ; auto-install-peers=false',
            '',
            'registry=https://r.example/',
            '  link-workspace-packages  ',
            'my-prefer-workspace-packages=true',
          ].join('\n'),
        ),
      ),
    ).toStrictEqual({
      link: [false, true],
      prefer: [false],
      peers: [true],
      unsettled: ['link-workspace-packages'],
    });
    expect(reading({}, ' prefer-workspace-packages = true ').preferWorkspacePackages).toStrictEqual(
      [false, true],
    );
  });

  it('injectWorkspacePackages and dedupeInjectedDeps, whatever their value, and settings that change no link: read past', () => {
    expect(
      flags(
        reading(
          {
            injectWorkspacePackages: 'yes',
            dedupeInjectedDeps: 3,
            hoistPattern: ['*'],
            onlyBuiltDependencies: ['esbuild'],
            catalog: {},
            packages: 3,
          },
          'inject-workspace-packages=maybe\ndedupe-injected-deps=x\n',
        ),
      ),
    ).toStrictEqual({ link: [false], prefer: [false], peers: [true], unsettled: [] });
  });
});

describe('readPnpmSettings: what makes the reading unknown', () => {
  it.each([
    [{ modulesDir: 'vendor' }, 'modulesDir is set'],
    [{ modulesDir: 'node_modules' }, 'modulesDir is set'],
    [{ modulesDir: null }, 'modulesDir is set'],
    [{ pnpmfile: '.pnpmfile.cjs' }, 'pnpmfile is set'],
    [{ nodeLinker: 'hoisted' }, 'nodeLinker is set'],
    [{ nodeLinker: 'pnp' }, 'nodeLinker is set'],
    [{ nodeLinker: ['isolated'] }, 'nodeLinker is set'],
    [{ shamefullyHoist: 'true' }, 'shamefullyHoist is neither true nor false'],
    [{ hoistWorkspacePackages: null }, 'hoistWorkspacePackages is neither true nor false'],
    [{ linkWorkspacePackages: 'shallow' }, 'linkWorkspacePackages is neither true nor false'],
    [{ preferWorkspacePackages: 'deep' }, 'preferWorkspacePackages is neither true nor false'],
    [{ autoInstallPeers: 1 }, 'autoInstallPeers is neither true nor false'],
    [{ publicHoistPattern: 3 }, 'publicHoistPattern is not a list of strings'],
    [{ publicHoistPattern: ['*a*', null] }, 'publicHoistPattern is not a list of strings'],
    [{ publicHoistPattern: null }, 'publicHoistPattern is not a list of strings'],
    [{ overrides: ['a'] }, 'overrides is not a mapping of strings'],
    [{ overrides: null }, 'overrides is not a mapping of strings'],
    [{ overrides: { a: '1', b: 2 } }, 'overrides is not a mapping of strings'],
    // Round two (review defect 9): every value is checked before any selector.
    [{ overrides: { 'a b': '1', c: 2 } }, 'overrides is not a mapping of strings'],
    [{ packageExtensions: ['a'] }, 'packageExtensions is not a mapping of package manifests'],
    [{ packageExtensions: { a: null } }, 'packageExtensions is not a mapping of package manifests'],
    [
      { packageExtensions: { a: { bin: { x: 'x.js' } } } },
      'packageExtensions is not a mapping of package manifests',
    ],
    [
      { packageExtensions: { a: { dependencies: ['b'] } } },
      'packageExtensions is not a mapping of package manifests',
    ],
  ])('pnpm-workspace.yaml %j: unknown', (yaml, why) => {
    expect(read(yaml)).toStrictEqual(unknown(`${YAML}: ${why}, which the engine does not read`));
  });

  it.each([['a>b>c'], ['a b'], [''], ['@scope'], ['@a/b/c'], ['>b'], ['a>'], ['a@1>b c']])(
    'overrides selector %j: unknown',
    (selector) => {
      expect(read({ overrides: { [selector]: '1.0.0' } })).toStrictEqual(
        unknown(`${YAML}: overrides ${selector}, a selector the engine does not read`),
      );
    },
  );

  it.each([
    ['node-linker=hoisted', 'node-linker is set'],
    ['modules-dir=node_modules', 'modules-dir is set'],
    ['pnpmfile=hooks.cjs', 'pnpmfile is set'],
    ['shamefully-hoist=yes', 'shamefully-hoist is neither true nor false'],
    ['auto-install-peers=', 'auto-install-peers is neither true nor false'],
    ['prefer-workspace-packages=deep', 'prefer-workspace-packages is neither true nor false'],
    ['hoist-workspace-packages=TRUE', 'hoist-workspace-packages is neither true nor false'],
    // Round two (review defect 11): VALUE is all the text after the first `=`.
    ['link-workspace-packages=true=x', 'link-workspace-packages is neither true nor false'],
    // Post-implementation (sabotage #3): the text after the LAST `=` is no VALUE.
    ['link-workspace-packages=x=true', 'link-workspace-packages is neither true nor false'],
  ])('.npmrc %j: unknown', (line, why) => {
    expect(read({}, `${line}\n`)).toStrictEqual(
      unknown(`.npmrc: ${why}, which the engine does not read`),
    );
  });

  it('nodeLinker isolated and an .npmrc pattern of any text are read', () => {
    expect(
      'kind' in
        read({ nodeLinker: 'isolated' }, 'node-linker=isolated\npublic-hoist-pattern[]=[x\n'),
    ).toBe(false);
  });

  it('the first in key order, then .npmrc line order, names it', () => {
    expect(read({ autoInstallPeers: 3, modulesDir: 'x' }, 'pnpmfile=y\n')).toStrictEqual(
      unknown(
        `${YAML}: autoInstallPeers is neither true nor false, which the engine does not read`,
      ),
    );
    expect(read({ modulesDir: 'x', autoInstallPeers: 3 })).toStrictEqual(
      unknown(`${YAML}: modulesDir is set, which the engine does not read`),
    );
    expect(read({ overrides: { ok: '1', 'a b': '1', 'c d': '1' }, pnpmfile: 'x' })).toStrictEqual(
      unknown(`${YAML}: overrides a b, a selector the engine does not read`),
    );
    expect(read({ shamefullyHoist: true }, 'modules-dir=x\nnode-linker=hoisted\n')).toStrictEqual(
      unknown('.npmrc: modules-dir is set, which the engine does not read'),
    );
    expect(read({ nodeLinker: 'hoisted' }, 'modules-dir=x\n')).toStrictEqual(
      unknown(`${YAML}: nodeLinker is set, which the engine does not read`),
    );
  });
});

describe('readPnpmSettings: HOISTED (pnpm.io/settings/node-modules publicHoistPattern, shamefullyHoist, hoistWorkspacePackages)', () => {
  it('a pattern that matches names its key; one that does not, nothing', () => {
    const r = reading({ publicHoistPattern: ['*eslint*', '@w/*'] });
    expect(r.hoisted('@w/a')).toBe(`${YAML}: publicHoistPattern`);
    expect(r.hoisted('eslint-config-w')).toBe(`${YAML}: publicHoistPattern`);
    expect(r.hoisted('b')).toBeUndefined();
    expect(r.hoisted('@x/w')).toBeUndefined();
    expect(reading({ publicHoistPattern: '@w/*' }).hoisted('@w/a')).toBe(
      `${YAML}: publicHoistPattern`,
    );
  });

  it('a ! pattern is not read: it neither hoists nor stops another pattern', () => {
    expect(reading({ publicHoistPattern: ['!@w/a'] }).hoisted('@w/a')).toBeUndefined();
    expect(reading({ publicHoistPattern: ['!*', '@w/*'] }).hoisted('@w/a')).toBe(
      `${YAML}: publicHoistPattern`,
    );
  });

  it('shamefullyHoist true hoists every name, before any pattern; false hoists none', () => {
    const r = reading({ publicHoistPattern: ['@w/*'], shamefullyHoist: true });
    expect(r.hoisted('@w/a')).toBe(`${YAML}: shamefullyHoist`);
    expect(r.hoisted('anything')).toBe(`${YAML}: shamefullyHoist`);
    expect(reading({ shamefullyHoist: false }).hoisted('anything')).toBeUndefined();
    expect(reading({ shamefullyHoist: false }, 'shamefully-hoist=true\n').hoisted('x')).toBe(
      '.npmrc: shamefully-hoist',
    );
    expect(reading({ shamefullyHoist: true }, 'shamefully-hoist=false\n').hoisted('x')).toBe(
      `${YAML}: shamefullyHoist`,
    );
  });

  it('.npmrc patterns, after the yaml ones', () => {
    const npmrc = 'public-hoist-pattern[]=*types*\npublic-hoist-pattern[] = @w/*\n';
    expect(reading({}, npmrc).hoisted('@w/a')).toBe('.npmrc: public-hoist-pattern');
    expect(reading({}, npmrc).hoisted('@types/w')).toBe('.npmrc: public-hoist-pattern');
    expect(reading({ publicHoistPattern: ['@w/a'] }, npmrc).hoisted('@w/a')).toBe(
      `${YAML}: publicHoistPattern`,
    );
  });

  it('hoistWorkspacePackages: nothing is hoisted only when no value of it is true', () => {
    expect(
      reading({ hoistWorkspacePackages: false, shamefullyHoist: true }).hoisted('x'),
    ).toBeUndefined();
    expect(
      reading({ hoistWorkspacePackages: false, publicHoistPattern: ['*'] }).hoisted('x'),
    ).toBeUndefined();
    expect(
      reading(
        { hoistWorkspacePackages: false, shamefullyHoist: true },
        'hoist-workspace-packages=true\n',
      ).hoisted('x'),
    ).toBe(`${YAML}: shamefullyHoist`);
    expect(
      reading({ shamefullyHoist: true }, 'hoist-workspace-packages=false\n').hoisted('x'),
    ).toBe(`${YAML}: shamefullyHoist`);
  });
});

describe('readPnpmSettings: overrides and packageExtensions (pnpm.io/settings/dependency-resolution)', () => {
  it('each selector: parent and target names as pnpm splits it; - removes; $x is the root spec of x', () => {
    const r = reading(
      {
        overrides: {
          '@w/a': 'workspace:*',
          'react@<18': '18.2.0',
          'b>@w/a': '-',
          'foo@>=7.0.0 <7.3.7': '7.3.7',
          '@s/p@1>@s/q@^2': '$react',
          'x:peer': '$nope',
          '@s/r@2:optional': '2.0.1',
          '*>c*': '1.0.0',
          'p@>1 <2>q': '-',
        },
      },
      undefined,
      { react: '^19.0.0' },
    );
    expect(r.overrides).toEqual([
      { selector: '@w/a', target: '@w/a', spec: 'workspace:*' },
      { selector: 'react@<18', target: 'react', spec: '18.2.0' },
      { selector: 'b>@w/a', parent: 'b', target: '@w/a', spec: undefined },
      { selector: 'foo@>=7.0.0 <7.3.7', target: 'foo', spec: '7.3.7' },
      { selector: '@s/p@1>@s/q@^2', parent: '@s/p', target: '@s/q', spec: '^19.0.0' },
      { selector: 'x:peer', target: 'x', spec: null },
      { selector: '@s/r@2:optional', target: '@s/r', spec: '2.0.1' },
      { selector: '*>c*', parent: '*', target: 'c*', spec: '1.0.0' },
      { selector: 'p@>1 <2>q', parent: 'p', target: 'q', spec: undefined },
    ]);
  });

  it('each extension: its key, the name, and the names of its four fields in their order', () => {
    expect(
      reading({
        packageExtensions: {
          '@w/a@1': {
            peerDependenciesMeta: { c: { optional: true } },
            peerDependencies: { c: '*' },
            optionalDependencies: { d: '1' },
            dependencies: { b: '1', e: '2' },
          },
          'react-redux': {},
        },
      }).extensions,
    ).toStrictEqual([
      { key: '@w/a@1', name: '@w/a', names: ['b', 'e', 'd', 'c', 'c'] },
      { key: 'react-redux', name: 'react-redux', names: [] },
    ]);
  });
});

describe('globMatches', () => {
  it.each([
    ['*', '', true],
    ['*', '@w/a', true],
    ['@w/*', '@w/a', true],
    ['@w/*', '@w/', true],
    ['@w/*', '@x/a', false],
    ['*eslint*', 'eslint', true],
    ['*eslint*', '@w/eslint-config', true],
    ['*eslint*', 'esl-int', false],
    ['a', 'a', true],
    ['a', 'ab', false],
    ['a', 'ba', false],
    ['a.b', 'axb', false],
    ['a?', 'ab', false],
    ['a+', 'aa', false],
    ['[ab]', 'a', false],
    ['[ab]', '[ab]', true],
    ['a*b*c', 'abbc', true],
    ['a*b*c', 'acb', false],
  ])('%j against %j: %s', (pattern, name, expected) => {
    expect(globMatches(pattern, name)).toBe(expected);
  });
});
