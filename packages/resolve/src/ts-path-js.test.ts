// Sprint 9J (loose JavaScript, controller decision 407). Every expected value comes from the 9J
// acceptance criteria (reports/9J-gherkin.md) and ts-path.ts's class doc, never from running the code.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  ModuleQuestion,
  RefSite,
  Resolution,
} from './contract';
import { TsPathResolver } from './ts-path';
import type {
  PackageJsonFields,
  PackageLink,
  TsConfigSettings,
  TsConfigUnknown,
  TsProjectConfig,
} from './ts-project';

interface FileSpec {
  readonly defs?: string;
  readonly types?: string;
  readonly exports?: string;
  readonly incomplete?: true;
  readonly imports?: readonly ImportBindingRef[];
}

type Files = Readonly<Record<string, FileSpec>>;

const imp = (module: string, imported: string, local = imported): ImportBindingRef => ({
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

const fqn = (file: string, name: string): string => `\`${file}\`/${name}.`;

function definersOf(spec: FileSpec | undefined, field: 'defs' | 'types'): Map<string, true> {
  const out = new Map<string, true>();
  for (const token of (spec?.[field] ?? '').split(' ').filter(Boolean)) out.set(token, true);
  return out;
}

function tableOf(spec: FileSpec | undefined) {
  if (spec?.exports === undefined) return undefined;
  const entries = spec.exports
    .split(' ')
    .filter(Boolean)
    .map((token) => ({ name: token, local: token }));
  return { entries, complete: spec.incomplete !== true };
}

function fqnsOf(files: Files, file: string, name: string): string[] {
  return [
    ...(definersOf(files[file], 'defs').has(name) ? [fqn(file, name)] : []),
    ...(definersOf(files[file], 'types').has(name) ? [`\`${file}\`/${name}#`] : []),
  ];
}

function lookup(files: Files): DefinitionLookup {
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqnsOf(files, file, name)[0],
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => files[file]?.imports ?? [],
    dunderAll: () => undefined,
    moduleExports: (file) => tableOf(files[file]),
    definerExported: (file, name) =>
      definersOf(files[file], 'defs').has(name) || definersOf(files[file], 'types').has(name)
        ? true
        : undefined,
    symbolsNamed: (file, name) => fqnsOf(files, file, name),
  };
}

function importSite(file: string, binding: ImportBindingRef, n = 0): RefSite {
  const nodeId = `file:${file}:IMPORT:$root:${String(n)}`;
  return {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(file),
    kind: 'import',
    scope: '$root',
    position: { row: n, column: 9 },
    nameParts: [binding.imported ?? binding.module],
    importBinding: binding,
  };
}

function site(
  file: string,
  kind: 'call' | 'base' | 'receiver' | 'receiver-type',
  dotted: string,
  n: number,
): RefSite {
  const nodeId =
    kind === 'base'
      ? `file:${file}:TYPE_DECL:C${String(n)}`
      : `file:${file}:CALL:main:${String(n)}`;
  return {
    id: kind === 'base' ? `${nodeId}#base0` : nodeId,
    nodeId,
    filePath: wsPath(file),
    kind,
    scope: '$root',
    position: { row: n, column: 2 },
    nameParts: dotted === '' ? [] : dotted.split('.'),
  };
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
const ok = (file: string, name: string): string => `resolved - ${fqn(file, name)} ${file} 0.6 -`;
const no = (reason: string, module?: string): string =>
  `unresolved ${reason} - - 0 ${module ?? '-'}`;
const EXT = 'external - - - 0.6 -';
const BUILTIN = 'external builtin - - 0.6 -';
const BARE = no('no-resolver');
const X: FileSpec = { defs: 'x', exports: 'x' };

const indexed = (paths: string): Files =>
  Object.fromEntries(
    paths
      .split(' ')
      .filter(Boolean)
      .map((p) => [p, X]),
  );

async function lines(
  files: Files,
  from: string,
  refs: readonly RefSite[],
  config?: TsProjectConfig,
): Promise<string[]> {
  const resolver = new TsPathResolver(config === undefined ? {} : { tsProject: config });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  return (await resolver.resolve(wsPath(from), refs)).resolutions.map(line);
}

async function asked(
  files: Files,
  from: string,
  binding: ImportBindingRef,
  config?: TsProjectConfig,
): Promise<string> {
  return (await lines(files, from, [importSite(from, binding)], config)).join(' | ');
}

async function moduleLine(from: string, specifier: string, paths: string): Promise<string> {
  return asked({ [from]: {}, ...indexed(paths) }, from, imp(specifier, 'x'));
}

const SOLUTION: TsConfigUnknown = {
  kind: 'unknown',
  reason: 'tsconfig.json: governs no file (files and include empty)',
  governsNoFile: true,
};
const UNREAD: TsConfigUnknown = { kind: 'unknown', reason: 'unread' };
const PLAIN: TsConfigSettings = { kind: 'tsconfig' };
const pkg = (fields: Omit<PackageJsonFields, 'kind'> = {}): PackageJsonFields => ({
  kind: 'package',
  ...fields,
});
const atPaths = (base: string): TsConfigSettings => ({
  kind: 'tsconfig',
  paths: { base, entries: [{ pattern: '@/*', substitutions: ['./src/*'] }] },
});
const atBase = (baseUrl: string): TsConfigSettings => ({ kind: 'tsconfig', baseUrl });

interface ProjectSpec {
  readonly ts?: Readonly<Record<string, TsConfigSettings | TsConfigUnknown>>;
  readonly js?: Readonly<Record<string, TsConfigSettings | TsConfigUnknown>>;
  readonly packages?: Readonly<Record<string, PackageJsonFields | TsConfigUnknown>>;
  readonly workspace?: Readonly<Record<string, string>>;
  readonly isolated?: readonly string[];
}

const project = (spec: ProjectSpec = {}): TsProjectConfig => ({
  tsconfigs: new Map(Object.entries(spec.ts ?? {})),
  packageJsons: new Map(Object.entries(spec.packages ?? { '': pkg() })),
  workspacePackages: new Map(Object.entries(spec.workspace ?? {})),
  ...(spec.js === undefined ? {} : { jsconfigs: new Map(Object.entries(spec.js)) }),
  ...(spec.isolated === undefined ? {} : { isolated: new Set(spec.isolated) }),
});

const P: Readonly<Record<string, TsProjectConfig>> = {
  solution: project({ ts: { '': SOLUTION } }),
  none: project(),
  plain: project({ ts: { lib: PLAIN } }),
  paths: project({ ts: { app: atPaths('app') } }),
  base: project({ ts: { app: atBase('app/src') } }),
  unread: project({ ts: { app: UNREAD } }),
  jsnear: project({ ts: { '': PLAIN }, js: { web: atBase('web/src') } }),
  both: project({ ts: { pkg: PLAIN }, js: { pkg: atBase('pkg/src') } }),
  jsonly: project({ js: { app: atBase('app/src') } }),
  hash: project({ packages: { '': pkg({ imports: { '#x': './src/x.ts' } }) } }),
  self: project({
    packages: { '': pkg(), app: pkg({ name: 'app', exports: { '.': './lib.ts' } }) },
  }),
  ws: project({
    packages: { '': pkg(), 'pkgs/ds': pkg({ name: 'ds' }) },
    workspace: { ds: 'pkgs/ds' },
  }),
  iso: project({
    packages: {
      '': pkg(),
      'apps/web': pkg({
        links: new Map<string, PackageLink>([['lib', { kind: 'workspace', dir: 'tools/lib' }]]),
      }),
      'tools/lib': pkg({ name: 'lib' }),
    },
    isolated: ['', 'apps/web'],
  }),
  // r2-7: a packageJsons directory with a node_modules segment, so OUTSIDE fails for every name.
  walked: project({
    packages: { '': pkg(), 'node_modules/react': pkg({ name: 'react' }) },
  }),
};

const FILESET: Readonly<Record<string, Files>> = {
  none: {},
  hash: { 'src/x.ts': X },
  self: { 'app/lib.ts': X },
  ws: { 'pkgs/ds/index.ts': X },
  iso: { 'tools/lib/index.ts': X },
};

const rows = (text: string): string[][] =>
  text
    .trim()
    .split('\n')
    .map((lineText) => lineText.split('|').map((cell) => cell.trim()));

const moduleWant = (code: string): string =>
  code === 'module-not-found' ? no('module-not-found') : ok(code, 'x');
function answerWant(code: string): string {
  if (code === 'builtin') return BUILTIN;
  if (code === 'external') return EXT;
  if (code === 'bare') return BARE;
  return ok(code, 'x');
}

describe('J1: ts-path looks at a JavaScript file (decision 407)', () => {
  it('capabilities.extensions are .ts .tsx .mts .cts .js .jsx .mjs .cjs', () => {
    expect(new TsPathResolver().capabilities.extensions).toEqual([
      '.ts',
      '.tsx',
      '.mts',
      '.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
    ]);
  });

  it.each(
    rows(`
.js | src/main.js
.jsx | src/main.jsx
.mjs | src/main.mjs
.cjs | src/main.cjs
`),
  )('%s: ./a.js exporting x resolves', async (_ext = '', from = '') => {
    expect(await moduleLine(from, './a.js', 'src/a.js')).toBe(ok('src/a.js', 'x'));
  });

  it.each(
    rows(`
.py | src/main.py
.ts.bak | src/main.ts.bak
no extension | src/main
`),
  )('%s stays no-resolver', async (_what = '', from = '') => {
    expect(await moduleLine(from, './a', 'src/a.ts')).toBe(BARE);
  });

  // r2-1: an extension J3 also declines (./a) does not show the file was never looked at.
  // ./a.js would resolve, and a call of the file's own f would be its own definer, if it were.
  it.each(
    rows(`
.js.bak | src/main.js.bak
.json | src/main.json
`),
  )(
    '%s imports ./a.js and calls its own definer: both no-resolver',
    async (_what = '', from = '') => {
      const refs = [importSite(from, imp('./a.js', 'x'), 0), site(from, 'call', 'f', 1)];
      expect(await lines({ [from]: { defs: 'f' }, 'src/a.js': X }, from, refs)).toEqual([
        BARE,
        BARE,
      ]);
    },
  );

  it('an import, a call and a base are answered; a receiver and a receiver-type stay no-resolver', async () => {
    const from = 'src/a.mjs';
    const refs = [
      importSite(from, imp('./a.js', 'x'), 0),
      site(from, 'call', 'g', 1),
      site(from, 'base', 'C', 2),
      site(from, 'receiver', 'f', 3),
      site(from, 'receiver-type', 'f', 4),
    ];
    expect(await lines({ [from]: { defs: 'f' }, 'src/a.js': X }, from, refs)).toEqual([
      ok('src/a.js', 'x'),
      no('no-definition'),
      no('no-definition'),
      BARE,
      BARE,
    ]);
  });
});

describe('J2: a relative specifier with a code extension (decision 407)', () => {
  /** importer | specifier | indexed files (each exports x) | module, or module-not-found. */
  const J2 = rows(`
db.js beside the importer | src/main.mjs | ./database/db.js | src/database/db.js | src/database/db.js
routes.mjs | src/main.mjs | ./api/routes.mjs | src/api/routes.mjs | src/api/routes.mjs
a .cjs one directory up | src/a.mjs | ../services/item_service.cjs | services/item_service.cjs | services/item_service.cjs
a declaration twin wins | src/a.mjs | ./c.mjs | src/c.mjs src/c.d.mts | src/c.d.mts
a TypeScript twin wins | src/a.mjs | ./t.js | src/t.js src/t.ts | src/t.ts
.js then .jsx finds the .jsx | src/a.mjs | ./d.js | src/d.jsx | src/d.jsx
nothing indexed | src/a.mjs | ./gone.js | | module-not-found
.js is tried before .jsx | src/a.mjs | ./a.js | src/a.js src/a.jsx | src/a.js
.jsx is tried before .js | src/a.mjs | ./p.jsx | src/p.jsx src/p.js | src/p.jsx
.jsx falls through to .js | src/a.mjs | ./q.jsx | src/q.js | src/q.js
.mjs tries .mjs only | src/a.mjs | ./r.mjs | src/r.js | module-not-found
.cjs tries .cjs only | src/a.mjs | ./s.cjs | src/s.js | module-not-found
a .ts specifier finds .js | src/a.mjs | ./u.ts | src/u.js | src/u.js
a .mts specifier finds .mjs | src/a.mjs | ./w.mts | src/w.mjs | src/w.mjs
a .cts specifier finds .cjs | src/a.mjs | ./y.cts | src/y.cjs | src/y.cjs
a .tsx specifier finds .jsx before .js | src/a.mjs | ./z.tsx | src/z.jsx src/z.js | src/z.jsx
a .d.ts specifier finds .js | src/a.mjs | ./n.d.ts | src/n.js | src/n.js
a TypeScript importer takes no JavaScript pass | src/t.ts | ./d.js | src/d.jsx | module-not-found
`);
  it.each(J2)('%s', async (_what = '', from = '', specifier = '', paths = '', want = '') => {
    expect(await moduleLine(from, specifier, paths)).toBe(moduleWant(want));
  });
});

describe('J3: a relative specifier without a code extension declines (decision 407)', () => {
  /** Each indexed file is one a CommonJS search would find, and a TypeScript twin where one exists. */
  const J3 = rows(`
no extension | ./b | src/b.js src/b.ts
a directory | ./dir | src/dir/index.js src/dir/index.ts
dot | . | src/index.js src/index.ts
dot dot | .. | index.js index.ts
a trailing slash | ./x/ | src/x/index.js src/x/index.ts
another extension | ./jquery.min | src/jquery.min.js src/jquery.min.ts
json | ../defaults.json | defaults.json
css | ./x.css | src/x.css
`);
  it.each(J3)(
    '%s from a JavaScript file is no-resolver, with no module',
    async (_what = '', specifier = '', paths = '') => {
      expect(await moduleLine('src/a.js', specifier, paths)).toBe(BARE);
    },
  );

  // r2-2: the same decline from .cjs and .mjs, not only from a .js importer.
  it.each(
    rows(`
./b from .cjs | src/a.cjs | ./b | src/b.js src/b.ts
./b from .mjs | src/a.mjs | ./b | src/b.js src/b.ts
./dir from .cjs | src/a.cjs | ./dir | src/dir/index.js src/dir/index.ts
./dir from .mjs | src/a.mjs | ./dir | src/dir/index.js src/dir/index.ts
`),
  )(
    '%s is no-resolver, with no module',
    async (_what = '', from = '', specifier = '', paths = '') => {
      expect(await moduleLine(from, specifier, paths)).toBe(BARE);
    },
  );

  it('the same ./b from a TypeScript importer still resolves b.ts', async () => {
    expect(await moduleLine('src/main.ts', './b', 'src/b.ts')).toBe(ok('src/b.ts', 'x'));
  });
});

describe('J4 and J5: the implicit project, and what it declines (decision 407)', () => {
  /** from | specifier | project | files | answer. A JavaScript file reads jsconfigs; a TypeScript file does not. */
  const SPEC = rows(`
solution-style root | tools/x.mjs | node:fs | solution | none | builtin
no governing config | scripts/a.mjs | fs | none | none | builtin
known, neither paths nor baseUrl | lib/s.mjs | node:path | plain | none | builtin
jsconfig baseUrl, nearer than a tsconfig | web/src/a.js | components/Button | jsnear | none | bare
paths: node:fs | app/x.js | node:fs | paths | none | bare
paths: an npm name | app/x.js | react | paths | none | bare
baseUrl: node:fs | app/x.js | node:fs | base | none | bare
baseUrl: an npm name | app/x.js | react | base | none | bare
unknown, not governsNoFile | app/x.js | node:fs | unread | none | bare
TypeScript under governsNoFile stays rule 1 | tools/x.ts | node:fs | solution | none | bare
TypeScript reads no jsconfig | app/x.ts | react | jsonly | none | external
tsconfig in the same directory wins over jsconfig | pkg/a.js | react | both | none | external
node: | src/a.mjs | node:fs | none | none | builtin
a bare built-in | src/a.mjs | fs | none | none | builtin
an npm name | src/a.mjs | react | none | none | external
a # import from JavaScript | src/a.js | #x | hash | hash | bare
a # import from TypeScript | src/a.ts | #x | hash | hash | src/x.ts
the scope's own name from JavaScript | app/src/a.js | app | self | self | bare
the scope's own name from TypeScript | app/src/a.ts | app | self | self | app/lib.ts
a workspace package from JavaScript | src/a.js | ds | ws | ws | bare
a workspace package from TypeScript | src/a.ts | ds | ws | ws | pkgs/ds/index.ts
an isolated workspace link from JavaScript | apps/web/src/a.js | lib | iso | iso | bare
an isolated workspace link from TypeScript | apps/web/src/a.ts | lib | iso | iso | tools/lib/index.ts
`);
  it.each(SPEC)(
    '%s',
    async (_what = '', from = '', specifier = '', which = '', files = '', want = '') => {
      const config = P[which];
      const set = FILESET[files];
      if (config === undefined || set === undefined) throw new Error(`bad row ${which} ${files}`);
      const got = await asked({ [from]: {}, ...set }, from, imp(specifier, 'x'), config);
      expect(got).toBe(answerWant(want));
    },
  );

  // r2-5: paths and an unknown G make only a non-relative specifier BARE. ./a.js still resolves.
  it.each(
    rows(`
paths | paths
unknown G | unread
`),
  )('%s: ./a.js from app/x.js resolves app/a.js', async (_what = '', which = '') => {
    const config = P[which];
    if (config === undefined) throw new Error(`bad row ${which}`);
    expect(
      await asked({ 'app/x.js': {}, 'app/a.js': X }, 'app/x.js', imp('./a.js', 'x'), config),
    ).toBe(ok('app/a.js', 'x'));
  });

  // r2-2: #x and a workspace package decline from .cjs and .mjs, not only from a .js importer.
  it.each(
    rows(`
#x from .cjs | src/a.cjs | #x | hash | hash
#x from .mjs | src/a.mjs | #x | hash | hash
ds from .cjs | src/a.cjs | ds | ws | ws
ds from .mjs | src/a.mjs | ds | ws | ws
`),
  )('%s is no-resolver', async (_what = '', from = '', specifier = '', which = '', files = '') => {
    const config = P[which];
    const set = FILESET[files];
    if (config === undefined || set === undefined) throw new Error(`bad row ${which} ${files}`);
    expect(await asked({ [from]: {}, ...set }, from, imp(specifier, 'x'), config)).toBe(BARE);
  });

  // r2-7: OUTSIDE fails (ts-path.ts: no packageJsons directory has a node_modules segment), so
  // rule 7 (fs) and rule 8 (react) are both BARE from a JavaScript file in the implicit project.
  it.each(
    rows(`
an npm name | react
a bare built-in | fs
`),
  )('OUTSIDE fails: %s is no-resolver', async (_what = '', specifier = '') => {
    const config = P['walked'];
    if (config === undefined) throw new Error('bad project');
    expect(await asked({ 'src/a.mjs': {} }, 'src/a.mjs', imp(specifier, 'x'), config)).toBe(BARE);
  });
});

describe('J6: names, calls and bases of a JavaScript module (decision 407)', () => {
  const named: Files = {
    'src/b.mjs': { defs: 'x', exports: 'x' },
    'src/item.cjs': { exports: '', incomplete: true },
  };
  const NAMES: readonly [string, ImportBindingRef, string][] = [
    ['an exported name', imp('./b.mjs', 'x'), ok('src/b.mjs', 'x')],
    ['a whole-module binding', whole('./b.mjs', 'ns'), no('module-binding', 'src/b.mjs')],
    [
      'a named import of CommonJS',
      imp('./item.cjs', 'ItemService'),
      no('no-definition', 'src/item.cjs'),
    ],
    [
      'a default import of CommonJS',
      imp('./item.cjs', 'default', 'service'),
      no('no-definition', 'src/item.cjs'),
    ],
  ];
  it.each(NAMES)('%s', async (_what = '', binding = imp('./b.mjs', 'x'), want = '') => {
    expect(await asked(named, 'src/a.mjs', binding)).toBe(want);
  });

  /** file | defs (#name is a type) | exports (-, empty, incomplete, or text) | imports | kind | name | answer. */
  const CALLS = rows(`
own definer | src/m.mjs | main | main | - | call | main | here
named import | src/m.mjs | - | - | named:x:./b.mjs | call | x | via-x
namespace member | src/m.mjs | - | - | whole:ns:./b.mjs | call | ns.f | via-f
an ES global | src/m.mjs | - | - | named:x:./b.mjs | call | parseInt | builtin
classic, empty table | src/a.js | f | empty | - | call | f | no-definition
classic, no table | src/a.js | f | - | - | call | f | no-definition
classic jsx | src/a.jsx | f | empty | - | call | f | no-definition
classic base | src/a.js | #C | empty | - | base | C | no-definition
classic, an ES global | src/a.js | f | empty | - | call | parseInt | builtin
.mjs is never classic | src/a.mjs | f | - | - | call | f | here
.cjs is never classic | src/a.cjs | f | empty | - | call | f | here
an export entry | src/a.js | f | f | - | call | f | here
an import binding | src/a.js | f | empty | named:z:./b.mjs | call | f | here
an incomplete table | src/a.js | f | incomplete | - | call | f | here
an export of another definer | src/a.js | f g | g | - | call | f | here
classic own parseInt | src/a.js | parseInt | empty | - | call | parseInt | no-definition
classic own Map | src/a.js | #Map | empty | - | base | Map | no-definition
`);
  // r2-3: "an export of another definer": a complete table naming g, while the call is f.
  // r2-4: "classic own parseInt" and "classic own Map": the own-definer branch answers before
  // the ES-global one, and Q4 turns it into no-definition.
  it.each(CALLS)(
    '%s',
    async (
      _what = '',
      file = '',
      defs = '',
      exportsCell = '',
      importsCell = '',
      kind = '',
      name = '',
      want = '',
    ) => {
      expect(await callLine(file, defs, exportsCell, importsCell, kind, name)).toBe(
        callWant(file, name, want),
      );
    },
  );
});

describe('J1: loads() from a JavaScript importer (decision 407)', () => {
  const LOADS = rows(`
a code extension | a.mjs | ./util.js | util.js | util.js
no extension | a.mjs | ./util | util.js util.ts | -
a built-in | a.mjs | node:fs | util.js | -
a declaration twin | a.mjs | ./c.mjs | c.d.mts c.mjs | c.d.mts
`);
  it.each(LOADS)('%s', async (_what = '', from = '', specifier = '', paths = '', want = '') => {
    expect(await loadsAnswer(from, specifier, paths)).toEqual(want === '-' ? [] : [want]);
  });
});

function defSpec(cell: string): Pick<FileSpec, 'defs' | 'types'> {
  if (cell === '-') return {};
  const defs: string[] = [];
  const types: string[] = [];
  for (const token of cell.split(' ').filter(Boolean)) {
    if (token.startsWith('#')) types.push(token.slice(1));
    else defs.push(token);
  }
  return {
    ...(defs.length === 0 ? {} : { defs: defs.join(' ') }),
    ...(types.length === 0 ? {} : { types: types.join(' ') }),
  };
}

function exportSpec(cell: string): Pick<FileSpec, 'exports' | 'incomplete'> {
  if (cell === '-') return {};
  if (cell === 'incomplete') return { exports: '', incomplete: true };
  if (cell === 'empty') return { exports: '' };
  return { exports: cell };
}

function importSpec(cell: string): readonly ImportBindingRef[] | undefined {
  if (cell === '-') return undefined;
  const [kind, local, module] = cell.split(':');
  if (local === undefined || module === undefined) throw new Error(`bad import ${cell}`);
  return kind === 'whole' ? [whole(module, local)] : [imp(module, local)];
}

function callWant(file: string, name: string, code: string): string {
  if (code === 'here') return `resolved - \`${file}\`/${name}. ${file} 0.9 -`;
  if (code === 'via-x') return 'resolved - `src/b.mjs`/x. src/b.mjs 0.8 -';
  if (code === 'via-f') return 'resolved - `src/b.mjs`/f. src/b.mjs 0.8 -';
  if (code === 'no-definition') return no('no-definition');
  if (code === 'builtin') return BUILTIN;
  throw new Error(`bad want ${code}`);
}

async function loadsAnswer(
  from: string,
  specifier: string,
  paths: string,
): Promise<readonly string[]> {
  const resolver = new TsPathResolver({ tsProject: project() });
  await resolver.open({ rootPath: '/ws', definitions: lookup(indexed(paths)) });
  const question: ModuleQuestion = { id: 'n', nodeId: 'n', module: specifier, relativeDepth: 0 };
  return (await resolver.loads(wsPath(from), [question])).get('n') ?? [];
}

async function callLine(
  file: string,
  defs: string,
  exportsCell: string,
  importsCell: string,
  kind: string,
  name: string,
): Promise<string> {
  const imports = importSpec(importsCell);
  const spec: FileSpec = {
    ...defSpec(defs),
    ...exportSpec(exportsCell),
    ...(imports === undefined ? {} : { imports }),
  };
  const files: Files = { [file]: spec, 'src/b.mjs': { defs: 'f x', exports: 'f x' } };
  const ref = site(file, kind === 'base' ? 'base' : 'call', name, 0);
  return (await lines(files, file, [ref])).join(' | ');
}
