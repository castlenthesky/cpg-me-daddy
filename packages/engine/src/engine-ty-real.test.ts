// Loop 15 decisions 676 to 695 (sprint 15A): the engine with `resolve.python.checker: fill` and the REAL
// `ty server`, spawned through the production ProcessHost. What ty is not shown (decisions 686, 694): two
// packages of one workspace hold a `samples/fake.py`, and ty, whose search paths are global, reads p-a's
// for both. Every expected edge is read off the fixture by hand: Python's import rules, and python-path's
// for what a file's `samples.fake` is (its own package's). Nothing is captured from running cpg.
//
// The binary is CPG_TY. In CI it must be there (decision D7): the suite then fails without it. Elsewhere
// the suite is skipped, the reason in its title.
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphNode } from '@cpg/model';
import type { ProcessHost, Resolver, SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import { createTy, nodeProcessHost } from './checker';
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

/** `link` as a plain object, its methods still its own. */
const bound = (link: Resolver): Resolver => ({
  id: link.id,
  precision: link.precision,
  capabilities: link.capabilities,
  open: (workspace) => link.open(workspace),
  fileChanged: (path, text) => link.fileChanged(path, text),
  resolve: (path, refs, ctx) => link.resolve(path, refs, ctx),
  status: () => link.status(),
  close: () => link.close(),
});

/** The edges whose target a checker may name. */
const USES = new Set(['CALLS', 'IMPORTS', 'REFERENCES', 'USES_TYPE', 'INHERITS_FROM']);

interface Answers {
  readonly report: IndexReport;
  readonly nodes: readonly GraphNode[];
  readonly root: string;
  /** Each edge out of `file` that a resolved site writes: `<type> <target>`, sorted. */
  readonly uses: (file: string) => readonly string[];
  /** `<row, 1-based> <name> <its targets, else its status>` of each call of `file`, by row and name. */
  readonly calls: (file: string) => readonly string[];
}

/** `unreadable`: a file ty's link finds locked, though the pass has read it. */
async function indexed(
  files: Files,
  host: ProcessHost = nodeProcessHost(),
  unreadable?: string,
): Promise<Answers> {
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
      createTy: (options) => {
        const link = createTy(options);
        if (unreadable === undefined) return link;
        const path = join(root, unreadable);
        return {
          ...bound(link),
          open: async (workspace) => {
            await rename(path, `${path}.away`);
            await link.open(workspace);
            await rename(`${path}.away`, path);
          },
        };
      },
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
    nodes,
    root,
    uses: (file) =>
      edges
        .filter(({ type, source }) => USES.has(type ?? '') && source.includes(file))
        .map(({ type, target }) => `${type ?? ''} ${target}`)
        .toSorted(),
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
        'from a import b',
        ['from samples import fake', '[fake.make()][0].run()'],
        [`2 make ${MAKE}`, '2 run unresolved'],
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
      const { calls, report, uses } = await indexed({
        ...TWO,
        [USE]: [...lines, IMPORT_OWN, OWN, ''].join('\n'),
      });
      expect(uses(USE)).toContain('CALLS `p-b/bb/own.py`/Own#hi().');
      expect(uses(USE).filter((use) => use.includes('`p-a/'))).toEqual([]);
      expect(calls(USE)).toEqual([...expected, ...ownCalls(lines.length + 2)]);
      expect(report.warnings).toEqual([]);
    });

    // Points 1 and 3. python-path finds the module, so the import binds the name (decisions 163c and 166).
    it('try/except ImportError: the other branch answers nothing for the hidden name', async () => {
      const { calls, uses } = await indexed({
        ...TWO,
        [USE]: [
          'try:',
          '    from samples.fake import Fake',
          'except ImportError:',
          '    class Fake:',
          '        def run(self): return 2',
          '[Fake()][0].run()',
          'def f(given: Fake): [given][0].run()',
          IMPORT_OWN,
          OWN,
          '',
        ].join('\n'),
      });
      expect(calls(USE)).toEqual([
        '6 Fake `p-b/samples/fake.py`/Fake#',
        '6 run unresolved',
        '7 run unresolved',
        ...ownCalls(9),
      ]);
      expect(uses(USE).filter((use) => use.includes('`p-a/'))).toEqual([]);
    });

    it('a module nobody has: the `except` branch is what Python runs, and it answers', async () => {
      const { calls } = await indexed({
        ...TWO,
        [USE]: [
          'from .fake import make',
          'try:',
          '    from absent.mod import F',
          'except ImportError:',
          '    class F:',
          '        def run(self): return 2',
          '[F()][0].run()',
          '',
        ].join('\n'),
      });
      expect(calls(USE)).toContain('7 run `p-b/samples/use.py`/F#run().');
    });

    it('if TYPE_CHECKING, and in annotations, bases and reads: no use of the hidden name lands in p-a', async () => {
      const { uses } = await indexed({
        ...TWO,
        [USE]: [
          'from typing import TYPE_CHECKING',
          'if TYPE_CHECKING:',
          '    from samples.fake import Fake',
          'def f(given: "Fake", other: Fake) -> Fake:',
          '    [given][0].run()',
          '    return [other][0].run',
          'class Low(Fake): pass',
          '[Low()][0].run()',
          IMPORT_OWN,
          OWN,
          '',
        ].join('\n'),
      });
      expect(uses(USE)).toContain('CALLS `p-b/bb/own.py`/Own#hi().');
      expect(uses(USE).filter((use) => use.includes('`p-a/'))).toEqual([]);
    });

    // cpg gives ty the projects' folders in the order of the package names they ship.
    it.each([
      ['aa', 'p-a', 'p-b'],
      ['zz', 'p-b', 'p-a'],
    ])(
      'p-a ships %s: ty reads the copy in %s, so that package keeps its links',
      async (name, first, second) => {
        const line = 'from samples.fake import make\n[make()][0].run()\n';
        const { 'p-a/pyproject.toml': _, 'p-a/aa/__init__.py': __, ...rest } = TWO;
        const { calls } = await indexed({
          ...rest,
          'p-a/pyproject.toml': project(name),
          [`p-a/${name}/__init__.py`]: '',
          'p-a/samples/use.py': line,
          'p-b/samples/use.py': line,
        });
        expect(calls(`${first}/samples/use.py`)).toEqual([
          `2 make \`${first}/samples/fake.py\`/make().`,
          `2 run \`${first}/samples/fake.py\`/Fake#run().`,
        ]);
        expect(calls(`${second}/samples/use.py`)).toEqual([
          `2 make \`${second}/samples/fake.py\`/make().`,
          '2 run unresolved',
        ]);
      },
    );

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

    it('a file that cannot be read when ty starts and is never asked: no edge rests on its import (decision 700)', async () => {
      const files: Files = {
        ...TWO,
        // No site of its own that ty is asked for: `make` is python-path's.
        'p-b/bb/third.py': 'from samples.fake import make\nbuilt = [make()]\n',
        [USE]: 'from bb.third import built\nbuilt[0].run()\n',
      };
      const open = await indexed(files);
      expect(open.calls(USE)).toEqual(['2 run unresolved']);
      const { calls, report } = await indexed(files, nodeProcessHost(), 'p-b/bb/third.py');
      expect(calls(USE)).toEqual(['2 run unresolved']);
      expect(report.warnings).toHaveLength(1);
      expect(report.warnings[0]).toContain('p-b/bb/third.py');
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
      // One warning at most, and only of sites the first life took with it.
      for (const warning of report.warnings) expect(warning).toMatch(/ty did not answer|degraded/);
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
          'one function or another',
          'def num(n: int) -> int: return n\ndef f(k):\n    g = one if k else num\n    g()',
          'g',
          ['num().', 'one().'],
        ],
        [
          'one object with __call__ or another',
          'class Num:\n    def __call__(self, n: int) -> int: return n\ndef f(t: Tool | Num): t(8)',
          't',
          ['Num#__call__().', 'Tool#__call__().'],
        ],
        ['one function', 'def f():\n    g = one\n    g()', 'g', ['one().']],
        ["a parameter's default is not what is passed", 'def f(g=one): g()', 'g', []],
        [
          'an attribute set again to a value of no known type',
          'class H:\n    def __init__(self, v):\n        self.k = one\n        self.k = v\ndef f(h: H): h.k()',
          'k',
          [],
        ],
        [
          'a name from a module nobody has',
          'from absent import thing\ndef f():\n    t = thing\n    t()',
          't',
          [],
        ],
        [
          'a method decorated into an object: the def (decision 684)',
          'class Deco:\n    def __init__(self, fn): pass\n    def __call__(self): pass\nclass H:\n    @Deco\n    def m(self): pass\ndef f(h: H): h.m()',
          'm',
          ['H#m().'],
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

      // ty 1.5.0 folds what has one and the same signature into the first and names no other.
      describe.each([
        ['functions', 'def f(k):\n    g = one if k else two\n    g()', 'g', ['one().', 'two().']],
        [
          'objects with __call__',
          'class Pick:\n    def __call__(self): pass\ndef f(g: Tool | Pick): g()',
          'g',
          ['Pick#__call__().', 'Tool#__call__().'],
        ],
      ])('one or another of two %s with the same signature', (_what, body, name, both) => {
        const linked = async () => {
          const { calls } = await indexed({ 'm.py': `${[...HEAD, body].join('\n')}\n` });
          const line = calls('m.py').findLast((call) => call.split(' ')[1] === name) ?? '';
          return both.filter((target) => line.includes(`\`m.py\`/${target}`));
        };
        // A known loss: Python may run either (loop 15 decision 703).
        it.fails('gives both', async () => {
          expect(await linked()).toEqual(both);
        });
        it('never gives one as if it were the only one', async () => {
          expect(await linked()).not.toHaveLength(1);
        });
      });

      it('an overload set is one definition: resolved, not ambiguous (decision 679a)', async () => {
        const { nodes, calls } = await indexed({
          'm.py': [
            'from typing import overload',
            'class K:',
            '    @overload',
            '    def go(self, x: int) -> int: ...',
            '    @overload',
            '    def go(self, x: str) -> str: ...',
            '    def go(self, x): return x',
            '[K()][0].go(1)',
            '',
          ].join('\n'),
        });
        expect(calls('m.py')).toContain('8 go `m.py`/K#go().');
        const statusOf = nodes.find(({ data }) => data?.['callee_name'] === 'go')?.data;
        expect(statusOf?.['resolution_status']).not.toBe('ambiguous');
      });

      it('a class named in an annotation is used as a type; a function named there is not (decision 685)', async () => {
        const { uses } = await indexed({
          'lib/__init__.py': '',
          'lib/m.py': 'class K: pass\ndef fn(): pass\n',
          'use.py': 'import lib.m\nm = lib.m\ndef f(a: m.K, b: m.fn): pass\n',
        });
        const types = uses('use.py').filter((use) => use.startsWith('USES_TYPE'));
        expect(types).toEqual(['USES_TYPE `lib/m.py`/K#']);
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
