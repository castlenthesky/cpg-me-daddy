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
import { readNodeLocation, type GraphEdge, type GraphNode } from '@cpg/model';
import type { ProcessHost, Resolver, SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
    python: { checker: 'fill' },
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
  nextRound: async () => link.nextRound?.(),
  status: () => link.status(),
  close: () => link.close(),
});

/** The edges whose target a checker may name. */
const USES = new Set(['CALLS', 'IMPORTS', 'REFERENCES', 'USES_TYPE', 'INHERITS_FROM']);

interface Answers {
  readonly report: IndexReport;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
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
  wrapped: (link: Resolver) => Resolver = (link) => link,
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
        if (unreadable === undefined) return wrapped(link);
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
    edges,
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

/** A module whose `make` gives a list of a class with `method`, and a script beside it that uses it. */
const storeOf = (method: string): string =>
  `class Row:\n    def ${method}(self): return 1\ndef make(): return [Row()]\n`;
const mainOf = (method: string): string =>
  `from store import make\nif __name__ == '__main__':\n    make()[0].${method}()\n`;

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

    it('a file that is not there when ty starts and is never asked: no edge rests on its import (decisions 700 and 770)', async () => {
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
      expect(report.warnings).toEqual([
        expect.stringMatching(/^ty was not asked \d+ site\(s\): p-b\/bb\/third\.py changed while/),
        expect.stringMatching(/^resolve: \d+ degraded batch\(es\)/),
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
      // One warning at most, and only of sites the first life took with it.
      for (const warning of report.warnings) expect(warning).toMatch(/ty did not answer|degraded/);
    });

    // Loop 15 decision 809: both looks are one server's.
    describe('the second look, of the same server', () => {
      const PARTS = 'class Part:\n    def go(self): return 1\n';
      const LATER: Files = {
        'm.py': [
          'from absent import Unres',
          'from parts import Part',
          'class A(Unres):',
          '    def __init__(self):',
          '        self.part = Part()',
          '    def use(self):',
          '        self.part.go()',
          '',
        ].join('\n'),
        'parts.py': PARTS,
      };
      const GOES = '7 go `parts.py`/Part#go().';
      /** LATER indexed; what the link asked to be asked again, and how many servers there were. */
      async function looked(began: (server: SubprocessHandle) => Promise<void> = async () => {}) {
        const again: string[] = [];
        const servers: SubprocessHandle[] = [];
        const inner = nodeProcessHost();
        const host: ProcessHost = {
          spawn(command, args, options) {
            const handle = inner.spawn(command, args, options);
            servers.push(handle);
            return handle;
          },
        };
        const { calls, report } = await indexed(LATER, host, undefined, (link) => ({
          ...bound(link),
          resolve: async (path, refs, ctx) => {
            const batch = await link.resolve(path, refs, ctx);
            again.push(...(batch.again ?? []).map((id) => `${path} ${id}`));
            return batch;
          },
          nextRound: async () => {
            await link.nextRound?.();
            for (const server of servers.slice(-1)) await began(server);
          },
        }));
        return { again, calls: calls('m.py'), servers: servers.length, warnings: report.warnings };
      }

      it('links what the first leaves, with one process for both', async () => {
        const { again, calls, servers, warnings } = await looked();
        expect(again).toEqual([expect.stringMatching(/^m\.py /)]);
        expect(calls).toContain(GOES);
        expect([servers, warnings]).toEqual([1, []]);
      });

      it('a server that dies as it begins is given its texts when it starts again', async () => {
        const { calls, servers, warnings } = await looked(
          (server) =>
            new Promise((gone) => {
              server.onExit(() => gone());
              server.kill();
            }),
        );
        expect(calls).toContain(GOES);
        expect([servers, warnings]).toEqual([2, []]);
      });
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

    // Loop 15 item 2, decision 715 and C1's condition 4. `absent` is installed nowhere, so `Unres` and
    // `Meta` are Unknown to ty. Python looks an attribute up in the class, then in each base in order: what
    // the class or a base before the first unknown one gives is certain, anything after it is not.
    describe('a class with a base ty does not know', () => {
      const HEAD = [
        'from contextlib import contextmanager',
        'from typing import Any, Generic, Iterator, TypeVar',
        'from absent import Meta, Unres',
        'T = TypeVar("T")',
        'class Part:',
        '    def go(self): return 1',
        'class Early:',
        '    def __init__(self): self.early = Part()',
        'class Late:',
        '    def __init__(self): self.late = Part()',
      ];
      const USE_ALL = ['    def use(self):', '        self.early.go()', '        self.late.go()'];
      const OWN_PART = ['    def __init__(self): self.part = Part()'];
      const USE_PART = ['    def use(self): self.part.go()'];
      const GO = inM('Part#go().');
      /** The targets of each `go` in `rows`, in order, under HEAD. */
      const goesIn = async (rows: readonly string[], more: Files = {}): Promise<string[]> => {
        const { calls, report } = await indexed({
          ...more,
          'm.py': [...HEAD, ...rows, ''].join('\n'),
        });
        expect(report.warnings).toEqual([]);
        return calls('m.py').flatMap((call) => {
          const [, name, ...to] = call.split(' ');
          return name === 'go' ? [to.join(' ')] : [];
        });
      };

      it.each<readonly [string, readonly string[], readonly string[]]>([
        ['its own field', ['class A(Unres):', ...OWN_PART, ...USE_PART], [GO]],
        [
          'a base before the unknown one',
          ['class A(Early, Unres, Late):', ...USE_ALL],
          [GO, 'unresolved'],
        ],
        [
          'a base before it, after one that stands on a builtin',
          ['class M(Exception): pass', 'class A(M, Early, Unres, Late):', ...USE_ALL],
          [GO, 'unresolved'],
        ],
        [
          'a base after it: not known',
          ['class A(Unres, Early, Late):', ...USE_ALL],
          ['unresolved', 'unresolved'],
        ],
        [
          'a field nothing known declares',
          ['class A(Unres):', '    def use(self): self.gone.go()'],
          ['unresolved'],
        ],
        [
          'a field that may be what the caller gave: not known',
          [
            'class A(Unres):',
            '    def __init__(self, given):',
            '        self.part = given',
            '        if not given: self.part = Part()',
            ...USE_PART,
          ],
          ['unresolved'],
        ],
        [
          'the same, when what the caller gives is declared Any',
          [
            'class A(Unres):',
            '    def __init__(self, given: Any):',
            '        self.part = given',
            '        if not given: self.part = Part()',
            ...USE_PART,
          ],
          ['unresolved'],
        ],
        [
          'a call after the unknown base goes with it',
          [
            'def make(): return Late',
            'class A(Unres, make()):',
            ...OWN_PART,
            ...USE_PART,
            '    def two(self): self.late.go()',
          ],
          [GO, 'unresolved'],
        ],
        // Python's order is A, Mixin, Unres, Late, and B, R, O, Unres, Late: what Late gives may be hidden.
        [
          'a class that stands before the unknown base and again after it',
          [
            'class Mixin(Late): pass',
            'class A(Mixin, Unres, Late):',
            '    def __init__(self): self.part = Part()',
            ...USE_PART,
            '    def two(self): self.late.go()',
          ],
          [GO, 'unresolved'],
        ],
        [
          'the same, through a base that is open itself',
          [
            'class O(Unres, Late): pass',
            'class R(Late): pass',
            'class B(R, O):',
            '    def __init__(self): self.part = Part()',
            ...USE_PART,
            '    def two(self): self.late.go()',
          ],
          [GO, 'unresolved'],
        ],
        [
          'a field that is declared, or None',
          [
            'class A(Unres):',
            '    def __init__(self, given: Part | None = None): self.part = given',
            ...USE_PART,
          ],
          [GO],
        ],
        [
          'a subclass of such a class',
          ['class A(Unres):', ...OWN_PART, 'class B(A):', ...USE_PART],
          [GO],
        ],
        [
          'a subclass, and a base after it',
          [
            'class A(Unres):',
            ...OWN_PART,
            'class B(A, Late):',
            ...USE_PART,
            '    def two(self): self.late.go()',
          ],
          [GO, 'unresolved'],
        ],
        ['Generic[T] beside it', ['class A(Unres, Generic[T]):', ...OWN_PART, ...USE_PART], [GO]],
        [
          'a metaclass and a keyword beside it',
          ['class A(Unres, metaclass=Meta, flag=True):', ...OWN_PART, ...USE_PART],
          [GO],
        ],
        [
          'bases over several lines, with comments',
          [
            'class A(',
            "    Early,  # it's first (of three,",
            '    Unres,',
            '    # Late, is not known',
            '    Late,',
            '):',
            ...USE_ALL,
          ],
          [GO, 'unresolved'],
        ],
      ])('%s', async (_, rows, expected) => {
        expect(await goesIn(rows)).toEqual(expected);
      });

      // The review of the code: each linked before, and Python runs something else.
      it.each<readonly [string, readonly string[], readonly string[]]>([
        [
          'an open base that leads to a class after the unknown one: C, Mid, Unres2, Base',
          [
            'from absent import Unres2',
            'class Base(Unres):',
            '    def __init__(self): self.late = Part()',
            'class Mid(Base): pass',
            'class C(Mid, Unres2, Base):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved'],
        ],
        [
          'an unknown base that is one of two classes',
          [
            'import os',
            'class Mixin(Late): pass',
            'class One(Late): pass',
            'class Two(Late): pass',
            'Either = One if os.environ.get("X") else Two',
            'class A(Mixin, Either):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved'],
        ],
        [
          'one of two classes, by an if',
          [
            'import os',
            'class Mixin(Late): pass',
            'class One(Late): pass',
            'class Two(Late): pass',
            'if os.environ.get("X"): Either = One',
            'else: Either = Two',
            'class A(Mixin, Either):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved'],
        ],
        [
          'what a library gave for a class of the workspace',
          [
            'from absent import wrap',
            'class Mixin(Late): pass',
            'class A(Mixin, wrap(Late)):',
            '    def two(self): self.late.go()',
            'Made = wrap(Late)',
            'class B(Mixin, Made):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved', 'unresolved'],
        ],
        [
          'a line break with a backslash between the bases',
          ['class A(Unres, \\', '        Generic[T], Late):', '    def two(self): self.late.go()'],
          ['unresolved'],
        ],
        [
          'a `__getattr__`: the unknown base may have the name',
          [
            'class A(Unres):',
            '    def __getattr__(self, name) -> Part: return Part()',
            '    def two(self): self.other.go()',
          ],
          ['unresolved'],
        ],
        [
          'a `__getattribute__`',
          [
            'class A(Unres):',
            '    def __getattribute__(self, name) -> Part: return Part()',
            '    def two(self): self.other.go()',
          ],
          ['unresolved'],
        ],
        [
          'a reflected operator: the unknown base may have the plain one',
          [
            'class Known:',
            '    def __radd__(self, other) -> Part: return Part()',
            'class A(Unres): pass',
            'def f(a: A, k: Known):',
            '    r = a + k',
            '    r.go()',
          ],
          ['unresolved'],
        ],
        [
          'a loop over a class with `__getitem__`: the unknown base may have `__iter__`',
          [
            'class A(Unres):',
            '    def __getitem__(self, i: int) -> Part: return Part()',
            'def f(a: A):',
            '    for part in a: part.go()',
          ],
          ['unresolved'],
        ],
        [
          'a class of a file that is not indexed: it may be a Late, and set `late` itself',
          [
            'from .gone import Gone',
            'class Mixin(Late): pass',
            'class A(Mixin, Gone):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved'],
        ],
        [
          'the same, through its module',
          [
            'from . import gone',
            'class Mixin(Late): pass',
            'class A(Mixin, gone.Gone):',
            '    def two(self): self.late.go()',
          ],
          ['unresolved'],
        ],
        // And what stays known.
        [
          'the same with a module that is not installed, which knows no Late',
          [
            'import absent',
            'class Mixin(Late): pass',
            'class A(Mixin, absent.Gone):',
            '    def two(self): self.late.go()',
          ],
          [GO],
        ],
        [
          'a class with a library base, before one the library says nothing of',
          [
            'class Err(Late, ValueError): pass',
            'class A(Err, Any):',
            '    def two(self): self.late.go()',
          ],
          [GO],
        ],
        [
          'a `__getattr__` of a class with no unknown base',
          [
            'class Known:',
            '    def __getattr__(self, name) -> Part: return Part()',
            'class A(Unres):',
            '    def __init__(self): self.known = Known()',
            '    def two(self): self.known.other.go()',
          ],
          [GO],
        ],
        [
          'an operator the class has itself',
          [
            'class A(Unres):',
            '    def __add__(self, other) -> Part: return Part()',
            'def f(a: A):',
            '    r = a + 1',
            '    r.go()',
          ],
          [GO],
        ],
        [
          'a loop over a class with its own `__iter__`',
          [
            'class A(Unres):',
            '    def __iter__(self) -> Iterator[Part]: yield Part()',
            'def f(a: A):',
            '    for part in a: part.go()',
          ],
          [GO],
        ],
        [
          'an item of a class that has both `__getitem__` and `__iter__`',
          [
            'class A(Unres):',
            '    def __iter__(self) -> Iterator[Part]: yield Part()',
            '    def __getitem__(self, i: int) -> Part: return Part()',
            'def f(a: A):',
            '    a[0].go()',
          ],
          [GO],
        ],
        [
          'the same, read of a field that only the second look knows',
          [
            'class A(Unres):',
            '    def __iter__(self) -> Iterator[Part]: yield Part()',
            '    def __getitem__(self, i: int) -> Part: return Part()',
            'class B(Unres):',
            '    def __init__(self): self.a = A()',
            '    def two(self): self.a[0].go()',
          ],
          [GO],
        ],
        [
          'a class listed again after the one that leads to it: E, D, Base, Unres',
          [
            'class Base(Unres):',
            '    def __init__(self): self.late = Part()',
            'class D(Base): pass',
            'class E(D, Base):',
            '    def two(self): self.late.go()',
          ],
          [GO],
        ],
      ])('%s', async (_, rows, expected) => {
        expect(await goesIn(rows)).toEqual(expected);
      });

      it('a `__getattr__` that a base in another file declares', async () => {
        const got = await goesIn(
          ['from base import Base', 'class A(Base, Unres):', '    def two(self): self.other.go()'],
          {
            'base.py':
              'class Part:\n    def go(self): return 1\nclass Base:\n    def __getattr__(self, name) -> Part: return Part()\n',
          },
        );
        expect(got).toEqual(['unresolved']);
      });

      // cpg knows which `Fake` it is, and ty would take another: it may be a Late, and set `late` itself.
      it('a base whose import is hidden from ty', async () => {
        const late =
          'class Part:\n    def go(self): return 1\nclass Late:\n    def __init__(self): self.late = Part()\nclass Mixin(Late): pass\n';
        const { calls } = await indexed({
          ...TWO,
          'p-b/bb/late.py': late,
          [USE]: [
            'from samples.fake import Fake',
            'from bb.late import Mixin',
            'class A(Mixin, Fake):',
            '    def two(self): self.late.go()',
            '',
          ].join('\n'),
        });
        expect(calls(USE)).toEqual(['4 go unresolved']);
      });

      it('an unknown base two modules up', async () => {
        const got = await goesIn(
          [
            'from two import Two',
            'class A(Two, Late):',
            '    def use(self):',
            '        self.one.run()',
            '        self.late.go()',
          ],
          {
            'one.py':
              'from absent import Unres\nclass Held:\n    def run(self): return 1\nclass One(Unres):\n    def __init__(self): self.one = Held()\n',
            'two.py': 'from one import One\nclass Two(One): pass\n',
          },
        );
        expect(got).toEqual(['unresolved']);
        const { calls } = await indexed({
          'one.py':
            'from absent import Unres\nclass Held:\n    def run(self): return 1\nclass One(Unres):\n    def __init__(self): self.one = Held()\n',
          'two.py': 'from one import One\nclass Two(One): pass\n',
          'm.py': 'from two import Two\nclass A(Two):\n    def use(self): self.one.run()\n',
        });
        expect(calls('m.py')).toEqual(['3 run `one.py`/Held#run().']);
      });

      it('a member of a library’s value is external; one through a dunder name stays open (condition 5)', async () => {
        const { calls } = await indexed({
          'm.py': [
            'from absent import Unres',
            'class A(Unres):',
            '    def __init__(self): self.name = "x"',
            '    def use(self):',
            '        self.name.upper()',
            '        self.__class__.__name__.lower()',
            '        type(self).__name__.lower()',
            '',
          ].join('\n'),
        });
        const got = calls('m.py').filter((call) => / (?:upper|lower) /.test(call));
        expect(got).toEqual(['5 upper external', '6 lower unresolved', '7 lower unresolved']);
      });

      // ty prints `Unknown` for `self.part.pr` either way: only what it is read of says which `pr` it is.
      it.each<readonly [string, readonly string[], readonly string[]]>([
        ['a part', ['self.part = Part2()'], [`REFERENCES ${inM('Part2#pr().')}`]],
        [
          'what the caller gave, or a part',
          ['self.part = given', '        if not given: self.part = Part2()'],
          [],
        ],
      ])('a property that gives something unknown, read of %s', async (_, body, expected) => {
        const { uses } = await indexed({
          'm.py': [
            ...HEAD,
            'class Part2:',
            '    @property',
            '    def pr(self): return Unres()',
            'class A(Unres):',
            '    def __init__(self, given):',
            `        ${body.join('\n')}`,
            '    def use(self): return self.part.pr',
            '',
          ].join('\n'),
        });
        expect(uses('m.py').filter((use) => use.includes('#pr()'))).toEqual(expected);
      });

      // A dataclass generates its `__init__`, and ty names the one above it for that. Under a decorator
      // `inner` is what runs, and the written method is the answer all the same (decision 684): `inner`
      // is what the decorator makes of it. ty says `inner` itself without `functools.wraps`, which
      // declares `inner` to be the method it wraps; with it, it says nothing.
      it.each<readonly [string, readonly string[], string]>([
        [
          'one a dataclass generates',
          ['@dataclass', 'class Mid(Top):', '    x: int'],
          'unresolved',
        ],
        [
          'one under a decorator with no types',
          ['class Mid:', '    @wrapped', '    def __init__(self, x): pass'],
          inM('Mid#__init__().'),
        ],
        [
          'one under a decorator without functools.wraps, for which ty names the wrapper',
          ['class Mid:', '    @bare', '    def __init__(self, x): pass'],
          inM('Mid#__init__().'),
        ],
      ])('`super().__init__()`: %s', async (_, mid, expected) => {
        const { calls } = await indexed({
          'm.py': [
            'from dataclasses import dataclass',
            'from functools import wraps',
            'def bare(f):',
            '    def inner(*a, **k): return f(*a, **k)',
            '    return inner',
            'def wrapped(f):',
            '    @wraps(f)',
            '    def inner(*a, **k): return f(*a, **k)',
            '    return inner',
            'class Top:',
            '    def __init__(self, y): pass',
            ...mid,
            'class Kid(Mid):',
            '    def __init__(self): super().__init__(1)',
            '',
          ].join('\n'),
        });
        expect(calls('m.py').filter((call) => call.includes(' __init__ '))).toEqual([
          `16 __init__ ${expected}`,
        ]);
      });

      // C3: where ty names only what stands behind `go`, the call goes to `go`, a def or a field, as
      // `self.go()` does (decisions 684, 597 and 708).
      it.each<readonly [string, readonly string[], readonly string[], string]>([
        [
          'a decorator used with an argument and without one',
          ['@either', 'def go(self): pass'],
          ['class Kid(Mid):'],
          inM('Mid#go().'),
        ],
        [
          'a field that a call gives a function',
          ['go = proxy(dir)', ''],
          ['class Kid(Mid):'],
          inM('Mid#go.'),
        ],
        ['a function of another name', ['go = other', ''], ['class Kid(Mid):'], inM('Mid#go.')],
        [
          'a property that gives a function: its getter, as for `self.go()`',
          ['@property', 'def go(self): return other'],
          ['class Kid(Mid):'],
          inM('Mid#go().'),
        ],
        [
          'an unknown base may hide it',
          ['go = proxy(dir)', ''],
          ['class Kid(Unres, Mid):'],
          'unresolved',
        ],
        [
          'the unknown base comes after it',
          ['@either', 'def go(self): pass'],
          ['class Kid(Mid, Unres):'],
          inM('Mid#go().'),
        ],
      ])('`super().go()`: %s', async (_, body, head, expected) => {
        const { calls } = await indexed({
          'm.py': [
            'from functools import wraps',
            'from absent import Unres',
            'def either(message):',
            '    def decorator(func):',
            '        @wraps(func)',
            '        def inner(*args, **kwargs): return func(*args, **kwargs)',
            '        return inner',
            '    if callable(message): return decorator(message)',
            '    return decorator',
            'def proxy(f):',
            '    def inner(self): return f(self)',
            '    return inner',
            'def other(self): pass',
            'class Mid:',
            ...body.map((line) => `    ${line}`),
            ...head,
            '    def go(self): super().go()',
            '',
          ].join('\n'),
        });
        expect(calls('m.py').filter((call) => call.includes(' go '))).toEqual([
          `18 go ${expected}`,
        ]);
      });

      // Condition 3: the answer for `super().held()` changes no other site of the file.
      it('`super().m()` of a context manager is the method; what its `with` binds is as before', async () => {
        const { calls } = await indexed({
          'm.py': [
            ...HEAD,
            'class Cm:',
            '    @contextmanager',
            '    def held(self) -> Iterator[Part]: yield Part()',
            'class Kid(Cm):',
            '    @contextmanager',
            '    def held(self) -> Iterator[Part]:',
            '        with super().held() as p:',
            '            p.go()',
            '            yield p',
            '    def use(self):',
            '        with self.held() as q: q.go()',
            '        with [Cm()][0].held() as r: r.go()',
            '',
          ].join('\n'),
        });
        const HELD = inM('Cm#held().');
        expect(calls('m.py').filter((call) => / (?:go|held) /.test(call))).toEqual([
          `17 held ${HELD}`,
          `18 go ${GO}`,
          `21 go ${GO}`,
          `21 held ${inM('Kid#held().')}`,
          `22 go ${GO}`,
          `22 held ${HELD}`,
        ]);
      });

      it.each<readonly [string, readonly string[], string]>([
        ['the base before the unknown one has it', ['class Kid(Cm, Unres):'], inM('Cm#held().')],
        ['the unknown one comes first', ['class Kid(Unres, Cm):'], 'unresolved'],
        ['no known base has it', ['class Kid(Unres):'], 'unresolved'],
      ])('`super().held()`: %s', async (_, head, expected) => {
        const { calls } = await indexed({
          'm.py': [
            ...HEAD,
            'class Cm:',
            '    @contextmanager',
            '    def held(self): yield Part()',
            ...head,
            '    @contextmanager',
            '    def held(self):',
            '        with super().held() as p: yield p',
            '',
          ].join('\n'),
        });
        expect(calls('m.py').filter((call) => call.includes(' held '))).toEqual([
          `17 held ${expected}`,
        ]);
      });
    });

    // Loop 15 item 1: the name in `@y.setter` is what `y` was one statement above.
    it('`@y.setter` reads the name above it: a getter is one, `y = property(f)` is no function', async () => {
      const { uses } = await indexed({
        'm.py': [
          'def f(self): return 1',
          'class D:',
          '    y = property(f)',
          '    @y.setter',
          '    def y(self, v): pass',
          'class G:',
          '    @property',
          '    def z(self): return 1',
          '    @z.setter',
          '    def z(self, v): pass',
          '',
        ].join('\n'),
      });
      expect(uses('m.py').filter((use) => use.startsWith('REFERENCES'))).toEqual([
        `REFERENCES ${inM('G#z().')}`,
        `REFERENCES ${inM('f().')}`,
      ]);
    });

    // Loop 15 item 3: `python D/main.py` puts D first on sys.path; `python -m H` runs from above H.
    describe('a module beside a script', () => {
      it('ty reads it too, so what it gives is typed', async () => {
        const { calls, uses } = await indexed({
          'd/__init__.py': '',
          'd/store.py': storeOf('go'),
          'd/main.py': mainOf('go'),
        });
        expect(uses('d/main.py')).toContain('IMPORTS `d/store.py`/make().');
        expect(calls('d/main.py')).toEqual([
          '3 go `d/store.py`/Row#go().',
          '3 make `d/store.py`/make().',
        ]);
      });

      it('two scripts’ folders with one module name: neither reads the other’s', async () => {
        const { calls } = await indexed({
          'a/__init__.py': '',
          'a/store.py': storeOf('go'),
          'a/main.py': mainOf('go'),
          'b/__init__.py': '',
          'b/store.py': storeOf('run'),
          'b/main.py': mainOf('run'),
        });
        expect(calls('a/main.py')).toEqual([
          '3 go `a/store.py`/Row#go().',
          '3 make `a/store.py`/make().',
        ]);
        // ty has one search order for all files and reads a/store.py for `store`: what python-path
        // cannot tell of b's stays open, never a's.
        expect(calls('b/main.py')).toEqual(['3 make `b/store.py`/make().', '3 run unresolved']);
      });

      it('a folder with a `__main__.py`, by its own name', async () => {
        const files = {
          'tools/__init__.py': '',
          'tools/check/__init__.py': '',
          'tools/check/__main__.py': 'from check.flow import start\nstart()\n',
          'tools/check/store.py': storeOf('go'),
          'tools/check/flow.py': 'from check.store import make\ndef start(): make()[0].go()\n',
        };
        const { calls } = await indexed(files);
        expect(calls('tools/check/__main__.py')).toEqual([
          '2 start `tools/check/flow.py`/start().',
        ]);
        expect(calls('tools/check/flow.py')).toEqual([
          '2 go `tools/check/store.py`/Row#go().',
          '2 make `tools/check/store.py`/make().',
        ]);
        const { 'tools/check/__main__.py': _main, ...rest } = files;
        const without = await indexed(rest);
        expect(without.calls('tools/check/flow.py')).toEqual([
          '2 go unresolved',
          '2 make unresolved',
        ]);
      });
    });

    // Loop 15 item 4 (decision 699), with a library that is installed nowhere and one that is here.
    it('a name the function imports is never the module’s def of that name', async () => {
      const { calls } = await indexed({
        'lib.py': 'def json(): pass\n',
        'm.py': [
          'def json(): pass',
          'def f():',
          '    from absent import json',
          '    json()',
          'def g():',
          '    from lib import json',
          '    json()',
          '    def h(): json()',
          'def k():',
          '    from absent import json',
          '    def h(): json()',
          'def n():',
          '    from absent import json',
          '    def json(): pass',
          '    json()',
          'def p():',
          '    from lib import json',
          '    def json(): pass',
          '    json()',
          '    def h(): json()',
          'json()',
          '',
        ].join('\n'),
      });
      expect(calls('m.py')).toEqual([
        '4 json unresolved',
        '7 json `lib.py`/json().',
        '8 json `lib.py`/json().',
        '11 json unresolved',
        `15 json ${inM('n().json().')}`,
        `19 json ${inM('p().json().')}`,
        `20 json ${inM('p().json().')}`,
        `21 json ${inM('json().')}`,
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

    // Loop 15 decision 736. After `#=`, all that a line links to: `<edge type> <target>...`, the target's
    // file without `.py`, a `?` before one that is `ambiguous` (confidence 0.5 where it has one), and nothing
    // for no link. Read off two runs of the program under CPython, one without `fastlib` and one with it:
    // where they differ, the source does not decide.
    describe('a def or class that stands in for an import, and the module Python was started with', () => {
      const WORKSPACE: Readonly<Record<string, readonly string[]>> = {
        'p/__init__.py': [],
        'p/compat.py': [
          'def early(): return 1',
          'try:',
          '    from fastlib import Codec, pack, LIMIT, later, early, Two',
          'except ImportError:',
          '    class Codec:',
          '        def turn(self):',
          // Only the class of this handler runs it, so its own name is certain, and so are its members.
          '            return Codec()  #= CALLS p/compat/Codec#',
          '        def inside(self):',
          '            own: Codec = self  #= USES_TYPE p/compat/Codec#',
          '            own.turn()  #= CALLS p/compat/Codec#turn().',
          '            self.turn()  #= CALLS p/compat/Codec#turn().',
          '            return Codec  #= REFERENCES p/compat/Codec#',
          '        cb = lambda self: 1',
          '        class Meta:',
          '            def go(self): return 1',
          '    def pack(x): return pack(x[1:]) if x else x  #= CALLS p/compat/pack().',
          '    LIMIT = None',
          '    def later(): return 1',
          '    def early(): return 2',
          // Two of one name and one SYMBOL: where either runs, it is the only one.
          '    if len(__name__) > 9:',
          '        class Two:',
          '            def again(self): return Two()  #= CALLS p/compat/Two#',
          '    else:',
          '        class Two:',
          '            def again(self): return Two()  #= CALLS p/compat/Two#',
          // Bound again whatever became of the import; both defs have one SYMBOL (decision 546).
          'def later(): return 2',
          'def own(): return Codec().turn()  #= CALLS ?p/compat/Codec# ?p/compat/Codec#turn().',
          'def local():',
          '    try:',
          '        from fastlib import Inner',
          '    except ImportError:',
          '        class Inner:',
          '            def go(self): return 3',
          // No link yet: ty names the import's own line beside the class.
          '    made = Inner()',
          '    return made.go()  #= CALLS ?p/compat/local().Inner#go().',
        ],
        'p/use.py': [
          // LIMIT, a fallback variable, stays certain (736).
          'from .compat import Codec, pack  #= IMPORTS ?p/compat/Codec# ?p/compat/pack().',
          'from .compat import LIMIT, later  #= IMPORTS p/compat/LIMIT. p/compat/later().',
          // The def before the `try` has the SYMBOL too, but the library's `early` takes its place.
          'from .compat import early, Two  #= IMPORTS ?p/compat/Two# ?p/compat/early().',
          'from . import compat  #= IMPORTS p/compat/',
          'def run(x: Codec):  #= USES_TYPE ?p/compat/Codec#',
          '    x.turn()  #= CALLS ?p/compat/Codec#turn().',
          // A field of the class is a member of it, not a fallback variable.
          '    x.cb()  #= CALLS ?p/compat/Codec#cb.',
          '    Codec.Meta().go()  #= CALLS ?p/compat/Codec#Meta# ?p/compat/Codec#Meta#go().; REFERENCES ?p/compat/Codec#',
          '    pack((Codec(), later()))  #= CALLS ?p/compat/Codec# ?p/compat/pack(). p/compat/later().',
          // No link yet, as above.
          '    made = compat.Codec()',
          '    made.turn()  #= CALLS ?p/compat/Codec#turn().',
          '    early(), Two()  #= CALLS ?p/compat/Two# ?p/compat/early().',
          '    return pack  #= REFERENCES ?p/compat/pack().',
          // INHERITS_FROM has no status to say it with, so an ambiguous base has no edge (decision 126).
          'class Sub(Codec): pass  #=',
        ],
        // The names through a second file.
        'p/again.py': ['from .compat import Codec as Coder, pack'],
        'p/far.py': [
          'from .again import Coder, pack  #= IMPORTS ?p/compat/Codec# ?p/compat/pack().',
          'pack(Coder())  #= CALLS ?p/compat/Codec# ?p/compat/pack().',
        ],
        // The import is of the workspace, so it succeeds and is the answer (decisions 166 and 315a).
        'p/quick.py': ['class Engine:', '    def go(self): return 1', 'def start(n): return n'],
        'p/owned.py': [
          'try:',
          '    from .quick import Engine, start  #= IMPORTS p/quick/Engine# p/quick/start().',
          'except ImportError:',
          '    class Engine:',
          '        def go(self): return 3',
          '    def start(n): return 4',
        ],
        'p/drive.py': [
          'from .owned import Engine, start  #= IMPORTS p/quick/Engine# p/quick/start().',
          'start(Engine().go())  #= CALLS p/quick/Engine# p/quick/Engine#go(). p/quick/start().',
        ],
        // `__main__` is the program that was started: a script, pytest, anything. No file has that name.
        '__main__.py': ['def begin(): return 1'],
        '__main__/sub.py': ['def under(): return 1'],
        'p/__main__.py': ['def serve(): return 2'],
        'p/started.py': [
          'import __main__  #=',
          'import __main__ as top  #=',
          // Python: `'__main__' is not a package`.
          'import __main__.sub  #=',
          'from __main__ import begin  #=',
          'begin()  #=',
          '__main__.begin()  #=',
          'top.begin()  #=',
          // Inside a package it is a module like any other.
          'import p.__main__  #= IMPORTS p/__main__/',
          'from . import __main__ as own  #= IMPORTS p/__main__/',
          'from .__main__ import serve  #= IMPORTS p/__main__/serve().',
          'serve()  #= CALLS p/__main__/serve().',
          'own.serve()  #= CALLS p/__main__/serve().',
        ],
        'p/star.py': ['from __main__ import *  #=', 'begin()  #='],
        'p/both.py': [
          'import __main__, p.quick  #= IMPORTS p/quick/',
          'def late():',
          '    from __main__ import begin  #=',
          '    return begin()  #=',
        ],
        // A script's own folder is searched first, yet `__main__` is the script itself.
        'scripts/__main__.py': ['def task(): return 3'],
        'scripts/helper.py': ['def aid(): return 4'],
        'scripts/run.py': [
          'from __main__ import task  #=',
          'from helper import aid  #= IMPORTS scripts/helper/aid().',
          "if __name__ == '__main__':",
          '    task()  #=',
          '    aid()  #= CALLS scripts/helper/aid().',
        ],
        // PEP 695: a def's or an alias's own type parameter hides the file's class of that name.
        'p/generic.py': [
          'class T: ...',
          'class Box: ...',
          'def own[T](x: T) -> Box: ...  #= USES_TYPE p/generic/Box#',
          'type L[T] = list[T]  #=',
          'def plain(x: T): ...  #= USES_TYPE p/generic/T#',
        ],
      };
      let answers: Answers;
      beforeAll(async () => {
        const texts = Object.entries(WORKSPACE).map(([path, rows]) => [path, rows.join('\n')]);
        answers = await indexed(Object.fromEntries(texts));
      });

      /** What the line links to, written as its mark is. */
      function linksOn(path: string, row: number): string {
        const { nodes, edges } = answers;
        const here = new Set(
          nodes.filter(({ id }) => id.startsWith(`file:${path}:`)).map((node) => node.id),
        );
        const starting = new Set(nodes.filter((node) => rowOf(node) === row).map(({ id }) => id));
        const links = new Map<string, string[]>();
        for (const { type = '', source, target, data } of edges) {
          const isOnRow =
            data?.['line'] === undefined ? starting.has(source) : data['line'] === row;
          if (!USES.has(type) || !here.has(source) || !isOnRow) continue;
          const { status, confidence } = data ?? {};
          // An import and a base have no confidence.
          const isHalf = confidence === undefined ? status === 'ambiguous' : confidence === 0.5;
          const said = `${String(status)} ${String(isHalf)}`;
          const doubt = { 'resolved false': '', 'ambiguous true': '?' }[said] ?? 'no status ';
          links.set(type, [
            ...(links.get(type) ?? []),
            `${doubt}${target.replace(/^`(.*)\.py`/, '$1')}`,
          ]);
        }
        return [...links]
          .map(([type, to]) => `${type} ${[...new Set(to)].toSorted().join(' ')}`)
          .toSorted()
          .join('; ');
      }

      it.each(
        Object.entries(WORKSPACE).flatMap(([path, rows]) =>
          rows.flatMap((text, i) => {
            const [line = '', links] = text.split(/ {2}#= ?/);
            return links === undefined ? [] : [[path, i + 1, line.trim(), links] as const];
          }),
        ),
      )('%s:%i %s', (path, row, _line, links) => {
        expect(linksOn(path, row)).toBe(links);
      });

      it('an import of `__main__` loads no file; the import of a package`s own loads it', () => {
        const loaded = answers.edges.flatMap(({ type, source, target }) =>
          type === 'LOADS' && target.includes('__main__')
            ? [`${source.split(':')[1] ?? ''} ${target}`]
            : [],
        );
        expect(new Set(loaded)).toEqual(new Set(['p/started.py `p/__main__.py`/']));
        expect(answers.report.warnings).toEqual([]);
      });
    });
  },
);
