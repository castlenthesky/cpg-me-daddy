// What the files that the graph holds no code of say of its functions (loop 14 decisions 665 and 667), on real
// folders. Expected values come by hand from outside-names.ts's and types.ts's comments.
//
// A name that is missed makes a finding that is wrong, so each way of taking a function has a case.

/* oxlint-disable unicorn/consistent-function-scoping -- each helper stands beside the cases it builds */
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanEnv, gitTree, plainTree, removeTrees, writeTree } from '../test/support/git-tree';
import { ANALYZE_DEFAULTS, type AnalyzeConfig } from './analyze/types';
import { analyzeWorkspace, readOutsideNames } from './outside-names';
import { trackedIgnored, type AskGit } from './walker/tracked';

afterEach(removeTrees);

type Files = Readonly<Record<string, string>>;

const askGit: AskGit = (root) => trackedIgnored(root, cleanEnv());
const fileNode = (path: string, data: Readonly<Record<string, unknown>>): GraphNode => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, ...data },
});
/** A graph with these FILEs: `{}` is one it has no code of. */
const graph = (
  files: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): GraphPayload => ({
  seq: 0,
  nodes: Object.entries(files).map(([path, data]) => fileNode(path, data)),
  edges: [],
});
const READY = { status: 'ready' };

/** What the reader says of `files`, of which the graph holds `held`. */
async function read(files: Files, held: Parameters<typeof graph>[0] = {}) {
  const { imported, unread, isComplete } = await readOutsideNames(
    graph(held),
    await plainTree(files),
    askGit,
  );
  const listed = ({ names, modules }: typeof imported) => ({
    names: [...names].toSorted(),
    modules: [...modules].toSorted(),
  });
  return { imported: listed(imported), unread: listed(unread), isComplete };
}
const NONE = { names: [], modules: [] };

describe('readOutsideNames: which files', () => {
  it('a file the walk leaves out, and one the graph has no code of; not one whose code it holds', async () => {
    const files = {
      'src/a.ts': "import { held } from './b';\n",
      'src/a.test.ts': "import { tested } from './a';\n",
      'src/new.ts': "import { added } from './a';\n",
      'src/App.vue': '<b>paged</b>',
      'src/hurt.ts': 'damaged(',
      'src/old.ts': 'stale',
      'src/none.py': 'unparsed',
      'README.md': "import { prose } from './a';\n",
      'data.json': '{ "json": 1 }',
    };
    const held = {
      'src/a.ts': READY,
      'src/App.vue': {},
      'src/hurt.ts': { ...READY, syntax_error: '1:8' },
      'src/old.ts': { status: 'stale' },
      'src/none.py': {},
      'README.md': {},
      'data.json': {},
    };
    expect(await read(files, held)).toEqual({
      imported: { names: ['added', 'tested'], modules: [] },
      unread: { names: ['b', 'damaged', 'paged', 'stale', 'unparsed'], modules: [] },
      isComplete: true,
    });
  });

  it.each(
    'vue svelte astro mdx marko html htm ipynb pyx pxd js jsx ts tsx mjs cjs mts cts py pyi'.split(
      ' ',
    ),
  )('.%s, in the graph with no code: every word', async (extension) => {
    const path = `x/page.${extension}`;
    const { unread, imported } = await read({ [path]: 'one two' }, { [path]: {} });
    expect(unread.names).toEqual(['one', 'two']);
    expect(imported).toEqual(NONE);
  });

  it('source in a folder that the walk does not enter, but no built file, cache or other people’s code', async () => {
    const named = (name: string): string => `import { ${name} } from 'x';\n`;
    const files = {
      'build/site.ts': named('site'),
      'www/build/deep/x.ts': named('deep'),
      '__tests__/x.js': named('test'),
      'e2e/x.d.ts': named('types'),
      'node_modules/x/index.js': named('dependency'),
      '.venv/lib/x.js': named('venv'),
      'dist/x.js': named('dist'),
      'out/x.js': named('out'),
      'coverage/x.js': named('coverage'),
      '.next/x.js': named('next'),
      '.cpg/x.js': named('cpg'),
      '.claude/worktrees/w/src/x.ts': named('worktree'),
      '.git/x.js': named('git'),
      '.tox/x.js': named('tox'),
      '.cache/x.js': named('cache'),
      '.turbo/x.js': named('turbo'),
      'lib/site-packages/x.js': named('installed'),
      'a/x.min.js': named('minified'),
    };
    const { imported } = await read(files);
    expect(imported.names).toEqual(['deep', 'site', 'test', 'types']);
  });

  it('a test of any kind that the walk leaves out', async () => {
    const files = {
      'src/a.spec.ts': "import { spec } from './a';\n",
      'src/__mocks__/a.ts': "import { mock } from '../a';\n",
      'host-tests/x.ts': "import { host } from '../src/a';\n",
      'src/a.spike.ts': "import { spike } from './a';\n",
      'pkg/conftest.py': 'from pkg import conf\n',
      'pkg/a_test.py': 'from pkg import late\n',
    };
    const names = ['conf', 'host', 'late', 'mock', 'spec', 'spike'];
    expect((await read(files)).imported.names).toEqual(names);
  });

  it('a page or a notebook that the walk leaves out: every word', async () => {
    const { imported } = await read({ '__tests__/Row.vue': '<p>shown</p>' });
    expect(imported.names).toEqual(['p', 'shown']);
  });

  it('none that git ignores, but one that it tracks all the same', async () => {
    const files = {
      '.gitignore': 'gen/\n',
      'gen/kept.test.ts': "import { kept } from 'x';\n",
      'gen/dropped.test.ts': "import { dropped } from 'x';\n",
    };
    const root = await gitTree(files, ['.gitignore', 'gen/kept.test.ts']);
    const { imported, isComplete } = await readOutsideNames(graph({}), root, askGit);
    expect([...imported.names]).toEqual(['kept']);
    expect(isComplete).toBe(true);
  });

  it('one of any size', async () => {
    const text = `${'// filler\n'.repeat(300_000)}import { far } from './a';\n`;
    expect((await read({ 'big.test.ts': text })).imported.names).toEqual(['far']);
  });
});

describe('readOutsideNames: a JavaScript or TypeScript file the walk leaves out', () => {
  const of = async (text: string, path = 'test/x.test.ts') =>
    (await read({ [path]: text })).imported;

  it.each<[string, string, string[]]>([
    ['a list', "import { a, b } from './m';\ncalled();\n", ['a', 'b']],
    ['a list with no space', "import{a}from'./m';\n", ['a']],
    ['another name for one', "import { a as b } from './m';\n", ['a', 'as', 'b']],
    ['a list on lines', 'import {\n  a,\n  b,\n} from "./m";\n', ['a', 'b']],
    [
      'a comment in the list',
      "import {\n  a, // don't; (x)\n  b, /* it's */\n} from './m';\n",
      ['a', 'b'],
    ],
    ['a type', "import type { A } from './m';\n", ['A', 'type']],
    ['two in a file', "import { a } from './m'\nimport { b } from './n'\n", ['a', 'b']],
    ['one after an import for its effect', "import './m';\nimport { b } from './n';\n", ['b']],
    ['a list it hands on', "export { a, b as c } from './m';\n", ['a', 'as', 'b', 'c']],
    ['a list of types it hands on', "export type { A } from './m';\n", ['A']],
    ['names beyond ASCII, and a `$`', "import { é, $a, b$ } from './m';\n", ['$a', 'b$', 'é']],
    [
      'its own exports are none',
      'export { a };\nexport const b = 1;\nexport function c() {}\n',
      [],
    ],
    ['a call or a string is none', "a();\nvi.mock('./m');\nconst from = 'a';\n", []],
  ])('%s', async (_what, text, want) => {
    expect((await of(text)).names).toEqual(want);
  });

  it.each([
    "import * as m from './m';\nm.a();\n",
    "const { a } = await import('./m');\n",
    "const { a } = require('./m');\n",
    "const { a } = await import<typeof M>('./m');\n",
    "const { a } = jest.requireActual('./m');\n",
    "const { a } = jest.requireMock('./m');\n",
    "const { a } = await vi.importActual<object>('./m');\n",
    "vi.mock('./m', async (importOriginal) => ({ ...(await importOriginal<M>()), a: 1 }));\n",
    "import m = require('./m');\nm.a();\n",
  ])('every word, when it takes a module whole: %s', async (text) => {
    expect((await of(text)).names).toContain('a');
  });

  it.each<[string, string, string[]]>([
    ["a default import, by the module's path", "import run from './m';\n", ['/test/m']],
    ['a file above it', "import run from '../src/run.js';\n", ['/src/run']],
    ['with a list', "import run, { a } from '../src/run';\n", ['/src/run']],
    ['a folder', "import run from '../src/index';\n", ['/src']],
    ['its own folder', "import run from '.';\n", ['/test']],
    ['the root', "import run from '..';\n", ['/']],
    ['by `default` in a list', "import { default as run } from '../src/run';\n", ['/src/run']],
    ['one it hands on', "export { default } from '../src/run';\n", ['/src/run']],
    ['an alias', "import run from '@/lib/run';\n", ['lib/run']],
    ['`$`', "import run from '$lib/run';\n", ['lib/run']],
    [
      'one that looks like a package',
      "import run from '@components/run';\n",
      ['components/run', 'npm:@components/run'],
    ],
    ['another alias', "import run from '~lib/run.ts';\n", ['lib/run']],
    ['`#`', "import run from '#lib/run';\n", ['lib/run']],
    ['a path from the root', "import run from 'src/run';\n", ['npm:src', 'src/run']],
    ['a file with a dot in its name', "import run from '../src/run.utils';\n", ['/src/run.utils']],
    ['an index above it', "import run from '../index';\n", ['/']],
    ['a package', "import react from 'react';\n", ['npm:react']],
    ['a file of a package', "import kit from '@in/kit/run';\n", ['in/kit/run', 'npm:@in/kit']],
    ['a list alone', "import { a } from '../src/run';\n", []],
    ['a type', "import type Run from '../src/run';\n", []],
    ['a list of types', "import type { A } from '../src/run';\n", []],
    ['a default import with the name `type`', "import type from '../src/run';\n", ['/src/run']],
    ['the module whole', "import * as m from '../src/run';\n", []],
    [
      'whole, in a file that exports',
      "import * as m from '../src/run';\nexport { m };\n",
      ['/src/run'],
    ],
    ['whole, handed on', "export * as m from '../src/run';\n", ['/src/run']],
    ['its types whole', "import type * as M from '../src/run';\nexport const a = 1;\n", []],
    ['a list, in a file that exports', "import { a } from '../src/run';\nexport { a };\n", []],
    ['one that a function gives', "lazy(() => import('../src/run'));\n", ['/src/run']],
    ['by a `return`', "function load() { return import('../src/run'); }\n", ['/src/run']],
    ['`require(..)`, in a file that exports', "exports.m = require('../src/run');\n", ['/src/run']],
    [
      '`import(..)`, with a `default` in the file',
      "(await import('../src/run')).default();\n",
      ['/src/run'],
    ],
    ['with none', "const { a } = await import('../src/run');\n", []],
    ['`require(..)`', "const run = require('../src/run').default;\n", ['/src/run']],
    [
      'with type arguments',
      "const { default: run } = await vi.importActual<M>('../src/run');\n",
      ['/src/run'],
    ],
  ])('modules: %s', async (_what, text, want) => {
    expect((await of(text)).modules).toEqual(want);
  });
});

describe('readOutsideNames: a Python file the walk leaves out', () => {
  const of = async (text: string) => (await read({ 'tests/test_x.py': text })).imported;

  it.each<[string, string, string[]]>([
    [
      'a list, and the end of a dotted module',
      'from pkg.m import a, b\ncalled()\n',
      ['a', 'b', 'm'],
    ],
    [
      'in brackets, with a comment',
      'from .m import (\n    a,  # not (this)\n    b,\n)\n',
      ['a', 'b', 'm', 'not', 'this'],
    ],
    ['on a line that goes on', 'from m import a, \\\n    b\nc\n', ['a', 'b']],
    ['another name for one', 'from pkg.m import a as b\nb()\n', ['a', 'as', 'b', 'm']],
    ['in a function', 'def test_x():\n    from m import a\n', ['a']],
    ['a member of a module', 'import m\nm.a()\n', ['a']],
    ['a name in a string', 'monkeypatch.setattr(m, "a", 1)\n', ['a', 'setattr']],
    ['a path of names in a string', "patch('pkg.m.a')\n", ['a', 'm', 'pkg']],
    ['an entry point in a string', "'pkg.m:a'\n", ['a', 'm', 'pkg']],
    ['a string that is a sentence', '"no a here"\n', []],
    ['its own functions are none', 'def a():\n    b = 1\n', []],
  ])('%s', async (_what, text, want) => {
    expect((await of(text)).names).toEqual(want);
  });

  it('every word after `from m import *`', async () => {
    expect((await of('from m import *\na()\n')).names).toEqual(['a', 'from', 'import', 'm']);
    expect((await of('from m import (*)\na()\n')).names).toContain('a');
  });

  it('takes no default export', async () => {
    expect((await of('from .m import a\n')).modules).toEqual([]);
  });
});

describe('readOutsideNames: a file the graph has no code of', () => {
  it('the line ends of a notebook do not stick to a name', async () => {
    const path = 'x.ipynb';
    const text = String.raw`{ "source": ["import a\nrun()\r\n\tstop()"] }`;
    const { unread } = await read({ [path]: text }, { [path]: {} });
    expect(unread.names).toEqual(['a', 'import', 'run', 'source', 'stop']);
  });

  it('its default imports, from its own folder', async () => {
    const path = 'src/ui/App.vue';
    const text = `<script>
import Row from './Row.vue';
import run from '../run';
import { a } from '../list';
const late = await import('../late');
</script>`;
    const { unread } = await read({ [path]: text }, { [path]: {} });
    expect(unread.modules).toEqual(['/src/run', '/src/ui/Row']);
    const { unread: other } = await read({ [path]: `${text}<b default />` }, { [path]: {} });
    expect(other.modules).toEqual(['/src/late', '/src/run', '/src/ui/Row']);
  });
});

describe('readOutsideNames: what it could not read', () => {
  it('a root that is gone', async () => {
    const root = await plainTree({ 'a.test.ts': '' });
    await rm(root, { recursive: true });
    expect(await readOutsideNames(graph({}), root, askGit)).toMatchObject({ isComplete: false });
    const silent: AskGit = () => Promise.resolve({ paths: [] });
    expect(await readOutsideNames(graph({}), root, silent)).toMatchObject({ isComplete: false });
  });

  it.skipIf(process.getuid?.() === 0)('a file, or a folder', async () => {
    const files = {
      'a.test.ts': "import { a } from './m';\n",
      'e2e/b.ts': "import { b } from 'x';\n",
    };
    const root = await plainTree(files);
    const names = async () => {
      const { imported, isComplete } = await readOutsideNames(graph({}), root, askGit);
      return { names: [...imported.names].toSorted(), isComplete };
    };
    expect(await names()).toEqual({ names: ['a', 'b'], isComplete: true });
    await chmod(join(root, 'a.test.ts'), 0o000);
    expect(await names()).toEqual({ names: ['b'], isComplete: false });
    await chmod(join(root, 'a.test.ts'), 0o600);
    await chmod(join(root, 'e2e'), 0o000);
    expect(await names()).toEqual({ names: ['a'], isComplete: false });
    await chmod(join(root, 'e2e'), 0o700);
  });

  it('git gave no answer, or threw', async () => {
    const root = await plainTree({ 'a.test.ts': "import { a } from './m';\n" });
    const failed: AskGit = () => Promise.resolve({ paths: [], failure: 'git fell over' });
    const { imported, isComplete } = await readOutsideNames(graph({}), root, failed);
    expect({ names: [...imported.names], isComplete }).toEqual({ names: ['a'], isComplete: false });
    const threw: AskGit = () => Promise.reject(new Error('no git'));
    expect(await readOutsideNames(graph({}), root, threw)).toMatchObject({ isComplete: false });
  });

  it('a file whose code the graph holds is not read, so it cannot fail', async () => {
    const root = await plainTree({ 'a.ts': '' });
    await chmod(join(root, 'a.ts'), 0o000);
    expect(await readOutsideNames(graph({ 'a.ts': READY }), root, askGit)).toMatchObject({
      isComplete: true,
    });
  });
});

describe('analyzeWorkspace', () => {
  const RULE = 'unused-function';
  const config = (unused: Partial<AnalyzeConfig['rules'][typeof RULE]> = {}): AnalyzeConfig => ({
    rules: {
      ...ANALYZE_DEFAULTS.rules,
      [RULE]: { enabled: true, severity: 'info', exported: true, ...unused },
    },
  });
  /** src/a.ts holds `lone`, exported, in a private program that src/main.ts starts and that loads it. */
  const payload = (): GraphPayload => {
    const module = (path: string): GraphNode => ({
      id: `mod:${path}`,
      type: 'MODULE',
      data: { file: path, range: '1:0-9:0' },
    });
    const at = { range: '1:0-1:25', name_range: '1:16-1:20' };
    const lone = { name: 'lone', file: 'src/a.ts', kind: 'function', exported: true, ...at };
    const app = { root: '.', ecosystem: 'npm', status: 'ready', name: 'app', private: true };
    return {
      seq: 0,
      nodes: [
        fileNode('src/a.ts', { ...READY, language: 'typescript' }),
        fileNode('src/main.ts', { ...READY, language: 'typescript' }),
        module('src/a.ts'),
        module('src/main.ts'),
        { id: 'F', type: 'METHOD', name: 'lone', data: { ...lone, name_unread: true } },
        { id: 'man', type: 'MANIFEST', data: { ...app, entries: ['src/main.ts'] } },
        {
          id: 'imp',
          type: 'IMPORT',
          data: {
            file: 'src/main.ts',
            bound_imports: ['g'],
            bound_names: ['g'],
            target_symbol: ['g().'],
          },
        },
      ],
      edges: [
        { source: 'mod:src/a.ts', target: 'a', type: 'DEFINES' },
        { source: 'F', target: 'lone().', type: 'DEFINES' },
        { source: 'imp', target: 'a', type: 'LOADS' },
      ],
    };
  };
  const TEST = "import { lone } from './a';\n";
  const verdict = async (...args: Parameters<typeof analyzeWorkspace>) => {
    const { findings, skipped } = await analyzeWorkspace(...args);
    const found = findings.filter(({ ruleId }) => ruleId === RULE).map(({ file }) => file);
    return { found, kept: skipped[RULE] };
  };
  const FOUND = { found: ['src/a.ts'], kept: {} };
  const TESTED = { found: [], kept: { METHOD: { 'exported-test-only': 1 } } };

  it('reads the tests on disk as they are now, though the graph is the same', async () => {
    const root = await plainTree({ 'src/a.ts': '' });
    const [graphed, settings] = [payload(), config()];
    expect(await verdict(graphed, settings, root, { askGit })).toEqual(FOUND);
    await writeTree(root, { 'src/a.test.ts': TEST });
    expect(await verdict(graphed, settings, root, { askGit })).toEqual(TESTED);
    await writeFile(join(root, 'src/a.test.ts'), TEST.replace('lone', 'other'));
    expect(await verdict(graphed, settings, root, { askGit })).toEqual(FOUND);
    await writeFile(join(root, 'src/a.test.ts'), TEST);
    await rm(join(root, 'src/a.test.ts'));
    expect(await verdict(graphed, settings, root, { askGit })).toEqual(FOUND);
  });

  it('gives the same object while nothing it reads has changed, and another for another graph or config', async () => {
    const root = await plainTree({ 'src/a.test.ts': TEST, 'notes.md': '' });
    const [graphed, settings] = [payload(), config()];
    const first = await analyzeWorkspace(graphed, settings, root, { askGit });
    await writeFile(join(root, 'notes.md'), 'more');
    expect(await analyzeWorkspace(graphed, settings, root, { askGit })).toBe(first);
    expect(await analyzeWorkspace(payload(), settings, root, { askGit })).not.toBe(first);
    expect(await analyzeWorkspace(graphed, config(), root, { askGit })).not.toBe(first);
    await writeFile(join(root, 'src/a.test.ts'), `${TEST}// more\n`);
    expect(await analyzeWorkspace(graphed, settings, root, { askGit })).not.toBe(first);
  });

  it('a file that could not be read keeps the function, and once it can be the finding is there', async () => {
    const root = await plainTree({ 'src/a.ts': '' });
    const [graphed, settings] = [payload(), config()];
    const failed: AskGit = () => Promise.resolve({ paths: [], failure: 'git fell over' });
    const UNREAD = { found: [], kept: { METHOD: { 'exported-unread-file': 1 } } };
    expect(await verdict(graphed, settings, root, { askGit: failed })).toEqual(UNREAD);
    expect(await verdict(graphed, settings, root, { askGit })).toEqual(FOUND);
    expect(await verdict(payload(), settings, join(root, 'gone'), { askGit })).toEqual(UNREAD);
  });

  it('asks git with no more than the root, and itself when the host gives no way to', async () => {
    const root = await plainTree({ 'src/a.test.ts': TEST });
    const asked: unknown[][] = [];
    const spy: AskGit = (...args) => {
      asked.push(args);
      return Promise.resolve({ paths: [] });
    };
    await analyzeWorkspace(payload(), config(), root, { askGit: spy });
    expect(asked).toEqual([[root]]);
    expect(await verdict(payload(), config(), root)).toEqual(TESTED);
  });

  it.each<[string, AnalyzeConfig, unknown]>([
    ['the mode is off', config({ exported: false }), { METHOD: { exported: 1 } }],
    ['the rule is off', config({ enabled: false }), undefined],
  ])('reads nothing when %s', async (_what, settings, kept) => {
    const asked: string[] = [];
    const spy: AskGit = (root) => {
      asked.push(root);
      return Promise.resolve({ paths: [] });
    };
    const graphed = payload();
    const root = await plainTree({ 'src/a.test.ts': TEST });
    const first = await analyzeWorkspace(graphed, settings, root, { askGit: spy });
    expect(first.skipped[RULE]).toEqual(kept);
    expect(await analyzeWorkspace(graphed, settings, root, { askGit: spy })).toBe(first);
    expect(asked).toEqual([]);
  });

  it('with `rules`: a kept result does for any that read no file, and only for those', async () => {
    const root = await plainTree({ 'src/a.ts': '' });
    const [graphed, settings] = [payload(), config()];
    const others = { askGit, rules: new Set(['size', 'hub'] as const) };
    const mine = { askGit, rules: new Set(['size', RULE] as const) };
    const first = await analyzeWorkspace(graphed, settings, root, others);
    expect(await verdict(graphed, settings, root, others)).toEqual(FOUND);
    await writeTree(root, { 'src/a.test.ts': TEST });
    expect(await analyzeWorkspace(graphed, settings, root, others)).toBe(first);
    expect(await verdict(graphed, settings, root, mine)).toEqual(TESTED);
  });
});
