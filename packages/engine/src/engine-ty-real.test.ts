// Loop 15 decisions 676 to 695 (sprint 15A): the engine with `resolve.python.checker: fill` and the REAL
// `ty server`, spawned through the production ProcessHost. What ty is not shown (decisions 686, 694): two
// packages of one workspace hold a `samples/fake.py`, and ty, whose search paths are global, reads p-a's
// for both. Every expected edge is read off the fixture by hand: Python's import rules, and python-path's
// for what a file's `samples.fake` is (its own package's). Nothing is captured from running cpg.
//
// The binary is CPG_TY. In CI it must be there (decision D7): the suite then fails without it. Elsewhere
// the suite is skipped, the reason in its title.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphNode } from '@cpg/model';
import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeProcessHost } from './checker';
import { createEngine } from './engine';
import type { IndexConfig, IndexReport, StoreTarget } from './port';

const TY = process.env['CPG_TY'] ?? '';
const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const never = new AbortController().signal;
/** Budgets a loaded machine meets, so no site times out. */
const FILL: Partial<IndexConfig> = {
  resolve: {
    checker: { perFileMs: 60_000, perSiteMs: 20_000 },
    python: { checker: 'fill', basedpyright: 'off' },
  },
};

const roots: string[] = [];
const handles: SubprocessHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) handle.kill();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

type Files = Readonly<Record<string, string>>;

const project = (name: string): string =>
  [
    '[build-system]',
    'requires = ["hatchling"]',
    'build-backend = "hatchling.build"',
    '[project]',
    `name = "${name}"`,
    'version = "0"',
    '[tool.hatch.build.targets.wheel]',
    `packages = ["${name}"]`,
    '',
  ].join('\n');

/** p-a and p-b, each with a `samples/fake.py` of the same names; ty would read p-a's for both. */
const TWO: Files = {
  'p-a/pyproject.toml': project('aa'),
  'p-a/aa/__init__.py': '',
  'p-a/samples/__init__.py': '',
  'p-a/samples/fake.py':
    'class Fake:\n    def run(self): return 1\ndef make(): return Fake()\ndef open(): return Fake()\n',
  'p-b/pyproject.toml': project('bb'),
  'p-b/bb/__init__.py': '',
  'p-b/bb/own.py': 'class Own:\n    def hi(self): return 1\n    def h(self): return 1\n',
  'p-b/samples/__init__.py': '',
  'p-b/samples/fake.py':
    'class Fake:\n    def run(self): return 1\ndef make(): return Fake()\ndef open(): return Fake()\n',
};
const USE = 'p-b/samples/use.py';
const IMPORT_OWN = 'from bb.own import Own';
/** Only a checker reads the type of a list's element, so ty alone can answer `hi`. */
const OWN = '[Own()][0].hi()';
const ownCalls = (row: number): string[] => [
  `${String(row)} hi \`p-b/bb/own.py\`/Own#hi().`,
  `${String(row)} Own \`p-b/bb/own.py\`/Own#`,
];
const MAKE = '`p-b/samples/fake.py`/make().';

async function put(files: Files): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-ty-real-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(join(root, path)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, path), text);
  }
  return root;
}

function rowOf(node: GraphNode): number {
  const location = readNodeLocation(node);
  return location.state === 'present' ? location.value.range.startRow + 1 : 0;
}

interface Answers {
  readonly report: IndexReport;
  readonly root: string;
  /** `<row, 1-based> <name> <its targets, else its status>` of each call of `file`, by row and name. */
  readonly calls: (file: string) => readonly string[];
}

async function indexed(files: Files, host: ProcessHost = nodeProcessHost()): Promise<Answers> {
  const root = await put(files);
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    {
      memoryStore: memory,
      processHost: {
        spawn(command, args, options) {
          const handle = host.spawn(command, args, options);
          handles.push(handle);
          return handle;
        },
      },
      locateTy: () => ({ kind: 'found', command: TY }),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root, ...FILL }, session, resumeFrom: null },
    () => {},
    never,
  );
  const { nodes, edges } = await memory.readAll();
  return {
    report,
    root,
    calls: (file) =>
      nodes
        .filter((node) => node.type === 'CALL' && node.id.startsWith(`file:${file}:`))
        .map((node) => ({
          row: rowOf(node),
          name: String(node.data?.['callee_name']),
          to: edges
            .filter((edge) => edge.type === 'CALLS' && edge.source === node.id)
            .map((edge) => edge.target)
            .toSorted()
            .join(' | '),
          status: String(node.data?.['resolution_status']),
        }))
        .toSorted((x, y) => x.row - y.row || x.name.localeCompare(y.name))
        .map(({ row, name, to, status }) => `${String(row)} ${name} ${to === '' ? status : to}`),
  };
}

const inM = (name: string): string => `\`m.py\`/${name}`;

describe.skipIf(TY === '' && process.env['CI'] === undefined)(
  'the engine with the real ty server (skipped when CPG_TY is not set: `uv tool install ty==1.5.0`, then CPG_TY=$(which ty))',
  () => {
    // Decision 694 point 1. Every form's file also holds a site that has nothing to do with the hidden
    // import (`OWN`, and `json.dumps` where the statement imports json too): point 4, it still answers.
    const FORMS: readonly (readonly [string, readonly string[], readonly string[]])[] = [
      [
        'import a.b',
        ['import samples.fake', '[samples.fake.make()][0].run()'],
        [`2 make ${MAKE}`, '2 run unresolved'],
      ],
      [
        'import a.b as x',
        ['import samples.fake as x', '[x.make()][0].run()'],
        [`2 make ${MAKE}`, '2 run unresolved'],
      ],
      [
        'import a.b, json: json stays',
        ['import samples.fake, json', '[samples.fake.make()][0].run()', '[json][0].dumps(1)'],
        [`2 make ${MAKE}`, '2 run unresolved', '3 dumps external'],
      ],
      [
        'from a.b import (x, over several lines',
        ['from samples.fake import (', '    Fake,', '    make,', ')', '[make()][0].run()'],
        [`5 make ${MAKE}`, '5 run unresolved'],
      ],
      [
        'from a.b import *: its names too, `open` being a builtin beside',
        ['from samples.fake import *', '[make()][0].run()', 'open()', 'len([])'],
        // python-path follows no wildcard, so `make` is open too; `len` is not one of the module's names.
        ['2 make unresolved', '2 run unresolved', '3 open unresolved', '4 len external'],
      ],
      [
        'from .b import x',
        ['from .fake import make', '[make()][0].run()'],
        [`2 make ${MAKE}`, '2 run unresolved'],
      ],
      [
        'from . import b',
        ['from . import fake', '[fake.make()][0].run()'],
        [`2 make ${MAKE}`, '2 run unresolved'],
      ],
      [
        'inside a function',
        ['def f():', '    from samples.fake import make', '    [make()][0].run()'],
        [`3 make ${MAKE}`, '3 run unresolved'],
      ],
      [
        'two on one line with ;',
        ['import json; from samples.fake import make; [make()][0].run()', '[json][0].dumps(1)'],
        [`1 make ${MAKE}`, '1 run unresolved', '2 dumps external'],
      ],
    ];
    it.each(FORMS)('%s: ty is not shown it', async (_, lines, expected) => {
      const { calls, report } = await indexed({
        ...TWO,
        [USE]: [...lines, IMPORT_OWN, OWN, ''].join('\n'),
      });
      expect(calls(USE)).toEqual([...expected, ...ownCalls(lines.length + 2)]);
      expect(report.warnings).toEqual([]);
    });

    // Points 1 and 3: python-path finds the module, so Python never reaches the other branch.
    it.each([
      ['try:', 'except ImportError:'],
      ['if TYPE_CHECKING:', 'else:'],
    ])('%s ... %s: the other branch answers nothing for the hidden name', async (first, other) => {
      const { calls } = await indexed({
        ...TWO,
        [USE]: [
          'from typing import TYPE_CHECKING',
          first,
          '    from samples.fake import Fake',
          other,
          '    class Fake:',
          '        def run(self): return 2',
          '[Fake()][0].run()',
          'def f(given: Fake): [given][0].run()',
          IMPORT_OWN,
          OWN,
          '',
        ].join('\n'),
      });
      const targets = calls(USE).filter((call) => call.includes(' run '));
      expect(targets).toEqual(['7 run unresolved', '8 run unresolved']);
      expect(calls(USE).slice(-2)).toEqual(ownCalls(10));
    });

    it('a hidden name is no outer definition of the same name, nor a builtin', async () => {
      const { calls } = await indexed({
        ...TWO,
        // `samples` and `x` are classes outside; inside they are the modules the imports bind.
        [USE]: [
          'class samples:',
          '    def go(): return 1',
          'class x:',
          '    def go(): return 1',
          'def f():',
          '    import samples.fake',
          '    samples.go()',
          'def g():',
          '    import samples.fake as x',
          '    x.go()',
          'def h():',
          '    from samples.fake import open',
          '    [open()][0].close()',
          '',
        ].join('\n'),
      });
      expect(calls(USE)).toEqual([
        '7 go unresolved',
        '10 go unresolved',
        '13 close unresolved',
        '13 open `p-b/samples/fake.py`/open().',
      ]);
    });

    it.each([
      ['\n', 'LF'],
      ['\r\n', 'CRLF'],
    ])(
      'characters of one and of two UTF-16 units before an import, line ends %j (%s): no site moves',
      async (eol) => {
        const { calls } = await indexed({
          ...TWO,
          [USE]: [
            IMPORT_OWN,
            `s = 'é𝒳'; import samples.fake; ${OWN}`,
            `s = 'é𝒳'; import samples.fake, json; ${OWN}`,
            // A one-letter name, after two of them: a token two units off is another one.
            `s = 'é𝒳'; from samples.fake import make; from .fake import Fake; [Own()][0].h()`,
            '',
          ].join(eol),
        });
        expect(calls(USE)).toEqual([
          ...ownCalls(2),
          ...ownCalls(3),
          '4 h `p-b/bb/own.py`/Own#h().',
          '4 Own `p-b/bb/own.py`/Own#',
        ]);
      },
    );

    it('a third file whose import is hidden misleads no other: what it returns is not known', async () => {
      const { calls } = await indexed({
        ...TWO,
        'p-b/bb/third.py': 'from samples.fake import Fake\ndef built(): return [Fake()]\n',
        // Asked before third.py is, in path order.
        'p-b/bb/asks.py': 'from bb.third import built\nbuilt()[0].run()\n',
      });
      expect(calls('p-b/bb/asks.py')).toEqual([
        '2 built `p-b/bb/third.py`/built().',
        '2 run unresolved',
      ]);
    });

    it('a server that dies is given the same text when it starts again', async () => {
      const inner = nodeProcessHost();
      let spawned = 0;
      const { calls, report } = await indexed(
        {
          ...TWO,
          'p-b/bb/a_first.py': `${IMPORT_OWN}\n${OWN}\n`,
          [USE]: `from samples.fake import make\n[make()][0].run()\n${IMPORT_OWN}\n${OWN}\n`,
        },
        {
          spawn(command, args, options) {
            const handle = inner.spawn(command, args, options);
            spawned += 1;
            if (spawned > 1) return handle;
            // The first life ends as soon as it is up: every document is the second's.
            handle.onStdout(() => {
              handle.kill();
            });
            return handle;
          },
        },
      );
      expect(spawned).toBe(2);
      expect(calls(USE)).toEqual([`2 make ${MAKE}`, '2 run unresolved', ...ownCalls(4)]);
      expect(report.warnings.filter((warning) => /p-a/.test(warning))).toEqual([]);
    });

    it('writes nothing in the project', async () => {
      const files: Files = {
        ...TWO,
        [USE]: 'import samples.fake\n[samples.fake.make()][0].run()\n',
      };
      const { root } = await indexed(files);
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      const paths = entries
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
      expect(new Set(paths)).toEqual(new Set(Object.keys(files).map((path) => join(root, path))));
      const texts = await Promise.all(
        Object.keys(files).map((path) => readFile(join(root, path), 'utf8')),
      );
      expect(texts).toEqual(Object.values(files));
    });

    it('beside a hidden import, a member whose own type is partly unknown still links', async () => {
      const { calls } = await indexed({
        ...TWO,
        // `absent` is installed nowhere, so what `pick` gives is `Unknown | None`.
        'p-b/bb/part.py':
          'from absent import thing\nclass Part:\n    @property\n    def pick(self) -> thing | None: return None\n',
        [USE]: 'from samples.fake import make\nfrom bb.part import Part\n[Part()][0].pick()\n',
      });
      expect(calls(USE)).toEqual([
        '3 Part `p-b/bb/part.py`/Part#',
        '3 pick `p-b/bb/part.py`/Part#pick().',
      ]);
    });

    // The first condition's own cases (decision 686).
    it('what is unique still links across packages, also through a third', async () => {
      const { calls } = await indexed({
        ...TWO,
        'p-a/aa/__init__.py': 'class Only:\n    def go(self): return 1\n',
        'p-b/bb/__init__.py': 'from aa import Only\ndef give(): return [Only()]\n',
        'p-c/pyproject.toml': project('cc'),
        'p-c/cc/__init__.py': 'from bb import give\ngive()[0].go()\n',
      });
      expect(calls('p-c/cc/__init__.py')).toEqual([
        '2 give `p-b/bb/__init__.py`/give().',
        '2 go `p-a/aa/__init__.py`/Only#go().',
      ]);
    });

    it('a module of a package root never stands for the standard library', async () => {
      const { calls } = await indexed({
        'p-a/pyproject.toml': project('aa'),
        'p-a/aa/__init__.py': '',
        'p-a/logging.py': 'def getLogger(n): return n\n',
        'p-a/json/__init__.py': 'def dumps(x): return x\n',
        'p-b/pyproject.toml': project('bb'),
        'p-b/bb/__init__.py':
          'import json\nimport logging\n[json][0].dumps(1)\n[logging][0].getLogger("x")\n',
      });
      expect(calls('p-b/bb/__init__.py')).toEqual(['3 dumps unresolved', '4 getLogger unresolved']);
    });

    it('a folder and the package inside it with one name', async () => {
      const { calls } = await indexed({
        'dd/pyproject.toml': project('dd'),
        'dd/dd/__init__.py': 'class D:\n    def hi(self): return 1\n',
        'use.py': 'from dd import D\n[D()][0].hi()\n',
      });
      expect(calls('use.py')).toEqual([
        '2 D `dd/dd/__init__.py`/D#',
        '2 hi `dd/dd/__init__.py`/D#hi().',
      ]);
    });

    // What an answer of ty's stands for (decisions 679, 682 to 684). The sites are ones python-path leaves
    // open: a name bound in a function, a member of an element. Expected: what Python runs when every
    // member of the value's type is known, a class as python-path answers a direct call of it, else nothing.
    describe('what a called value reaches', () => {
      const HEAD = [
        'from typing import Callable',
        'class Base:',
        '    def __init__(self, x): pass',
        '    def run(self): pass',
        '    @classmethod',
        '    def make(cls): return cls(1)',
        '    @property',
        '    def tool(self): return Tool()',
        'class Child(Base):',
        '    def __init__(self, x):',
        '        super().__init__(x)',
        '        self.held = Child',
        'class Plain: pass',
        'class Tool:',
        '    def __call__(self): pass',
        'def one(): pass',
        'def two(): pass',
      ];
      it.each<readonly [string, string, string, readonly string[]]>([
        ['a class behind a parameter is the class', 'def f(c: type[Base]): c(1)', 'c', ['Base#']],
        [
          'its own class, not the base that declares __init__',
          'class Low(Base): pass\ndef f(c: type[Low]): c(1)',
          'c',
          ['Low#'],
        ],
        ['a class with no __init__', 'def f(c: type[Plain]): c()', 'c', ['Plain#']],
        ['a class held by an attribute', 'def f(c: Child): c.held(1)', 'held', ['Child#']],
        [
          'one class or another',
          'def f(c: type[Base] | type[Plain]): c(1)',
          'c',
          ['Base#', 'Plain#'],
        ],
        [
          'one function or another: ty names only the first, so not all is known (decision 682)',
          'def f(k):\n    g = one if k else two\n    g()',
          'g',
          [],
        ],
        ['an object with __call__', 'def f(t: Tool): t()', 't', ['Tool#__call__().']],
        [
          'a function or a lambda: not all is known',
          'def f(k):\n    g = one if k else (lambda: 1)\n    g()',
          'g',
          [],
        ],
        ['a class or a function', 'def f(k):\n    g = Plain if k else one\n    g()', 'g', []],
        ['any callable', 'def f(g: Callable[[], int]): g()', 'g', []],
        ['a parameter with no type', 'def f(g): g()', 'g', []],
        [
          'a property that gives a callable: the getter, the name written',
          'def f(b: Base): b.tool()',
          'tool',
          ['Base#tool().'],
        ],
      ])('%s', async (_, body, name, expected) => {
        const { calls } = await indexed({ 'm.py': [...HEAD, body, ''].join('\n') });
        const row = HEAD.length + body.split('\n').length;
        const targets =
          expected.length === 0 ? 'unresolved' : expected.map(inM).toSorted().join(' | ');
        expect(calls('m.py').filter((line) => line.startsWith(`${String(row)} ${name} `))).toEqual([
          `${String(row)} ${name} ${targets}`,
        ]);
      });

      it("`cls(1)` is the method's own class; `super().__init__` stays the method", async () => {
        const { calls } = await indexed({ 'm.py': [...HEAD, ''].join('\n') });
        expect(calls('m.py')).toContain(`6 cls ${inM('Base#')}`);
        expect(calls('m.py')).toContain(`11 __init__ ${inM('Base#__init__().')}`);
      });

      it('a `.pyi` beside the `.py` it describes: the `.py` answers', async () => {
        const { calls } = await indexed({
          'lib.py': 'class K:\n    def go(self): return 1\n',
          'lib.pyi': 'class K:\n    def go(self) -> int: ...\n',
          'use.py': 'from lib import K\n[K()][0].go()\n',
        });
        expect(calls('use.py')).toContain('2 go `lib.py`/K#go().');
      });
    });
  },
);
