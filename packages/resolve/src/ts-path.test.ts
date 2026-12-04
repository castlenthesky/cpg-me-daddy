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
  it('is ts-path: syntactic, headless, the TypeScript extensions, imports only', () => {
    const resolver = new TsPathResolver();
    expect(resolver.id).toBe('ts-path');
    expect(resolver.precision).toBe('syntactic');
    expect(resolver.capabilities).toEqual({
      extensions: ['.ts', '.tsx', '.mts', '.cts'],
      kinds: ['import'],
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
    expect(batch.resolutions.map(line)).toEqual([
      no('module-not-found'),
      ok('src/a.ts', 'x'),
      no('no-resolver'),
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
  it.each([
    'src/main.js',
    'src/main.jsx',
    'src/main.mjs',
    'src/main.py',
    'src/main.ts.bak',
    'src/main',
  ])(
    'a file not ending .ts, .tsx, .mts or .cts (%s): every site no-resolver, none with a module',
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

  it('a call, receiver, receiver-type or base site in a .ts file: no-resolver', async () => {
    const refs = (['call', 'receiver', 'receiver-type', 'base'] as const).map((k, n) =>
      otherSite(MAIN, k, n),
    );
    const { resolutions } = await answersOf(A_EXPORTS_X, MAIN, refs);
    expect(resolutions.map(line)).toEqual(refs.map(() => no('no-resolver')));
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
