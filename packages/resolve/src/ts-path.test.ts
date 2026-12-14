// TsPathResolver (`ts-path`, controller decisions 205 and 206.2). Every expected value comes from
// ts-path.ts's doc comment and the decisions it cites, never from running the resolver. The lookup
// is built by hand: no extractor, no file.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  RefSite,
  Resolution,
  ResolveContext,
} from './contract';
import { TsPathResolver } from './ts-path';
import type {
  PackageJsonFields,
  PackageLink,
  TsConfigSettings,
  TsConfigUnknown,
  TsProjectConfig,
} from './ts-project';

/** One indexed file of the hand-built lookup. */
interface FileSpec {
  /** Module-level definers, space-separated: `f` exported, `f-` exported false, `f?` no flag. */
  readonly defs?: string;
  /**
   * Module-level type definers (an interface, type alias or enum), space-separated as `defs`: each a
   * second fqn `name#` beside a `defs` one of the same name (controller decision 211).
   */
  readonly types?: string;
  /** The export table, space-separated: `n` (local n), `n=l`, `n=` (no local); absent: no table. */
  readonly exports?: string;
  readonly incomplete?: true;
  /** Module-level bindings, in source order. */
  readonly imports?: readonly ImportBindingRef[];
}

type Files = Readonly<Record<string, FileSpec>>;

/** `import { imported as local } from 'module'` */
const imp = (module: string, imported: string, local = imported): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  imported,
  local,
});
/** `import * as local from 'module'` (and `import local = require('module')`) */
const whole = (module: string, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
});
/** `export { imported as local } from 'module'` */
const rex = (module: string, imported: string, local = imported): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  imported,
  local,
  reexport: true,
});
/** `export * from 'module'` */
const star = (module: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  imported: '*',
  local: '*',
  reexport: true,
});
/** `export * as local from 'module'` */
const starAs = (module: string, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  reexport: true,
});

const fqn = (file: string, name: string): string => `\`${file}\`/${name}.`;
const typeFqn = (file: string, name: string): string => `\`${file}\`/${name}#`;

function definersOf(
  spec: FileSpec | undefined,
  field: 'defs' | 'types' = 'defs',
): Map<string, boolean | undefined> {
  const out = new Map<string, boolean | undefined>();
  for (const token of (spec?.[field] ?? '').split(' ').filter(Boolean)) {
    if (token.endsWith('-')) out.set(token.slice(0, -1), false);
    else if (token.endsWith('?')) out.set(token.slice(0, -1), undefined);
    else out.set(token, true);
  }
  return out;
}

function tableOf(spec: FileSpec | undefined) {
  if (spec?.exports === undefined) return undefined;
  const entries = spec.exports
    .split(' ')
    .filter(Boolean)
    .map((token) => {
      const [name = '', local] = token.split('=');
      if (local === undefined) return { name, local: name };
      return local === '' ? { name } : { name, local };
    });
  return { entries, complete: spec.incomplete !== true };
}

interface Without {
  readonly moduleExports?: true;
  readonly definerExported?: true;
  readonly symbolsNamed?: true;
}

/** The fqns of `name` in `file`: its `defs` one, then its `types` one (contract.ts symbolsNamed). */
function fqnsOf(files: Files, file: string, name: string): string[] {
  return [
    ...(definersOf(files[file]).has(name) ? [fqn(file, name)] : []),
    ...(definersOf(files[file], 'types').has(name) ? [typeFqn(file, name)] : []),
  ];
}

function lookup(files: Files, without: Without = {}): DefinitionLookup {
  const base: DefinitionLookup = {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqnsOf(files, file, name)[0],
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => files[file]?.imports ?? [],
    dunderAll: () => undefined,
  };
  return {
    ...base,
    ...(without.moduleExports ? {} : { moduleExports: (file) => tableOf(files[file]) }),
    ...(without.definerExported
      ? {}
      : {
          definerExported: (file, name) =>
            definersOf(files[file]).has(name)
              ? definersOf(files[file]).get(name)
              : definersOf(files[file], 'types').get(name),
        }),
    ...(without.symbolsNamed ? {} : { symbolsNamed: (file, name) => fqnsOf(files, file, name) }),
  };
}

/** An import site of `file`, row n; no binding when `binding` is undefined. */
function importSite(file: string, binding: ImportBindingRef | undefined, n = 0): RefSite {
  const nodeId = `file:${file}:IMPORT:$root:${String(n)}`;
  return {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(file),
    kind: 'import',
    scope: '$root',
    position: { row: n, column: 9 },
    nameParts: binding?.imported === undefined ? [binding?.module ?? ''] : [binding.imported],
    ...(binding === undefined ? {} : { importBinding: binding }),
  };
}

function otherSite(file: string, kind: 'call' | 'receiver' | 'receiver-type' | 'base', n: number) {
  const nodeId = `file:${file}:CALL:main:${String(n)}`;
  return {
    id: `${nodeId}#${kind}`,
    nodeId,
    filePath: wsPath(file),
    kind,
    scope: '$root',
    position: { row: n, column: 2 },
    nameParts: ['f'],
  } satisfies RefSite;
}

const line = (r: Resolution): string =>
  [
    r.status,
    r.reason ?? '-',
    r.target?.fqn ?? '-',
    r.target?.filePath ?? '-',
    String(r.confidence),
    r.module ?? '-',
  ].join(' ');

/** `resolved` to `name` defined in `file`, confidence 0.6, no module. */
const ok = (file: string, name: string): string => `resolved - ${fqn(file, name)} ${file} 0.6 -`;
/** Unresolved `reason`, carrying `module` when given. */
const no = (reason: string, module?: string): string =>
  `unresolved ${reason} - - 0 ${module ?? '-'}`;

async function answersOf(
  files: Files,
  from: string,
  refs: readonly RefSite[],
  ctx?: ResolveContext,
  without: Without = {},
) {
  const resolver = new TsPathResolver();
  await resolver.open({ rootPath: '/ws', definitions: lookup(files, without) });
  return resolver.resolve(wsPath(from), refs, ctx);
}

/** The answer for one import site of `from` binding `binding`. */
async function answer(
  files: Files,
  from: string,
  binding: ImportBindingRef | undefined,
  without: Without = {},
): Promise<string> {
  const { resolutions } = await answersOf(
    files,
    from,
    [importSite(from, binding)],
    undefined,
    without,
  );
  return resolutions.map(line).join(' | ');
}

const MAIN = 'src/main.ts';
/** src/a.ts exports `x`, an exported function. */
const A_EXPORTS_X: Files = { [MAIN]: {}, 'src/a.ts': { defs: 'x', exports: 'x' } };

describe('TsPathResolver: identity and lifecycle', () => {
  // Reworked in sprint 88b's RED (controller decision 233 (a)): call and base are ts-path's kinds too.
  // 9J rework: JavaScript extensions join the TypeScript ones (sprint 9J, decision 407).
  it('is ts-path: syntactic, headless, the TypeScript and JavaScript extensions; calls, imports and bases', () => {
    const resolver = new TsPathResolver();
    expect(resolver.id).toBe('ts-path');
    expect(resolver.precision).toBe('syntactic');
    expect(resolver.capabilities).toEqual({
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
      kinds: ['call', 'import', 'base'],
      host: 'headless',
      maxConcurrentFiles: Number.POSITIVE_INFINITY,
    });
  });

  it('INV-6: resolve before open, and after close, rejects workspace-not-open; status follows', async () => {
    const resolver = new TsPathResolver();
    const refs = [importSite(MAIN, imp('./a', 'x'))];
    expect(resolver.status()).toEqual({ resolverId: 'ts-path', state: 'stopped', restarts: 0 });
    await expect(resolver.resolve(wsPath(MAIN), refs)).rejects.toThrow('workspace-not-open');
    await resolver.open({ rootPath: '/ws', definitions: lookup(A_EXPORTS_X) });
    expect(resolver.status()).toEqual({ resolverId: 'ts-path', state: 'ready', restarts: 0 });
    expect((await resolver.resolve(wsPath(MAIN), refs)).resolutions.map(line)).toEqual([
      ok('src/a.ts', 'x'),
    ]);
    await resolver.close();
    expect(resolver.status()).toEqual({ resolverId: 'ts-path', state: 'stopped', restarts: 0 });
    await expect(resolver.resolve(wsPath(MAIN), refs)).rejects.toThrow('workspace-not-open');
  });

  it('one answer per ref in ref order, each naming its ref and ts-path; diagnostics exact', async () => {
    const refs = [
      importSite(MAIN, imp('./missing', 'x'), 0),
      importSite(MAIN, imp('./a', 'x'), 1),
      otherSite(MAIN, 'call', 2),
      importSite(MAIN, imp('react', 'useState'), 3),
    ];
    const batch = await answersOf(A_EXPORTS_X, MAIN, refs);
    expect(batch.resolutions.map((r) => `${r.refId} ${r.resolvedBy}`)).toEqual(
      refs.map((r) => `${r.id} ts-path`),
    );
    // Reworked in sprint 88b's RED: the call `f()` is looked at (REFERENCE rule 6: nothing binds f).
    expect(batch.resolutions.map(line)).toEqual([
      no('module-not-found'),
      ok('src/a.ts', 'x'),
      no('no-definition'),
      no('no-resolver'),
    ]);
    expect(batch.diagnostics).toEqual({
      resolverId: 'ts-path',
      filePath: MAIN,
      siteCount: 4,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    });
  });

  it('INV-20: an already-cancelled token answers every site cancelled, in ref order', async () => {
    const refs = [importSite(MAIN, imp('./a', 'x'), 0), otherSite(MAIN, 'call', 1)];
    const batch = await answersOf(A_EXPORTS_X, MAIN, refs, {
      token: { isCancellationRequested: true },
    });
    expect(batch.resolutions.map((r) => `${r.refId} ${line(r)}`)).toEqual(
      refs.map((r) => `${r.id} ${no('cancelled')}`),
    );
    expect(batch.diagnostics).toMatchObject({
      resolverId: 'ts-path',
      filePath: MAIN,
      siteCount: 2,
    });
  });

  it('an empty batch answers nothing', async () => {
    const batch = await answersOf(A_EXPORTS_X, MAIN, []);
    expect(batch.resolutions).toEqual([]);
    expect(batch.diagnostics.siteCount).toBe(0);
  });
});

describe('TsPathResolver: what it never looks at answers no-resolver (INV-14)', () => {
  // 9J rework: .js, .jsx, .mjs and .cjs are looked at (ts-path-js.test.ts). What remains is not one of them.
  it.each(['src/main.py', 'src/main.ts.bak', 'src/main'])(
    'a file ending .py or .ts.bak, or with no extension (%s): every site no-resolver, none with a module',
    async (from) => {
      const files: Files = { ...A_EXPORTS_X, [from]: {} };
      const refs = [importSite(from, imp('./a', 'x'), 0), importSite(from, star('./a'), 1)];
      const { resolutions } = await answersOf(files, from, refs);
      expect(resolutions.map(line)).toEqual([no('no-resolver'), no('no-resolver')]);
    },
  );

  it.each(['src/main.tsx', 'src/main.mts', 'src/main.cts', 'src/main.d.ts'])(
    'a TypeScript file (%s) is looked at',
    async (from) => {
      expect(await answer({ ...A_EXPORTS_X, [from]: {} }, from, imp('./a', 'x'))).toBe(
        ok('src/a.ts', 'x'),
      );
    },
  );

  // Reworked in sprint 88b's RED (decision 233 (a)): a receiver or receiver-type site is never looked
  // at (U9); a call or base site is (REFERENCE rule 6: nothing binds f, so no-definition).
  it('a receiver or receiver-type site in a .ts file: no-resolver; a call or base site is looked at', async () => {
    const refs = (['call', 'receiver', 'receiver-type', 'base'] as const).map((k, n) =>
      otherSite(MAIN, k, n),
    );
    const { resolutions } = await answersOf(A_EXPORTS_X, MAIN, refs);
    expect(resolutions.map(line)).toEqual([
      no('no-definition'),
      no('no-resolver'),
      no('no-resolver'),
      no('no-definition'),
    ]);
  });

  it('an import site with no importBinding: no-definition, no module', async () => {
    expect(await answer(A_EXPORTS_X, MAIN, undefined)).toBe(no('no-definition'));
  });
});

describe('TsPathResolver: FIND, the specifiers ts-path handles (decision 205(b))', () => {
  // `util` is indexed beside main.ts under every reading of these, so only the specifier's form
  // keeps it out.
  const near: Files = {
    [MAIN]: {},
    'src/util.ts': { defs: 'x', exports: 'x' },
    'util.ts': { defs: 'x', exports: 'x' },
    'src/.util.ts': { defs: 'x', exports: 'x' },
    'src/..util.ts': { defs: 'x', exports: 'x' },
    'src/util/index.ts': { defs: 'x', exports: 'x' },
  };

  // Round two (review F12): `..util` starts `..` but is not `..` nor `../`.
  it.each([
    'util',
    'react',
    '#internal',
    '@scope/pkg',
    'node:fs',
    '.util',
    '..util',
    '/src/util',
    '~/util',
  ])('a non-relative specifier (%s) is BARE: no-resolver, no module', async (module) => {
    expect(await answer(near, MAIN, imp(module, 'x'))).toBe(no('no-resolver'));
  });

  it.each(['.\\util', './util\\', '..\\src\\util', 'pkg\\x'])(
    'a specifier holding a backslash (%s) is never decoded: module-not-found, no module (204.3)',
    async (module) => {
      expect(await answer(near, MAIN, imp(module, 'x'))).toBe(no('module-not-found'));
    },
  );

  it('the relative forms: ./, ../, . and .. (each found)', async () => {
    const files: Files = {
      'src/x/main.ts': {},
      'src/x/a.ts': { defs: 'x', exports: 'x' },
      'src/b.ts': { defs: 'x', exports: 'x' },
      'src/x/index.ts': { defs: 'x', exports: 'x' },
      'src/index.ts': { defs: 'x', exports: 'x' },
    };
    const from = 'src/x/main.ts';
    expect(await answer(files, from, imp('./a', 'x'))).toBe(ok('src/x/a.ts', 'x'));
    expect(await answer(files, from, imp('../b', 'x'))).toBe(ok('src/b.ts', 'x'));
    expect(await answer(files, from, imp('.', 'x'))).toBe(ok('src/x/index.ts', 'x'));
    expect(await answer(files, from, imp('..', 'x'))).toBe(ok('src/index.ts', 'x'));
  });
});

/** Resolves `import { x } from <specifier>` from src/main.ts with exactly `indexed` indexed, each exporting x. */
async function foundFrom(specifier: string, indexed: readonly string[], from = MAIN) {
  const files: Record<string, FileSpec> = { [from]: {} };
  for (const file of indexed) files[file] = { defs: 'x', exports: 'x' };
  return answer(files, from, imp(specifier, 'x'));
}

describe('TsPathResolver: FIND, the candidates in TypeScript bundler order', () => {
  it.each([
    ['./a', ['src/a.ts', 'src/a.tsx', 'src/a.d.ts', 'src/a/index.ts'], 'src/a.ts'],
    ['./a', ['src/a.tsx', 'src/a.d.ts', 'src/a/index.ts'], 'src/a.tsx'],
    ['./a', ['src/a.d.ts', 'src/a/index.ts'], 'src/a.d.ts'],
    ['./a', ['src/a/index.ts', 'src/a/index.tsx', 'src/a/index.d.ts'], 'src/a/index.ts'],
    ['./a', ['src/a/index.tsx', 'src/a/index.d.ts'], 'src/a/index.tsx'],
    ['./a', ['src/a/index.d.ts'], 'src/a/index.d.ts'],
    // Extension replacement: E is the first listed extension P ends with.
    ['./a.js', ['src/a.ts', 'src/a.tsx', 'src/a.js.ts'], 'src/a.ts'],
    ['./a.js', ['src/a.tsx', 'src/a.d.ts', 'src/a.js.ts'], 'src/a.tsx'],
    ['./a.js', ['src/a.d.ts', 'src/a.js.ts'], 'src/a.d.ts'],
    ['./a.js', ['src/a.js.ts', 'src/a.js/index.ts'], 'src/a.js.ts'],
    ['./a.js', ['src/a.js/index.ts'], 'src/a.js/index.ts'],
    ['./a.ts', ['src/a.tsx'], 'src/a.tsx'],
    ['./a.d.ts', ['src/a.ts', 'src/a.d.ts'], 'src/a.ts'],
    ['./a.tsx', ['src/a.ts', 'src/a.d.ts'], 'src/a.ts'],
    ['./a.jsx', ['src/a.tsx', 'src/a.ts'], 'src/a.tsx'],
    ['./a.jsx', ['src/a.ts', 'src/a.d.ts'], 'src/a.ts'],
    ['./a.mjs', ['src/a.mts', 'src/a.d.mts'], 'src/a.mts'],
    ['./a.mjs', ['src/a.d.mts'], 'src/a.d.mts'],
    ['./a.mts', ['src/a.d.mts'], 'src/a.d.mts'],
    ['./a.d.mts', ['src/a.mts'], 'src/a.mts'],
    ['./a.cjs', ['src/a.cts', 'src/a.d.cts'], 'src/a.cts'],
    ['./a.cts', ['src/a.d.cts'], 'src/a.d.cts'],
    ['./a.d.cts', ['src/a.cts'], 'src/a.cts'],
    // Round two (review F8): each SUB group in its order, the first member indexed beside the next.
    ['./a.tsx', ['src/a.tsx', 'src/a.ts'], 'src/a.tsx'],
    ['./a.ts', ['src/a.ts', 'src/a.tsx'], 'src/a.ts'],
    ['./a.d.ts', ['src/a.tsx', 'src/a.d.ts'], 'src/a.tsx'],
    ['./a.d.ts', ['src/a.d.ts'], 'src/a.d.ts'],
    ['./a.mts', ['src/a.mts', 'src/a.d.mts'], 'src/a.mts'],
    ['./a.d.mts', ['src/a.mts', 'src/a.d.mts'], 'src/a.mts'],
    ['./a.d.mts', ['src/a.d.mts'], 'src/a.d.mts'],
    ['./a.cjs', ['src/a.d.cts'], 'src/a.d.cts'],
    ['./a.cts', ['src/a.cts', 'src/a.d.cts'], 'src/a.cts'],
    ['./a.d.cts', ['src/a.cts', 'src/a.d.cts'], 'src/a.cts'],
    // Round two (review F13): E is from the LAST `.`; a directory name with a `.` is no file name.
    ['./v1.0.css', ['src/v1.0.d.css.ts', 'src/v1.d.0.css.ts'], 'src/v1.0.d.css.ts'],
    ['./a.js/', ['src/a.ts', 'src/a.js.ts', 'src/a.js/index.ts'], 'src/a.js/index.ts'],
    ['./a.json', ['src/a.d.json.ts', 'src/a.json.ts'], 'src/a.d.json.ts'],
    ['./a.json', ['src/a.json.ts'], 'src/a.json.ts'],
    // Any other extension: `.d<E>.ts`, then P + .ts (decision 206.2's reading: found is found).
    ['./a.css', ['src/a.d.css.ts', 'src/a.css.ts'], 'src/a.d.css.ts'],
    ['./a.css', ['src/a.css.ts'], 'src/a.css.ts'],
    ['./a.b', ['src/a.b.tsx'], 'src/a.b.tsx'],
    ['./v2.0', ['src/v2.0.ts'], 'src/v2.0.ts'],
    // A directory: index only.
    ['./a/', ['src/a.ts', 'src/a/index.ts'], 'src/a/index.ts'],
    ['./a/.', ['src/a.ts', 'src/a/index.tsx'], 'src/a/index.tsx'],
    ['./a/..', ['src.ts', 'src/index.d.ts'], 'src/index.d.ts'],
    ['./', ['src.ts', 'src/index.ts'], 'src/index.ts'],
    ['.', ['src.ts', 'src/index.ts'], 'src/index.ts'],
    ['..', ['src.ts', 'index.ts'], 'index.ts'],
    // Empty and `.` segments are dropped, `..` pops one.
    ['.//a', ['src/a.ts'], 'src/a.ts'],
    ['./b/./a', ['src/b/a.ts'], 'src/b/a.ts'],
    ['./b/../a', ['src/a.ts', 'src/b/a.ts'], 'src/a.ts'],
    ['../src/a', ['src/a.ts'], 'src/a.ts'],
    ['../a', ['src/a.ts', 'a.ts'], 'a.ts'],
  ] as const)('%s with %j indexed finds %s', async (specifier, indexed, found) => {
    expect(await foundFrom(specifier, indexed)).toBe(ok(found, 'x'));
  });

  it('from a file at the root: `.` and `./index` name index.*, `./a` names a.*', async () => {
    expect(await foundFrom('.', ['index.tsx'], 'main.ts')).toBe(ok('index.tsx', 'x'));
    expect(await foundFrom('./index', ['index.ts'], 'main.ts')).toBe(ok('index.ts', 'x'));
    expect(await foundFrom('./a', ['a.d.ts'], 'main.ts')).toBe(ok('a.d.ts', 'x'));
  });

  it.each([
    // No candidate for these, though a near name is indexed.
    ['./a', ['src/a.mts', 'src/a.cts', 'src/a.js', 'src/a.jsx', 'src/a.d.mts']],
    ['./a.mjs', ['src/a.ts', 'src/a.tsx', 'src/a.d.ts', 'src/a.cts']],
    ['./a.cjs', ['src/a.ts', 'src/a.mts']],
    ['./a.js', ['src/a.mts', 'src/a.js']],
    ['./a.ts', ['src/a.mts', 'src/a.js', 'src/a.d.ts.ts']],
    ['..', ['src.ts']],
    ['./a/', ['src/a.ts', 'src/a.d.ts']],
    // Popping above the workspace root: no candidate at all.
    ['../../a', ['a.ts', 'src/a.ts']],
    ['../../src/a', ['src/a.ts']],
    ['../..', ['index.ts', 'src/index.ts']],
  ] as const)(
    '%s with only %j indexed: module-not-found, no module',
    async (specifier, indexed) => {
      expect(await foundFrom(specifier, indexed)).toBe(no('module-not-found'));
    },
  );

  it('a candidate that is not a WorkspacePath is never found, even when the lookup says indexed', async () => {
    const odd = 'src/a\u0000b.ts';
    expect(await foundFrom('./a\u0000b', [odd])).toBe(no('module-not-found'));
  });
});

const NEAR_STEMS = [
  'src/missing.ts',
  'src/style.ts',
  'src/logo.ts',
  'src/config.ts',
  'src/a.ts',
  'src/v2.ts',
  'src/x.ts',
  'far.ts',
  'src/dir/data.ts',
];

describe('TsPathResolver: FIND, a non-code target (decision 206.2)', () => {
  it.each([
    './missing.json',
    './style.css',
    './logo.svg',
    './config.yaml',
    './a.b',
    './v2.0',
    './x.',
    '../.env',
    '../../far.json',
    './dir/data.json',
  ])(
    'no candidate for %s, whose extension is no code extension: no-resolver, no module',
    async (specifier) => {
      // The stem's own TypeScript files are no candidates for a name with an extension.
      expect(await foundFrom(specifier, NEAR_STEMS)).toBe(no('no-resolver'));
    },
  );

  it.each([
    './gone.ts',
    './gone.tsx',
    './gone.mts',
    './gone.cts',
    './gone.js',
    './gone.jsx',
    './gone.mjs',
    './gone.cjs',
    './gone.d.ts',
    './gone',
    './gone/',
    './a.b/',
    './a.b/c',
    '.',
    '..',
  ])('no candidate for %s: module-not-found, no module', async (specifier) => {
    expect(await foundFrom(specifier, ['src/other.ts', 'src/a.ts'])).toBe(no('module-not-found'));
  });
});

describe("TsPathResolver: the site's own binding", () => {
  const files: Files = {
    [MAIN]: {},
    'src/a.ts': { defs: 'x', exports: 'x default=x' },
  };

  it('`export * from` a found module: wildcard, module M', async () => {
    expect(await answer(files, MAIN, star('./a'))).toBe(no('wildcard', 'src/a.ts'));
  });

  it('`import * as ns`, `import ns = require(..)`, `export * as ns from`: module-binding, module M', async () => {
    expect(await answer(files, MAIN, whole('./a', 'ns'))).toBe(no('module-binding', 'src/a.ts'));
    expect(await answer(files, MAIN, starAs('./a', 'ns'))).toBe(no('module-binding', 'src/a.ts'));
  });

  it('a default import names `default`; a named re-export of a found name resolves like an import', async () => {
    expect(await answer(files, MAIN, imp('./a', 'default', 'd'))).toBe(ok('src/a.ts', 'x'));
    expect(await answer(files, MAIN, rex('./a', 'x', 'y'))).toBe(ok('src/a.ts', 'x'));
  });

  it('a wildcard or whole-module binding of a BARE, NON-CODE or missing module: as FIND says, no module', async () => {
    expect(await answer(files, MAIN, star('react'))).toBe(no('no-resolver'));
    expect(await answer(files, MAIN, whole('./data.json', 'data'))).toBe(no('no-resolver'));
    expect(await answer(files, MAIN, star('./gone'))).toBe(no('module-not-found'));
    expect(await answer(files, MAIN, whole('./gone', 'g'))).toBe(no('module-not-found'));
  });
});

const A = 'src/a.ts';
const B = 'src/b.ts';
const C = 'src/c.ts';
/** `import { name } from './a'` from src/main.ts over `files` (main.ts added). */
const nameIn = (files: Files, name: string, without: Without = {}) =>
  answer({ [MAIN]: {}, ...files }, MAIN, imp('./a', name, 'local'), without);

describe("TsPathResolver: NAME rule 1, the module's own export table", () => {
  it('an entry whose local has an exported definer: resolved to it, confidence 0.6, no module', async () => {
    expect(await nameIn({ [A]: { defs: 'f', exports: 'f' } }, 'f')).toBe(ok(A, 'f'));
  });

  it.each([
    ['a renamed export', 'g=f', 'g'],
    ['a default export of a declaration', 'default=f', 'default'],
    ['an entry repeated with the same local', 'g=f g=f', 'g'],
  ])('%s: resolved to the local definer', async (_what, exports, name) => {
    expect(await nameIn({ [A]: { defs: 'f', exports } }, name)).toBe(ok(A, 'f'));
  });

  it.each([
    ['the definer is not exported', 'f-', 'f', 'f'],
    ['the definer carries no flag (a graph written before decision 211)', 'f?', 'f', 'f'],
    ['no definer (a declaration the graph does not emit: a namespace)', '', 'Ns', 'Ns'],
    ['`export default <expression>`', 'f', 'default=', 'default'],
    ['two different locals for the name', 'f g', 'n=f n=g', 'n'],
    ['one entry with a local and one without', 'f', 'default=f default=', 'default'],
  ])('%s: no-definition, module M', async (_what, defs, exports, name) => {
    expect(await nameIn({ [A]: { defs, exports } }, name)).toBe(no('no-definition', A));
  });

  it('the renamed-away name and the local name are not exported under their own names', async () => {
    const files: Files = { [A]: { defs: 'f g', exports: 'b=f default=g' } };
    expect(await nameIn(files, 'f')).toBe(no('name-not-exported', A));
    expect(await nameIn(files, 'g')).toBe(no('name-not-exported', A));
    expect(await nameIn(files, 'b')).toBe(ok(A, 'f'));
    expect(await nameIn(files, 'default')).toBe(ok(A, 'g'));
  });

  it('an exported definer the table does not name is never assumed exported', async () => {
    expect(await nameIn({ [A]: { defs: 'f', exports: 'g' } }, 'f')).toBe(
      no('name-not-exported', A),
    );
  });

  it('a local bound by one plain import and no definer: FOLLOW it (`import { g as f }; export { f }`)', async () => {
    const files: Files = {
      [A]: { exports: 'f', imports: [imp('./b', 'g', 'f')] },
      [B]: { defs: 'g', exports: 'g' },
    };
    expect(await nameIn(files, 'f')).toBe(ok(B, 'g'));
  });

  it('a default export of an imported local follows the import', async () => {
    const files: Files = {
      [A]: { exports: 'default=f', imports: [imp('./b', 'default', 'f')] },
      [B]: { defs: 'h', exports: 'default=h' },
    };
    expect(await nameIn(files, 'default')).toBe(ok(B, 'h'));
  });

  it.each([
    ['an import beside a definer of the local', { defs: 'f', imports: [imp('./b', 'g', 'f')] }],
    ['two plain imports of the local', { imports: [imp('./b', 'g', 'f'), imp('./c', 'g', 'f')] }],
  ])('%s: no-definition, module M', async (_what, spec) => {
    const files: Files = {
      [A]: { exports: 'f', ...spec },
      [B]: { defs: 'g', exports: 'g' },
      [C]: { defs: 'g', exports: 'g' },
    };
    expect(await nameIn(files, 'f')).toBe(no('no-definition', A));
  });

  it("a re-export binding is not a plain import of the local: the module's own definer answers", async () => {
    const files: Files = {
      [A]: { defs: 'f', exports: 'f', imports: [rex('./b', 'g', 'f')] },
      [B]: { defs: 'g', exports: 'g' },
    };
    expect(await nameIn(files, 'f')).toBe(ok(A, 'f'));
  });

  it('an import whose local is another name does not count', async () => {
    const files: Files = {
      [A]: { defs: 'f', exports: 'f', imports: [imp('./b', 'f', 'other')] },
      [B]: { defs: 'f', exports: 'f' },
    };
    expect(await nameIn(files, 'f')).toBe(ok(A, 'f'));
  });

  it('a followed import carries module M through whatever it meets (the first module)', async () => {
    const via = (binding: ImportBindingRef, more: Files = {}) =>
      nameIn({ [A]: { exports: 'f', imports: [binding] }, ...more }, 'f');
    expect(await via(whole('./b', 'f'), { [B]: { exports: '' } })).toBe(no('module-binding', A));
    expect(await via(imp('./gone', 'g', 'f'))).toBe(no('module-not-found', A));
    expect(await via(imp('./b', 'g', 'f'), { [B]: { exports: '' } })).toBe(
      no('name-not-exported', A),
    );
    // A BARE or NON-CODE module met past the site's own binding was looked at: no-definition.
    expect(await via(imp('react', 'useState', 'f'))).toBe(no('no-definition', A));
    expect(await via(imp('./data.json', 'default', 'f'))).toBe(no('no-definition', A));
  });
});

/** m0 .. m(n-1) each re-export x from the next; mn defines it. */
const chain = (n: number): Files => {
  const files: Record<string, FileSpec> = {};
  for (let i = 0; i < n; i += 1) {
    files[`src/m${String(i)}.ts`] = { exports: '', imports: [rex(`./m${String(i + 1)}`, 'x')] };
  }
  files[`src/m${String(n)}.ts`] = { defs: 'x', exports: 'x' };
  return files;
};

describe('TsPathResolver: NAME rule 2, named re-exports', () => {
  it('one `export { g as f } from` binding: FOLLOW it, with or without a table', async () => {
    const target: Files = { [B]: { defs: 'g', exports: 'g' } };
    expect(
      await nameIn({ ...target, [A]: { exports: '', imports: [rex('./b', 'g', 'f')] } }, 'f'),
    ).toBe(ok(B, 'g'));
    expect(await nameIn({ ...target, [A]: { imports: [rex('./b', 'g', 'f')] } }, 'f')).toBe(
      ok(B, 'g'),
    );
  });

  it("`export { default } from './b'` re-exports the default (unlike a star)", async () => {
    const files: Files = {
      [A]: { exports: '', imports: [rex('./b', 'default')] },
      [B]: { defs: 'h', exports: 'default=h' },
    };
    expect(await nameIn(files, 'default')).toBe(ok(B, 'h'));
  });

  it('`export * as ns from` read through the name ns: module-binding, module M', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [starAs('./b', 'ns')] },
      [B]: { exports: '' },
    };
    expect(await nameIn(files, 'ns')).toBe(no('module-binding', A));
  });

  it('two re-export bindings of the name: no-definition, module M', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [rex('./b', 'g', 'f'), rex('./c', 'g', 'f')] },
      [B]: { defs: 'g', exports: 'g' },
      [C]: { defs: 'g', exports: 'g' },
    };
    expect(await nameIn(files, 'f')).toBe(no('no-definition', A));
  });

  it('rule 1 first: an own entry of the name wins over a re-export binding of it', async () => {
    const files: Files = {
      [A]: { defs: 'f', exports: 'f', imports: [rex('./b', 'g', 'f')] },
      [B]: { defs: 'g-', exports: 'g' },
    };
    expect(await nameIn(files, 'f')).toBe(ok(A, 'f'));
  });

  it('five re-export hops resolve; a sixth is reexport-depth, carrying the first module', async () => {
    expect(await answer({ [MAIN]: {}, ...chain(5) }, MAIN, imp('./m0', 'x'))).toBe(
      ok('src/m5.ts', 'x'),
    );
    expect(await answer({ [MAIN]: {}, ...chain(6) }, MAIN, imp('./m0', 'x'))).toBe(
      no('reexport-depth', 'src/m0.ts'),
    );
  });

  it('a re-export cycle ends at the hop limit', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [rex('./b', 'x')] },
      [B]: { exports: '', imports: [rex('./a', 'x')] },
    };
    expect(await nameIn(files, 'x')).toBe(no('reexport-depth', A));
  });

  it('a followed plain import counts as a hop: five plain hops resolve, six are reexport-depth', async () => {
    const plain = (n: number): Files => {
      const files: Record<string, FileSpec> = {};
      for (let i = 0; i < n; i += 1) {
        files[`src/m${String(i)}.ts`] = {
          exports: 'x',
          imports: [imp(`./m${String(i + 1)}`, 'x')],
        };
      }
      files[`src/m${String(n)}.ts`] = { defs: 'x', exports: 'x' };
      return files;
    };
    expect(await answer({ [MAIN]: {}, ...plain(5) }, MAIN, imp('./m0', 'x'))).toBe(
      ok('src/m5.ts', 'x'),
    );
    expect(await answer({ [MAIN]: {}, ...plain(6) }, MAIN, imp('./m0', 'x'))).toBe(
      no('reexport-depth', 'src/m0.ts'),
    );
  });
});

describe('TsPathResolver: NAME rule 3, `export *`', () => {
  const X_IN_B: Files = { [B]: { defs: 'x', exports: 'x' } };

  it('one star whose module exports the name: resolved there, no module', async () => {
    expect(await nameIn({ ...X_IN_B, [A]: { exports: '', imports: [star('./b')] } }, 'x')).toBe(
      ok(B, 'x'),
    );
  });

  it('the one star of several that exports the name answers', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b'), star('./c')] },
      [B]: { defs: 'y', exports: 'y' },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(files, 'x')).toBe(ok(C, 'x'));
  });

  it.each([
    ['two stars export it', [star('./b'), star('./c')], { [C]: { defs: 'x', exports: 'x' } }],
    ['one module starred twice', [star('./b'), star('./b')], {}],
  ])('%s: no-definition, module M', async (_what, imports, more) => {
    const files: Files = { ...X_IN_B, ...more, [A]: { exports: '', imports } };
    expect(await nameIn(files, 'x')).toBe(no('no-definition', A));
  });

  it.each([
    ['a BARE module', star('react'), {}],
    ['a NON-CODE module', star('./data.json'), {}],
    ['a missing module', star('./gone'), {}],
    ['a module with no table', star('./c'), { [C]: { defs: 'y' } }],
    [
      'a module whose incomplete table lacks the name',
      star('./c'),
      { [C]: { exports: 'y', incomplete: true } },
    ],
    [
      'a module whose own star is unknown',
      star('./c'),
      { [C]: { exports: '', imports: [star('react')] } },
    ],
  ] as const)(
    'a star of %s is unknown: no-definition, module M, though the name is found elsewhere',
    async (_what, unknown, more) => {
      const files: Files = {
        ...X_IN_B,
        ...more,
        [A]: { exports: '', imports: [star('./b'), unknown] },
      };
      expect(await nameIn(files, 'x')).toBe(no('no-definition', A));
    },
  );

  it("an incomplete table that does name it, or a module's named re-export of it, says yes", async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b'), star('./c')] },
      [B]: { defs: 'x', exports: 'x', incomplete: true },
      [C]: { exports: '' },
    };
    expect(await nameIn(files, 'x')).toBe(ok(B, 'x'));
    const viaRex: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', imports: [rex('./c', 'y', 'x')] },
      [C]: { defs: 'y', exports: 'y' },
    };
    expect(await nameIn(viaRex, 'x')).toBe(ok(C, 'y'));
  });

  it('nested stars: a star of a star that exports the name', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', imports: [star('./c')] },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(files, 'x')).toBe(ok(C, 'x'));
  });

  it('stars that say no: name-not-exported when the table is complete, else no-definition', async () => {
    const files = (incomplete: boolean): Files => ({
      [A]: { exports: 'y', imports: [star('./b')], ...(incomplete ? { incomplete: true } : {}) },
      [B]: { defs: 'z', exports: 'z' },
    });
    expect(await nameIn(files(false), 'x')).toBe(no('name-not-exported', A));
    expect(await nameIn(files(true), 'x')).toBe(no('no-definition', A));
  });

  it('a star cycle with no provider adds nothing: name-not-exported', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: 'y', imports: [star('./a')] },
    };
    expect(await nameIn(files, 'x')).toBe(no('name-not-exported', A));
  });

  it('`export *` never re-exports `default`', async () => {
    const files = (incomplete: boolean): Files => ({
      [A]: { exports: '', imports: [star('./b')], ...(incomplete ? { incomplete: true } : {}) },
      [B]: { defs: 'g', exports: 'default=g' },
    });
    expect(await nameIn(files(false), 'default')).toBe(no('name-not-exported', A));
    expect(await nameIn(files(true), 'default')).toBe(no('no-definition', A));
  });

  it('a star met at hop 5 is reexport-depth, carrying the first module', async () => {
    const files: Record<string, FileSpec> = { [MAIN]: {} };
    for (let i = 0; i < 5; i += 1) {
      files[`src/m${String(i)}.ts`] = { exports: '', imports: [rex(`./m${String(i + 1)}`, 'x')] };
    }
    files['src/m5.ts'] = { exports: '', imports: [star('./m6')] };
    files['src/m6.ts'] = { defs: 'x', exports: 'x' };
    expect(await answer(files, MAIN, imp('./m0', 'x'))).toBe(no('reexport-depth', 'src/m0.ts'));
    files['src/m4.ts'] = { exports: '', imports: [star('./m5')] };
    files['src/m5.ts'] = { defs: 'x', exports: 'x' };
    expect(await answer(files, MAIN, imp('./m0', 'x'))).toBe(ok('src/m5.ts', 'x'));
  });
});

describe('TsPathResolver: NAME rule 4, and a lookup without the decision 205 members', () => {
  it('the name nowhere: name-not-exported from a complete table; no-definition from an incomplete or absent one', async () => {
    expect(await nameIn({ [A]: { defs: 'y', exports: 'y' } }, 'x')).toBe(
      no('name-not-exported', A),
    );
    expect(await nameIn({ [A]: { defs: 'y', exports: 'y', incomplete: true } }, 'x')).toBe(
      no('no-definition', A),
    );
    expect(await nameIn({ [A]: { defs: 'x' } }, 'x')).toBe(no('no-definition', A));
  });

  it('no moduleExports member: exportedness is unknown, so even an exported definer is no-definition', async () => {
    const files: Files = { [A]: { defs: 'f', exports: 'f' } };
    expect(await nameIn(files, 'f', { moduleExports: true })).toBe(no('no-definition', A));
  });

  it('no definerExported member: no-definition', async () => {
    const files: Files = { [A]: { defs: 'f', exports: 'f' } };
    expect(await nameIn(files, 'f', { definerExported: true })).toBe(no('no-definition', A));
  });

  // Controller decision 211: one fqn cannot be told from two without the member.
  it('no symbolsNamed member: even one exported definer is no-definition', async () => {
    const files: Files = { [A]: { defs: 'f', exports: 'f' } };
    expect(await nameIn(files, 'f', { symbolsNamed: true })).toBe(no('no-definition', A));
  });
});

// Controller decision 211 (sprint 86c): an interface, type alias or enum is a definer (its fqn
// `Name#`), and an exported MEMBER is one too, so rule 1 resolves them as it does a function or class.
// A name with two meanings (a value and a type, `const X` beside `type X`: two fqns) is refused,
// decision 193's "two fqns: refused". An `import type` site is an import site like any other (its
// type-only mark is the IMPORT node's, not the binding's): the ts-layered fixture shows one.
/** `resolved` to the type `name` defined in `file`, confidence 0.6, no module. */
const okType = (file: string, name: string): string =>
  `resolved - ${typeFqn(file, name)} ${file} 0.6 -`;

describe('TsPathResolver: NAME rule 1, types and one name with two meanings (decision 211)', () => {
  it('an exported type (an interface, type alias or enum): resolved to its fqn', async () => {
    expect(await nameIn({ [A]: { types: 'Row', exports: 'Row' } }, 'Row')).toBe(okType(A, 'Row'));
  });

  it('a type exported under another name: resolved to the local type', async () => {
    expect(await nameIn({ [A]: { types: 'Row', exports: 'R=Row' } }, 'R')).toBe(okType(A, 'Row'));
  });

  it('a type not exported: no-definition, module M', async () => {
    expect(await nameIn({ [A]: { types: 'Row-', exports: 'Row' } }, 'Row')).toBe(
      no('no-definition', A),
    );
  });

  it('a value and a type under one exported name: two fqns, no-definition, module M', async () => {
    expect(await nameIn({ [A]: { defs: 'X', types: 'X', exports: 'X' } }, 'X')).toBe(
      no('no-definition', A),
    );
  });

  // Review round 2: the fqns counted are the export entry's local's, not the name the site asks for.
  it("a renamed export counts its local's fqns: two refused, one resolved, whatever the name has", async () => {
    expect(await nameIn({ [A]: { defs: 'X', types: 'X', exports: 'Y=X' } }, 'Y')).toBe(
      no('no-definition', A),
    );
    expect(await nameIn({ [A]: { defs: 'X Y', types: 'Y', exports: 'Y=X' } }, 'Y')).toBe(
      ok(A, 'X'),
    );
  });

  it("two meanings reached through a named re-export: no-definition, the site's own module", async () => {
    const files: Files = {
      [A]: { exports: '', imports: [rex('./b', 'X')] },
      [B]: { defs: 'X', types: 'X', exports: 'X' },
    };
    expect(await nameIn(files, 'X')).toBe(no('no-definition', A));
  });
});

// Round two (review F1-F7, F9-F11, F15, F16): each named wrong implementation, and each rule no test
// reached, with its input. Expected values from ts-path.ts's doc comment, worked by hand.

/** m0 .. m4 each re-export x from the next, so NAME x IN m5 runs at h = 5; m5 is `m5`. */
const atHop5 = (m5: FileSpec, more: Files = {}): Files => {
  const files: Record<string, FileSpec> = { [MAIN]: {}, ...more };
  for (let i = 0; i < 5; i += 1) {
    files[`src/m${String(i)}.ts`] = { exports: '', imports: [rex(`./m${String(i + 1)}`, 'x')] };
  }
  files['src/m5.ts'] = m5;
  return files;
};
const M0 = 'src/m0.ts';

describe('TsPathResolver: review round two', () => {
  // F1: FIND reads each binding from the file that holds it.
  it('a binding met in another directory is found from that directory (FOLLOW, stars, EXPORTS)', async () => {
    const pkg = 'src/pkg/index.ts';
    const impl = 'src/pkg/impl.ts';
    const leaf = 'src/pkg/sub/leaf.ts';
    const base: Files = {
      [MAIN]: {},
      [impl]: { defs: 'x', exports: 'x' },
      'src/impl.ts': { defs: 'x', exports: 'x' },
      'src/pkg/sub/index.ts': { exports: '', imports: [star('./leaf')] },
      [leaf]: { defs: 'y', exports: 'y' },
      'src/leaf.ts': { defs: 'y', exports: 'y' },
      // Read from src/pkg/ instead of src/pkg/sub/, `./leaf` would name this one, which lacks y.
      'src/pkg/leaf.ts': { defs: 'z', exports: 'z' },
    };
    const via = (spec: FileSpec, name: string) =>
      answer({ ...base, [pkg]: spec }, MAIN, imp('./pkg', name));
    expect(await via({ exports: '', imports: [rex('./impl', 'x')] }, 'x')).toBe(ok(impl, 'x'));
    expect(await via({ exports: 'x', imports: [imp('./impl', 'x')] }, 'x')).toBe(ok(impl, 'x'));
    expect(await via({ exports: '', imports: [star('./impl')] }, 'x')).toBe(ok(impl, 'x'));
    expect(await via({ exports: '', imports: [star('./sub')] }, 'y')).toBe(ok(leaf, 'y'));
  });

  // F2: only a `reexport` binding re-exports.
  it('a plain import the module does not export is not exported, nor counted by EXPORTS', async () => {
    const plainOnly: Files = {
      [A]: { exports: '', imports: [imp('./b', 'g', 'f')] },
      [B]: { defs: 'g', exports: 'g' },
    };
    expect(await nameIn(plainOnly, 'f')).toBe(no('name-not-exported', A));
    const viaStars: Files = {
      [A]: { exports: '', imports: [star('./b'), star('./c')] },
      [B]: { exports: '', imports: [imp('./c', 'x')] },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(viaStars, 'x')).toBe(ok(C, 'x'));
  });

  // F3: rules in order, and rule 1's no-definition is final.
  it('an own entry answers before a re-export or a star, even with no-definition', async () => {
    expect(await nameIn({ [A]: { defs: 'x', exports: 'x', imports: [star('react')] } }, 'x')).toBe(
      ok(A, 'x'),
    );
    const rexFirst: Files = {
      [A]: { exports: '', imports: [rex('./b', 'x'), star('react')] },
      [B]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(rexFirst, 'x')).toBe(ok(B, 'x'));
    const ownUnemitted: Files = {
      [A]: { exports: 'Row', imports: [rex('./b', 'Row'), star('./b')] },
      [B]: { defs: 'Row', exports: 'Row' },
    };
    expect(await nameIn(ownUnemitted, 'Row')).toBe(no('no-definition', A));
  });

  // F4: M counts as asked.
  it('a star that leads back to M adds nothing, so the other star is the one provider', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b'), star('./c')] },
      [B]: { exports: '', imports: [star('./a')] },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(files, 'x')).toBe(ok(C, 'x'));
  });

  // F5: the module through rule 3's recursion is the site's own M.
  it('an unresolved answer found through a star carries the first module', async () => {
    const unemitted: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: 'Row' },
    };
    expect(await nameIn(unemitted, 'Row')).toBe(no('no-definition', A));
    const gone: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', imports: [rex('./gone', 'Row')] },
    };
    expect(await nameIn(gone, 'Row')).toBe(no('module-not-found', A));
  });

  // F6: a star is a hop, and the limit applies only when a provider is followed.
  it('five star hops resolve and six are reexport-depth; a star at hop 5 with no provider is not', async () => {
    const stars = (n: number): Files => {
      const files: Record<string, FileSpec> = { [MAIN]: {} };
      for (let i = 0; i < n; i += 1) {
        files[`src/m${String(i)}.ts`] = { exports: '', imports: [star(`./m${String(i + 1)}`)] };
      }
      files[`src/m${String(n)}.ts`] = { defs: 'x', exports: 'x' };
      return files;
    };
    expect(await answer(stars(5), MAIN, imp('./m0', 'x'))).toBe(ok('src/m5.ts', 'x'));
    expect(await answer(stars(6), MAIN, imp('./m0', 'x'))).toBe(no('reexport-depth', M0));
    const noProvider = atHop5(
      { exports: '', imports: [star('./m6')] },
      {
        'src/m6.ts': { exports: 'y' },
      },
    );
    expect(await answer(noProvider, MAIN, imp('./m0', 'x'))).toBe(no('name-not-exported', M0));
    const unknownStar = atHop5({ exports: '', imports: [star('react')] });
    expect(await answer(unknownStar, MAIN, imp('./m0', 'x'))).toBe(no('no-definition', M0));
  });

  // F7: FOLLOW checks the limit before reading the binding.
  it.each([
    ['a missing module', rex('./gone', 'x')],
    ['a BARE module', rex('react', 'x')],
    ['an `export * as x`', starAs('./m6', 'x')],
  ])('a re-export of %s followed at hop 5: reexport-depth', async (_what, binding) => {
    const files = atHop5({ exports: '', imports: [binding] }, { 'src/m6.ts': { exports: '' } });
    expect(await answer(files, MAIN, imp('./m0', 'x'))).toBe(no('reexport-depth', M0));
  });

  // F9: EXPORTS reads T(W) first, and W's bindings before its completeness.
  it('EXPORTS: no table is unknown first; an incomplete table still says yes by its bindings', async () => {
    const noTable: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { imports: [rex('./c', 'x')] },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(noTable, 'x')).toBe(no('no-definition', A));
    const byRex: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', incomplete: true, imports: [rex('./c', 'y', 'x')] },
      [C]: { defs: 'y', exports: 'y' },
    };
    expect(await nameIn(byRex, 'x')).toBe(ok(C, 'y'));
    const byStar: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', incomplete: true, imports: [star('./c')] },
      [C]: { defs: 'x', exports: 'x' },
    };
    expect(await nameIn(byStar, 'x')).toBe(ok(C, 'x'));
  });

  // F10: `default` skips rule 3 before any FIND.
  it.each([star('react'), star('./gone'), star('./data.json')])(
    '`default` with an unfindable star (%j): rule 3 is skipped, name-not-exported',
    async (unfindable) => {
      expect(await nameIn({ [A]: { exports: '', imports: [unfindable] } }, 'default')).toBe(
        no('name-not-exported', A),
      );
    },
  );

  // F11: EXPORTS keeps looking after an unknown star.
  it('EXPORTS: a later star that says yes outweighs an earlier unknown one', async () => {
    const files = atHop5(
      { exports: '', imports: [star('./b')] },
      {
        [B]: { exports: '', imports: [star('react'), star('./d')] },
        'src/d.ts': { defs: 'x', exports: 'x' },
      },
    );
    expect(await answer(files, MAIN, imp('./m0', 'x'))).toBe(no('reexport-depth', M0));
  });

  // F15: only an already-cancelled token cancels.
  it('a live token resolves as with none', async () => {
    const { resolutions } = await answersOf(
      A_EXPORTS_X,
      MAIN,
      [importSite(MAIN, imp('./a', 'x'))],
      {
        token: { isCancellationRequested: false },
      },
    );
    expect(resolutions.map(line)).toEqual([ok('src/a.ts', 'x')]);
  });

  // F16: `export * as ns from` is a RE-EXPORT for EXPORTS too.
  it('EXPORTS: a starred module that re-exports `* as ns` exports ns', async () => {
    const files: Files = {
      [A]: { exports: '', imports: [star('./b')] },
      [B]: { exports: '', imports: [starAs('./c', 'ns')] },
      [C]: { exports: '' },
    };
    expect(await nameIn(files, 'ns')).toBe(no('module-binding', A));
  });
});

// ── Sprint 87 part 2 (U6c.1-ts-config, controller decision 214 (b)-(e)): non-relative specifiers,
// answered from the TsProjectConfig the options carry. Every expected value is FIND's rules 1-8,
// PACKAGE, ENTRY, TARGET, FILE and AT as ts-path.ts's doc comment states them. A table row is
// `<specifier> <answer>`: EXT, BUILTIN, BARE (no-resolver), MISSING (module-not-found, no module),
// or the file that answers, resolved to its `x`. ──

const UNKNOWN: TsConfigUnknown = { kind: 'unknown', reason: 'unread' };

/** The configuration, by directory; packages default to a root package.json, workspace to none. */
interface ProjectSpec {
  readonly tsconfigs?: Readonly<Record<string, TsConfigSettings | TsConfigUnknown>>;
  readonly packages?: Readonly<Record<string, PackageJsonFields | TsConfigUnknown>>;
  readonly workspace?: Readonly<Record<string, string>> | 'unknown';
  /** Sprint W1: TsProjectConfig.isolated's directories; absent, no `isolated`. */
  readonly isolated?: readonly string[];
}

const projectOf = (spec: ProjectSpec): TsProjectConfig => ({
  tsconfigs: new Map(Object.entries(spec.tsconfigs ?? {})),
  packageJsons: new Map(Object.entries(spec.packages ?? { '': { kind: 'package' } })),
  workspacePackages:
    spec.workspace === 'unknown' ? UNKNOWN : new Map(Object.entries(spec.workspace ?? {})),
  ...(spec.isolated === undefined ? {} : { isolated: new Set(spec.isolated) }),
});

/** A tsconfig whose `paths` (key order kept) resolve against `base`; `baseUrl` when given. */
const tsconfig = (
  paths?: Readonly<Record<string, readonly string[]>>,
  base = '',
  baseUrl?: string,
): TsConfigSettings => ({
  kind: 'tsconfig',
  ...(baseUrl === undefined ? {} : { baseUrl }),
  ...(paths === undefined
    ? {}
    : {
        paths: {
          base,
          entries: Object.entries(paths).map(([pattern, substitutions]) => ({
            pattern,
            substitutions,
          })),
        },
      }),
});

const pkg = (fields: Omit<PackageJsonFields, 'kind'> = {}): PackageJsonFields => ({
  kind: 'package',
  ...fields,
});

/** A workspace of packages `name` -> `pkgs/<name>` with these fields, and a root package.json. */
const workspaceOf = (
  fields: Readonly<Record<string, Omit<PackageJsonFields, 'kind'>>>,
): ProjectSpec => ({
  packages: {
    '': pkg(),
    ...Object.fromEntries(
      Object.entries(fields).map(([name, f]) => [`pkgs/${name}`, pkg({ name, ...f })]),
    ),
  },
  workspace: Object.fromEntries(Object.keys(fields).map((name) => [name, `pkgs/${name}`])),
});

/** A module exporting `x`, an exported definer. */
const X: FileSpec = { defs: 'x', exports: 'x' };
/** MAIN plus each space-separated path (after `prefix`), every one exporting `x`. */
const withX = (paths: string, prefix = ''): Files => ({
  [MAIN]: {},
  ...Object.fromEntries(
    paths
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => [`${prefix}${p}`, X]),
  ),
});

/** The answer to `import { x } from S` for each specifier S, from `from`, under the configuration. */
async function each(
  files: Files,
  spec: ProjectSpec,
  specifiers: readonly string[],
  from = MAIN,
): Promise<string[]> {
  const resolver = new TsPathResolver({ tsProject: projectOf(spec) });
  await resolver.open({ rootPath: '/ws', definitions: lookup({ [from]: {}, ...files }) });
  const refs = specifiers.map((s, n) => importSite(from, imp(s, 'x'), n));
  return (await resolver.resolve(wsPath(from), refs)).resolutions.map(line);
}

/** The answer to one import site of MAIN binding `binding`, under the configuration. */
async function answerIn(
  files: Files,
  spec: ProjectSpec,
  binding: ImportBindingRef,
): Promise<string> {
  const resolver = new TsPathResolver({ tsProject: projectOf(spec) });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const { resolutions } = await resolver.resolve(wsPath(MAIN), [importSite(MAIN, binding)]);
  return resolutions.map(line).join(' | ');
}

const EXT = 'external - - - 0.6 -';
const BUILTIN = 'external builtin - - 0.6 -';
/** BMO-229 R1g (decision 418): a call on an external-root receiver chain. */
const EXT_ROOT = 'external external-root - - 0.6 -';
const WANT: Readonly<Record<string, string>> = {
  EXT,
  BUILTIN,
  BARE: no('no-resolver'),
  MISSING: no('module-not-found'),
};

/** `[got, want]` for a table of `<specifier> <answer>` rows asked from `from`. */
async function table(
  files: Files,
  spec: ProjectSpec,
  rows: string,
  from = MAIN,
): Promise<readonly [string[], string[]]> {
  const parsed = rows
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/));
  const got = await each(
    files,
    spec,
    parsed.map(([specifier = '']) => specifier),
    from,
  );
  return [got, parsed.map(([, want = '']) => WANT[want] ?? ok(want, 'x'))];
}

describe('TsPathResolver: options, BARE and the governing tsconfig (decision 214 (b), (d))', () => {
  it('no tsProject (no options, or options without it): every non-relative specifier no-resolver', async () => {
    const refs = ['react', 'node:fs', 'fs', '#a', '@/a'].map((s, n) =>
      importSite(MAIN, imp(s, 'x'), n),
    );
    for (const resolver of [new TsPathResolver(), new TsPathResolver({})]) {
      // oxlint-disable-next-line no-await-in-loop -- one resolver at a time
      await resolver.open({ rootPath: '/ws', definitions: lookup(withX('src/a.ts')) });
      // oxlint-disable-next-line no-await-in-loop -- one resolver at a time
      const { resolutions } = await resolver.resolve(wsPath(MAIN), refs);
      expect(resolutions.map(line)).toEqual(refs.map(() => no('no-resolver')));
    }
  });

  it('a specifier starting `/` is no-resolver; one holding `\\` is not found', async () => {
    const spec = { tsconfigs: { '': tsconfig({ '*': ['./*'] }) } };
    const [got, want] = await table(withX('a.ts'), spec, `/a BARE \n a\\b MISSING`);
    expect(got).toEqual(want);
  });

  it('rule 1: an unknown governing tsconfig makes every non-relative specifier no-resolver', async () => {
    const [got, want] = await table(
      withX('src/a.ts'),
      { tsconfigs: { '': UNKNOWN } },
      `
      react BARE
      node:fs BARE
      fs BARE
      #a BARE
      ./a src/a.ts`,
    );
    expect(got).toEqual(want);
  });

  it("the governing tsconfig is the file's directory's, else its nearest ancestor's, never a sibling's", async () => {
    const spec: ProjectSpec = { tsconfigs: { '': tsconfig(), 'apps/web': UNKNOWN } };
    const from = ['apps/web/main.ts', 'apps/web/src/deep/main.ts', 'apps/web2/main.ts', 'main.ts'];
    const got = await Promise.all(from.map(async (f) => (await each({}, spec, ['react'], f))[0]));
    expect(got).toEqual([WANT['BARE'], WANT['BARE'], EXT, EXT]);
  });
});

describe('TsPathResolver: rule 2, tsconfig paths (decision 214 (b))', () => {
  it('an exact pattern first, else the longest text before the `*`, the first on a tie', async () => {
    const paths = {
      '*': ['./vendor/*'],
      '@/*': ['./src/*'],
      '@/ui/*': ['./ui/*'],
      '@/a': ['./lib/a'],
      '@x/*': ['./one/*'],
      '@x/*z': ['./two/*'],
    };
    const files = withX(
      'src/a.ts lib/a.ts src/b.ts ui/button.ts src/ui/button.ts one/yz.ts two/y.ts',
    );
    // `react`: `*` matches it and vendor/react is not indexed: not found, never external.
    const [got, want] = await table(
      files,
      { tsconfigs: { '': tsconfig(paths) } },
      `
      @/a lib/a.ts
      @/b src/b.ts
      @/ui/button ui/button.ts
      @x/yz one/yz.ts
      react MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('the text after the `*` must end the specifier, and the two parts never overlap', async () => {
    const paths = { 'a*a': ['./aa/*'], '*.svc': ['./services/*'] };
    // `a` would need its two `a`s to overlap: no pattern matches, so it is a package.
    const [got, want] = await table(
      withX('aa/b.ts aa/index.ts services/item.ts'),
      { tsconfigs: { '': tsconfig(paths) } },
      `
      aba aa/b.ts
      a EXT
      item.svc services/item.ts
      item.svcx EXT`,
    );
    expect(got).toEqual(want);
  });

  it('substitutions in order: the first that is not "not found" answers; NON-CODE stops; none: not found', async () => {
    const paths = { '@/*': ['./gen/*', './src/*'] };
    const [got, want] = await table(
      withX('src/x.ts gen/y.ts src/y.ts'),
      { tsconfigs: { '': tsconfig(paths) } },
      `
      @/x src/x.ts
      @/y gen/y.ts
      @/z MISSING
      @/logo.svg BARE`,
    );
    expect(got).toEqual(want);
  });

  it("substitutions resolve against paths.base (not the tsconfig's directory) by AT's candidates", async () => {
    const paths = {
      '@/*': ['./src/*'],
      '~/*': ['src/*/index'],
      '@cfg': ['./config/main'],
      '^/*': ['../../../../*'],
    };
    const files = withX(
      'root/src/a.ts root/src/dir/index.ts root/src/b/index.ts root/config/main.ts src/a.ts',
      'apps/web/',
    );
    // `^/q`: four `..` above apps/web/root's three segments: no candidate.
    const spec = { tsconfigs: { 'apps/web': tsconfig(paths, 'apps/web/root') } };
    const [got, want] = await table(
      { ...files, ...withX('q.ts') },
      spec,
      `
      @/a apps/web/root/src/a.ts
      @/dir apps/web/root/src/dir/index.ts
      ~/b apps/web/root/src/b/index.ts
      @cfg apps/web/root/config/main.ts
      ^/q MISSING`,
      'apps/web/main.ts',
    );
    expect(got).toEqual(want);
  });

  it('a paths match with no target is not found: no baseUrl, no workspace package, no external after it', async () => {
    const spec: ProjectSpec = {
      tsconfigs: { '': tsconfig({ '@w/*': ['./nowhere/*'], 'node:*': ['./shims/*'] }, '', '') },
      packages: { '': pkg(), 'packages/a': pkg({ name: '@w/a' }) },
      workspace: { '@w/a': 'packages/a' },
    };
    const [got, want] = await table(
      withX('@w/a.ts packages/a/index.ts'),
      spec,
      `@w/a MISSING \n node:fs MISSING`,
    );
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: rule 3, baseUrl', () => {
  it('a candidate under baseUrl answers; none falls through to the later rules', async () => {
    const spec: ProjectSpec = { tsconfigs: { '': tsconfig({ '@/*': ['./lib/*'] }, 'src', 'src') } };
    const [got, want] = await table(
      withX('src/utils/date.ts src/@/x.ts src/lib/y.ts'),
      spec,
      `
      utils/date src/utils/date.ts
      react EXT
      node:fs BUILTIN
      @/y src/lib/y.ts
      @/x MISSING`,
    );
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: rule 4, `#` imports through the nearest package.json (decision 214 (c))', () => {
  it("the importing file's nearest package.json's `imports`: exact keys, patterns, conditions", async () => {
    const imports = {
      '#cn': './src/cn.ts',
      '#ds/*': './src/components/*/index.ts',
      '#*': './src/*.tsx',
      '#dep': 'lodash',
      '#up': '../x.ts',
      '#abs': '/x.ts',
      '#c': { node: './n.ts', import: './i.ts' },
    };
    const spec: ProjectSpec = {
      packages: { '': pkg({ imports: { '#root': './r.ts' } }), 'packages/ui': pkg({ imports }) },
    };
    const files = {
      ...withX('r.ts'),
      ...withX(
        'src/cn.ts src/components/button/index.ts src/icon.tsx n.ts i.ts src/root.ts',
        'packages/ui/',
      ),
    };
    // `#root`: `#*` maps it to src/root.tsx (the root's own `#root` is not this file's scope).
    // `#dep`: a package target, not read. `#none/x`: `#*`, and src/none/x.tsx is not indexed.
    const [got, want] = await table(
      files,
      spec,
      `
      #cn packages/ui/src/cn.ts
      #ds/button packages/ui/src/components/button/index.ts
      #icon packages/ui/src/icon.tsx
      #root MISSING
      #dep BARE
      #up MISSING
      #abs MISSING
      #c packages/ui/i.ts
      #none/x MISSING`,
      'packages/ui/src/a.ts',
    );
    expect(got).toEqual(want);
  });

  it('no package.json, `imports` absent or not an object: not found; an unknown scope: no-resolver', async () => {
    const got = [
      ...(await each(withX('a.ts'), { packages: {}, workspace: 'unknown' }, ['#a'])),
      ...(await each(withX('a.ts'), { packages: { '': UNKNOWN } }, ['#a'])),
    ];
    for (const imports of [undefined, null, './a.ts', ['./a.ts']]) {
      const packages = { '': imports === undefined ? pkg() : pkg({ imports }) };
      // oxlint-disable-next-line no-await-in-loop -- one configuration at a time
      got.push(...(await each(withX('a.ts'), { packages }, ['#a'])));
    }
    const { BARE, MISSING } = WANT;
    expect(got).toEqual([MISSING, BARE, MISSING, MISSING, MISSING, MISSING]);
  });
});

describe('TsPathResolver: rules 5 and 7, node: and Node.js built-ins (decision 214 (d))', () => {
  it('`node:x` and a built-in name are external builtin; a `node:`-only name bare is a package', async () => {
    const [got, want] = await table(
      {},
      {},
      `
      node:fs BUILTIN
      node:test BUILTIN
      fs BUILTIN
      fs/promises BUILTIN
      path BUILTIN
      worker_threads BUILTIN
      test EXT`,
    );
    expect(got).toEqual(want);
  });

  it('`node:` needs only the tsconfig known; a bare built-in also needs the workspace and scope', async () => {
    const rows = `node:fs BUILTIN \n fs BARE`;
    const [a, want] = await table({}, { workspace: 'unknown' }, rows);
    const [b] = await table({}, { packages: { '': UNKNOWN } }, rows);
    expect([a, b]).toEqual([want, want]);
  });
});

describe('TsPathResolver: rule 6, workspace packages and self names (decision 214 (c))', () => {
  it('NAME is the first part, the first two after `@`; the rest is the subpath', async () => {
    const spec: ProjectSpec = {
      packages: {
        '': pkg(),
        'packages/p': pkg({ name: '@s/p' }),
        'packages/q': pkg({ name: 'q' }),
      },
      workspace: { '@s/p': 'packages/p', q: 'packages/q' },
    };
    const [got, want] = await table(
      withX('p/index.ts p/sub/x.ts q/y.ts q/index.ts', 'packages/'),
      spec,
      `
      @s/p packages/p/index.ts
      @s/p/sub/x packages/p/sub/x.ts
      q/y packages/q/y.ts
      q packages/q/index.ts
      @s BARE
      @s/other EXT
      qq EXT`,
    );
    expect(got).toEqual(want);
  });

  it("a self name reads the importer's own package.json's exports, before the workspace's entry", async () => {
    const ui = pkg({ name: '@s/ui', exports: { '.': './src/index.ts', './x': './src/x.ts' } });
    const old = pkg({ name: '@s/ui', main: './old.ts' });
    const spec: ProjectSpec = {
      packages: { '': pkg(), 'packages/ui': ui, 'packages/old': old },
      workspace: { '@s/ui': 'packages/old' },
    };
    const files = withX('ui/src/index.ts ui/src/x.ts old/old.ts', 'packages/');
    const [got, want] = await table(
      files,
      spec,
      `
      @s/ui packages/ui/src/index.ts
      @s/ui/x packages/ui/src/x.ts
      @s/ui/y MISSING`,
      'packages/ui/src/a.ts',
    );
    expect(got).toEqual(want);
    // From outside the package the workspace's entry answers.
    expect(await each(files, spec, ['@s/ui'])).toEqual([ok('packages/old/old.ts', 'x')]);
  });

  it('a self name with no truthy exports, of no workspace package: not found, never external', async () => {
    for (const fields of [{}, { exports: null }, { exports: '' }]) {
      const ui = pkg({ name: '@s/ui', main: './m.ts', ...fields });
      const spec: ProjectSpec = { packages: { '': pkg(), 'packages/ui': ui } };
      // oxlint-disable-next-line no-await-in-loop -- one configuration at a time
      const [got, want] = await table(
        withX('packages/ui/m.ts'),
        spec,
        `@s/ui MISSING \n @s/ui/m MISSING`,
        'packages/ui/src/a.ts',
      );
      expect(got).toEqual(want);
    }
  });

  it('an unknown scope or workspace map: every package specifier no-resolver', async () => {
    const files = withX('packages/p/index.ts');
    const known = { '': pkg(), 'packages/p': pkg({ name: 'p' }) };
    const rows = `p BARE \n react BARE`;
    const [a, want] = await table(files, { packages: known, workspace: 'unknown' }, rows);
    const [b] = await table(
      files,
      { packages: { ...known, src: UNKNOWN }, workspace: { p: 'packages/p' } },
      rows,
    );
    expect([a, b]).toEqual([want, want]);
  });
});

describe('TsPathResolver: PACKAGE through `exports` (decision 214 (c); handbook, "package.json exports")', () => {
  it("`.`'s target: a string, an array, a conditions object, a `.` key; mixed keys or `true`: no-resolver", async () => {
    const spec = workspaceOf({
      a: { exports: './src/a.ts' },
      b: { exports: ['./src/b.ts'] },
      c: { exports: { types: './src/c.ts' } },
      d: { exports: { '.': './src/d.ts', './other': './src/o.ts' } },
      e: { exports: { '.': './src/e.ts', types: './src/e.ts' } },
      f: { exports: true, main: './src/f.ts' },
    });
    // `a/sub`: a string `exports` names `.` alone.
    const [got, want] = await table(
      withX('a/src/a.ts b/src/b.ts c/src/c.ts d/src/d.ts e/src/e.ts f/src/f.ts a/sub.ts', 'pkgs/'),
      spec,
      `
      a pkgs/a/src/a.ts
      b pkgs/b/src/b.ts
      c pkgs/c/src/c.ts
      d pkgs/d/src/d.ts
      e BARE
      f BARE
      a/sub MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('conditions in key order (types, import, default only); an unindexed or null target falls through', async () => {
    const spec = workspaceOf({
      k1: { exports: { import: './src/i.ts', types: './src/t.ts' } },
      k2: { exports: { require: './src/r.ts', node: './src/n.ts', default: './src/d.ts' } },
      k3: { exports: { types: './dist/index.d.ts', import: './src/index.ts' } },
      k4: { exports: { types: null, default: './src/d.ts' } },
      k5: { exports: { types: { browser: './src/b.ts', import: './src/nested.ts' } } },
      k6: { exports: { browser: './src/b.ts', node: './src/n.ts' } },
      k7: { exports: ['./src/gone.ts', './src/second.ts'] },
    });
    const files = withX(
      'k1/src/i.ts k1/src/t.ts k2/src/r.ts k2/src/n.ts k2/src/d.ts k3/src/index.ts k4/src/d.ts k5/src/b.ts k5/src/nested.ts k6/src/b.ts k6/src/n.ts k7/src/second.ts',
      'pkgs/',
    );
    const [got, want] = await table(
      files,
      spec,
      `
      k1 pkgs/k1/src/i.ts
      k2 pkgs/k2/src/d.ts
      k3 pkgs/k3/src/index.ts
      k4 pkgs/k4/src/d.ts
      k5 pkgs/k5/src/nested.ts
      k6 MISSING
      k7 pkgs/k7/src/second.ts`,
    );
    expect(got).toEqual(want);
  });

  it("subpaths: an exact key, else Node.js's pattern order; a folder key is not read; every `*` replaced", async () => {
    const spec = workspaceOf({
      ds: {
        exports: {
          './tokens': './src/tokens/index.ts',
          './*': './src/components/*/index.ts',
          './tokens/*': './src/tokens/*.ts',
          './*.js': './src/js/*.ts',
          './a/b/': './src/ab/',
          './deep/*': './src/*/*.ts',
        },
      },
    });
    const files = withX(
      'tokens/index.ts components/button/index.ts tokens/color.ts js/util.ts components/util.js/index.ts x/x.ts ab/c.ts',
      'pkgs/ds/src/',
    );
    // `ds/util.js`: `./*` and `./*.js` tie on `./*`, and the longer key is first. `ds/a/b/c`: the
    // folder key `./a/b/` (6 long) outranks `./*` (3), and is not read. `ds`: no `.` key.
    const [got, want] = await table(
      files,
      spec,
      `
      ds/tokens pkgs/ds/src/tokens/index.ts
      ds/button pkgs/ds/src/components/button/index.ts
      ds/tokens/color pkgs/ds/src/tokens/color.ts
      ds/util.js pkgs/ds/src/js/util.ts
      ds/a/b/c BARE
      ds/deep/x pkgs/ds/src/x/x.ts
      ds MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('a target that does not start `./`, or that leaves the package, is not found', async () => {
    const spec = workspaceOf({
      g: {
        exports: {
          './a': 'src/a.ts',
          './b': '../b.ts',
          './c': './src/../c.ts',
          './d': './node_modules/d.ts',
          './e': './src/./e.ts',
          './*': './src/*.ts',
        },
      },
    });
    const files = withX(
      'g/src/a.ts b.ts g/c.ts g/node_modules/d.ts g/src/e.ts g/src/ok.ts g/secret.ts secret.ts',
      'pkgs/',
    );
    const [got, want] = await table(
      files,
      spec,
      `
      g/a MISSING
      g/b MISSING
      g/c MISSING
      g/d MISSING
      g/e MISSING
      g/ok pkgs/g/src/ok.ts
      g/../secret MISSING
      g/x/../../secret MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('FILE: a TypeScript extension names that file alone; `.js` maps; no extension or a non-code one does not', async () => {
    const spec = workspaceOf({
      f: {
        exports: {
          './ts': './src/a.ts',
          './js': './src/b.js',
          './mjs': './src/m.mjs',
          './none': './src/c',
          './css': './src/s.css',
          './dts': './src/t.d.ts',
          './json': './data.json',
        },
      },
    });
    // `f/json`: `.json` maps to `.d.json.ts`, not indexed: NON-CODE.
    const [got, want] = await table(
      withX('src/a.tsx src/b.ts src/m.mts src/c.ts src/t.d.ts data.json', 'pkgs/f/'),
      spec,
      `
      f/ts MISSING
      f/js pkgs/f/src/b.ts
      f/mjs pkgs/f/src/m.mts
      f/none MISSING
      f/css BARE
      f/dts pkgs/f/src/t.d.ts
      f/json BARE`,
    );
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: PACKAGE without `exports`', () => {
  it('`.`: the first of typings, types and main it has, else index; a subpath through AT', async () => {
    const spec: ProjectSpec = {
      packages: {
        '': pkg(),
        p1: pkg({ name: 'p1', typings: './a.ts', types: './b.ts', main: './c.ts' }),
        p2: pkg({ name: 'p2', types: './missing.ts', main: './c.ts' }),
        p3: pkg({ name: 'p3', main: './lib' }),
        p4: pkg({ name: 'p4', exports: null, types: './t.ts' }),
        p5: pkg({ name: 'p5', main: './dist/index.js' }),
        p7: UNKNOWN,
      },
      workspace: { p1: 'p1', p2: 'p2', p3: 'p3', p4: 'p4', p5: 'p5', p6: 'p6', p7: 'p7' },
    };
    const files = withX(
      'p1/a.ts p1/b.ts p1/c.ts p1/index.ts p2/c.ts p2/index.ts p3/lib/index.ts p3/index.ts p4/t.ts p5/src/index.ts p5/x/y.ts p5/x/index.ts p6/index.ts p7/index.ts',
    );
    // p2: only the first field present is read, then index. p6 has no package.json entry, p7 an
    // unknown one: no-resolver.
    const [got, want] = await table(
      files,
      spec,
      `
      p1 p1/a.ts
      p2 p2/index.ts
      p3 p3/lib/index.ts
      p4 p4/t.ts
      p5 MISSING
      p5/x/y p5/x/y.ts
      p5/x p5/x/index.ts
      p6 BARE
      p7 BARE`,
    );
    expect(got).toEqual(want);
  });
});

// The output redirect (TypeScript's project references: a referenced project's output path stands
// for its source, `outDir/R` for `rootDir/R`). A bun or npm monorepo's packages point `types`,
// `main` and `exports` at `dist`, which the walk never indexes, so without it every import of a
// workspace package is module-not-found (the cpg repo's own `@cpg/*`: 701 sites).
/** A tsconfig at `dir` with `outDir` and, when given, `rootDir` (`.`: `dir` itself), each under `dir`. */
const out = (dir: string, outDir: string, rootDir?: string): TsConfigSettings => ({
  kind: 'tsconfig',
  outDir: `${dir}/${outDir}`,
  ...(rootDir === undefined ? {} : { rootDir: rootDir === '.' ? dir : `${dir}/${rootDir}` }),
});

/** A root tsconfig with this `outDir` and `rootDir`, as written. */
const rootOut = (outDir: string, rootDir: string): TsConfigSettings => ({
  kind: 'tsconfig',
  outDir,
  rootDir,
});

describe('TsPathResolver: PACKAGE, a target under the package tsconfig outDir maps to rootDir', () => {
  it('types, main, exports and an exports pattern: the source file under rootDir', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        t: { types: './dist/index.d.ts', main: './dist/index.js' },
        m: { main: './dist/main.js' },
        e: { exports: { '.': './dist/index.js', './*': './dist/*.js' } },
        n: { types: './dist/sub/deep.d.ts' },
      }),
      tsconfigs: {
        'pkgs/t': out('pkgs/t', 'dist', 'src'),
        'pkgs/m': out('pkgs/m', 'dist', 'src'),
        'pkgs/e': out('pkgs/e', 'dist', 'src'),
        'pkgs/n': out('pkgs/n', 'dist', 'src'),
      },
    };
    const files = withX(
      't/src/index.ts m/src/main.ts e/src/index.ts e/src/util.ts n/src/sub/deep.ts',
      'pkgs/',
    );
    const [got, want] = await table(
      files,
      spec,
      `
      t pkgs/t/src/index.ts
      m pkgs/m/src/main.ts
      e pkgs/e/src/index.ts
      e/util pkgs/e/src/util.ts
      n pkgs/n/src/sub/deep.ts`,
    );
    expect(got).toEqual(want);
  });

  it('a `#` import whose target is under outDir maps to rootDir too', async () => {
    const spec: ProjectSpec = {
      packages: { '': pkg({ imports: { '#x': './out/x.js' } }) },
      tsconfigs: { '': { kind: 'tsconfig', outDir: 'out', rootDir: 'lib' } },
    };
    const [got, want] = await table(withX('lib/x.ts'), spec, '#x lib/x.ts');
    expect(got).toEqual(want);
  });

  it("an outDir of '' holds every path under its tsconfig; a rootDir of '' is the root", async () => {
    const imports = pkg({ imports: { '#x': './x.js', '#y': './out/y.js' } });
    const files = withX('lib/x.ts y.ts');
    const [got, want] = await table(
      files,
      { packages: { '': imports }, tsconfigs: { '': rootOut('', 'lib') } },
      '#x lib/x.ts',
    );
    expect(got).toEqual(want);
    const [got2, want2] = await table(
      files,
      { packages: { '': imports }, tsconfigs: { '': rootOut('out', '') } },
      '#y y.ts',
    );
    expect(got2).toEqual(want2);
    // Sprint 11G rework (decision 470 (a)): out/y.js lies under the `out` tsconfig's outDir, but
    // y.ts's own governing tsconfig is the root's (outDir '', rootDir lib), which does not emit
    // out/y.js, so nothing builds it: module-not-found (it read y.ts before).
    const [got3, want3] = await table(
      files,
      {
        packages: { '': imports },
        tsconfigs: { '': rootOut('', 'lib'), out: rootOut('out', '') },
      },
      '#x lib/x.ts \n #y MISSING',
    );
    expect(got3).toEqual(want3);
  });

  it('no rootDir: the directory of the tsconfig that governs the package (composite projects)', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './lib/main.d.ts' } }),
      // Sprint 11G rework (decision 470 (a)): TypeScript's getCommonSourceDirectory takes the
      // config's directory only for a composite project, so the fixture now says composite.
      tsconfigs: { 'pkgs/r': { ...out('pkgs/r', 'lib'), composite: true } },
    };
    // main.ts, not index.ts: PACKAGE's fallback AT(D, `.`) must not be what answers.
    const [got, want] = await table(withX('r/main.ts main.ts', 'pkgs/'), spec, 'r pkgs/r/main.ts');
    expect(got).toEqual(want);
  });

  it('the governing tsconfig is the nearest at or above the package; outDir set by an ancestor', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ a: { main: './dist/index.js' } }),
      tsconfigs: { '': { kind: 'tsconfig', outDir: 'pkgs/a/dist', rootDir: 'pkgs/a/src' } },
    };
    const [got, want] = await table(
      withX('a/src/index.ts', 'pkgs/'),
      spec,
      'a pkgs/a/src/index.ts',
    );
    expect(got).toEqual(want);
  });

  it('unchanged otherwise: an indexed output file wins; no outDir, an unknown tsconfig, or a target outside outDir is not found', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        built: { types: './dist/index.d.ts' },
        builtx: { exports: './dist/index.js' },
        none: { main: './dist/index.js' },
        unk: { main: './dist/index.js' },
        other: { main: './build/index.js' },
        nosrc: { main: './dist/index.js' },
      }),
      tsconfigs: {
        'pkgs/built': out('pkgs/built', 'dist', 'src'),
        'pkgs/builtx': out('pkgs/builtx', 'dist', 'src'),
        'pkgs/none': { kind: 'tsconfig' },
        'pkgs/unk': UNKNOWN,
        'pkgs/other': out('pkgs/other', 'dist', 'src'),
        'pkgs/nosrc': out('pkgs/nosrc', 'dist', 'src'),
      },
    };
    // built: its dist/index.d.ts is indexed, so the redirect never runs. nosrc: no source is indexed.
    // unk: the package's tsconfig is unknown, so nothing says where its output comes from (MAIN's own
    // governing tsconfig is the root's, absent here, so rule 1 does not apply).
    const files = withX(
      'built/dist/index.d.ts built/src/index.ts builtx/dist/index.d.ts builtx/src/index.ts none/src/index.ts unk/src/index.ts other/src/index.ts',
      'pkgs/',
    );
    const [got, want] = await table(
      files,
      spec,
      `
      built pkgs/built/dist/index.d.ts
      builtx pkgs/builtx/dist/index.d.ts
      none MISSING
      unk MISSING
      other MISSING
      nosrc MISSING`,
    );
    expect(got).toEqual(want);
  });
});

// ── Sprint 11G (BMO-246 part 2, controller decision 470 (a)-(c)): SOURCE(P) is TypeScript's output
// name read backwards (getOutputDeclarationFileName, getOutputJSFileName), REDIRECT tries it over
// FILE's candidates, and TARGET matches the importer's customConditions. Every expected value is the
// rule as the S1 checkpoint (C1, C2) states it, checked against TypeScript's own emitter names. ──

/** A tsconfig of these settings, each directory option under `dir` (`.`: `dir` itself). */
const built = (
  dir: string,
  options: {
    readonly outDir?: string;
    readonly rootDir?: string;
    readonly declarationDir?: string;
    readonly composite?: true;
    readonly jsxPreserve?: true;
    readonly customConditions?: readonly string[];
  },
): TsConfigSettings => {
  const under = (d: string) => (d === '.' ? dir : dir === '' ? d : `${dir}/${d}`);
  const { outDir, rootDir, declarationDir, ...rest } = options;
  return {
    kind: 'tsconfig',
    ...(outDir === undefined ? {} : { outDir: under(outDir) }),
    ...(rootDir === undefined ? {} : { rootDir: under(rootDir) }),
    ...(declarationDir === undefined ? {} : { declarationDir: under(declarationDir) }),
    ...rest,
  };
};

/** dist for JavaScript, types for declarations, src the sources, jsx preserve. */
const preserve = (dir: string) =>
  built(dir, { outDir: 'dist', declarationDir: 'types', rootDir: 'src', jsxPreserve: true });

/** JavaScript under dist, declarations under dist/x, sources under src. */
const nestedDecl = (dir: string) =>
  built(dir, { outDir: 'dist', declarationDir: 'dist/x', rootDir: 'src' });

describe('TsPathResolver: SOURCE(P), the output name read backwards (decision 470 (a))', () => {
  it('a declaration output reads declarationDir, a JavaScript output outDir', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        d: { types: './types/index.d.ts' },
        j: { main: './dist/index.js' },
        dj: { main: './types/index.js' },
        dd: { types: './dist/index.d.ts' },
      }),
      tsconfigs: Object.fromEntries(
        ['d', 'j', 'dj', 'dd'].map((n) => [
          `pkgs/${n}`,
          built(`pkgs/${n}`, { outDir: 'dist', declarationDir: 'types', rootDir: 'src' }),
        ]),
      ),
    };
    // j: AT tries dist/index.d.ts first (no declaration output: declarationDir is types), then
    // dist/index.js, the JavaScript output. dj: types/index.js is no JavaScript output, but AT's
    // types/index.d.ts, tried first as TypeScript does, is the declaration output. dd:
    // dist/index.d.ts is no declaration output, and a .d.ts target has no JavaScript name.
    const [got, want] = await table(
      withX('d/src/index.ts j/src/index.ts dj/src/index.ts dd/src/index.ts', 'pkgs/'),
      spec,
      `
      d pkgs/d/src/index.ts
      j pkgs/j/src/index.ts
      dj pkgs/dj/src/index.ts
      dd MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('without declarationDir a declaration output reads outDir', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './dist/sub/a.d.ts' } }),
      tsconfigs: { 'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src' }) },
    };
    const [got, want] = await table(
      withX('r/src/sub/a.ts', 'pkgs/'),
      spec,
      'r pkgs/r/src/sub/a.ts',
    );
    expect(got).toEqual(want);
  });

  it('each output extension maps to its own source extensions', async () => {
    // Declarations under types, JavaScript under dist: each JavaScript row is decided by its own
    // name, never by a declaration name beside it.
    const exports = {
      './dts': './types/a.d.ts',
      './dmts': './types/b.d.mts',
      './dcts': './types/c.d.cts',
      './js': './dist/d.js',
      './mjs': './dist/e.mjs',
      './cjs': './dist/f.cjs',
      './dtsx': './types/g.d.ts',
      './jsx': './dist/h.js',
      './dmts-ts': './types/i.d.mts',
      './mjs-ts': './dist/j.mjs',
    };
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { exports } }),
      tsconfigs: {
        'pkgs/r': built('pkgs/r', { outDir: 'dist', declarationDir: 'types', rootDir: 'src' }),
      },
    };
    // i and j: an .mts output never comes from a .ts source (TypeScript emits .ts as .js/.d.ts).
    const [got, want] = await table(
      withX('a.ts b.mts c.cts d.ts e.mts f.cts g.tsx h.tsx i.ts j.ts', 'pkgs/r/src/'),
      spec,
      `
      r/dts pkgs/r/src/a.ts
      r/dmts pkgs/r/src/b.mts
      r/dcts pkgs/r/src/c.cts
      r/js pkgs/r/src/d.ts
      r/mjs pkgs/r/src/e.mts
      r/cjs pkgs/r/src/f.cts
      r/dtsx pkgs/r/src/g.tsx
      r/jsx pkgs/r/src/h.tsx
      r/dmts-ts MISSING
      r/mjs-ts MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('exactly one source: a .ts and a .tsx of one stem answer nothing', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './dist/index.d.ts' } }),
      tsconfigs: { 'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src' }) },
    };
    const files = withX('index.ts index.tsx', 'pkgs/r/src/');
    const [got, want] = await table(files, spec, 'r MISSING');
    expect(got).toEqual(want);
  });

  it('jsx preserve: a .tsx emits .jsx, so a .js output comes from a .ts only', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        p: { main: './dist/index.js' },
        q: { main: './dist/index.js' },
        t: { types: './types/index.d.ts' },
      }),
      tsconfigs: {
        'pkgs/p': preserve('pkgs/p'),
        'pkgs/q': preserve('pkgs/q'),
        'pkgs/t': preserve('pkgs/t'),
      },
    };
    // q: index.tsx alone, which emits dist/index.jsx. t: declarations ignore jsx (.tsx -> .d.ts).
    const [got, want] = await table(
      withX('p/src/index.ts q/src/index.tsx t/src/index.tsx', 'pkgs/'),
      spec,
      `
      p pkgs/p/src/index.ts
      q MISSING
      t pkgs/t/src/index.tsx`,
    );
    expect(got).toEqual(want);
  });

  it('declarationDir without outDir: declarations under it, JavaScript beside its source', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './types/main.d.ts' }, s: { main: './types/main.js' } }),
      tsconfigs: {
        'pkgs/r': built('pkgs/r', { declarationDir: 'types', rootDir: 'src' }),
        'pkgs/s': built('pkgs/s', { declarationDir: 'types', rootDir: 'src', jsxPreserve: true }),
      },
    };
    // s: types/main.js is no output (JavaScript sits beside src/main.tsx as src/main.jsx), and its
    // declaration name types/main.d.ts is the output of src/main.tsx (jsx is no matter to it).
    const [got, want] = await table(
      withX('r/src/main.ts s/src/main.tsx', 'pkgs/'),
      spec,
      `
      r pkgs/r/src/main.ts
      s pkgs/s/src/main.tsx`,
    );
    expect(got).toEqual(want);
  });

  it('an outDir with no rootDir and no composite: no answer (the common directory is the program)', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './dist/main.d.ts' }, c: { types: './dist/main.d.ts' } }),
      tsconfigs: {
        'pkgs/r': built('pkgs/r', { outDir: 'dist' }),
        'pkgs/c': built('pkgs/c', { outDir: 'dist', composite: true }),
      },
    };
    // main, not index: PACKAGE's fallback AT(D, `.`) must not be what answers.
    const [got, want] = await table(
      withX('r/main.ts r/src/main.ts c/main.ts', 'pkgs/'),
      spec,
      `
      r MISSING
      c pkgs/c/main.ts`,
    );
    expect(got).toEqual(want);
  });

  it("the source's own governing tsconfig must be the output's: a nested tsconfig builds it elsewhere", async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './dist/index.d.ts' }, s: { types: './dist/index.d.ts' } }),
      tsconfigs: {
        'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src' }),
        'pkgs/r/src': { kind: 'tsconfig' },
        'pkgs/s': built('pkgs/s', { outDir: 'dist', rootDir: 'src' }),
        'pkgs/s/src': UNKNOWN,
      },
    };
    const [got, want] = await table(
      withX('r/src/index.ts s/src/index.ts', 'pkgs/'),
      spec,
      `
      r MISSING
      s MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('round two (A1, A4): with no outDir a JavaScript output sits beside its source; rootDir alone moves nothing', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ u: { main: './types/main.js' }, b: { types: './main.d.ts' } }),
      tsconfigs: {
        // u: types/main.d.ts names both src/main.ts and src/main.tsx (two: no answer), and
        // types/main.js, no outDir, is the output beside types/main.ts, which is not indexed.
        'pkgs/u': built('pkgs/u', { declarationDir: 'types', rootDir: 'src', jsxPreserve: true }),
        // b: no outDir and no declarationDir: main.d.ts is beside pkgs/b/main.ts, not under src.
        'pkgs/b': built('pkgs/b', { rootDir: 'src' }),
      },
    };
    const [got, want] = await table(
      withX('u/src/main.ts u/src/main.tsx b/src/main.ts', 'pkgs/'),
      spec,
      `
      u MISSING
      b MISSING`,
    );
    expect(got).toEqual(want);
  });

  it('sabotage gap: a target beside outDir, not under it, is no output even when its directory name is as long', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { main: './libx/index.js' } }),
      tsconfigs: { 'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src' }) },
    };
    // libx/index.d.ts and libx/index.js lie outside pkgs/r/dist, so neither is an output.
    const [got, want] = await table(withX('r/src/index.ts', 'pkgs/'), spec, 'r MISSING');
    expect(got).toEqual(want);
  });

  it('round two (A2): the declaration name decides before the .js name, when they name different sources', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        e: { exports: { '.': './dist/x/index.js' } },
        m: { main: './dist/x/index.js' },
      }),
      tsconfigs: { 'pkgs/e': nestedDecl('pkgs/e'), 'pkgs/m': nestedDecl('pkgs/m') },
    };
    // dist/x/index.d.ts is src/index.ts's declaration; dist/x/index.js is src/x/index.ts's JavaScript.
    const [got, want] = await table(
      withX('e/src/index.ts e/src/x/index.ts m/src/index.ts m/src/x/index.ts', 'pkgs/'),
      spec,
      `
      e pkgs/e/src/index.ts
      m pkgs/m/src/index.ts`,
    );
    expect(got).toEqual(want);
  });

  it('round two (A3): rootDir is the common source directory even in a composite project', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { types: './dist/main.d.ts' } }),
      tsconfigs: {
        'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src', composite: true }),
      },
    };
    const [got, want] = await table(withX('r/src/main.ts', 'pkgs/'), spec, 'r pkgs/r/src/main.ts');
    expect(got).toEqual(want);
  });

  it('a .js target tries its declaration name first, then itself (TypeScript reads both)', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        a: { exports: { '.': './dist/index.js' } },
        b: { main: './dist/index.js' },
        c: { exports: { '.': './dist/index.mjs' } },
      }),
      tsconfigs: {
        // a: declarations under types, so dist/index.d.ts is no output; dist/index.js is.
        'pkgs/a': built('pkgs/a', { outDir: 'dist', declarationDir: 'types', rootDir: 'src' }),
        // b: declarations under dist, JavaScript under js: dist/index.d.ts decides first.
        'pkgs/b': built('pkgs/b', { outDir: 'js', declarationDir: 'dist', rootDir: 'src' }),
        'pkgs/c': built('pkgs/c', { outDir: 'dist', declarationDir: 'types', rootDir: 'src' }),
      },
    };
    const [got, want] = await table(
      withX('a/src/index.ts b/src/index.ts c/src/index.mts', 'pkgs/'),
      spec,
      `
      a pkgs/a/src/index.ts
      b pkgs/b/src/index.ts
      c pkgs/c/src/index.mts`,
    );
    expect(got).toEqual(want);
  });

  it('an export pattern and a `#` import map through SOURCE per subpath', async () => {
    const spec: ProjectSpec = {
      packages: {
        '': pkg(),
        'pkgs/r': pkg({
          name: 'r',
          exports: { './*': { types: './dist/*.d.ts', import: './dist/*.js' } },
          imports: { '#own/*': './dist/own/*.js' },
        }),
      },
      workspace: { r: 'pkgs/r' },
      tsconfigs: { 'pkgs/r': built('pkgs/r', { outDir: 'dist', rootDir: 'src' }) },
    };
    const files = withX('pkgs/r/src/a.ts pkgs/r/src/deep/b.ts pkgs/r/src/own/c.ts');
    const [got, want] = await table(
      files,
      spec,
      `
      r/a pkgs/r/src/a.ts
      r/deep/b pkgs/r/src/deep/b.ts
      r/none MISSING`,
    );
    expect(got).toEqual(want);
    const [got2, want2] = await table(
      { ...files, 'pkgs/r/src/main.ts': {} },
      spec,
      '#own/c pkgs/r/src/own/c.ts',
      'pkgs/r/src/main.ts',
    );
    expect(got2).toEqual(want2);
  });

  it('typings, types and main without exports: the first that names an output', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        t: { typings: './dist/t.d.ts', main: './dist/m.js' },
        m: { main: './dist/m.mjs' },
        n: { main: './dist/m' },
      }),
      tsconfigs: {
        'pkgs/t': built('pkgs/t', { outDir: 'dist', rootDir: 'src' }),
        'pkgs/m': built('pkgs/m', { outDir: 'dist', rootDir: 'src' }),
        'pkgs/n': built('pkgs/n', { outDir: 'dist', rootDir: 'src' }),
      },
    };
    // n: AT's candidates of dist/m are dist/m.ts, dist/m.tsx, dist/m.d.ts; dist/m.d.ts is the
    // declaration output of src/m.ts.
    const [got, want] = await table(
      withX('t/src/t.ts t/src/m.ts m/src/m.mts n/src/m.ts', 'pkgs/'),
      spec,
      `
      t pkgs/t/src/t.ts
      m pkgs/m/src/m.mts
      n pkgs/n/src/m.ts`,
    );
    expect(got).toEqual(want);
  });

  it('through an isolated link too', async () => {
    const spec: ProjectSpec = {
      packages: {
        '': pkg({ name: 'root' }),
        'packages/a': pkg({ name: '@w/a', exports: { '.': { types: './dist/index.d.ts' } } }),
        'apps/web': declaring({ '@w/a': W('packages/a') }),
      },
      workspace: { '@w/a': 'packages/a' },
      isolated: ['', 'packages/a', 'apps/web'],
      tsconfigs: { 'packages/a': built('packages/a', { outDir: 'dist', rootDir: 'src' }) },
    };
    const [got, want] = await table(
      withX('packages/a/src/index.ts'),
      spec,
      '@w/a packages/a/src/index.ts',
      'apps/web/main.ts',
    );
    expect(got).toEqual(want);
  });
});

describe("TsPathResolver: TARGET matches the importer's customConditions (decision 470 (c))", () => {
  it("the importer's governing tsconfig's conditions join types, import and default", async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        r: { exports: { '.': { 'my-src': './src/index.ts', types: './dist/index.d.ts' } } },
      }),
      tsconfigs: {
        '': built('', { customConditions: ['my-src'] }),
        apps: { kind: 'tsconfig' },
      },
    };
    // From apps/main.ts (its tsconfig sets none): dist/index.d.ts, which pkgs/r's absent tsconfig
    // maps nowhere.
    const files = withX('r/src/index.ts', 'pkgs/');
    const [got, want] = await table(files, spec, 'r pkgs/r/src/index.ts');
    expect(got).toEqual(want);
    const [got2, want2] = await table(files, spec, 'r MISSING', 'apps/main.ts');
    expect(got2).toEqual(want2);
  });

  it('object order decides: a condition after types does not pass over an indexed types target', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        r: { exports: { '.': { types: './dist/index.d.ts', 'my-src': './src/index.ts' } } },
      }),
      tsconfigs: { '': built('', { customConditions: ['my-src'] }) },
    };
    const [got, want] = await table(
      withX('r/src/index.ts r/dist/index.d.ts', 'pkgs/'),
      spec,
      'r pkgs/r/dist/index.d.ts',
    );
    expect(got).toEqual(want);
  });

  it('nested conditions, an import map, a self name and an isolated link all match it', async () => {
    const spec: ProjectSpec = {
      packages: {
        '': declaring(
          { '@w/a': W('packages/a') },
          { name: 'root', imports: { '#x': { 'my-src': './lib/x.ts', default: './dist/x.js' } } },
        ),
        'packages/a': pkg({
          name: '@w/a',
          exports: {
            '.': { import: { 'my-src': './src/index.ts' } },
            './self': { 'my-src': './src/self.ts' },
          },
        }),
      },
      workspace: { '@w/a': 'packages/a' },
      isolated: ['', 'packages/a'],
      tsconfigs: { '': built('', { customConditions: ['my-src'] }) },
    };
    const files = withX('lib/x.ts packages/a/src/index.ts packages/a/src/self.ts');
    const [got, want] = await table(
      files,
      spec,
      `
      #x lib/x.ts
      @w/a packages/a/src/index.ts`,
    );
    expect(got).toEqual(want);
    const [got2, want2] = await table(
      { ...files, 'packages/a/src/main.ts': {} },
      spec,
      '@w/a/self packages/a/src/self.ts',
      'packages/a/src/main.ts',
    );
    expect(got2).toEqual(want2);
  });

  it('round two (A5): one resolver answers each importer by its own conditions', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        r: { exports: { '.': { 'my-src': './src/index.ts', types: './dist/index.d.ts' } } },
      }),
      tsconfigs: { '': built('', { customConditions: ['my-src'] }), apps: { kind: 'tsconfig' } },
    };
    const resolver = new TsPathResolver({ tsProject: projectOf(spec) });
    await resolver.open({
      rootPath: '/ws',
      definitions: lookup({ ...withX('r/src/index.ts', 'pkgs/'), 'apps/main.ts': {} }),
    });
    const from = async (file: string) =>
      (await resolver.resolve(wsPath(file), [importSite(file, imp('r', 'x'))])).resolutions.map(
        line,
      );
    expect(await from(MAIN)).toEqual([ok('pkgs/r/src/index.ts', 'x')]);
    expect(await from('apps/main.ts')).toEqual([no('module-not-found')]);
    expect(await from(MAIN)).toEqual([ok('pkgs/r/src/index.ts', 'x')]);
  });

  it("round two (B1): a re-export in another package is followed with that file's own conditions", async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({
        r: { exports: { '.': './src/index.ts' } },
        q: { exports: { '.': { 'my-src': './src/x.ts', default: './src/other.ts' } } },
      }),
      tsconfigs: { '': built('', { customConditions: ['my-src'] }), apps: { kind: 'tsconfig' } },
    };
    // apps/main.ts sets no condition; pkgs/r/src/index.ts, under the root tsconfig, does.
    const files: Files = {
      'apps/main.ts': {},
      'pkgs/r/src/index.ts': { exports: '', imports: [rex('q', 'x')] },
      'pkgs/q/src/x.ts': X,
      'pkgs/q/src/other.ts': X,
    };
    const [got, want] = await table(files, spec, 'r pkgs/q/src/x.ts', 'apps/main.ts');
    expect(got).toEqual(want);
  });

  it('a condition no tsconfig names is passed over', async () => {
    const spec: ProjectSpec = {
      ...workspaceOf({ r: { exports: { '.': { 'other-src': './src/index.ts' } } } }),
      tsconfigs: { '': built('', { customConditions: ['my-src'] }) },
    };
    const [got, want] = await table(withX('r/src/index.ts', 'pkgs/'), spec, 'r MISSING');
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: rule 8, external only when nothing in the workspace could be it (decision 214 (d))', () => {
  it('an npm package name is external; any other bare name is no-resolver', async () => {
    const [got, want] = await table(
      {},
      {},
      `
      react EXT
      @tanstack/react-query EXT
      lodash/fp EXT
      @scope/name/deep EXT
      a-b.c_d EXT
      React BARE
      ~/x BARE
      @/x BARE
      _priv BARE
      .dot BARE`,
    );
    expect(got).toEqual(want);
  });

  it('a walked node_modules makes no package external, nor a bare built-in; node: stays builtin (C-RESOLVE may_not)', async () => {
    // Round two (review r2-13): rule 7 needs OUTSIDE too, so a bare `fs` is no-resolver here.
    const spec: ProjectSpec = {
      packages: { '': pkg(), 'node_modules/react': pkg({ name: 'react' }) },
    };
    const [got, want] = await table(
      {},
      spec,
      `react BARE \n lodash BARE \n fs BARE \n node:fs BUILTIN`,
    );
    expect(got).toEqual(want);
  });

  it('a name any package.json installs from a local directory is never external', async () => {
    const packages = {
      '': pkg({ localDependencies: ['@x/local'] }),
      tools: pkg({ localDependencies: ['tool-lib'] }),
    };
    const [got, want] = await table(
      {},
      { packages },
      `
      @x/local BARE
      @x/local/sub BARE
      tool-lib BARE
      react EXT`,
    );
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: names through packages (decision 214 (e))', () => {
  it('a name re-exported from a package is external at any hop, with no module', async () => {
    const files: Files = {
      [MAIN]: {},
      'src/m.ts': {
        exports: 'Y=Z',
        imports: [rex('lucide-react', 'X'), imp('lucide-react', 'Z'), rex('node:fs', 'readFile')],
      },
    };
    const got = await Promise.all(
      ['X', 'Y', 'readFile'].map(async (name) => answerIn(files, {}, imp('./m', name))),
    );
    expect(got).toEqual([EXT, EXT, BUILTIN]);
  });

  it('`export * from` a workspace package follows into it; an unknown name says so with the first module', async () => {
    const tokens = pkg({ name: '@s/tokens', exports: { '.': './src/index.ts' } });
    const spec: ProjectSpec = {
      packages: { '': pkg(), 'packages/tokens': tokens },
      workspace: { '@s/tokens': 'packages/tokens' },
    };
    const files: Files = {
      [MAIN]: {},
      'src/tokens.ts': { exports: '', imports: [star('@s/tokens')] },
      'src/icons.ts': { exports: '', imports: [star('lucide-react')] },
      'packages/tokens/src/index.ts': { defs: 'color', exports: 'color' },
    };
    const asked = [
      imp('./tokens', 'color'),
      imp('./tokens', 'size'),
      imp('@s/tokens', 'size'),
      imp('./icons', 'Plus'),
    ];
    // `./icons`: a star into a package outside the graph cannot be read: no-definition, as before.
    expect(await Promise.all(asked.map(async (b) => answerIn(files, spec, b)))).toEqual([
      ok('packages/tokens/src/index.ts', 'color'),
      no('name-not-exported', 'src/tokens.ts'),
      no('name-not-exported', 'packages/tokens/src/index.ts'),
      no('no-definition', 'src/icons.ts'),
    ]);
  });

  it("a binding met in another file is found by that file's own configuration", async () => {
    const spec: ProjectSpec = {
      tsconfigs: {
        '': tsconfig({ '@/*': ['./src/*'] }),
        'packages/ui': tsconfig({ '@/*': ['./lib/*'] }, 'packages/ui'),
      },
      packages: {
        '': pkg({ imports: { '#cn': './src/root-cn.ts' } }),
        'packages/ui': pkg({ name: 'ui', imports: { '#cn': './src/cn.ts' } }),
      },
      workspace: { ui: 'packages/ui' },
    };
    const files: Files = {
      [MAIN]: {},
      'packages/ui/index.ts': { exports: '', imports: [rex('#cn', 'cn'), rex('@/f', 'f')] },
      'packages/ui/src/cn.ts': { defs: 'cn', exports: 'cn' },
      'src/root-cn.ts': { defs: 'cn', exports: 'cn' },
      'packages/ui/lib/f.ts': { defs: 'f', exports: 'f' },
      'src/f.ts': { defs: 'f', exports: 'f' },
    };
    const got = [
      await answerIn(files, spec, imp('ui', 'cn')),
      await answerIn(files, spec, imp('ui', 'f')),
    ];
    expect(got).toEqual([ok('packages/ui/src/cn.ts', 'cn'), ok('packages/ui/lib/f.ts', 'f')]);
  });
});

// ── Sprint 87 part 2, round two: the defects the RED review (grok-4.7) named, r2-1 to r2-13 (r2-12 not
// taken: a paths substitution holds at most one `*`, TsPathsSetting, and the engine makes a tsconfig
// with two unknown). Expected values are the doc comment's rules, as before. ──

describe('TsPathResolver: round two (sprint 87 part 2 review)', () => {
  it('r2-1: a NON-CODE substitution stops the list, though a later one would find a module', async () => {
    const spec = { tsconfigs: { '': tsconfig({ '@/*': ['./gen/*', './src/*'] }) } };
    const [got, want] = await table(withX('src/logo.svg.ts'), spec, `@/logo.svg BARE`);
    expect(got).toEqual(want);
  });

  it("r2-2: a self name's exports miss is not found; the workspace's entry is not tried", async () => {
    const ui = pkg({ name: '@s/ui', exports: { '.': './src/index.ts' } });
    const spec: ProjectSpec = {
      packages: { '': pkg(), 'packages/ui': ui, 'packages/old': pkg({ name: '@s/ui' }) },
      workspace: { '@s/ui': 'packages/old' },
    };
    const files = withX('ui/src/index.ts old/y.ts old/index.ts', 'packages/');
    const [got, want] = await table(files, spec, `@s/ui/y MISSING`, 'packages/ui/src/a.ts');
    expect(got).toEqual(want);
  });

  it('r2-3: a `.d.ts` target names that file, never a sibling `.ts` (FILE, not SUB)', async () => {
    const spec = workspaceOf({ f: { exports: { './dts': './src/t.d.ts', './ts': './src/u.ts' } } });
    const files = withX('src/t.ts src/t.d.ts src/u.d.ts', 'pkgs/f/');
    const [got, want] = await table(files, spec, `f/dts pkgs/f/src/t.d.ts \n f/ts MISSING`);
    expect(got).toEqual(want);
  });

  it('r2-4: a star or whole-module binding of an external module is external, before wildcard', async () => {
    const asked = [star('react'), whole('react', 'React'), star('node:fs'), whole('fs', 'fs')];
    const got = await Promise.all(asked.map(async (b) => answerIn({ [MAIN]: {} }, {}, b)));
    expect(got).toEqual([EXT, EXT, BUILTIN, BUILTIN]);
  });

  it('r2-5: a bare built-in name loses to paths, baseUrl and a workspace package (rules 2, 3, 6 first)', async () => {
    const viaPaths = {
      tsconfigs: { '': tsconfig({ fs: ['./shims/fs'], 'node:fs': ['./missing'] }) },
    };
    const [a, wantA] = await table(
      withX('shims/fs.ts'),
      viaPaths,
      `fs shims/fs.ts \n node:fs MISSING`,
    );
    const viaBase = { tsconfigs: { '': tsconfig(undefined, '', 'src') } };
    const [b, wantB] = await table(withX('src/fs.ts'), viaBase, `fs src/fs.ts \n path BUILTIN`);
    const viaPkg = workspaceOf({ fs: { main: './index.ts' } });
    const [c, wantC] = await table(
      withX('pkgs/fs/index.ts'),
      viaPkg,
      `fs pkgs/fs/index.ts \n fs/promises MISSING`,
    );
    expect([a, b, c]).toEqual([wantA, wantB, wantC]);
  });

  it("r2-6: `exports` false, 0 or '' is passed over: `.` is main", async () => {
    const spec = workspaceOf({
      f: { exports: false, main: './m.ts' },
      z: { exports: 0, main: './m.ts' },
      e: { exports: '', main: './m.ts' },
    });
    const [got, want] = await table(
      withX('f/m.ts z/m.ts e/m.ts', 'pkgs/'),
      spec,
      `
      f pkgs/f/m.ts
      z pkgs/z/m.ts
      e pkgs/e/m.ts`,
    );
    expect(got).toEqual(want);
  });

  it('r2-7: a `*` may match no text', async () => {
    const spec = { tsconfigs: { '': tsconfig({ 'a*a': ['./aa/*'], '@/*': ['./src/*'] }) } };
    const [got, want] = await table(
      withX('aa/index.ts src/index.ts'),
      spec,
      `aa aa/index.ts \n @/ src/index.ts`,
    );
    expect(got).toEqual(want);
  });

  it('r2-8: a pattern with no `*` matches the whole specifier only', async () => {
    const spec = { tsconfigs: { '': tsconfig({ '@/a': ['./lib/a'] }) } };
    const [got, want] = await table(
      withX('lib/a.ts lib/a/b.ts'),
      spec,
      `@/a lib/a.ts \n @/a/b BARE`,
    );
    expect(got).toEqual(want);
  });

  it('r2-9: a `*` key outranks a folder key of the same length, whichever comes first', async () => {
    const spec = workspaceOf({
      p: { exports: { './a/': './no/', './a*': './src/ok.ts' } },
      q: { exports: { './a*': './src/ok.ts', './a/': './no/' } },
    });
    const [got, want] = await table(
      withX('p/src/ok.ts p/no/b.ts q/src/ok.ts q/no/b.ts', 'pkgs/'),
      spec,
      `
      p/a/b pkgs/p/src/ok.ts
      q/a/b pkgs/q/src/ok.ts`,
    );
    expect(got).toEqual(want);
  });

  it('r2-10: baseUrl answers only a module; a NON-CODE miss falls through to the later rules', async () => {
    const spec = { tsconfigs: { '': tsconfig(undefined, '', 'src') } };
    const [got, want] = await table({}, spec, `logo.svg EXT \n fs/x.css BUILTIN`);
    expect(got).toEqual(want);
  });

  it('r2-11: a NON-CODE element or condition stops the array or the conditions', async () => {
    const spec = workspaceOf({
      arr: { exports: ['./src/a.css', './src/b.ts'] },
      cond: { exports: { types: './src/a.css', default: './src/b.ts' } },
    });
    const [got, want] = await table(
      withX('arr/src/b.ts cond/src/b.ts', 'pkgs/'),
      spec,
      `arr BARE \n cond BARE`,
    );
    expect(got).toEqual(want);
  });

  it('r2-13: a built-in name a package.json installs locally is no-resolver; `node:` is still builtin', async () => {
    const spec: ProjectSpec = { packages: { '': pkg({ localDependencies: ['fs'] }) } };
    const [got, want] = await table(
      {},
      spec,
      `fs BARE \n fs/promises BARE \n node:fs BUILTIN \n path BUILTIN`,
    );
    expect(got).toEqual(want);
  });
});

// ── Sprint 88b (U6c.2-ts, controller decisions 233 and 234): REFERENCE, a `call` or `base` site.
// Every expected value is the class doc's REFERENCE applied by hand to the hand-built lookup. ──

interface SiteMarks {
  readonly boundLocally?: true;
  readonly computedReceiver?: true;
  /** T1 (decision 334): the extractor's `RefSite.thisMethod`. */
  readonly thisMethod?: string;
}

/** A `kind` site of MAIN, row n, whose name parts are `dotted` split at `.` (`''`: none). */
function refSite(kind: 'call' | 'base', dotted: string, n = 0, marks: SiteMarks = {}): RefSite {
  const nodeId =
    kind === 'call'
      ? `file:${MAIN}:CALL:main:${String(n)}`
      : `file:${MAIN}:TYPE_DECL:C${String(n)}`;
  return {
    id: kind === 'call' ? nodeId : `${nodeId}#base0`,
    nodeId,
    filePath: wsPath(MAIN),
    kind,
    scope: kind === 'call' ? `file:${MAIN}:METHOD:main` : '$root',
    position: { row: n, column: 4 },
    nameParts: dotted === '' ? [] : dotted.split('.'),
    ...marks,
  };
}

interface RefOptions {
  readonly kind?: 'call' | 'base';
  readonly marks?: SiteMarks;
  /** A tsProject built from this spec; absent: no options (every non-relative specifier BARE). */
  readonly project?: ProjectSpec;
  readonly without?: Without;
}

/** The answers to one site of MAIN per dotted name, in order. */
async function refAnswers(
  files: Files,
  dotted: readonly string[],
  o: RefOptions = {},
): Promise<string[]> {
  const options = o.project === undefined ? {} : { tsProject: projectOf(o.project) };
  const resolver = new TsPathResolver(options);
  await resolver.open({ rootPath: '/ws', definitions: lookup(files, o.without) });
  const sites = dotted.map((d, n) => refSite(o.kind ?? 'call', d, n, o.marks));
  return (await resolver.resolve(wsPath(MAIN), sites)).resolutions.map(line);
}

/** `resolved` to MAIN's own definer `name`: confidence 0.9 (rule 6), no module. */
const here = (name: string, type = false): string =>
  `resolved - ${type ? typeFqn(MAIN, name) : fqn(MAIN, name)} ${MAIN} 0.9 -`;
/** `resolved` through an import binding or a namespace member: confidence 0.8, no module. */
const via = (file: string, name: string, type = false): string =>
  `resolved - ${type ? typeFqn(file, name) : fqn(file, name)} ${file} 0.8 -`;
const NO_DEF = no('no-definition');
const RECV = no('receiver-unknown');
const A_TS = 'src/a.ts';
const B_TS = 'src/b.ts';
const C_TS = 'src/c.ts';

describe('TsPathResolver: REFERENCE rule 6, one name part (decision 233 (b))', () => {
  it("the file's own definer: resolved there, 0.9, exported or not; a value and a type: no-definition", async () => {
    const files: Files = { [MAIN]: { defs: 'f g- h? X', types: 'T X' } };
    expect(await refAnswers(files, ['f', 'g', 'h', 'T', 'X'])).toEqual([
      here('f'),
      here('g'),
      here('h'),
      here('T', true),
      NO_DEF,
    ]);
  });

  it("exportedness is never read in the file's own scope: a lookup without definerExported resolves", async () => {
    const files: Files = { [MAIN]: { defs: 'f g-' } };
    expect(await refAnswers(files, ['f', 'g'], { without: { definerExported: true } })).toEqual([
      here('f'),
      here('g'),
    ]);
  });

  it("a lookup without symbolsNamed: even the file's one definer is no-definition", async () => {
    const files: Files = { [MAIN]: { defs: 'f' } };
    expect(await refAnswers(files, ['f'], { without: { symbolsNamed: true } })).toEqual([NO_DEF]);
  });

  it('one import binding of the name: read as the import is, resolved 0.8 to its target', async () => {
    const files: Files = {
      [MAIN]: {
        imports: [
          imp('./a', 'x'),
          imp('./a', 'y', 'z'),
          imp('./a', 'default', 'd'),
          imp('./b', 'x', 'w'),
        ],
      },
      [A_TS]: { defs: 'x y k', exports: 'x y default=k' },
      [B_TS]: { imports: [rex('./a', 'x')] },
    };
    // `y` is bound in MAIN only as `z`: the imported name binds nothing.
    expect(await refAnswers(files, ['x', 'z', 'd', 'w', 'y'])).toEqual([
      via(A_TS, 'x'),
      via(A_TS, 'y'),
      via(A_TS, 'k'),
      via(A_TS, 'x'),
      NO_DEF,
    ]);
  });

  it('an import binding whose answer is unresolved: no-definition, with no module', async () => {
    const files: Files = {
      [MAIN]: {
        imports: [
          imp('./missing', 'm'),
          imp('./a', 'gone'),
          whole('./a', 'ns'),
          imp('./defaults.json', 'default', 'j'),
          imp('react', 'useState'),
        ],
      },
      [A_TS]: { defs: 'x', exports: 'x' },
    };
    // module-not-found, name-not-exported (module a), module-binding (module a), no-resolver
    // (non-code), no-resolver (bare: no tsProject): each import says why; the call says no-definition.
    expect(await refAnswers(files, ['m', 'gone', 'ns', 'j', 'useState'])).toEqual([
      NO_DEF,
      NO_DEF,
      NO_DEF,
      NO_DEF,
      NO_DEF,
    ]);
  });

  it('an import binding that is external: the call is external as the import is', async () => {
    const files: Files = {
      [MAIN]: {
        imports: [
          imp('react', 'useState'),
          imp('node:fs', 'readFileSync'),
          imp('fs', 'existsSync'),
          imp('./a', 'useState', 'u'),
        ],
      },
      [A_TS]: { imports: [rex('react', 'useState')] },
    };
    expect(
      await refAnswers(files, ['useState', 'readFileSync', 'existsSync', 'u'], { project: {} }),
    ).toEqual([EXT, BUILTIN, BUILTIN, EXT]);
  });

  it('a definer beside an import of the name, or two imports of one name: no-definition', async () => {
    const files: Files = {
      [MAIN]: { defs: 'f', imports: [imp('./a', 'f'), imp('./a', 'x', 'y'), imp('./b', 'x', 'y')] },
      [A_TS]: { defs: 'f x', exports: 'f x' },
      [B_TS]: { defs: 'x', exports: 'x' },
    };
    expect(await refAnswers(files, ['f', 'y'])).toEqual([NO_DEF, NO_DEF]);
  });

  it('a re-export binds no name in the file: `export { x } from`, `export *`, `export * as ns`', async () => {
    const files: Files = {
      [MAIN]: { imports: [rex('./a', 'x'), star('./b'), starAs('./a', 'ns')] },
      [A_TS]: { defs: 'x', exports: 'x' },
      [B_TS]: { defs: 'y', exports: 'y' },
    };
    expect(await refAnswers(files, ['x', 'y', 'ns', 'ns.x'])).toEqual([
      NO_DEF,
      NO_DEF,
      NO_DEF,
      RECV,
    ]);
  });

  // Reworked in T1's RED (decision 334, BMO-168): `parseInt` is an ECMAScript global function
  // (ECMA-262 section 19.2), so nothing binding it makes it external builtin; `setTimeout` is a host's.
  it('a name nothing binds: an ECMAScript global is external builtin, any other no-definition', async () => {
    const files: Files = { [MAIN]: { defs: 'f' } };
    expect(await refAnswers(files, ['parseInt', 'setTimeout'])).toEqual([BUILTIN, NO_DEF]);
  });

  it("the bindings are the lookup's module-level ones (importBindings), not the batch's import sites", async () => {
    const files: Files = { [MAIN]: {}, [A_TS]: { defs: 'x', exports: 'x' } };
    const { resolutions } = await answersOf(files, MAIN, [
      importSite(MAIN, imp('./a', 'x')),
      refSite('call', 'x', 1),
    ]);
    expect(resolutions.map(line)).toEqual([ok(A_TS, 'x'), NO_DEF]);
  });

  it('`new X()` names the class the same way: its type fqn, through an import or the file', async () => {
    const files: Files = {
      [MAIN]: { types: 'Local', imports: [imp('./a', 'Widget')] },
      [A_TS]: { types: 'Widget', exports: 'Widget' },
    };
    expect(await refAnswers(files, ['Widget', 'Local'])).toEqual([
      via(A_TS, 'Widget', true),
      here('Local', true),
    ]);
  });

  it('every answer names its own site, in ref order, and diagnostics count every site', async () => {
    const files: Files = { [MAIN]: { defs: 'f', imports: [whole('./a', 'ns')] }, [A_TS]: X };
    const sites = [refSite('call', 'ns.x', 0), refSite('base', 'f', 1), refSite('call', 'f', 2)];
    const batch = await answersOf(files, MAIN, sites);
    expect(batch.resolutions.map((r) => `${r.refId} ${r.resolvedBy}`)).toEqual(
      sites.map((s) => `${s.id} ts-path`),
    );
    expect(batch.resolutions.map(line)).toEqual([via(A_TS, 'x'), RECV, here('f')]);
    expect(batch.diagnostics.siteCount).toBe(3);
  });
});

describe('TsPathResolver: REFERENCE rules 1-5, refused before any binding (decisions 233, 234)', () => {
  const FILES: Files = {
    [MAIN]: {
      defs: 'f super',
      types: 'L',
      imports: [imp('./a', 'x'), imp('./a', 'B'), whole('./a', 'ns')],
    },
    [A_TS]: { defs: 'x', types: 'B', exports: 'x B' },
  };

  it('rule 1: computedReceiver is receiver-unknown, even for a name the file defines, before boundLocally', async () => {
    expect(await refAnswers(FILES, ['f', 'x'], { marks: { computedReceiver: true } })).toEqual([
      RECV,
      RECV,
    ]);
    const both = { computedReceiver: true, boundLocally: true } as const;
    expect(await refAnswers(FILES, ['f', 'ns.x'], { marks: both })).toEqual([RECV, RECV]);
  });

  it('rule 2: no name parts is no-definition', async () => {
    expect(await refAnswers(FILES, [''])).toEqual([NO_DEF]);
    expect(await refAnswers(FILES, [''], { kind: 'base' })).toEqual([NO_DEF]);
  });

  it('rule 3: `super(..)` is receiver-unknown, whatever binds the name; `super.m()` too', async () => {
    expect(await refAnswers(FILES, ['super', 'super.m'])).toEqual([RECV, RECV]);
  });

  it('r2-4: rule 3 comes before rule 4: a boundLocally `super(..)` is receiver-unknown', async () => {
    expect(await refAnswers(FILES, ['super'], { marks: { boundLocally: true } })).toEqual([RECV]);
  });

  it('rule 4: boundLocally is no-definition with one name part, receiver-unknown with more', async () => {
    const marks = { boundLocally: true } as const;
    expect(await refAnswers(FILES, ['f', 'x', 'ns.x', 'ns'], { marks })).toEqual([
      NO_DEF,
      NO_DEF,
      RECV,
      NO_DEF,
    ]);
    expect(await refAnswers(FILES, ['L', 'B', 'ns.B'], { kind: 'base', marks })).toEqual([
      NO_DEF,
      NO_DEF,
      RECV,
    ]);
  });

  it('rule 5: more than two name parts is receiver-unknown, even through a namespace', async () => {
    const files: Files = {
      [MAIN]: { imports: [whole('./a', 'ns')] },
      [A_TS]: { imports: [starAs('./b', 'inner')] },
      [B_TS]: X,
    };
    expect(await refAnswers(files, ['ns.inner.x', 'a.b.c'])).toEqual([RECV, RECV]);
  });
});

describe('TsPathResolver: REFERENCE rule 7, a namespace member `ns.x` (decision 233 (b))', () => {
  it('a whole-module binding (`import * as ns`, `import ns = require`): x as its module exports it, 0.8', async () => {
    const files: Files = {
      [MAIN]: { imports: [whole('./a', 'ns')] },
      [A_TS]: { defs: 'x k', exports: 'x default=k y=k', imports: [rex('./b', 'r'), star('./c')] },
      [B_TS]: { defs: 'r', exports: 'r' },
      [C_TS]: { defs: 's', exports: 's' },
    };
    expect(await refAnswers(files, ['ns.x', 'ns.default', 'ns.y', 'ns.r', 'ns.s'])).toEqual([
      via(A_TS, 'x'),
      via(A_TS, 'k'),
      via(A_TS, 'k'),
      via(B_TS, 'r'),
      via(C_TS, 's'),
    ]);
  });

  it('a name its module does not export, two meanings, a module not found or out of scope: no-definition', async () => {
    const files: Files = {
      [MAIN]: {
        imports: [
          whole('./a', 'ns'),
          whole('./missing', 'gone'),
          whole('./defaults.json', 'j'),
          whole('react', 'r'),
        ],
      },
      [A_TS]: { defs: 'x h M', types: 'M', exports: 'x M' },
    };
    expect(await refAnswers(files, ['ns.nope', 'ns.h', 'ns.M', 'gone.x', 'j.x', 'r.x'])).toEqual([
      NO_DEF,
      NO_DEF,
      NO_DEF,
      NO_DEF,
      NO_DEF,
      NO_DEF,
    ]);
  });

  it('an external module: external as its import (builtin for node: and Node.js built-ins)', async () => {
    const files: Files = {
      [MAIN]: {
        imports: [
          whole('react', 'React'),
          whole('node:path', 'path'),
          whole('fs', 'fs'),
          whole('./a', 'ns'),
        ],
      },
      [A_TS]: { imports: [rex('react', 'useState')] },
    };
    expect(
      await refAnswers(files, ['React.useState', 'path.join', 'fs.readFileSync', 'ns.useState'], {
        project: {},
      }),
    ).toEqual([EXT, BUILTIN, BUILTIN, EXT]);
  });

  // BMO-229 R1g (decision 418): console is a host root nothing in MAIN binds, so console.log is
  // external external-root; api and React bind the workspace module ./a, so they stay RECV.
  it('a receiver that is no one whole-module binding of the file: receiver-unknown, a host root external-root', async () => {
    const files: Files = {
      [MAIN]: {
        defs: 'obj both',
        imports: [
          imp('./a', 'api'),
          imp('./a', 'default', 'React'),
          whole('./a', 'ns'),
          whole('./b', 'ns'),
          whole('./a', 'both'),
        ],
      },
      [A_TS]: { defs: 'x api', exports: 'x api default=x' },
      [B_TS]: X,
    };
    const dotted = ['obj.x', 'api.x', 'React.x', 'ns.x', 'both.x', 'console.log', 'this.x'];
    expect(await refAnswers(files, dotted)).toEqual(
      dotted.map((d) => (d === 'console.log' ? EXT_ROOT : RECV)),
    );
  });
});

describe('TsPathResolver: REFERENCE rules 6 and 7, round two', () => {
  it('r2-5: a type-only definer of the receiver name blocks rule 7: receiver-unknown', async () => {
    const files: Files = {
      [MAIN]: { types: 'tns', imports: [whole('./a', 'tns')] },
      [A_TS]: X,
    };
    expect(await refAnswers(files, ['tns.x'])).toEqual([RECV]);
  });

  it('r2-6: NAME N IN M at hop 0 for `ns.x`, the binding at hop 0 for `x`: five re-export hops resolve, six do not', async () => {
    const main = { imports: [whole('./m0', 'ns'), imp('./m0', 'x')] };
    expect(await refAnswers({ [MAIN]: main, ...chain(5) }, ['ns.x', 'x'])).toEqual([
      via('src/m5.ts', 'x'),
      via('src/m5.ts', 'x'),
    ]);
    expect(await refAnswers({ [MAIN]: main, ...chain(6) }, ['ns.x', 'x'])).toEqual([
      NO_DEF,
      NO_DEF,
    ]);
  });
});

describe('TsPathResolver: REFERENCE rule 8, a base names a type (decision 233 (c))', () => {
  const FILES: Files = {
    [MAIN]: {
      defs: 'fn x#y',
      types: 'Local',
      imports: [imp('./a', 'Base'), imp('./a', 'make'), whole('./a', 'ns')],
    },
    [A_TS]: { defs: 'make', types: 'Base', exports: 'Base make' },
  };

  it('its own class, an imported one, a namespace member: resolved to the type; a value or function: receiver-unknown', async () => {
    expect(
      await refAnswers(FILES, ['Local', 'Base', 'ns.Base', 'fn', 'make', 'ns.make'], {
        kind: 'base',
      }),
    ).toEqual([
      here('Local', true),
      via(A_TS, 'Base', true),
      via(A_TS, 'Base', true),
      RECV,
      RECV,
      RECV,
    ]);
  });

  it('the type rule is for bases alone: a call of the same names resolves', async () => {
    expect(await refAnswers(FILES, ['fn', 'make', 'ns.make'])).toEqual([
      here('fn'),
      via(A_TS, 'make'),
      via(A_TS, 'make'),
    ]);
  });

  it('r2-2, r2-3: a base whose name has two meanings, or read without symbolsNamed, is no-definition', async () => {
    const files: Files = { [MAIN]: { defs: 'X', types: 'X Local' } };
    expect(await refAnswers(files, ['X'], { kind: 'base' })).toEqual([NO_DEF]);
    expect(
      await refAnswers(files, ['Local'], { kind: 'base', without: { symbolsNamed: true } }),
    ).toEqual([NO_DEF]);
  });

  it('an fqn that holds `#` but does not end with it is no type', async () => {
    expect(await refAnswers(FILES, ['x#y'], { kind: 'base' })).toEqual([RECV]);
  });

  it('a base through an external binding is external; one nothing binds is no-definition', async () => {
    const files: Files = {
      [MAIN]: { imports: [imp('react', 'Component'), whole('react', 'React')] },
    };
    expect(
      await refAnswers(files, ['Component', 'React.Component', 'Nowhere'], {
        kind: 'base',
        project: {},
      }),
    ).toEqual([EXT, EXT, NO_DEF]);
  });
});

// ── T1 (BMO-168, BMO-167; controller decision 334, citing 233). Every expected value is the class
// doc's REFERENCE rules 5a, 6 and 7 applied by hand: the global names and static members are
// ECMA-262 16th edition (ES2025) section 19 and each object's own static function properties, Intl
// ECMA-402's; `this.m()` answers only the extractor's `thisMethod`. ──

describe('TsPathResolver: REFERENCE rule 6, a call of an ECMAScript global (BMO-168)', () => {
  it('a 19.2 function or a 19.3 constructor nothing binds is external builtin, no target, 0.6', async () => {
    // Round two (review A12): every name of ECMA-262 ES2025 19.2 and 19.3, from the spec.
    const all = `eval isFinite isNaN parseFloat parseInt decodeURI decodeURIComponent encodeURI
      encodeURIComponent AggregateError Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean
      DataView Date Error EvalError FinalizationRegistry Float16Array Float32Array Float64Array
      Function Int8Array Int16Array Int32Array Iterator Map Number Object Promise Proxy RangeError
      ReferenceError RegExp Set SharedArrayBuffer String Symbol SyntaxError TypeError Uint8Array
      Uint8ClampedArray Uint16Array Uint32Array URIError WeakMap WeakRef WeakSet`.split(/\s+/);
    expect(all).toHaveLength(51);
    expect(await refAnswers({ [MAIN]: {} }, all)).toEqual(all.map(() => BUILTIN));
  });

  it('19.1 values, 19.4 namespaces, Intl and every host global are no-definition as a bare call', async () => {
    const names = ['JSON', 'Math', 'Reflect', 'Atomics', 'Intl', 'globalThis', 'NaN', 'undefined'];
    const hosts = ['console', 'setTimeout', 'require', 'structuredClone', 'fetch', 'Buffer'];
    // Round two (reviews A1, B9): not ES2025 (ES2026 or a proposal), or a host's constructor.
    hosts.push('SuppressedError', 'DisposableStack', 'AsyncDisposableStack', 'Temporal');
    hosts.push('URL', 'TextEncoder', 'AbortController', 'WebSocket');
    const files: Files = { [MAIN]: {} };
    const all = [...names, ...hosts];
    expect(await refAnswers(files, all)).toEqual(all.map(() => NO_DEF));
  });

  it('shadowed: the file defines it, an import binds it, or a local binding may (boundLocally)', async () => {
    const files: Files = {
      [MAIN]: {
        defs: 'Set',
        imports: [imp('./a', 'Map'), whole('./a', 'String'), imp('left-pad', 'Error')],
      },
      [A_TS]: { defs: 'Map', exports: 'Map' },
    };
    expect(await refAnswers(files, ['Set', 'Map', 'String', 'Error'])).toEqual([
      here('Set'),
      via(A_TS, 'Map'),
      NO_DEF,
      NO_DEF,
    ]);
    const marks = { boundLocally: true } as const;
    expect(await refAnswers({ [MAIN]: {} }, ['Set', 'parseInt'], { marks })).toEqual([
      NO_DEF,
      NO_DEF,
    ]);
  });

  it('a re-export binds no local name in the file: the global still answers', async () => {
    const files: Files = {
      [MAIN]: { imports: [rex('./a', 'Map')] },
      [A_TS]: { defs: 'Map', exports: 'Map' },
    };
    expect(await refAnswers(files, ['Map'])).toEqual([BUILTIN]);
  });

  it('a base naming a 19.3 constructor nothing binds is external builtin; any other global no-definition', async () => {
    const files: Files = { [MAIN]: { types: 'Error' } };
    expect(
      await refAnswers({ [MAIN]: {} }, ['Error', 'Map', 'TypeError'], { kind: 'base' }),
    ).toEqual([BUILTIN, BUILTIN, BUILTIN]);
    expect(
      await refAnswers({ [MAIN]: {} }, ['parseInt', 'JSON', 'console'], { kind: 'base' }),
    ).toEqual([NO_DEF, NO_DEF, NO_DEF]);
    expect(await refAnswers(files, ['Error'], { kind: 'base' })).toEqual([here('Error', true)]);
  });
});

describe('TsPathResolver: REFERENCE rule 7, a static member of an ECMAScript global (BMO-168)', () => {
  it("a member the edition's own table lists is external builtin, no target, 0.6", async () => {
    const dotted = [
      'JSON.parse',
      'JSON.stringify',
      'Object.keys',
      'Object.groupBy',
      'Object.hasOwn',
      'Array.from',
      'Array.isArray',
      'Math.max',
      'Math.f16round',
      'Number.isSafeInteger',
      'Promise.try',
      'Promise.withResolvers',
      'Reflect.ownKeys',
      'Atomics.waitAsync',
      'Date.now',
      'String.raw',
      'Symbol.for',
      'BigInt.asIntN',
      'Map.groupBy',
      'Proxy.revocable',
      'ArrayBuffer.isView',
      'Iterator.from',
      'RegExp.escape',
      'Uint8Array.from',
      'Float64Array.of',
      'Intl.NumberFormat',
      'Intl.getCanonicalLocales',
      'Intl.Segmenter',
    ];
    expect(await refAnswers({ [MAIN]: {} }, dotted)).toEqual(dotted.map(() => BUILTIN));
  });

  // BMO-229 R1g (decision 418): console and process are host roots, so their members answer
  // external external-root; globalThis is the global object, no host root, and stays RECV.
  it('a member the table does not list (augmentation, value, prototype) is receiver-unknown', async () => {
    const dotted = [
      'JSON.foo',
      'Error.captureStackTrace',
      'Math.PI',
      'Symbol.iterator',
      'Object.prototype',
      'Set.from',
      'Function.call',
      'Promise.then',
      'console.log',
      'process.exit',
      'globalThis.fetch',
      'parseInt.call',
      // Round two (reviews A2, A3, B9): not ES2025 members, and an unlisted Intl member.
      'Array.fromAsync',
      'Error.isError',
      'Math.sumPrecise',
      'Uint8Array.fromBase64',
      'Intl.foo',
    ];
    const hostRooted = new Set(['console.log', 'process.exit']);
    expect(await refAnswers({ [MAIN]: {} }, dotted)).toEqual(
      dotted.map((d) => (hostRooted.has(d) ? EXT_ROOT : RECV)),
    );
  });

  it('shadowed receiver: a definer, a named import, a whole-module import, or a local binding', async () => {
    const files: Files = {
      [MAIN]: { defs: 'JSON', imports: [imp('./a', 'Math'), whole('./a', 'Reflect')] },
      [A_TS]: { defs: 'Math get', exports: 'Math get' },
    };
    expect(await refAnswers(files, ['JSON.parse', 'Math.max', 'Reflect.get'])).toEqual([
      RECV,
      RECV,
      via(A_TS, 'get'),
    ]);
    const marks = { boundLocally: true } as const;
    expect(await refAnswers({ [MAIN]: {} }, ['JSON.parse'], { marks })).toEqual([RECV]);
  });

  it('three or more name parts stay receiver-unknown; a base `Intl.Collator` is external builtin', async () => {
    const dotted = ['Object.prototype.hasOwnProperty', 'Intl.NumberFormat.supportedLocalesOf'];
    expect(await refAnswers({ [MAIN]: {} }, dotted)).toEqual([RECV, RECV]);
    expect(await refAnswers({ [MAIN]: {} }, ['Intl.Collator'], { kind: 'base' })).toEqual([
      BUILTIN,
    ]);
  });

  // Sabotage gap (T1 mutants 2 and 8; controller decision 334c): several bindings, and an Intl
  // constructor's name on another receiver.
  it('a global two imports bind is no-definition; a base `Foo.Collator` is receiver-unknown', async () => {
    const files: Files = {
      [MAIN]: { imports: [imp('./a', 'Map'), whole('./a', 'Map')] },
      [A_TS]: { defs: 'Map', exports: 'Map' },
    };
    expect(await refAnswers(files, ['Map'])).toEqual([NO_DEF]);
    const kind = 'base';
    expect(await refAnswers({ [MAIN]: {} }, ['Foo.Collator', 'Math.Collator'], { kind })).toEqual([
      RECV,
      RECV,
    ]);
  });

  // Round two (reviews A13, B7): a two-part base names a class, so only an Intl constructor answers.
  it('a two-part base that is a static function or an unlisted member is receiver-unknown', async () => {
    const bases = ['Promise.resolve', 'Object.keys', 'JSON.parse', 'Intl.getCanonicalLocales'];
    bases.push('Intl.foo', 'Math.max');
    expect(await refAnswers({ [MAIN]: {} }, bases, { kind: 'base' })).toEqual(
      bases.map(() => RECV),
    );
  });

  // Round two (review A11): a shadowed Intl is not the global.
  it('a base `Intl.Collator` with Intl defined or imported is receiver-unknown', async () => {
    const defined: Files = { [MAIN]: { defs: 'Intl' } };
    const imported: Files = {
      [MAIN]: { imports: [imp('./a', 'Intl')] },
      [A_TS]: { defs: 'Intl', exports: 'Intl' },
    };
    const kind = 'base';
    expect(await refAnswers(defined, ['Intl.Collator'], { kind })).toEqual([RECV]);
    expect(await refAnswers(imported, ['Intl.Collator'], { kind })).toEqual([RECV]);
  });

  // Round two (review B8): a re-export binds no local name, so rule 7 still answers.
  it('a re-export of the receiver name binds nothing in the file: JSON.parse stays builtin', async () => {
    const files: Files = {
      [MAIN]: { imports: [rex('./a', 'JSON')] },
      [A_TS]: { defs: 'JSON', exports: 'JSON' },
    };
    expect(await refAnswers(files, ['JSON.parse'])).toEqual([BUILTIN]);
  });

  // Round two (review A10): a base the file imports or a local may bind is not the global.
  it('a base `Error` imported from the workspace follows the import; boundLocally is no-definition', async () => {
    const files: Files = {
      [MAIN]: { imports: [imp('./a', 'Error')] },
      [A_TS]: { types: 'Error', exports: 'Error' },
    };
    expect(await refAnswers(files, ['Error'], { kind: 'base' })).toEqual([
      via(A_TS, 'Error', true),
    ]);
    const marks = { boundLocally: true } as const;
    expect(await refAnswers({ [MAIN]: {} }, ['Error'], { kind: 'base', marks })).toEqual([NO_DEF]);
  });
});

describe("TsPathResolver: REFERENCE rule 5a, `this.m()` and the extractor's thisMethod (BMO-167)", () => {
  const OWN = `\`${MAIN}\`/A#m().`;
  const PRIV = `\`${MAIN}\`/A#\`#p\`().`;

  /** Resolves each site with a lookup whose hasSymbol holds only `known`. */
  async function thisAnswers(sites: readonly RefSite[], known: readonly string[]) {
    const resolver = new TsPathResolver();
    const definitions = { ...lookup({ [MAIN]: {} }), hasSymbol: (f: string) => known.includes(f) };
    await resolver.open({ rootPath: '/ws', definitions });
    return (await resolver.resolve(wsPath(MAIN), sites)).resolutions.map(line);
  }

  it('a two-part `this` call carrying thisMethod resolves to it in the same file, 0.9', async () => {
    const sites = [
      refSite('call', 'this.m', 0, { thisMethod: OWN }),
      refSite('call', 'this.#p', 1, { thisMethod: PRIV }),
    ];
    expect(await thisAnswers(sites, [OWN, PRIV])).toEqual([
      `resolved - ${OWN} ${MAIN} 0.9 -`,
      `resolved - ${PRIV} ${MAIN} 0.9 -`,
    ]);
  });

  it('a thisMethod the lookup has no SYMBOL for, and a `this` call without one, are receiver-unknown', async () => {
    const sites = [refSite('call', 'this.m', 0, { thisMethod: OWN }), refSite('call', 'this.m', 1)];
    expect(await thisAnswers(sites, [PRIV])).toEqual([RECV, RECV]);
  });

  it('thisMethod counts only on a `call` whose name parts are `this` and one more, with no computed receiver', async () => {
    const sites = [
      refSite('call', 'this.m.call', 0, { thisMethod: OWN }),
      refSite('call', 'super.m', 1, { thisMethod: OWN }),
      refSite('call', 'that.m', 2, { thisMethod: OWN }),
      refSite('call', 'm', 3, { thisMethod: OWN }),
      refSite('call', 'this.m', 4, { thisMethod: OWN, computedReceiver: true }),
      refSite('base', 'this.m', 5, { thisMethod: OWN }),
    ];
    expect(await thisAnswers(sites, [OWN])).toEqual([RECV, RECV, RECV, NO_DEF, RECV, RECV]);
  });
});

// ── Sprint W1 (BMO-190, controller decision 349a): rule 6 under an isolated linker (pnpm's default,
// bun's configVersion 1) and a hoisted one (npm, yarn, bun's configVersion 0). Expected values: FIND
// rule 6 as ts-path.ts's doc states it, checked against the W1 checkpoint's pnpm 12, bun and tsc runs
// on the planted workspaces (pnpm.io/workspaces; Node.js "Loading from node_modules folders": every
// directory's node_modules from the file's up). ──

const W = (dir: string): PackageLink => ({ kind: 'workspace', dir });
const MISSING_LINK: PackageLink = { kind: 'missing', reason: 'the manager refuses it' };
const UNREAD_LINK: PackageLink = { kind: 'unread', reason: 'a range the engine does not read' };
const REMOTE: PackageLink = { kind: 'remote' };
/** A package.json declaring `links`, its local names (every kind but remote) in localDependencies. */
const declaring = (
  links: Readonly<Record<string, PackageLink>>,
  fields: Omit<PackageJsonFields, 'kind' | 'links' | 'localDependencies'> = {},
): PackageJsonFields => {
  const local = Object.entries(links)
    .filter(([, link]) => link.kind !== 'remote')
    .map(([name]) => name);
  return pkg({
    ...fields,
    links: new Map(Object.entries(links)),
    ...(local.length > 0 ? { localDependencies: local } : {}),
  });
};

/** packages/{a,b,c}, apps/web and tools/lib (no project), each package's index.ts exporting x. */
const PACKAGE_FILES = withX(
  'packages/a/index.ts packages/a/sub/x.ts packages/b/index.ts packages/c/index.ts tools/lib/index.ts',
);
const MEMBERS = { '@w/a': 'packages/a', '@w/b': 'packages/b', '@w/c': 'packages/c' };

describe('TsPathResolver: rule 6 with isolated, the nearest project declaring NAME decides (sprint W1)', () => {
  const spec: ProjectSpec = {
    packages: {
      '': declaring({ '@w/c': W('packages/c'), react: REMOTE }, { name: 'root' }),
      'packages/a': pkg({ name: '@w/a' }),
      'packages/b': declaring({ '@w/a': W('packages/a'), '@w/c': UNREAD_LINK }, { name: '@w/b' }),
      'packages/c': pkg({ name: '@w/c' }),
      'apps/web': declaring({
        '@w/a': W('packages/a'),
        al: W('packages/b'),
        lib: W('tools/lib'),
        '@w/gone': MISSING_LINK,
        '@w/range': UNREAD_LINK,
        '@w/b': REMOTE,
      }),
      'tools/lib': pkg({ name: 'lib' }),
    },
    workspace: MEMBERS,
    isolated: ['', 'packages/a', 'packages/b', 'packages/c', 'apps/web'],
  };

  it("from a project: its own links first, then each project's above it; a member it cannot see is not found", async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      spec,
      `
      @w/a packages/a/index.ts
      @w/a/sub/x packages/a/sub/x.ts
      al packages/b/index.ts
      lib tools/lib/index.ts
      @w/gone MISSING
      @w/range BARE
      @w/b EXT
      @w/c packages/c/index.ts
      react EXT
      root MISSING
      lodash EXT`,
      'apps/web/src/main.ts',
    );
    expect(got).toEqual(want);
  });

  it('the nearest declaration shadows one above it; a project that declares nothing sees only the root', async () => {
    const [fromB, wantB] = await table(
      PACKAGE_FILES,
      spec,
      `
      @w/a packages/a/index.ts
      @w/c BARE
      react EXT`,
      'packages/b/src/x.ts',
    );
    expect(fromB).toEqual(wantB);
    const [fromA, wantA] = await table(
      PACKAGE_FILES,
      spec,
      `
      @w/a MISSING
      @w/b MISSING
      @w/c packages/c/index.ts
      al BARE`,
      'packages/a/src/x.ts',
    );
    expect(fromA).toEqual(wantA);
  });

  it('a file in no project walks up to the root alone', async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      spec,
      `
      @w/c packages/c/index.ts
      @w/a MISSING
      react EXT`,
      'scripts/build.ts',
    );
    expect(got).toEqual(want);
  });

  it('a directory of isolated with no package.json entry on the walk: no-resolver', async () => {
    const ghost: ProjectSpec = { ...spec, isolated: [...(spec.isolated ?? []), 'ghost'] };
    const [got, want] = await table(
      PACKAGE_FILES,
      ghost,
      `@w/c BARE \n react BARE`,
      'ghost/src/m.ts',
    );
    expect(got).toEqual(want);
  });

  it('a self name still comes first', async () => {
    const self: ProjectSpec = {
      packages: {
        '': declaring({ '@w/c': UNREAD_LINK }),
        'packages/c': pkg({ name: '@w/c', exports: { '.': './index.ts' } }),
      },
      workspace: { '@w/c': 'packages/c' },
      isolated: ['', 'packages/c'],
    };
    const [got, want] = await table(
      PACKAGE_FILES,
      self,
      `@w/c packages/c/index.ts`,
      'packages/c/src/m.ts',
    );
    expect(got).toEqual(want);
    // From outside packages/c the root's declaration decides.
    expect(await each(PACKAGE_FILES, self, ['@w/c'])).toEqual([no('no-resolver')]);
  });

  it('an unknown map: no-resolver, isolated or not', async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      { ...spec, workspace: 'unknown' },
      `@w/a BARE \n react BARE`,
      'apps/web/src/main.ts',
    );
    expect(got).toEqual(want);
  });
});

// Round two (review defects 1-4): a remote link goes on to rules 7 and 8, never external outright; the
// walk starts at F's own directory, passes every project in between (a nested one too), stops at the
// first declaration (a remote one included) or at an isolated directory it cannot read, and reads no
// package.json that `isolated` does not hold. Expected values: rules 6-8 as the class doc states them.
const NESTED: ProjectSpec = {
  packages: {
    '': declaring({ '@w/c': W('packages/c'), gx: W('packages/b') }, { name: 'root' }),
    'packages/a': pkg({ name: '@w/a' }),
    'packages/b': pkg({ name: '@w/b' }),
    'packages/c': pkg({ name: '@w/c' }),
    'packages/group': declaring({ g: W('packages/a') }, { name: '@w/group' }),
    'packages/group/sub': declaring(
      { '@w/c': REMOTE, fs: REMOTE, lodash: REMOTE },
      { name: '@w/sub' },
    ),
    'apps/web': declaring(
      { '@w/a': W('packages/a'), dup: REMOTE, '@w/web': REMOTE },
      { name: '@w/web' },
    ),
    // No project: its declarations link nothing, but its local names are not OUTSIDE.
    'tools/lib': declaring({ '@w/a': W('packages/a'), dup: UNREAD_LINK }),
  },
  workspace: {
    ...MEMBERS,
    '@w/group': 'packages/group',
    '@w/sub': 'packages/group/sub',
    '@w/web': 'apps/web',
  },
  isolated: [
    '',
    'packages/a',
    'packages/b',
    'packages/c',
    'packages/group',
    'packages/group/sub',
    'apps/web',
  ],
};

describe('TsPathResolver: rule 6 with isolated, round two (sprint W1, review defects 1-4)', () => {
  it("a file directly in a project's directory reads that project first; a remote link goes to rules 7 and 8", async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      NESTED,
      `
      @w/a packages/a/index.ts
      @w/b MISSING
      dup BARE
      @w/web MISSING
      @w/c packages/c/index.ts`,
      'apps/web/main.ts',
    );
    expect(got).toEqual(want);
  });

  it('nested projects: each one between F and the root is read; a remote link shadows a workspace one above it', async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      NESTED,
      `
      g packages/a/index.ts
      @w/c BARE
      fs BUILTIN
      lodash EXT`,
      'packages/group/sub/src/m.ts',
    );
    expect(got).toEqual(want);
  });

  it('a package.json outside isolated declares nothing a file under it sees', async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      NESTED,
      `
      @w/a MISSING
      @w/c packages/c/index.ts`,
      'tools/lib/src/m.ts',
    );
    expect(got).toEqual(want);
  });

  // Post-implementation (sabotage survivor: an unread link sent on to rule 7). LINK's unread for a
  // plain spec it cannot evaluate (Q10: `catalog:`, `1.x`, ...) puts no name in localDependencies, so
  // only rule 6 keeps it from being external.
  it('an unread link whose name no localDependencies holds: no-resolver, never external', async () => {
    const plainUnread: ProjectSpec = {
      ...NESTED,
      packages: {
        ...NESTED.packages,
        'apps/web': pkg({
          name: '@w/web',
          links: new Map([
            ['cat', UNREAD_LINK],
            ['@w/b', UNREAD_LINK],
          ]),
        }),
      },
    };
    const [got, want] = await table(
      PACKAGE_FILES,
      plainUnread,
      `
      cat BARE
      @w/b BARE`,
      'apps/web/src/m.ts',
    );
    expect(got).toEqual(want);
  });

  it('an isolated directory between F and the root whose entry is unknown: no-resolver', async () => {
    const unknownGroup: ProjectSpec = {
      ...NESTED,
      packages: { ...NESTED.packages, 'packages/group': UNKNOWN },
    };
    const [got, want] = await table(
      PACKAGE_FILES,
      unknownGroup,
      `
      gx BARE
      g BARE
      lodash EXT`,
      'packages/group/sub/src/m.ts',
    );
    expect(got).toEqual(want);
  });
});

describe('TsPathResolver: rule 6 hoisted, every member visible; a missing declaration is not found (sprint W1, Q6 A)', () => {
  const spec: ProjectSpec = {
    packages: {
      '': declaring({ zz: MISSING_LINK, '@w/a': MISSING_LINK }, { name: 'root' }),
      'packages/a': declaring({ al: W('packages/b'), rr: UNREAD_LINK }, { name: '@w/a' }),
      'packages/b': declaring({ mm: MISSING_LINK }, { name: '@w/b' }),
      'packages/c': pkg({ name: '@w/c' }),
      'tools/lib': declaring({ tt: MISSING_LINK }),
    },
    workspace: MEMBERS,
  };

  it('members by the map from anywhere; missing in the root or a member: not found; an alias or unread link: no-resolver', async () => {
    const [got, want] = await table(
      PACKAGE_FILES,
      spec,
      `
      @w/a packages/a/index.ts
      @w/b packages/b/index.ts
      @w/c packages/c/index.ts
      zz MISSING
      mm MISSING
      al BARE
      rr BARE
      tt BARE
      react EXT`,
    );
    expect(got).toEqual(want);
    // The same from a member that declares none of them.
    expect(
      await each(PACKAGE_FILES, spec, ['@w/a', 'zz', 'al', 'tt'], 'packages/c/src/m.ts'),
    ).toEqual([
      ok('packages/a/index.ts', 'x'),
      no('module-not-found'),
      no('no-resolver'),
      no('no-resolver'),
    ]);
  });
});
