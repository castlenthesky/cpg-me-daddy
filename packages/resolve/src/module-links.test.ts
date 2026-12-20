// BMO-249 and BMO-267 (controller decision 518): the file a relative path without an extension names,
// and what a default import or a `require` of a CommonJS file binds. Every expected answer is worked out
// by hand, over a hand-built DefinitionLookup, never from running the resolver:
// - the path: Node's CommonJS algorithm (modules.html, LOAD_AS_FILE then LOAD_AS_DIRECTORY: X, X.js,
//   then the folder's package.json `main`, then its index.js), tsc 5.9.3 (bundler) for the TypeScript
//   files of the same stem, which come first (decision 407, question 1). A path no rule finds stays
//   module-not-found. An extensionless import either fails to load or loads the one file there is, so
//   every importer reads it so (decision 502);
// - the value: `module.exports` is what `require` returns and what a default import binds; a property of
//   it is a named export (Node, "Interoperability with CommonJS"). `exports.default` is the default of
//   a file that assigns no `module.exports` (a compiled ES module);
// - an export that may hold one of several functions has each as a candidate (BMO-266); one that may
//   hold a value the file does not tell has no answer.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeMember,
  ModuleExport,
  ModuleExports,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';
import type { PackageJsonFields, TsConfigUnknown, TsProjectConfig } from './ts-project';

interface FileSpec {
  /** The file's module-level SYMBOLs less the file: `f().`, `C#`, `app.`. */
  readonly symbols?: string;
  /** A CommonJS file's table. */
  readonly cjs?: readonly ModuleExport[];
  /** An ES module's: each name, exported under itself. */
  readonly esm?: string;
  readonly imports?: readonly ImportBindingRef[];
  /** `<owner> [own ]<name> -> <fqn>`, each less the file. */
  readonly members?: readonly string[];
}
type Files = Readonly<Record<string, FileSpec>>;

const fqn = (file: string, rest: string): string => `\`${file}\`/${rest}`;
const nameOf = (symbol: string): string => symbol.replace(/(?:\(\))?[.#]$/, '');

function tableOf({ cjs, esm }: FileSpec): ModuleExports | undefined {
  if (cjs !== undefined) return { entries: cjs, complete: false, commonJs: true };
  if (esm === undefined) return undefined;
  return {
    entries: esm
      .split(' ')
      .filter(Boolean)
      .map((name) => ({ name, local: name })),
    complete: true,
  };
}

function lookup(files: Files): DefinitionLookup {
  const symbols = Object.entries(files).flatMap(([file, spec]) =>
    (spec.symbols ?? '')
      .split(' ')
      .filter(Boolean)
      .map((symbol) => ({ file, symbol })),
  );
  const named = (file: string, name: string): string[] =>
    symbols
      .filter((s) => s.file === file && nameOf(s.symbol) === name)
      .map((s) => fqn(file, s.symbol));
  const members = Object.entries(files).flatMap(([file, spec]) =>
    (spec.members ?? []).map((text) => {
      const [left = '', target = ''] = text.split(' -> ');
      const words = left.split(' ');
      const member: LookupTypeMember = {
        name: words.at(-1) ?? '',
        kind: 'method',
        static: words.length === 3,
        fqn: fqn(file, target),
        filePath: wsPath(file),
      };
      return { owner: fqn(file, words[0] ?? ''), member };
    }),
  );
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => named(file, name)[0],
    symbolsNamed: named,
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => files[file]?.imports ?? [],
    dunderAll: () => undefined,
    moduleExports: (file) => tableOf(files[file] ?? {}),
    definerExported: (file, name) =>
      files[file]?.esm !== undefined && named(file, name).length > 0 ? true : undefined,
    typeMembers: (owner, name) =>
      members.filter((m) => m.owner === owner && m.member.name === name).map((m) => m.member),
    typeBases: () => [],
    declaredReturns: () => [],
  };
}

const named = (module: string, imported: string, local = imported): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  imported,
  local,
});
const whole = (module: string, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
});

type Package = Omit<PackageJsonFields, 'kind'>;

/** A workspace with these package.json files, beside an empty one at its root. */
const project = (
  packages: Readonly<Record<string, Package>> = {},
  unread: Readonly<Record<string, TsConfigUnknown>> = {},
): TsProjectConfig => ({
  tsconfigs: new Map(),
  packageJsons: new Map<string, PackageJsonFields | TsConfigUnknown>([
    ['', { kind: 'package' }],
    ...Object.entries(packages).map(
      ([dir, fields]) => [dir, { kind: 'package', ...fields }] as const,
    ),
    ...Object.entries(unread),
  ]),
  workspacePackages: new Map(),
});

/** `<status> <reason or targets> <confidence>` of one site of `from`. */
async function answer(
  files: Files,
  from: string,
  site: Pick<RefSite, 'kind' | 'nameParts' | 'importBinding'>,
  tsProject?: TsProjectConfig,
): Promise<string> {
  const resolver = new TsPathResolver(tsProject === undefined ? {} : { tsProject });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const nodeId = `file:${from}:CALL:$root:0`;
  const ref: RefSite = {
    id: nodeId,
    nodeId,
    filePath: wsPath(from),
    scope: '$root',
    position: { row: 1, column: 0 },
    ...site,
  };
  const { resolutions } = await resolver.resolve(wsPath(from), [ref]);
  return resolutions
    .map((r) =>
      [
        r.status,
        r.candidates?.map((c) => c.fqn).join(' ') ?? r.target?.fqn ?? r.reason ?? '-',
        String(r.confidence),
      ].join(' '),
    )
    .join(' | ');
}

/** Where `import { x } from <specifier>` in `from` lands: a file, or the reason it does not. */
async function found(
  from: string,
  specifier: string,
  indexed: string,
  tsProject?: TsProjectConfig,
): Promise<string> {
  const files: Files = {
    [from]: {},
    ...Object.fromEntries(
      indexed
        .split(' ')
        .filter(Boolean)
        .map((path) => [path, { symbols: 'x().', esm: 'x' }]),
    ),
  };
  const importBinding = named(specifier, 'x');
  const got = await answer(
    files,
    from,
    { kind: 'import', nameParts: ['x'], importBinding },
    tsProject,
  );
  return got.replace(/^resolved `(.*)`\/x\(\)\. 0\.6$/, '$1').replace(/^unresolved (.*) 0$/, '$1');
}

const rows = (text: string): string[][] =>
  text
    .trim()
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()));

describe('a relative path without an extension names the one file there is (BMO-249)', () => {
  /** what | specifier | indexed files | the one it names */
  const PATHS = rows(`
a .js file | ./b | src/b.js | src/b.js
a .jsx file | ./b | src/b.jsx | src/b.jsx
.js before .jsx | ./b | src/b.jsx src/b.js | src/b.js
a TypeScript file of the same stem first | ./b | src/b.js src/b.ts | src/b.ts
a declaration file of the same stem first | ./b | src/b.js src/b.d.ts | src/b.d.ts
a file before a folder | ./b | src/b/index.js src/b.js | src/b.js
a .jsx file before a folder | ./b | src/b/index.js src/b.jsx | src/b.jsx
a JavaScript file before a TypeScript folder | ./b | src/b/index.ts src/b.js | src/b.js
a folder | ./b | src/b/index.js | src/b/index.js
a folder of .jsx | ./b | src/b/index.jsx | src/b/index.jsx
index.js before index.jsx | ./b | src/b/index.jsx src/b/index.js | src/b/index.js
a trailing slash is a folder | ./b/ | src/b.js src/b/index.js | src/b/index.js
a trailing slash is never a file | ./b/ | src/b.js | module-not-found
the importer's own folder is never a file | . | src.js src/index.js | src/index.js
the importer's own folder | . | src/index.js | src/index.js
the folder above | .. | index.js src.js | index.js
a folder above | ../lib | src/lib.js lib/index.js | lib/index.js
a name with a dot | ./b.min | src/b.min.js | src/b.min.js
a name with a dot, its folder | ./b.min | src/b.min/index.js | src/b.min/index.js
an extension that is there | ./b.js | src/b.js | src/b.js
an extension that is there, a .cjs file | ./b.cjs | src/b.cjs | src/b.cjs
Node tries no .mjs and no .cjs | ./b | src/b.mjs src/b.cjs | module-not-found
nothing there | ./b | src/c.js b.js | module-not-found
an extension that is not there | ./b.js | src/b.mjs | module-not-found
above the workspace | ../../b | b.js src/b.js | module-not-found
a file that is no code | ./b.json | src/b.js | no-resolver
`);
  describe.each(['src/a.js', 'src/a.cjs', 'src/a.mjs', 'src/a.jsx', 'src/a.ts', 'src/a.tsx'])(
    'from %s',
    (from) => {
      it.each(PATHS)('%s', async (_what = '', specifier = '', indexed = '', want = '') => {
        expect(await found(from, specifier, indexed)).toBe(want);
      });
    },
  );
});

describe("a folder's package.json names its file (Node LOAD_AS_DIRECTORY)", () => {
  /** what, specifier, src/lib's package.json, indexed, the file */
  const MAIN: readonly (readonly [string, string, Package, string, string])[] = [
    ['main', './lib', { main: './m.js' }, 'src/lib/m.js src/lib/index.js', 'src/lib/m.js'],
    [
      'main with no ./',
      './lib',
      { main: 'out/m.js' },
      'src/lib/out/m.js src/lib/index.js',
      'src/lib/out/m.js',
    ],
    [
      'main with no extension',
      './lib',
      { main: './m' },
      'src/lib/m.js src/lib/index.js',
      'src/lib/m.js',
    ],
    [
      'main is a folder',
      './lib',
      { main: './out' },
      'src/lib/out/index.js src/lib/index.js',
      'src/lib/out/index.js',
    ],
    ['main is the folder itself', './lib', { main: '.' }, 'src/lib/index.js', 'src/lib/index.js'],
    [
      'a trailing slash',
      './lib/',
      { main: './m.js' },
      'src/lib/m.js src/lib/index.js',
      'src/lib/m.js',
    ],
    [
      'main names no file: the index',
      './lib',
      { main: './gone.js' },
      'src/lib/index.js',
      'src/lib/index.js',
    ],
    ['no main: the index', './lib', {}, 'src/lib/m.js src/lib/index.js', 'src/lib/index.js'],
    [
      'a file before the folder',
      './lib',
      { main: './m.js' },
      'src/lib.js src/lib/m.js',
      'src/lib.js',
    ],
    [
      'types before main, as tsc',
      './lib',
      { types: './t.d.ts', main: './m.js' },
      'src/lib/t.d.ts src/lib/m.js',
      'src/lib/t.d.ts',
    ],
    [
      'typings too',
      './lib',
      { typings: './t.d.ts', main: './m.js' },
      'src/lib/t.d.ts src/lib/m.js',
      'src/lib/t.d.ts',
    ],
    [
      'typings before types',
      './lib',
      { types: './b.d.ts', typings: './a.d.ts' },
      'src/lib/a.d.ts src/lib/b.d.ts',
      'src/lib/a.d.ts',
    ],
    [
      'main is read as any path: the TypeScript file of its stem first',
      './lib',
      { main: './m.js' },
      'src/lib/m.js src/lib/m.ts',
      'src/lib/m.ts',
    ],
    [
      'main ends in a slash: Node looks for the file first all the same',
      './lib',
      { main: './out/' },
      'src/lib/out.js src/lib/out/index.js',
      'src/lib/out.js',
    ],
    [
      'types names no file: main',
      './lib',
      { types: './gone.d.ts', main: './m.js' },
      'src/lib/m.js',
      'src/lib/m.js',
    ],
    [
      'exports is for a package name, not a path',
      './lib',
      { exports: './e.js', main: './m.js' },
      'src/lib/e.js src/lib/m.js',
      'src/lib/m.js',
    ],
  ];
  it.each(MAIN)('%s', async (_what, specifier, fields, indexed, want) => {
    const packages = project({ 'src/lib': fields });
    expect(await found('src/a.js', specifier, indexed, packages)).toBe(want);
    expect(await found('src/a.ts', specifier, indexed, packages)).toBe(want);
  });

  it("the workspace's own, from a folder below", async () => {
    const root = project({ '': { main: './lib/main.js' } });
    expect(await found('src/a.js', '..', 'lib/main.js index.js', root)).toBe('lib/main.js');
  });

  it("a main that names a folder reads that folder's index, not its package.json", async () => {
    const nested = project({ 'src/lib': { main: './in' }, 'src/lib/in': { main: './z.js' } });
    expect(await found('src/a.js', './lib', 'src/lib/in/z.js src/lib/in/index.js', nested)).toBe(
      'src/lib/in/index.js',
    );
  });

  it('one that cannot be read leaves the index', async () => {
    const unread = project({}, { 'src/lib': { kind: 'unknown', reason: 'unread' } });
    expect(await found('src/a.js', './lib', 'src/lib/index.js', unread)).toBe('src/lib/index.js');
  });
});

const M = 'src/m.js';
const N = 'src/n.js';
const A = 'src/a.js';
const F = `\`${M}\`/f().`;
const G = `\`${M}\`/g().`;

/** The answer for `kind` site `dotted` of src/a.js, whose one import is `binding`. */
const through = (
  files: Files,
  binding: ImportBindingRef,
  dotted: string,
  kind: 'call' | 'base' = 'call',
): Promise<string> =>
  answer({ [A]: { imports: [binding] }, ...files }, A, { kind, nameParts: dotted.split('.') });

/** The three ways JavaScript binds the whole of './m' to `x`. */
const WHOLE: readonly (readonly [string, ImportBindingRef])[] = [
  ["const x = require('./m')", whole('./m', 'x')],
  ["import x from './m'", named('./m', 'default', 'x')],
  ["import { default as x } from './m'", named('./m', 'default', 'x')],
];

/** A module that passes on another `length` times, the last one giving f as itself and as p. */
const chain = (length: number): Files =>
  Object.fromEntries(
    Array.from({ length: length + 1 }, (_, i): readonly [string, FileSpec] => [
      i === 0 ? M : `src/h${String(i)}.js`,
      i === length
        ? {
            symbols: 'f().',
            cjs: [
              { name: 'export=', local: 'f' },
              { name: 'p', local: 'f' },
            ],
          }
        : { cjs: [{ name: 'export=', module: `./h${String(i + 1)}` }] },
    ]),
  );

describe('x binds module.exports: x() and new x() run it (518c)', () => {
  const VALUES: readonly (readonly [string, Files, string])[] = [
    [
      'a declared function',
      { [M]: { symbols: 'f().', cjs: [{ name: 'export=', local: 'f' }] } },
      `resolved ${F} 0.8`,
    ],
    [
      'a class',
      { [M]: { symbols: 'C#', cjs: [{ name: 'export=', local: 'C' }] } },
      `resolved \`${M}\`/C# 0.8`,
    ],
    [
      'a function the statement writes',
      { [M]: { cjs: [{ name: 'export=', fqn: fqn(M, 'module.exports().') }] } },
      `resolved \`${M}\`/module.exports(). 0.8`,
    ],
    [
      'that function, not the variable the statement also declares',
      {
        [M]: {
          symbols: 'make.',
          cjs: [{ name: 'export=', local: 'make', fqn: fqn(M, 'module.exports().') }],
        },
      },
      `resolved \`${M}\`/module.exports(). 0.8`,
    ],
    [
      'another module, passed on',
      {
        [M]: { cjs: [{ name: 'export=', module: './n' }] },
        [N]: { symbols: 'f().', cjs: [{ name: 'export=', local: 'f' }] },
      },
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'one name of another module',
      {
        [M]: { cjs: [{ name: 'export=', module: './n', imported: 'p' }] },
        [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] },
      },
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'a name the module requires',
      {
        [M]: { imports: [whole('./n', 'n')], cjs: [{ name: 'export=', local: 'n' }] },
        [N]: { symbols: 'f().', cjs: [{ name: 'export=', local: 'f' }] },
      },
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'a package from outside',
      { [M]: { cjs: [{ name: 'export=', module: 'node:fs', imported: 'readFile' }] } },
      'external builtin 0.6',
    ],
    [
      'either of two functions',
      {
        [M]: {
          symbols: 'f(). g().',
          cjs: [
            { name: 'export=', local: 'g' },
            { name: 'export=', local: 'f' },
          ],
        },
      },
      `ambiguous ${F} ${G} 0.5`,
    ],
    [
      'a name of another module, required by name',
      {
        [M]: { imports: [named('./n', 'p', 'q')], cjs: [{ name: 'export=', local: 'q' }] },
        [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] },
      },
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'another module, not the variable the statement also declares',
      {
        [M]: { symbols: 'm.', cjs: [{ name: 'export=', local: 'm', module: './n' }] },
        [N]: { symbols: 'f().', cjs: [{ name: 'export=', local: 'f' }] },
      },
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'either of two that another module gives',
      {
        [M]: { cjs: [{ name: 'export=', module: './n' }] },
        [N]: {
          symbols: 'f(). g().',
          cjs: [
            { name: 'export=', local: 'f' },
            { name: 'export=', local: 'g' },
          ],
        },
      },
      `ambiguous \`${N}\`/f(). \`${N}\`/g(). 0.5`,
    ],
    [
      'a function, or one from outside the workspace: no target',
      {
        [M]: {
          symbols: 'f().',
          cjs: [
            { name: 'export=', module: 'node:fs', imported: 'readFile' },
            { name: 'export=', local: 'f' },
          ],
        },
      },
      'unresolved no-definition 0',
    ],
    [
      'either of two classes',
      {
        [M]: {
          symbols: 'C# D#',
          cjs: [
            { name: 'export=', local: 'C' },
            { name: 'export=', local: 'D' },
          ],
        },
      },
      `ambiguous \`${M}\`/C# \`${M}\`/D# 0.5`,
    ],
    [
      'one of its own or either of two another module gives',
      {
        [M]: {
          symbols: 'f().',
          cjs: [
            { name: 'export=', local: 'f' },
            { name: 'export=', module: './n' },
          ],
        },
        [N]: {
          symbols: 'f(). g().',
          cjs: [
            { name: 'export=', local: 'f' },
            { name: 'export=', local: 'g' },
          ],
        },
      },
      `ambiguous ${F} \`${N}\`/f(). \`${N}\`/g(). 0.5`,
    ],
    [
      'one function by two ways',
      {
        [M]: {
          symbols: 'f().',
          cjs: [
            { name: 'export=', local: 'f' },
            { name: 'export=', fqn: F },
          ],
        },
      },
      `resolved ${F} 0.8`,
    ],
  ];
  describe.each(WHOLE)('%s', (_how, binding) => {
    it.each(VALUES)('%s', async (_what, files, want) => {
      const config = project();
      const all = { [A]: { imports: [binding] }, ...files };
      const site = { nameParts: ['x'] };
      expect(await answer(all, A, { kind: 'call', ...site }, config)).toBe(want);
      // REFERENCE rule 8: what a class extends is a class, or nothing the graph tells.
      const isFunction = want.includes('().');
      expect(await answer(all, A, { kind: 'base', ...site }, config)).toBe(
        isFunction ? 'unresolved receiver-unknown 0' : want,
      );
    });

    it.each([
      ['a value the file does not tell', [{ name: 'export=' }]],
      ['a function or an unknown value', [{ name: 'export=', local: 'f' }, { name: 'export=' }]],
      ['a name the file does not define', [{ name: 'export=', local: 'gone' }]],
      ['a module that is not there', [{ name: 'export=', module: './gone' }]],
    ])('%s: no target', async (_what, cjs) => {
      expect(await through({ [M]: { symbols: 'f().', cjs } }, binding, 'x')).toMatch(
        /^unresolved (?:no-definition|module-not-found) 0$/,
      );
    });

    it('a name the file defines twice: no target', async () => {
      const cjs = [{ name: 'export=', local: 'f' }];
      expect(await through({ [M]: { symbols: 'f(). f#', cjs } }, binding, 'x')).toBe(
        'unresolved no-definition 0',
      );
    });
  });

  it('a module with named exports alone is no function', async () => {
    const files: Files = { [M]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] } };
    expect(await through(files, whole('./m', 'x'), 'x')).toBe('unresolved no-definition 0');
    expect(await through(files, named('./m', 'default', 'x'), 'x')).toBe(
      'unresolved no-definition 0',
    );
  });

  it('an ES module is no function: its default is not what require gives', async () => {
    const files: Files = { [M]: { symbols: 'f().', esm: 'f' } };
    expect(await through(files, whole('./m', 'x'), 'x')).toBe('unresolved no-definition 0');
  });

  it('the import itself still names the module', async () => {
    const files: Files = {
      [A]: {},
      [M]: { symbols: 'f().', cjs: [{ name: 'export=', local: 'f' }] },
    };
    const importBinding = whole('./m', 'x');
    expect(await answer(files, A, { kind: 'import', nameParts: ['./m'], importBinding })).toBe(
      'unresolved module-binding 0',
    );
  });

  it.each([
    [
      'by what they hold',
      [{ name: 'export=', module: './n' }],
      [{ name: 'export=', module: './m' }],
    ],
    ['by what they require', [{ name: 'export=', local: 'n' }], [{ name: 'export=', local: 'm' }]],
  ])('modules that pass each other on end, with no target: %s', async (_how, first, second) => {
    const files: Files = {
      [M]: { imports: [whole('./n', 'n')], cjs: first },
      [N]: { imports: [whole('./m', 'm')], cjs: second },
    };
    for (const site of ['x', 'x.p']) {
      expect(await through(files, whole('./m', 'x'), site)).toBe('unresolved no-definition 0');
    }
  });

  it('five modules passed on are followed, a sixth is not (INV bound 5)', async () => {
    for (const site of ['x', 'x.p']) {
      expect(await through(chain(5), whole('./m', 'x'), site)).toBe(
        'resolved `src/h5.js`/f(). 0.8',
      );
      expect(await through(chain(6), whole('./m', 'x'), site)).toBe('unresolved no-definition 0');
    }
  });
});

/** A file whose module.exports is f and whose exports.default is `local`. */
const both = (local: string): Files => ({
  [M]: {
    symbols: 'f(). g().',
    cjs: [
      { name: 'export=', local: 'f' },
      { name: 'default', local },
    ],
  },
});

/** The same, with a p of its own. */
const withP = (local: string): Files => {
  const spec = both(local)[M];
  return { [M]: { ...spec, cjs: [...(spec?.cjs ?? []), { name: 'p', local: 'g' }] } };
};

describe('exports.default of a file with no module.exports is its default', () => {
  it('alone', async () => {
    const files: Files = { [M]: { symbols: 'f().', cjs: [{ name: 'default', local: 'f' }] } };
    expect(await through(files, named('./m', 'default', 'x'), 'x')).toBe(`resolved ${F} 0.8`);
  });

  it('beside module.exports: one function is the answer, two are candidates', async () => {
    // An import binds module.exports, `require('./m').default` the other: the binding has no form.
    const x = named('./m', 'default', 'x');
    expect(await through(both('f'), x, 'x')).toBe(`resolved ${F} 0.8`);
    expect(await through(both('g'), x, 'x')).toBe(`ambiguous ${F} ${G} 0.5`);
  });

  it('a name read through it: the module has it when both hold one value', async () => {
    const x = named('./m', 'default', 'x');
    expect(await through(withP('f'), x, 'x.p')).toBe(`resolved ${G} 0.8`);
    expect(await through(withP('g'), x, 'x.p')).toBe('unresolved receiver-unknown 0');
    const unknown: Files = {
      [M]: {
        symbols: 'g().',
        cjs: [{ name: 'export=' }, { name: 'default' }, { name: 'p', local: 'g' }],
      },
    };
    expect(await through(unknown, x, 'x.p')).toBe('unresolved receiver-unknown 0');
  });
});

describe('a named export of a CommonJS file', () => {
  const NAMED: Files = {
    [M]: {
      symbols: 'f(). g().',
      cjs: [
        { name: 'p', local: 'f' },
        { name: 'q', fqn: fqn(M, 'exports.q().') },
        { name: 'r', module: './n', imported: 's' },
        { name: 'two', local: 'f' },
        { name: 'two', local: 'g' },
        { name: 'maybe', local: 'f' },
        { name: 'maybe' },
      ],
    },
    [N]: { symbols: 's().', esm: 's' },
  };
  const WANT = rows(`
p | resolved ${F} 0.8
q | resolved \`${M}\`/exports.q(). 0.8
r | resolved \`${N}\`/s(). 0.8
two | ambiguous ${F} ${G} 0.5
maybe | unresolved no-definition 0
gone | unresolved no-definition 0
`);
  it.each(WANT)('%s, bound by name and read through the module', async (name = '', want = '') => {
    expect(await through(NAMED, named('./m', name, 'y'), 'y')).toBe(want);
    expect(await through(NAMED, whole('./m', 'x'), `x.${name}`)).toBe(want);
    expect(await through(NAMED, named('./m', 'default', 'x'), `x.${name}`)).toBe(want);
  });

  it('passed on by an ES module, by name and by star', async () => {
    const star = { ...named('./m', '*'), reexport: true as const };
    for (const passed of [{ ...named('./m', 'p'), reexport: true as const }, star]) {
      const files: Files = { ...NAMED, [N]: { esm: '', imports: [passed] } };
      expect(await through(files, named('./n', 'p'), 'p')).toBe(`resolved ${F} 0.8`);
    }
  });

  it('a default import that is exports.default is not the module', async () => {
    const files: Files = {
      [M]: {
        symbols: 'f(). g().',
        cjs: [
          { name: 'default', local: 'f' },
          { name: 'p', local: 'g' },
        ],
      },
    };
    expect(await through(files, named('./m', 'default', 'x'), 'x.p')).toBe(
      'unresolved receiver-unknown 0',
    );
  });

  it('a default import of an ES module is not the module', async () => {
    const files: Files = { [M]: { symbols: 'f(). default().', esm: 'f default' } };
    expect(await through(files, named('./m', 'default', 'x'), 'x.f')).toBe(
      'unresolved receiver-unknown 0',
    );
  });
});

describe('a name stored on what module.exports is', () => {
  const on = (spec: FileSpec, more: Files = {}): Files => ({ [M]: spec, ...more });
  const P = `\`${M}\`/f.p().`;

  it.each(WHOLE)('%s: x.p()', async (_how, binding) => {
    const files = on({
      symbols: 'f().',
      cjs: [{ name: 'export=', local: 'f' }],
      members: ['f(). own p -> f.p().', 'f(). q -> f.prototype.q().'],
    });
    expect(await through(files, binding, 'x.p')).toBe(`resolved ${P} 0.8`);
    // A prototype's function is not the function's own.
    expect(await through(files, binding, 'x.q')).toMatch(/^unresolved /);
    const beside = on({
      symbols: 'f().',
      cjs: [{ name: 'export=', local: 'f' }],
      members: ['f(). p -> f.prototype.p().', 'f(). own p -> f.p().'],
    });
    expect(await through(beside, binding, 'x.p')).toBe(`resolved ${P} 0.8`);
  });

  it.each([
    [
      'a class: its static method, not an instance one',
      on({
        symbols: 'C#',
        cjs: [{ name: 'export=', local: 'C' }],
        members: ['C# own p -> C#p().', 'C# q -> C#q().'],
      }),
      `resolved \`${M}\`/C#p(). 0.8`,
    ],
    [
      'the variable the statement also declares',
      on({
        symbols: 'make.',
        cjs: [{ name: 'export=', local: 'make', fqn: fqn(M, 'module.exports().') }],
        members: ['make. own p -> make.p().'],
      }),
      `resolved \`${M}\`/make.p(). 0.8`,
    ],
    [
      'another module, passed on',
      on(
        { cjs: [{ name: 'export=', module: './n' }] },
        { [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] } },
      ),
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'the name the file stores itself, before the one the module it passes on has',
      on(
        {
          symbols: 'g().',
          cjs: [
            { name: 'export=', module: './n' },
            { name: 'p', local: 'g' },
          ],
        },
        { [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] } },
      ),
      `resolved ${G} 0.8`,
    ],
    [
      'a key that is a name required by name',
      on(
        { imports: [named('./n', 's', 'q')], cjs: [{ name: 'p', local: 'q' }] },
        { [N]: { symbols: 'f().', cjs: [{ name: 's', local: 'f' }] } },
      ),
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'a module it requires',
      on(
        { imports: [whole('./n', 'n')], cjs: [{ name: 'export=', local: 'n' }] },
        { [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] } },
      ),
      `resolved \`${N}\`/f(). 0.8`,
    ],
    [
      'either of two modules, each with the name',
      on(
        {
          cjs: [
            { name: 'export=', module: './n' },
            { name: 'export=', module: './o' },
          ],
        },
        {
          [N]: { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] },
          'src/o.js': { symbols: 'f().', cjs: [{ name: 'p', local: 'f' }] },
        },
      ),
      `ambiguous \`${N}\`/f(). \`src/o.js\`/f(). 0.5`,
    ],
  ])('%s', async (_what, files, want) => {
    expect(await through(files, whole('./m', 'x'), 'x.p')).toBe(want);
    expect(await through(files, named('./m', 'p'), 'p')).toBe(want);
  });

  it('a name of another module, required by name: that name tells nothing of its own', async () => {
    const files = on(
      { imports: [named('./n', 'n', 'h')], cjs: [{ name: 'export=', local: 'h' }] },
      {
        [N]: {
          symbols: 'n().',
          cjs: [
            { name: 'n', local: 'n' },
            { name: 'p', local: 'n' },
          ],
        },
      },
    );
    expect(await through(files, whole('./m', 'x'), 'x.p')).toBe('unresolved no-definition 0');
  });

  it.each([
    ['an unknown value', [{ name: 'export=' }]],
    ['one name of another module', [{ name: 'export=', module: './n', imported: 'n' }]],
    ['a function that stores none', [{ name: 'export=', local: 'f' }]],
    ['two values, one of them unknown', [{ name: 'export=', module: './n' }, { name: 'export=' }]],
  ])('%s: no target', async (_what, cjs) => {
    const files = on(
      { symbols: 'f().', cjs },
      {
        [N]: {
          symbols: 'n().',
          cjs: [
            { name: 'n', local: 'n' },
            { name: 'p', local: 'n' },
          ],
        },
      },
    );
    expect(await through(files, whole('./m', 'x'), 'x.p')).toMatch(
      /^unresolved (?:no-definition|receiver-unknown) 0$/,
    );
  });
});
