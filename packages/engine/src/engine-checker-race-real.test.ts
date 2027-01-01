// Loop 15 decision 770 (sprint 15G): files change while an index with a REAL checker runs, each at a chosen moment.
// The links have to be those of the texts the walk read and hashed. Where ty read something the walk did not, its
// links may be missing, and then that is said: never a wrong one (502). Every expected link is read off the
// fixture by hand. Nothing is captured from running cpg.
//
// The moments: `loaded`, the TypeScript server has read the project and the walk has read nothing; `walked`, the
// walk is done and the link opens; `opened`, the link is open and no site was asked; `closing`, all were.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import { createTsChecker, createTy, type WarmResolver } from './checker';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TY = process.env['CPG_TY'] ?? '';
const TYPESCRIPT = createRequire(__filename).resolve('typescript/lib/typescript.js');
const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };

type Files = Readonly<Record<string, string | null>>;
type Moment = 'loaded' | 'walked' | 'opened' | 'closing';
interface Race {
  readonly tree: Files;
  /** What each moment does to the disk; null deletes. */
  readonly at: Readonly<Partial<Record<Moment, Files>>>;
  /** The server starts when the link opens, not with the run: it loads what `walked` left. */
  readonly isLate?: boolean;
  /** From `walked` to `closing`, files with an editor's temporary names come and go in the source folder. */
  readonly isBusy?: boolean;
}

const roots: string[] = [];
const timers: NodeJS.Timeout[] = [];
afterEach(() => {
  for (const timer of timers.splice(0)) clearInterval(timer);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function put(root: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    const at = join(root, path);
    if (text === null) {
      if (existsSync(at)) unlinkSync(at);
      continue;
    }
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
}

/** The calls of `go` that are linked, `<file>:<row> <target>`, and what the index said. */
async function raced(which: 'python' | 'typescript', { at, isBusy, isLate, tree }: Race) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cpg-race-')));
  roots.push(root);
  put(root, tree);
  let live: WarmResolver | undefined;
  let count = 0;
  const met: Moment[] = [];
  const meet = (moment: Moment): void => {
    met.push(moment);
    put(root, at[moment] ?? {});
  };
  const hooked = (link: WarmResolver): WarmResolver => {
    live = link;
    return {
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      warm: (path) => (isLate === true ? undefined : link.warm?.(path)),
      open: async (workspace) => {
        meet('walked');
        if (isBusy === true)
          timers.push(
            setInterval(() => {
              for (let i = 0; i < 10; i += 1) {
                count += 1;
                const name = join(root, `lib.py.tmp.${String(count)}`);
                writeFileSync(name, '');
                unlinkSync(name);
              }
            }, 1),
          );
        await link.open(workspace);
        meet('opened');
      },
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: (path, refs, ctx) => link.resolve(path, refs, ctx),
      nextRound: async () => link.nextRound?.(),
      status: () => link.status(),
      close: () => {
        meet('closing');
        return link.close();
      },
    };
  };
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    {
      memoryStore: memory,
      locateTy: () => ({ kind: 'found', command: TY }),
      createTy: (options) => hooked(createTy(options)),
      locateTypescript: () => ({ kind: 'found', command: TYPESCRIPT }),
      createTsChecker: (options) => hooked(createTsChecker(options)),
      // Git is asked before the walk reads a file, and after the TypeScript server was started.
      trackedIgnored: async () => {
        if (at.loaded !== undefined && !met.includes('loaded')) {
          // oxlint-disable-next-line no-await-in-loop -- it waits for the server's load to end
          while (live?.status().state !== 'ready') await sleep(10);
          meet('loaded');
        }
        return { paths: [] };
      },
    },
  );
  const checker = (on: string) => ({
    checker: on === which ? ('fill' as const) : ('off' as const),
  });
  const { warnings } = await engine.index(
    {
      config: {
        root,
        resolve: {
          checker: { perFileMs: 60_000, perSiteMs: 20_000 },
          python: checker('python'),
          typescript: checker('typescript'),
        },
      },
      session: await engine.connect(TARGET, { readOnly: false }),
      resumeFrom: null,
    },
    () => {},
    new AbortController().signal,
  );
  const unmet = Object.keys(at).filter((moment) => !met.some((name) => name === moment));
  if (unmet.length > 0) throw new Error(`the index never came to ${unmet.join()}`);
  if (isBusy === true && count < 100) throw new Error(`only ${String(count)} temporary files`);
  const { edges, nodes } = await memory.readAll();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const links = edges.flatMap(({ source, target, type }) => {
    const site = byId.get(source);
    if (type !== 'CALLS' || site?.data?.['callee_name'] !== 'go') return [];
    const place = readNodeLocation(site);
    if (place.state !== 'present') throw new Error(`${source} has no location`);
    return [`${place.value.filePath}:${String(place.value.range.startRow)} ${target}`];
  });
  return { links: links.toSorted(), warnings };
}

// ── Python: only a type checker knows what `[make()][0]` is ──

const lib = (made: 'X' | 'Y'): string =>
  [
    'class X:',
    '    def go(self): return 1',
    'class Y:',
    '    def go(self): return 2',
    `def make() -> ${made}: return ${made}()`,
    'def make2() -> Y: return Y()',
    '',
  ].join('\n');
const APP = 'from lib import make, make2\n[make()][0].go()\n[make2()][0].go()\n';
const PY: Files = { 'lib.py': lib('X'), 'app.py': APP };
const STUBBED: Files = { ...PY, 'other.py': 'class Z:\n    def go(self): return 3\n' };
const STUB = 'from other import Z\ndef make() -> Z: ...\ndef make2() -> Z: ...\n';
const VERSIONED: Files = {
  'lib.py': [
    'import sys',
    'class X:',
    '    def go(self): return 1',
    'class Y:',
    '    def go(self): return 2',
    'if sys.version_info >= (3, 12):',
    '    def make() -> X: return X()',
    'else:',
    '    def make() -> Y: return Y()',
    '',
  ].join('\n'),
  'app.py': 'from lib import make\n[make()][0].go()\n',
  'pyproject.toml': '[project]\nname = "p"\nversion = "0"\nrequires-python = ">=3.12"\n',
};
const OLDER = '[project]\nname = "p"\nversion = "0"\nrequires-python = ">=3.9"\n';
/** `self.part.go()` under a base ty does not know, which only the second look links: `__init__` assigns it. */
const later = (part: 'X' | 'Y'): string =>
  [
    'from nowhere import Base',
    'class X:',
    '    def go(self): return 1',
    'class Y:',
    '    def go(self): return 2',
    'class K(Base):',
    '    def __init__(self):',
    `        self.part = ${part}()`,
    '    def run(self):',
    '        self.part.go()',
    '',
  ].join('\n');
/** `self.part.go()` under a base ty does not know. */
const hard = (part: 'X' | 'Y'): string =>
  [
    'from nowhere import Base',
    'class X:',
    '    def go(self): return 1',
    'class Y:',
    '    def go(self): return 2',
    'class K(Base):',
    `    part: ${part}`,
    '    def run(self):',
    '        self.part.go()',
    '',
  ].join('\n');
const X_GO = '`lib.py`/X#go().';
/** A submodule that an import says as a name, not as a module. */
const SUBMODULE: Files = {
  'other.py': 'class Z:\n    def go(self): return 3\n',
  'pkg/__init__.py': '',
  'pkg/sub.py': lib('X'),
  'app.py': 'from pkg import sub\n[sub.make()][0].go()\n[sub.make2()][0].go()\n',
};
/** `zork` is declared nowhere: no link. */
const UNDECLARED: Files = {
  'app.py': 'class X:\n    def go(self): return 1\n[zork()][0].go()\n',
};
const BUILTINS = 'from app import X\ndef zork() -> X: ...\n';
const BOTH = [`app.py:1 ${X_GO}`, 'app.py:2 `lib.py`/Y#go().'];
const NOT_ASKED = (what: string) => [
  expect.stringMatching(
    new RegExp(
      `^ty was not asked \\d+ site\\(s\\): ${what} changed while the workspace was indexed; index again$`,
    ),
  ),
  // As for every link whose files are degraded.
  expect.stringMatching(/^resolve: \d+ degraded batch\(es\), 0 timed-out site\(s\)/),
];

describe.skipIf(TY === '' && process.env['CI'] === undefined)(
  `files change during an index with the real ty${TY === '' ? ' (skipped: CPG_TY is not set)' : ''}`,
  { timeout: 60_000 },
  () => {
    it.each<readonly [string, Race, readonly string[]]>([
      [
        'an imported file has another type',
        { tree: PY, at: { walked: { 'lib.py': lib('Y') } } },
        BOTH,
      ],
      [
        'an imported file has another type, and has the first again before the pass ends',
        { tree: PY, at: { walked: { 'lib.py': lib('Y') }, closing: { 'lib.py': lib('X') } } },
        BOTH,
      ],
      [
        'the asked file has a line more, and has not before the pass ends',
        { tree: PY, at: { walked: { 'app.py': `\n${APP}` }, closing: { 'app.py': APP } } },
        BOTH,
      ],
      ['the asked file is deleted', { tree: PY, at: { opened: { 'app.py': null } } }, BOTH],
      [
        'under a base ty does not know, the asked file has another type',
        { tree: { 'hard.py': hard('X') }, at: { walked: { 'hard.py': hard('Y') } } },
        ['hard.py:8 `hard.py`/X#go().'],
      ],
      [
        'the same, of a field that only the second look knows',
        {
          tree: { 'later.py': later('X') },
          at: { walked: { 'later.py': later('Y') }, opened: { 'later.py': later('Y') } },
        },
        ['later.py:9 `later.py`/X#go().'],
      ],
      [
        'a file that no import names is created',
        { tree: PY, at: { walked: { 'fresh.py': 'x = 1\n' } } },
        BOTH,
      ],
      [
        'pyproject.toml is written again, the same text',
        {
          tree: VERSIONED,
          at: { walked: { 'pyproject.toml': VERSIONED['pyproject.toml'] ?? '' } },
        },
        [`app.py:1 ${X_GO}`],
      ],
      [
        'a stub is created beside an import in the middle of the pass, and is gone before its end',
        { tree: STUBBED, at: { opened: { 'lib.pyi': STUB }, closing: { 'lib.pyi': null } } },
        BOTH,
      ],
      [
        "an editor's or an agent's temporary files come and go the whole time",
        { tree: PY, at: {}, isBusy: true },
        BOTH,
      ],
    ])(
      '%s: the links are those of the texts the walk read, with nothing said',
      async (_, race, links) => {
        expect(await raced('python', race)).toEqual({ links, warnings: [] });
      },
    );

    it.each<readonly [string, Race, string]>([
      [
        'a stub is created beside an import',
        { tree: STUBBED, at: { walked: { 'lib.pyi': STUB } } },
        'lib\\.pyi',
      ],
      [
        'a stub is created beside an import, and is gone before the pass ends',
        { tree: STUBBED, at: { walked: { 'lib.pyi': STUB }, closing: { 'lib.pyi': null } } },
        'lib\\.pyi',
      ],
      [
        'a package is created over an import',
        { tree: STUBBED, at: { walked: { 'lib/__init__.py': STUB } } },
        'lib/',
      ],
      [
        'stubs are created for an imported module',
        { tree: STUBBED, at: { walked: { 'lib-stubs/__init__.pyi': STUB } } },
        'lib-stubs/',
      ],
      [
        'a stub is created beside a module that is imported as a name of its package',
        { tree: SUBMODULE, at: { walked: { 'pkg/sub.pyi': STUB } } },
        'pkg/sub\\.pyi',
      ],
      [
        'the builtins of the project are created, which no import names',
        { tree: UNDECLARED, at: { walked: { '__builtins__.pyi': BUILTINS } } },
        '__builtins__\\.pyi',
      ],
      [
        'an imported file is deleted, and is back before the pass ends',
        { tree: PY, at: { walked: { 'lib.py': null }, closing: { 'lib.py': lib('X') } } },
        'lib\\.py',
      ],
      [
        'pyproject.toml asks for another Python',
        { tree: VERSIONED, at: { walked: { 'pyproject.toml': OLDER } } },
        'pyproject\\.toml',
      ],
      [
        'ty.toml is created, and is gone before the pass ends',
        {
          tree: VERSIONED,
          at: {
            walked: { 'ty.toml': '[environment]\npython-version = "3.9"\n' },
            closing: { 'ty.toml': null },
          },
        },
        'ty\\.toml',
      ],
    ])(
      '%s: ty read what the walk did not, so it is left out, and that is said',
      async (_, race, what) => {
        expect(await raced('python', race)).toEqual({ links: [], warnings: NOT_ASKED(what) });
      },
    );
  },
);

// ── TypeScript: only a type checker knows what `[make()].map((o) => o)[0]!` is ──

const tsLib = (made: 'X' | 'Y'): string =>
  [
    'export class X { go(): void {} }',
    'export class Y { go(): void {} }',
    `export const make = (): ${made} => new ${made}();`,
    'export const make2 = (): Y => new Y();',
    '',
  ].join('\n');
const appOf = (module: string): string =>
  [
    `import { make, make2 } from '${module}';`,
    'const v = [make()].map((o) => o)[0]!;',
    'const w = [make2()].map((o) => o)[0]!;',
    'v.go();',
    'w.go();',
    '',
  ].join('\n');
const TS_APP = appOf('./lib');
const configured = (extra = ''): string =>
  `{"compilerOptions":{"strict":true,"target":"ES2022","module":"ESNext","moduleResolution":"Bundler"${extra}},"include":["**/*.ts"]}\n`;
const TS: Files = { 'tsconfig.json': configured(), 'lib.ts': tsLib('X'), 'app.ts': TS_APP };
const on = (file: string, first: 'X' | 'Y' = 'X', row = 3): string[] => [
  `app.ts:${String(row)} \`${file}\`/${first}#go().`,
  `app.ts:${String(row + 1)} \`${file}\`/Y#go().`,
];
const GLOBAL_APP = 'const g = make2();\n[g].map((o) => o)[0]!.go();\n';
const GLOBAL = "declare function make2(): import('./lib').X;\n";
const GLOBAL_TREE: Files = { ...TS, 'app.ts': GLOBAL_APP };
const GLOBAL_GO = ['app.ts:1 `lib.ts`/X#go().'];
const NEARER: Files = {
  'tsconfig.json': configured(),
  'lib/index.ts': tsLib('X'),
  'other.ts': tsLib('Y'),
  'app.ts': TS_APP,
};
const PATHS: Files = {
  'tsconfig.json': configured(',"paths":{"@lib":["./one.ts"]}'),
  'one.ts': tsLib('X'),
  'two.ts': tsLib('X'),
  'app.ts': appOf('@lib'),
};

describe('files change during an index with the real TypeScript', { timeout: 60_000 }, () => {
  it.each<readonly [string, Race, readonly string[]]>([
    [
      'one save between the load and the walk: an import has another type',
      { tree: TS, at: { loaded: { 'lib.ts': tsLib('Y') } } },
      on('lib.ts', 'Y'),
    ],
    [
      'one save between the load and the walk: the asked file has a line more',
      { tree: TS, at: { loaded: { 'app.ts': `\n${TS_APP}` } } },
      on('lib.ts', 'X', 4),
    ],
    [
      'an import has another type after the walk',
      { tree: TS, at: { loaded: {}, walked: { 'lib.ts': tsLib('Y') } } },
      on('lib.ts'),
    ],
    [
      'the asked file has a line more after the walk, and has not before the pass ends',
      {
        tree: TS,
        at: { loaded: {}, walked: { 'app.ts': `\n${TS_APP}` }, closing: { 'app.ts': TS_APP } },
      },
      on('lib.ts'),
    ],
    [
      'an import has another type when the server loads, late, and the first again before the pass ends',
      {
        tree: TS,
        at: { walked: { 'lib.ts': tsLib('Y') }, closing: { 'lib.ts': tsLib('X') } },
        isLate: true,
      },
      on('lib.ts'),
    ],
    [
      'an import is deleted between the load and the walk',
      { tree: TS, at: { loaded: { 'lib.ts': null } } },
      [],
    ],
    [
      'an import is deleted after the walk, and is back before the pass ends',
      {
        tree: TS,
        at: { loaded: {}, walked: { 'lib.ts': null }, closing: { 'lib.ts': tsLib('X') } },
      },
      on('lib.ts'),
    ],
    [
      'both files are created between the load and the walk',
      {
        tree: { 'tsconfig.json': configured(), 'zero.ts': 'export const zero = 0;\n' },
        at: { loaded: { 'lib.ts': tsLib('X'), 'app.ts': TS_APP } },
      },
      on('lib.ts'),
    ],
    [
      'tsconfig.json has another path between the load and the walk',
      {
        tree: PATHS,
        at: { loaded: { 'tsconfig.json': configured(',"paths":{"@lib":["./two.ts"]}') } },
      },
      on('two.ts'),
    ],
    [
      'tsconfig.json has another path when the server loads, late',
      {
        tree: PATHS,
        at: { walked: { 'tsconfig.json': configured(',"paths":{"@lib":["./two.ts"]}') } },
        isLate: true,
      },
      on('one.ts'),
    ],
    [
      'a nearer file is created over an import in the middle of the pass, and is gone before its end',
      {
        tree: NEARER,
        at: {
          loaded: {},
          opened: { 'lib.ts': "export * from './other';\n" },
          closing: { 'lib.ts': null },
        },
      },
      on('lib/index.ts'),
    ],
    [
      'a nearer file is there when the server loads, late, and is gone before the pass ends',
      {
        tree: NEARER,
        at: { walked: { 'lib.ts': "export * from './other';\n" }, closing: { 'lib.ts': null } },
        isLate: true,
      },
      on('lib/index.ts'),
    ],
    [
      'a global declaration file is created between the load and the walk',
      { tree: GLOBAL_TREE, at: { loaded: { 'glob.d.ts': GLOBAL } } },
      GLOBAL_GO,
    ],
    [
      'a global declaration file is deleted between the load and the walk',
      { tree: { ...GLOBAL_TREE, 'glob.d.ts': GLOBAL }, at: { loaded: { 'glob.d.ts': null } } },
      [],
    ],
    [
      'a global declaration file is there when the server loads, late: the walk had none',
      { tree: GLOBAL_TREE, at: { walked: { 'glob.d.ts': GLOBAL } }, isLate: true },
      [],
    ],
    [
      'a global declaration file is gone when the server loads, late: the walk had it',
      {
        tree: { ...GLOBAL_TREE, 'glob.d.ts': GLOBAL },
        at: { walked: { 'glob.d.ts': null } },
        isLate: true,
      },
      GLOBAL_GO,
    ],
  ])(
    '%s: the links are those of the texts the walk read, with nothing said',
    async (_, race, links) => {
      expect(await raced('typescript', race)).toEqual({ links, warnings: [] });
    },
  );
});
