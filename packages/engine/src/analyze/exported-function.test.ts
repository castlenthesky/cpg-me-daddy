// unused-function's graded mode (loop 14 decisions 655 and 665): an exported function that nothing in the
// workspace uses. Expected values come by hand from exported-function.ts's doc comment. The graphs are built by
// hand, in the shapes the index writes (the last block indexes small workspaces for real). Each case starts from
// a workspace whose function `f` is a finding and changes one thing.
//
// A wrong finding tells a reader to delete code that runs, so most cases here are functions kept.

/* oxlint-disable unicorn/consistent-function-scoping -- each helper stands beside the cases it builds */
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { indexWith } from '../../test/support/indexed';
import { createEngine } from '../engine';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type FileNames, type OutsideNames } from './types';
import { unusedFunctions } from './unused-function';

type Data = Readonly<Record<string, unknown>>;

interface Import {
  readonly from: string;
  /** The files whose module it loads. */
  readonly loads?: readonly string[];
  /** Each name it binds: the other module's name for it, its own, and the SYMBOL it is linked to. */
  readonly binds?: readonly (readonly [name: string, as: string, target?: string])[];
  /** The module of every name with no SYMBOL, when that is known. */
  readonly module?: string;
  /** The resolution status of every name with no SYMBOL. */
  readonly status?: string;
  /** The PACKAGE it reaches. */
  readonly pkg?: string;
  readonly data?: Data;
}

interface Manifest {
  /** `.` or a folder. */
  readonly root: string;
  readonly data: Data;
  /** The packages it requires, and what REQUIRES says of each. */
  readonly requires?: Readonly<Record<string, string>>;
}

interface World {
  /** The file of `f`, and what its FILE says beside its path. */
  readonly home: string;
  readonly file: Data;
  /** What the METHOD says of `f`. */
  readonly method: Data;
  /** Every other file. */
  readonly files: readonly string[];
  readonly manifests: readonly Manifest[];
  readonly imports: readonly Import[];
  readonly more: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };
  readonly outside: OutsideNames | undefined;
}

const fileSymbol = (path: string): string => `\`${path}\`/`;
const isPython = (path: string): boolean => /\.pyi?$/.test(path);

function graphOf(world: World): GraphPayload {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const file = (path: string, data: Data): void => {
    const language = isPython(path) ? 'python' : 'typescript';
    nodes.push(
      { id: `file:${path}`, type: 'FILE', data: { path, language, status: 'ready', ...data } },
      { id: `mod:${path}`, type: 'MODULE', data: { file: path, range: '1:0-99:0' } },
    );
    edges.push({ source: `mod:${path}`, target: fileSymbol(path), type: 'DEFINES' });
  };
  file(world.home, world.file);
  for (const path of world.files) {
    if (/\.(?:py|[jt]sx?)$/.test(path)) file(path, {});
    else nodes.push({ id: `file:${path}`, type: 'FILE', data: { path } });
  }
  const data = { name: 'f', file: world.home, kind: 'function', exported: true, ...world.method };
  nodes.push({ id: 'F', type: 'METHOD', name: 'f', data });
  edges.push({ source: 'F', target: 'f().', type: 'DEFINES' });
  for (const { root, data: said, requires = {} } of world.manifests) {
    const id = `man:${root}:${String(said['ecosystem'])}`;
    nodes.push({ id, type: 'MANIFEST', data: { root, status: 'ready', ...said } });
    if (typeof said['name'] === 'string') {
      edges.push({ source: id, target: `pkg:${said['name']}`, type: 'DECLARES_PACKAGE' });
    }
    for (const [name, link] of Object.entries(requires)) {
      nodes.push({ id: `pkg:${name}`, type: 'PACKAGE', data: { name } });
      edges.push({ source: id, target: `pkg:${name}`, type: 'REQUIRES', data: { link } });
    }
  }
  for (const [i, one] of world.imports.entries()) {
    const id = `imp:${String(i)}`;
    const binds = one.binds ?? [];
    nodes.push({
      id,
      type: 'IMPORT',
      data: {
        file: one.from,
        range: '1:0-1:9',
        is_type_only: false,
        bound_imports: binds.map(([name]) => name),
        bound_names: binds.map(([, as]) => as),
        target_symbol: binds.map(([, , target]) => target ?? ''),
        target_module: binds.map(([, , target]) =>
          target === undefined ? (one.module ?? '') : '',
        ),
        resolution_status: binds.map(([, , target]) =>
          target === undefined ? (one.status ?? 'unresolved') : '',
        ),
        ...one.data,
      },
    });
    for (const path of one.loads ?? []) {
      edges.push({ source: id, target: fileSymbol(path), type: 'LOADS' });
    }
    if (one.pkg !== undefined) {
      edges.push({ source: id, target: `pkg:${one.pkg}`, type: 'IMPORTS_PACKAGE' });
    }
  }
  return { seq: 0, nodes: [...nodes, ...world.more.nodes], edges: [...edges, ...world.more.edges] };
}

const namesOf = (names: readonly string[] = [], modules: readonly string[] = []): FileNames => ({
  names: new Set(names),
  modules: new Set(modules),
});
const NOTHING: OutsideNames = {
  imported: namesOf(),
  unread: namesOf(),
  isComplete: true,
  revision: '',
};
const METHOD = { range: '3:0-5:1', name_range: '3:16-3:17', name_unread: true };
const npm = (root: string, data: Data, requires?: Manifest['requires']): Manifest => ({
  root,
  data: { ecosystem: 'npm', ...data },
  ...(requires && { requires }),
});
const pypi = (root: string, data: Data): Manifest => ({
  root,
  data: { ecosystem: 'pypi', ...data },
});
/** `import { g } from` the file of `f`: it loads the file, and says nothing of `f`. */
const loading = (from: string, home: string): Import => ({
  from,
  loads: [home],
  binds: [['g', 'g', 'g().']],
});

/** A private program: package.json starts src/main.ts, which uses another function of src/a.ts. */
const TS: World = {
  home: 'src/a.ts',
  file: {},
  method: METHOD,
  files: ['src/main.ts', 'src/index.ts', 'src/other.ts'],
  manifests: [npm('.', { name: 'app', private: true, entries: ['src/main.ts'] })],
  imports: [loading('src/main.ts', 'src/a.ts')],
  more: { nodes: [], edges: [] },
  outside: NOTHING,
};
/** A published Python project, and a script of its repository that no install ships. */
const PY: World = {
  ...TS,
  home: 'scripts/a.py',
  files: ['tool/__init__.py', 'scripts/run.py'],
  manifests: [pypi('.', { name: 'tool' })],
  imports: [loading('scripts/run.py', 'scripts/a.py')],
};

const ON: AnalyzeConfig = {
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'unused-function': { enabled: true, severity: 'info', exported: true },
  },
};
const WHY = 'exported but unused in this workspace: nothing imports ';
const LONE = `${WHY}f, and no package entry point re-exports it`;

/** The messages of the findings, or the reasons the functions are counted under. */
function judge(payload: GraphPayload, outside: OutsideNames | undefined): string[] {
  const { findings, skipped } = unusedFunctions(payload, ON, outside);
  const kept = Object.entries(skipped.METHOD ?? {}).map(([key, n]) => `${key} ${String(n)}`);
  return [...findings.map((f) => f.message), ...kept];
}
const said = (world: World): string => judge(graphOf(world), world.outside).join();
const FOUND = LONE;
const kept = (reason: string): string => `exported-${reason} 1`;

type Case = [what: string, change: Partial<World>, want: string];
const inTs = (cases: Case[]) =>
  it.each(cases)('%s', (_what, change, want) => {
    expect(said({ ...TS, ...change })).toBe(want);
  });
const inPy = (cases: Case[]) =>
  it.each(cases)('%s', (_what, change, want) => {
    expect(said({ ...PY, ...change })).toBe(want);
  });

/** `TS` in a published package with these entries, whose src/index.ts holds these re-exports. */
const published = (entries: readonly string[], ...imports: Import[]): Partial<World> => ({
  manifests: [npm('.', { name: 'lib', entries })],
  imports: [...TS.imports, ...imports],
});
const hands = (
  from: string,
  binds: NonNullable<Import['binds']>,
  more: Partial<Import> = {},
): Import => ({ from, loads: ['src/a.ts'], binds, ...more, data: { is_reexport: true } });
const STAR = hands('src/index.ts', [['*', '*']], { module: 'src/a.ts' });

describe('exported and unused: the finding', () => {
  it('at the name, on the METHOD, with the severity of the config, in words', () => {
    const { findings, skipped } = unusedFunctions(
      graphOf(TS),
      {
        rules: {
          ...ON.rules,
          'unused-function': { enabled: true, severity: 'warning', exported: true },
        },
      },
      NOTHING,
    );
    expect(findings).toStrictEqual([
      {
        ruleId: 'unused-function',
        severity: 'warning',
        message: LONE,
        file: 'src/a.ts',
        range: { startRow: 2, startColumn: 16, endRow: 2, endColumn: 17 },
        nodeIds: ['F'],
      },
    ]);
    expect(skipped).toStrictEqual({});
  });

  it('in a Python project', () => {
    expect(said(PY)).toBe(LONE);
  });

  it('one that a private package offers to the others: says so, and which', () => {
    const files = [...TS.files, 'apps/web/page.ts'];
    const imports = [...TS.imports, { from: 'apps/web/page.ts', pkg: '@in/ui' }];
    const manifests = [
      npm('.', { name: '@in/ui', private: true, entries: ['./src/a.ts'] }),
      npm('apps/web', { name: 'web', private: true, entries: ['page.ts'] }),
    ];
    expect(said({ ...TS, files, imports, manifests })).toBe(
      `${WHY}f, and the package that offers it, @in/ui, is private`,
    );
  });

  it('with the mode off, each is counted as before, whatever the graph says of it', () => {
    const rules = {
      ...ON.rules,
      'unused-function': { enabled: true, severity: 'info', exported: false },
    } as const;
    for (const world of [TS, PY, { ...TS, manifests: [] }]) {
      expect(unusedFunctions(graphOf(world), { rules }, NOTHING)).toEqual({
        findings: [],
        skipped: { METHOD: { exported: 1 } },
      });
    }
  });

  it('one that is called or read as a value is neither found nor counted', () => {
    for (const type of ['CALLS', 'REFERENCES']) {
      const edges = [{ source: 'mod:src/main.ts', target: 'f().', type }];
      expect(said({ ...TS, more: { nodes: [], edges } })).toBe('');
    }
  });

  it('each of several is judged for itself', () => {
    const nodes = ['h', 'k'].map((name, i) => {
      const line = String(10 + i);
      const range = { range: `${line}:0-${line}:30`, name_range: `${line}:16-${line}:17` };
      const data = {
        ...METHOD,
        name,
        file: 'src/a.ts',
        kind: 'function',
        exported: true,
        ...range,
      };
      return { id: name, type: 'METHOD', name, data };
    });
    const edges = ['h', 'k'].map((name) => ({
      source: name,
      target: `${name}().`,
      type: 'DEFINES',
    }));
    const imports: Import[] = [...TS.imports, { from: 'src/main.ts', binds: [['h', 'h', 'h().']] }];
    expect(judge(graphOf({ ...TS, more: { nodes, edges }, imports }), NOTHING)).toEqual([
      LONE,
      `${WHY}k, and no package entry point re-exports it`,
      kept('imported'),
    ]);
  });
});

describe('exported and unused: the order of the reasons', () => {
  it('the first that holds is counted', () => {
    let world: World = {
      ...PY,
      home: 'tool/a.py',
      file: { syntax_error: '9:0' },
      method: { range: '2:0-5:1', name_range: '3:4-3:5' },
      manifests: [pypi('.', { entries: ['tool.a:f'] })],
      imports: [{ from: 'tool/b.py', binds: [['f', 'f', 'f().']] }],
      files: ['tool/__init__.py', 'tool/b.py'],
      more: {
        nodes: [{ id: 'C', type: 'CALL', data: { file: 'tool/b.py', callee_name: 'f' } }],
        edges: [],
      },
      outside: { ...NOTHING, imported: namesOf(['f']), unread: namesOf(['f']) },
    };
    const reasons: string[] = [];
    const next = (change: Partial<World>): void => {
      world = { ...world, ...change };
      reasons.push(said(world));
    };
    next({});
    next({ imports: [] });
    next({ manifests: [pypi('.', { name: 'tool', entries: ['_tool.a:f'] })] });
    next({ home: '_tool/a.py' });
    next({ manifests: [pypi('.', { name: 'tool' })] });
    next({
      imports: [
        { from: 'tool/b.py', loads: ['_tool/a.py'], binds: [['', 'a', fileSymbol('_tool/a.py')]] },
      ],
    });
    next({ file: {} });
    next({ outside: { ...NOTHING, imported: namesOf(['f']) } });
    next({ method: { range: '3:0-5:1', name_range: '3:4-3:5' } });
    next({ method: { range: '3:0-5:1', name_range: '3:4-3:5', name_unread: true } });
    next({ more: { nodes: [], edges: [] } });
    next({ imports: [loading('tool/b.py', '_tool/a.py')] });
    next({ outside: NOTHING });
    expect(reasons).toEqual([
      ...['imported', 'no-manifest', 'package-api', 'package-entry', 'module-not-loaded'].map(kept),
      ...['unread-file', 'unread-file', 'decorated', 'name-read', 'name-read-elsewhere'].map(kept),
      ...['module-taken', 'test-only'].map(kept),
      LONE,
    ]);
  });

  it('for npm: an entry before a package that cannot be told, and a framework before a file not read', () => {
    const home = 'app/page.tsx';
    const imports = [loading('src/main.ts', home)];
    const manifest = (entries: string[]) =>
      npm('.', { name: 'web', entries }, { next: 'external' });
    const file = { status: 'stale' };
    const world: World = {
      ...TS,
      home,
      imports,
      file,
      manifests: [manifest(['app/page.tsx', 'gone.js'])],
    };
    expect(said(world)).toBe(kept('package-api'));
    expect(said({ ...world, manifests: [manifest(['gone.js'])] })).toBe(kept('no-manifest'));
    expect(said({ ...world, manifests: [manifest(['src/main.ts'])] })).toBe(kept('framework-file'));
    expect(
      said({ ...world, manifests: [npm('.', { name: 'web', entries: ['src/main.ts'] })] }),
    ).toBe(kept('unread-file'));
  });
});

describe('exported-imported', () => {
  const by = (from: string, data: Data = {}): Partial<World> => ({
    imports: [
      ...TS.imports,
      {
        from,
        binds: [
          ['x', 'x', 'x().'],
          ['f', 'h', 'f().'],
        ],
        data,
      },
    ],
  });
  inTs([
    ['an import in another file binds it, under any name', by('src/main.ts'), kept('imported')],
    ['one of a type does too', by('src/main.ts', { is_type_only: true }), kept('imported')],
    ['a re-export does not', by('src/index.ts', { is_reexport: true }), FOUND],
    ['one in its own file does not', by('src/a.ts'), FOUND],
  ]);
});

describe('exported-no-manifest', () => {
  const inner = (data: Data): Manifest => npm('src', data);
  const [APP] = TS.manifests;
  const LOST = { '@in/gone': 'missing' };
  const app = { name: 'app', private: true, entries: ['src/main.ts'] };
  inTs([
    ['no manifest at all', { manifests: [] }, kept('no-manifest')],
    ['one of the other ecosystem', { manifests: [pypi('.', { name: 'x' })] }, kept('no-manifest')],
    ['one of a folder beside it', { manifests: [npm('lib', app)] }, kept('no-manifest')],
    [
      'one with neither a name nor `private` is passed over',
      { manifests: [inner({ entries: ['a.ts'] }), ...(APP ? [APP] : [])] },
      FOUND,
    ],
    [
      'one with `private: false` alone too',
      { manifests: [inner({ private: false, entries: ['a.ts'] }), ...(APP ? [APP] : [])] },
      FOUND,
    ],
    [
      'the nearest is damaged',
      { manifests: [inner({ status: 'error' }), ...(APP ? [APP] : [])] },
      kept('no-manifest'),
    ],
    [
      'a program with `private: true` and no name is a package',
      { manifests: [npm('.', { private: true, entries: ['src/main.ts'] })] },
      FOUND,
    ],
    [
      'a package of the workspace was not found, and the file is of the root',
      { manifests: [npm('.', app, LOST)] },
      kept('no-manifest'),
    ],
    [
      'whichever package requires it',
      { manifests: [npm('.', app), npm('packages/b', { name: 'b', entries: ['b.ts'] }, LOST)] },
      kept('no-manifest'),
    ],
    [
      'the file is of a package below the root: its manifest was found',
      { manifests: [npm('.', { private: true }, LOST), inner({ ...app, entries: ['main.ts'] })] },
      FOUND,
    ],
    [
      'the root is a published package itself',
      { manifests: [npm('.', { name: 'app', entries: ['src/main.ts'] }, LOST)] },
      FOUND,
    ],
    [
      'a dependency that was found, or is no package of the workspace, is no loss',
      { manifests: [npm('.', app, { '@in/b': 'workspace', react: 'external' })] },
      FOUND,
    ],
    [
      'an entry of a published package names no file',
      published(['gone/x.js']),
      kept('no-manifest'),
    ],
    ['nor one of several', published(['src/main.ts', './dist/other/x.js']), kept('no-manifest')],
    [
      'an entry of a private one that names no file',
      { manifests: [npm('.', { ...app, entries: ['src/main.ts', 'gone/x.js'] })] },
      FOUND,
    ],
    [
      'styles, data and types of assets are no code to look for',
      published(['src/main.ts', './package.json', './a.css', './dist/theme.scss']),
      FOUND,
    ],
  ]);

  inPy([
    [
      'a pyproject.toml with no [project] name',
      { manifests: [pypi('.', {})] },
      kept('no-manifest'),
    ],
    ['none', { manifests: [] }, kept('no-manifest')],
    [
      'one with no name below one that has a name',
      { manifests: [pypi('scripts', {}), pypi('.', { name: 'tool' })] },
      kept('no-manifest'),
    ],
    [
      'a setup.py above it, and no pyproject.toml',
      { manifests: [], files: [...PY.files, 'setup.py'] },
      FOUND,
    ],
    [
      'a setup.cfg beside a pyproject.toml with no name',
      { manifests: [pypi('.', {})], files: [...PY.files, 'setup.cfg'] },
      FOUND,
    ],
    [
      'a setup.py in a folder beside it',
      { manifests: [], files: [...PY.files, 'other/setup.py'] },
      kept('no-manifest'),
    ],
  ]);
});

describe('exported-package-api, npm', () => {
  const API = kept('package-api');
  const at = (home: string, entries: readonly string[]): Partial<World> => ({
    home,
    manifests: [npm('.', { name: 'lib', entries })],
    imports: [loading('src/main.ts', home)],
  });
  inTs([
    ['an entry is its file', published(['./src/a.ts']), API],
    ['without a `./`, or an extension', published(['src/a']), API],
    ['a built entry: what follows the first folder', published(['./dist/a.js']), API],
    ['its types', published(['./dist/a.d.ts']), API],
    ['of an ES module', published(['./dist/a.d.mts', './dist/a.mjs']), API],
    ['and those of another file', published(['./dist/main.d.mts', './dist/main.d.cts']), FOUND],
    ['what follows the second', published(['./dist/esm/a.mjs']), API],
    ['a path below a folder', at('src/cli/run.ts', ['./dist/cli/run.js']), API],
    ['with no folder in between', at('cli/run.ts', ['./dist/cli/run.js']), API],
    ['a folder stands for its index', at('src/cli/index.ts', ['./dist/cli']), API],
    ['a pattern of the source', published(['./src/*.ts']), API],
    ['a pattern of the build: all of src/', at('src/x/y/a.ts', ['./dist/*.js']), API],
    ['`./*` is every file', at('tools/deep/a.ts', ['./*']), API],
    ['a pattern below a folder', at('src/x/a.ts', ['./dist/x/*.js']), API],
    [
      'a pattern of a folder that is not there: all of src/',
      at('src/x/a.ts', ['./dist/y/*.js', './src/main.ts']),
      API,
    ],
    [
      'the nearer reading wins',
      { ...at('src/lib/a.ts', ['./lib/a.js']), files: [...TS.files, 'lib/a.ts'] },
      FOUND,
    ],
    [
      'a dot in a pattern is a dot',
      { ...at('src/axb.ts', ['./src/a.b.js']), files: [...TS.files, 'src/a.ts'] },
      FOUND,
    ],
    ['an entry hands all of the file on', published(['./src/index.ts'], STAR), API],
    [
      'or the function, under another name',
      published(['./src/index.ts'], hands('src/index.ts', [['f', 'shown', 'f().']])),
      API,
    ],
    [
      'or another function of the file',
      published(['./src/index.ts'], hands('src/index.ts', [['g', 'g', 'g().']])),
      FOUND,
    ],
    [
      '`export * as m` hands all of it on',
      published(['./src/index.ts'], hands('src/index.ts', [['', 'm']], { module: 'src/a.ts' })),
      API,
    ],
    [
      'by way of a third file',
      published(
        ['./dist/index.js'],
        {
          from: 'src/index.ts',
          loads: ['src/other.ts'],
          binds: [['*', '*']],
          module: 'src/other.ts',
          data: { is_reexport: true },
        },
        hands('src/other.ts', [['*', '*']], { module: 'src/a.ts' }),
      ),
      API,
    ],
    [
      'two files that hand each other on',
      published(['./src/index.ts'], STAR, {
        ...STAR,
        from: 'src/a.ts',
        loads: ['src/index.ts'],
        module: 'src/index.ts',
      }),
      API,
    ],
    [
      'an import of the entry hands nothing on',
      published(['./src/index.ts'], { ...STAR, data: {} }),
      kept('module-taken'),
    ],
    ['an entry that names no file: the index is one', published(['./out/bundle.js'], STAR), API],
    ['but not when each names one', published(['./src/main.ts'], STAR), FOUND],
    [
      'an index of a folder below is none',
      {
        ...published(['./out/bundle.js'], { ...STAR, from: 'src/deep/index.ts' }),
        files: [...TS.files, 'src/deep/index.ts'],
      },
      kept('no-manifest'),
    ],
    [
      'an entry of another package that is published gives it',
      {
        files: [...TS.files, 'packages/pub/index.ts'],
        manifests: [...TS.manifests, npm('packages/pub', { name: 'pub', entries: ['./index.ts'] })],
        imports: [...TS.imports, { ...STAR, from: 'packages/pub/index.ts' }],
      },
      API,
    ],
    [
      'a built entry of a package below the root',
      {
        home: 'packages/pub/src/a.ts',
        manifests: [
          ...TS.manifests,
          npm('packages/pub', { name: 'pub', entries: ['./dist/a.js'] }),
        ],
        imports: [loading('src/main.ts', 'packages/pub/src/a.ts')],
      },
      API,
    ],
    [
      'an entry is looked for in its own package',
      {
        files: [...TS.files, 'packages/pub/index.ts', 'packages/pub/src/a.ts'],
        manifests: [...TS.manifests, npm('packages/pub', { name: 'pub', entries: ['./src/a.ts'] })],
      },
      FOUND,
    ],
  ]);
});

describe('exported-package-api, Python', () => {
  const API = kept('package-api');
  const at = (home: string, ...files: string[]): Partial<World> => ({
    home,
    files: ['tool/__init__.py', 'tool/b.py', ...files],
    imports: [loading('tool/b.py', home)],
  });
  const listed = (names: readonly string[]) => ({
    nodes: [{ id: 'all', type: 'MEMBER', data: { file: 'tool/__init__.py', all_names: names } }],
    edges: [],
  });
  inPy([
    ['a module of its package', at('tool/a.py'), API],
    ['in a folder below, with an __init__.py or without', at('tool/x/y/a.py'), API],
    ["the package's own file", { ...at('lib/__init__.py') }, API],
    ['a package with a py.typed alone', at('kit/a.py', 'kit/py.typed'), API],
    ['anything in src/', at('src/a.py'), API],
    ['a folder that is no package', at('kit/a.py'), FOUND],
    [
      "the folder of the project's name, with no __init__.py",
      { ...at('my_kit/x/a.py'), manifests: [pypi('.', { name: 'My-Kit' })] },
      API,
    ],
    ['in a folder for sources, as lib/ or python/', at('python/tool/a.py'), API],
    ['but not further down', at('x/y/tool/a.py'), FOUND],
    [
      'one whose package is only further down',
      at('docs_src/x/a.py', 'docs_src/x/__init__.py'),
      FOUND,
    ],
    [
      'a namespace package, named as the project starts',
      {
        ...at('acme/cloud/a.py', 'acme/cloud/__init__.py'),
        manifests: [pypi('.', { name: 'Acme-Cloud' })],
      },
      API,
    ],
    [
      'one of more folders',
      {
        ...at('google/cloud/storage/a.py', 'google/cloud/storage/__init__.py'),
        manifests: [pypi('.', { name: 'google-cloud-storage' })],
      },
      API,
    ],
    ['a private module', at('tool/_a.py'), FOUND],
    ['a private package on the way', at('tool/_x/a.py'), FOUND],
    ['a dunder is not private', at('tool/__main__.py'), API],
    ['one of src/ is private too', at('src/tool/_a.py'), FOUND],
    [
      'a folder that no install ships, a package or not',
      at('tests/a.py', 'tests/__init__.py'),
      FOUND,
    ],
    ['nor a dotted one', at('.ci/a.py', '.ci/__init__.py'), FOUND],
    ['such a name further down is no matter', at('tool/tests/a.py'), API],
    [
      "the module of the project's name",
      { ...at('my_tool.py'), manifests: [pypi('.', { name: 'My.Tool' })] },
      API,
    ],
    ['another file at the root', at('a.py'), FOUND],
    [
      'a project below the root',
      {
        ...at('libs/kit/kit/a.py', 'libs/kit/kit/__init__.py'),
        manifests: [pypi('libs/kit', { name: 'x' })],
      },
      API,
    ],
    ['a project with a setup.py', { ...at('tool/a.py', 'setup.py'), manifests: [] }, API],
    [
      'an __all__ of the workspace lists it',
      { ...at('tool/_a.py'), more: listed(['g', 'f']) },
      API,
    ],
    ['one that lists others', { ...at('tool/_a.py'), more: listed(['g']) }, FOUND],
  ]);

  it('an __all__ says nothing of a TypeScript function', () => {
    expect(said({ ...TS, more: listed(['f']) })).toBe(LONE);
  });
});

describe('exported-package-entry', () => {
  const ENTRY = kept('package-entry');
  const OFFERED = `${WHY}f, and the package that offers it, app, is private`;
  const host = { name: 'app', private: true, entries: ['src/a.ts'] };
  const web = npm('web', { name: 'web', private: true, entries: ['page.ts'] });
  const hosted = (...imports: Import[]): Partial<World> => ({
    files: [...TS.files, 'web/page.ts'],
    manifests: [npm('.', host), web],
    imports: [...TS.imports, ...imports],
  });
  inTs([
    ['an entry of a private package that nothing imports', hosted(), ENTRY],
    [
      'of one with no name',
      { manifests: [npm('.', { private: true, entries: ['src/a.ts'] })] },
      ENTRY,
    ],
    [
      'a package of the workspace imports it by its name',
      hosted({ from: 'web/page.ts', pkg: 'app' }),
      OFFERED,
    ],
    ['one imports another package', hosted({ from: 'web/page.ts', pkg: 'react' }), ENTRY],
    [
      'one loads the entry by its path',
      hosted({ from: 'web/page.ts', loads: ['src/a.ts'] }),
      OFFERED,
    ],
    [
      'one loads another file of it',
      hosted({ from: 'web/page.ts', loads: ['src/other.ts'] }),
      ENTRY,
    ],
    [
      'one loads another entry of it',
      {
        ...hosted({ from: 'web/page.ts', loads: ['src/other.ts'] }),
        manifests: [npm('.', { ...host, entries: ['src/a.ts', 'src/other.ts'] }), web],
      },
      OFFERED,
    ],
    [
      'a file of the package itself loads the entry',
      hosted({ from: 'src/other.ts', loads: ['src/a.ts'] }),
      ENTRY,
    ],
    [
      'one of two packages that offer it is imported by nothing',
      {
        files: [...TS.files, 'web/page.ts'],
        manifests: [
          npm('.', host),
          npm('web', { name: 'web', private: true, entries: ['page.ts'] }),
        ],
        imports: [
          ...TS.imports,
          { from: 'web/page.ts', pkg: 'app' },
          { ...STAR, from: 'web/page.ts' },
        ],
      },
      ENTRY,
    ],
  ]);

  it('a package with no name is called by its package.json', () => {
    const nameless = { private: true, entries: ['src/a.ts'], file: 'package.json' };
    const world = hosted({ from: 'web/page.ts', loads: ['src/a.ts'] });
    expect(said({ ...TS, ...world, manifests: [npm('.', nameless), web] })).toBe(
      `${WHY}f, and the package that offers it, package.json, is private`,
    );
  });

  const script = (home: string, entry: string): Partial<World> => ({
    home,
    manifests: [pypi('.', { name: 'tool', entries: ['x.y:z', entry] })],
    imports: [loading('scripts/run.py', home)],
  });
  inPy([
    ['a script of the project', script('scripts/a.py', 'scripts.a:f'), ENTRY],
    ['by the end of its path', script('scripts/kit/a.py', 'kit.a:f'), ENTRY],
    ['one in an __init__.py', script('scripts/__init__.py', 'scripts:f'), ENTRY],
    ['another function of the file', script('scripts/a.py', 'scripts.a:g'), FOUND],
    ['a function of the name in another file', script('scripts/a.py', 'scripts.b:f'), FOUND],
    ['an end that is no whole name', script('scripts/kita.py', 'a:f'), FOUND],
    ['the module alone', script('scripts/a.py', 'scripts.a'), FOUND],
  ]);
});

describe('exported-module-not-loaded', () => {
  const NOT = kept('module-not-loaded');
  const [load] = TS.imports;
  const only = (one: Partial<Import>): Partial<World> => ({
    imports: load === undefined ? [] : [{ ...load, ...one }],
  });
  inTs([
    ['no import loads the file', { imports: [] }, NOT],
    ['one loads another file', only({ loads: ['src/other.ts'] }), NOT],
    ['one of types alone', only({ data: { is_type_only: true } }), NOT],
    ['one whose every name is of a type', only({ data: { type_specifiers_only: true } }), NOT],
    ['a re-export loads it', { imports: [hands('src/index.ts', [['g', 'g', 'g().']])] }, FOUND],
  ]);
});

describe('exported-framework-file', () => {
  const FRAME = kept('framework-file');
  const at = (home: string, requires: string, root = '.'): Partial<World> => ({
    home,
    manifests: [npm(root, { name: 'web', private: true }, { [requires]: 'external' })],
    imports: [loading('src/main.ts', home)],
  });
  inTs([
    ['a page', at('app/page.tsx', 'next'), FRAME],
    ['a page of a folder of src/', at('src/app/(docs)/blog/[slug]/page.tsx', 'next'), FRAME],
    ['a layout', at('app/x/layout.tsx', 'next'), FRAME],
    ['a route', at('app/api/route.ts', 'next'), FRAME],
    ['not-found', at('app/not-found.tsx', 'next'), FRAME],
    ['error', at('app/error.tsx', 'next'), FRAME],
    ['robots', at('app/robots.ts', 'next'), FRAME],
    ['a sitemap', at('app/sitemap.ts', 'next'), FRAME],
    ['another file of app/', at('app/view.tsx', 'next'), FOUND],
    ['a name that only ends so', at('app/homepage.tsx', 'next'), FOUND],
    ['any file of pages/', at('pages/api/x.ts', 'next'), FRAME],
    ['pages/_app', at('src/pages/_app.tsx', 'next'), FRAME],
    ['a folder that only ends in pages', at('src/landing-pages/x.tsx', 'next'), FOUND],
    ['of a package below the root', at('web/app/page.tsx', 'next', 'web'), FRAME],
    ['of another package that requires it not', at('app/page.tsx', 'react'), FOUND],
    ['a SvelteKit server file', at('src/routes/a/+page.server.ts', '@sveltejs/kit'), FRAME],
    ['its endpoint', at('src/routes/+server.js', '@sveltejs/kit'), FRAME],
    ['its layout', at('src/routes/+layout.ts', '@sveltejs/kit'), FRAME],
    ['a helper beside it', at('src/routes/a/help.ts', '@sveltejs/kit'), FOUND],
    ['a SolidStart route', at('src/routes/a.tsx', '@solidjs/start'), FRAME],
    ['its app', at('src/app.tsx', '@solidjs/start'), FRAME],
    ['a page of Docusaurus', at('src/pages/x/y.jsx', '@docusaurus/core'), FRAME],
    ["one framework's file in a package of another", at('src/routes/a.tsx', 'next'), FOUND],
  ]);
});

describe('exported-unread-file', () => {
  const UNREAD = kept('unread-file');
  const unread = (names: readonly string[], modules: readonly string[] = []): Partial<World> => ({
    outside: { ...NOTHING, unread: namesOf(names, modules) },
  });
  const as = (name: string): Import =>
    hands('src/index.ts', [
      ['g', 'k', 'g().'],
      ['f', name, 'f().'],
    ]);
  inTs([
    ['its own file is stale', { file: { status: 'stale' } }, UNREAD],
    ['or was not read', { file: { status: 'error' } }, UNREAD],
    ['or is damaged', { file: { syntax_error: '4:0' } }, UNREAD],
    ['the files outside were not read', { outside: undefined }, UNREAD],
    ['or not all of them', { outside: { ...NOTHING, isComplete: false } }, UNREAD],
    ['a file with no code in the graph names it', unread(['f']), UNREAD],
    ['or names another function', unread(['g', 'ff']), FOUND],
    [
      'by a name it is re-exported under',
      { ...unread(['Shown']), imports: [...TS.imports, as('Shown')] },
      UNREAD,
    ],
    [
      'by one that another function has there',
      { ...unread(['k']), imports: [...TS.imports, as('Shown')] },
      FOUND,
    ],
    ['takes the default export of its file', unread([], ['/src/a']), UNREAD],
    ['by an alias of a folder', unread([], ['src/a']), UNREAD],
    [
      'by an alias of the folder above',
      {
        ...unread([], ['lib/run']),
        home: 'src/lib/run.ts',
        imports: [loading('src/main.ts', 'src/lib/run.ts')],
      },
      UNREAD,
    ],
    [
      'of a file with a dot in its name',
      {
        ...unread([], ['/src/run.utils']),
        home: 'src/run.utils.ts',
        imports: [loading('src/main.ts', 'src/run.utils.ts')],
      },
      UNREAD,
    ],
    [
      'of a file that re-exports it as `default`',
      { ...unread([], ['/src']), imports: [...TS.imports, as('default')] },
      UNREAD,
    ],
    [
      'or another function so',
      {
        ...unread([], ['/src']),
        imports: [...TS.imports, hands('src/index.ts', [['g', 'default', 'g().']])],
      },
      FOUND,
    ],
    [
      'the word `default` is no name of it',
      { ...unread(['default']), imports: [...TS.imports, as('default')] },
      FOUND,
    ],
    ['of a file of that path from the root, not below it', unread([], ['/a']), FOUND],
    ['of another folder', unread([], ['lib/a']), FOUND],
    [
      'of a file whose name only ends so',
      {
        ...unread([], ['b/a']),
        home: 'src/b/xa.ts',
        imports: [loading('src/main.ts', 'src/b/xa.ts')],
      },
      FOUND,
    ],
    [
      'of an index, by its folder',
      {
        ...unread([], ['/src/kit']),
        home: 'src/kit/index.ts',
        imports: [loading('src/main.ts', 'src/kit/index.ts')],
      },
      UNREAD,
    ],
  ]);
});

describe('exported-decorated', () => {
  const above = { method: { ...METHOD, range: '2:0-5:1' } };
  inPy([['a decorator stands above it', above, kept('decorated')]]);
  inTs([['a TypeScript declaration that starts a line above the name', above, FOUND]]);
});

describe('exported-name-read', () => {
  const { name_unread: _gone, ...read } = METHOD;
  inTs([
    ['its own file may name it', { method: read }, kept('name-read')],
    ['a fact that is no `true`', { method: { ...read, name_unread: 'yes' } }, kept('name-read')],
  ]);
});

describe('exported-name-read-elsewhere', () => {
  const OPEN = kept('name-read-elsewhere');
  const call = (callee: string, edges: readonly GraphEdge[] = []): Partial<World> => ({
    more: {
      nodes: [{ id: 'C', type: 'CALL', data: { file: 'src/main.ts', callee_name: callee } }],
      edges,
    },
  });
  const open = (one: Partial<Import>): Partial<World> => ({
    imports: [
      ...TS.imports,
      {
        from: 'src/main.ts',
        binds: [
          ['g', 'g', 'g().'],
          ['f', 'x'],
        ],
        ...one,
      },
    ],
  });
  inTs([
    ['a call that nothing was linked to', call('f'), OPEN],
    ['one of another name', call('ff'), FOUND],
    ['one that is linked', call('f', [{ source: 'C', target: 'k().', type: 'CALLS' }]), FOUND],
    ['an import that nothing was linked to', open({}), OPEN],
    ['one from outside the workspace', open({ status: 'external' }), FOUND],
    [
      'of a package that a manifest requires',
      {
        ...open({ status: 'external', pkg: 'react' }),
        manifests: [npm('.', { ...TS.manifests[0]?.data }, { react: 'external' })],
      },
      FOUND,
    ],
    [
      'of one that none does, which may be an alias',
      open({ status: 'external', pkg: 'components' }),
      OPEN,
    ],
    ['one of another name', open({ binds: [['k', 'f']] }), FOUND],
    [
      'a re-export that nothing was linked to',
      open({ from: 'src/index.ts', data: { is_reexport: true } }),
      OPEN,
    ],
    [
      'by a name it is re-exported under',
      {
        ...call('Shown'),
        imports: [...TS.imports, hands('src/index.ts', [['f', 'Shown', 'f().']])],
      },
      OPEN,
    ],
  ]);
});

describe('exported-module-taken', () => {
  const TAKEN = kept('module-taken');
  const whole = (module: string, one: Partial<Import> = {}): Import => ({
    from: 'src/main.ts',
    loads: [module],
    binds: [['', 'm']],
    module,
    ...one,
  });
  const by = (...imports: Import[]): Partial<World> => ({ imports: [...TS.imports, ...imports] });
  /** A default import of a module that the graph found no file for. */
  const lost = (specifier: string, one: Partial<Import> = {}): Import => ({
    from: 'src/main.ts',
    binds: [['default', 'x']],
    data: { source_text: specifier },
    ...one,
  });
  inTs([
    ['`import * as m`', by(whole('src/a.ts')), TAKEN],
    ['of another file', by(whole('src/other.ts')), FOUND],
    ['in its own file', by(whole('src/a.ts', { from: 'src/a.ts' })), FOUND],
    ['of a file that hands all of it on', by(whole('src/index.ts'), STAR), TAKEN],
    [
      'of one that hands the function on',
      by(whole('src/index.ts'), hands('src/index.ts', [['f', 'f', 'f().']])),
      TAKEN,
    ],
    [
      'of one that hands another on',
      by(whole('src/index.ts'), hands('src/index.ts', [['g', 'g', 'g().']])),
      FOUND,
    ],
    [
      'a default import that nothing was linked to',
      by(whole('src/a.ts', { binds: [['default', 'x']] })),
      TAKEN,
    ],
    [
      'one that is linked to another function',
      by(whole('src/a.ts', { binds: [['default', 'x', 'g().']] })),
      FOUND,
    ],
    [
      'a name of it that nothing was linked to',
      by(whole('src/a.ts', { binds: [['k', 'k']] })),
      FOUND,
    ],
    ['one whose module is only what it loads', by(whole('src/a.ts', { module: '' })), TAKEN],
    [
      '`export * as m` in a file that is no entry',
      by(hands('src/index.ts', [['', 'm']], { module: 'src/a.ts' })),
      TAKEN,
    ],
    ['a default import whose file was not found, by its path', by(lost('~/src/a')), TAKEN],
    ['a relative one', by(lost('./a.js')), TAKEN],
    [
      'one whose file was found is of that file alone',
      by(lost('~/src/a', { module: 'src/other.ts' })),
      FOUND,
    ],
    ['one of another path', by(lost('~/src/b')), FOUND],
    ['`import * as m` so', by(lost('@src/a', { binds: [['', 'm']] })), TAKEN],
    ['a name of it so', by(lost('~/src/a', { binds: [['k', 'k']] })), FOUND],
    ['one from outside the workspace', by(lost('src/a', { status: 'external' })), FOUND],
    [
      'one from a package that no manifest requires',
      by(lost('src/a', { status: 'external', pkg: 'src' })),
      TAKEN,
    ],
  ]);

  const HOME = 'scripts/a.py';
  const plain = (one: Partial<Import>): Partial<World> => ({
    imports: [...PY.imports, { from: 'scripts/run.py', loads: [HOME], ...one }],
  });
  inPy([
    ['Python’s `import a`', plain({ binds: [['', 'a', fileSymbol(HOME)]] }), TAKEN],
    ['`from scripts import a`', plain({ binds: [['a', 'a', fileSymbol(HOME)]] }), TAKEN],
    ['`from a import *`', plain({ binds: [['*', '*']] }), TAKEN],
  ]);
});

describe('exported-test-only', () => {
  const TESTS = kept('test-only');
  const test = (names: readonly string[], modules: readonly string[] = []): Partial<World> => ({
    outside: { ...NOTHING, imported: namesOf(names, modules) },
  });
  const shown = { imports: [...TS.imports, hands('src/index.ts', [['f', 'Shown', 'f().']])] };
  const offered = {
    files: [...TS.files, 'web/page.ts'],
    manifests: [
      npm('.', { name: '@in/ui', private: true, entries: ['./src/a.ts'] }),
      npm('web', { name: 'web', private: true, entries: ['page.ts'] }),
    ],
    imports: [...TS.imports, { from: 'web/page.ts', pkg: '@in/ui' }],
  };
  inTs([
    ['a test imports it', test(['g', 'f']), TESTS],
    ['a test imports another', test(['g']), FOUND],
    ['by the name an index gives it', { ...test(['Shown']), ...shown }, TESTS],
    ['as the default export of its file', test([], ['/src/a']), TESTS],
    ['by an alias', test([], ['src/a']), TESTS],
    [
      'of a file that re-exports it as `default`',
      {
        ...test([], ['/src']),
        imports: [...TS.imports, hands('src/index.ts', [['default', 'default', 'f().']])],
      },
      TESTS,
    ],
    [
      'of an index at the root',
      { ...test([], ['/']), home: 'index.ts', imports: [loading('src/main.ts', 'index.ts')] },
      TESTS,
    ],
    [
      'of a package that offers it, by its name',
      { ...test([], ['npm:@in/ui']), ...offered },
      TESTS,
    ],
    [
      'of another package',
      { ...test([], ['npm:ui']), ...offered },
      `${WHY}f, and the package that offers it, @in/ui, is private`,
    ],
  ]);
  inPy([['a Python test', test(['f']), TESTS]]);
});

describe('exported and unused, on workspaces indexed for real', () => {
  const judged = async (
    files: Readonly<Record<string, string>>,
    outside: OutsideNames = NOTHING,
  ): Promise<string[]> => {
    const consumers = { inspect: false, store: 'memory', vscode: false } as const;
    const payload = await indexWith(createEngine({ version: '0', consumers }), files);
    return judge(payload, outside);
  };
  const lone = (name: string): string => `${WHY}${name}, and no package entry point re-exports it`;

  it('a published TypeScript package', async () => {
    const files = {
      'package.json':
        '{ "name": "lib", "exports": { ".": "./dist/index.js", "./css": "./a.css" } }',
      'src/index.ts': "export { shown as Shown } from './a';\nexport * from './b';\n",
      'src/a.ts':
        'export function shown(read: number) {\n  return read;\n}\nexport function lone() {}\nexport function read() {}\n',
      'src/b.ts': "import { used } from './c';\nexport const offered = () => used();\n",
      'src/c.ts': 'export function used() {}\nexport const spare = () => 1;\n',
      'src/run.ts': 'export function start() {}\n',
    };
    expect(await judged(files)).toEqual([
      lone('lone'),
      lone('spare'),
      'exported-package-api 2',
      'exported-name-read 1',
      'exported-module-not-loaded 1',
    ]);
  });

  it('a monorepo: a private kit that a program uses in part', async () => {
    const files = {
      'package.json': '{ "private": true, "workspaces": ["kit", "web"] }',
      'kit/package.json': '{ "name": "@in/kit", "private": true, "main": "./index.ts" }',
      'kit/index.ts': "export * from './button';\nexport * from './sheet';\n",
      'kit/button.ts': 'export function Button() {}\nexport function Icon() {}\n',
      'kit/sheet.ts': 'export function Sheet() {}\n',
      'web/package.json':
        '{ "name": "web", "private": true, "main": "./main.ts", "dependencies": { "@in/kit": "workspace:*" } }',
      'web/main.ts': "import { Button } from '@in/kit';\nButton();\n",
    };
    const offered = (name: string): string =>
      `${WHY}${name}, and the package that offers it, @in/kit, is private`;
    expect(await judged(files)).toEqual([offered('Icon'), offered('Sheet')]);
  });

  it('a Python project', async () => {
    const files = {
      'pyproject.toml': '[project]\nname = "tool"\n[project.scripts]\ntool = "tool._cli:main"\n',
      'tool/__init__.py': 'from tool._core import run\n',
      'tool/_core.py': 'def run():\n    pass\n\n\ndef spare():\n    pass\n',
      'tool/_cli.py': 'def main():\n    pass\n',
      'tool/api.py': 'def call():\n    pass\n',
    };
    expect(await judged(files)).toEqual([
      lone('spare'),
      'exported-package-entry 1',
      'exported-imported 1',
      'exported-package-api 1',
    ]);
  });
});
