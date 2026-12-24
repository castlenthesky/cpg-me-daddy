// unused-function (loop 13 decision 625): a function that nothing outside the tests calls or uses. Expected
// values come by hand from unused-function.ts's doc comment. Most cases are small workspaces, indexed for
// real: what the rule reads of a file (METHOD.name_unread, MODULE.private_names, MANIFEST.private_names) is
// no use if the index does not write it. The order of the reasons and the graphs no index writes today are
// hand-built payloads.
//
// A wrong finding tells a reader to delete code that runs, so most cases here are functions kept.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { analyze } from './analyze';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding } from './types';
import { unusedFunctions } from './unused-function';

type Files = Readonly<Record<string, string>>;

async function indexedPayload(files: Files): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-unused-function-'));
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const abs = join(root, ...path.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, { root });
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}

/** Every exported function under `exported`: what the graded mode makes of them is exported-function.test.ts's. */
const OFF: AnalyzeConfig = {
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'unused-function': { enabled: true, severity: 'info', exported: false },
  },
};
const MESSAGE = 'unused function: nothing outside the tests calls or uses ';
/** `<file> <1-based line>:<column> <name>`. */
const show = ({ file, range, message }: Finding): string =>
  `${file} ${String(range.startRow + 1)}:${String(range.startColumn)} ${message.replace(MESSAGE, '')}`;

/** The findings as `show` writes them, and the METHOD tally: `{}` when the rule skipped nothing. */
function judge(payload: GraphPayload) {
  const { findings, skipped } = unusedFunctions(payload, OFF);
  expect(Object.keys(skipped)).toEqual(skipped.METHOD === undefined ? [] : ['METHOD']);
  return { found: findings.map(show), kept: skipped.METHOD ?? {} };
}
const judged = async (files: Files) => judge(await indexedPayload(files));

const PY = 'def _f():\n    pass\n';

describe('unused-function: what it finds', () => {
  it('the finding: at the name, on the METHOD, at info, in words', async () => {
    const payload = await indexedPayload({ 'src/a.ts': 'export {};\nfunction lone() {}\n' });
    const method = payload.nodes.find((n) => n.type === 'METHOD');
    const want = {
      ruleId: 'unused-function',
      severity: 'info',
      message: 'unused function: nothing outside the tests calls or uses lone',
      file: 'src/a.ts',
      range: { startRow: 1, startColumn: 9, endRow: 1, endColumn: 13 },
      nodeIds: [method?.id ?? 'no METHOD'],
    };
    expect(unusedFunctions(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [want],
      skipped: {},
    });
    const { findings } = analyze(payload, ANALYZE_DEFAULTS);
    expect(findings.filter((f) => f.ruleId === 'unused-function')).toStrictEqual([want]);
  });

  it("carries the config's severity", async () => {
    const payload = await indexedPayload({ 'a.py': PY });
    const { findings } = unusedFunctions(payload, {
      rules: {
        ...OFF.rules,
        'unused-function': { enabled: true, severity: 'error', exported: true },
      },
    });
    expect(findings.map((f) => f.severity)).toEqual(['error']);
  });

  it.each<[string, Files, string[], Readonly<Record<string, number>>]>([
    ['a const function', { 'a.ts': 'export {};\nconst f = () => 1;\n' }, ['a.ts 2:6 f'], {}],
    ['one of a CommonJS file', { 'a.cjs': 'function f() {}\n' }, ['a.cjs 1:9 f'], {}],
    [
      'a component',
      { 'a.tsx': 'export {};\nfunction Row() {\n  return <b />;\n}\n' },
      ['a.tsx 2:9 Row'],
      {},
    ],
    [
      'a function in a function',
      { 'a.ts': 'export function g() {\n  function f() {}\n}\n' },
      ['a.ts 2:11 f'],
      { exported: 1 },
    ],
    ['a private method', { 'a.ts': 'export class C {\n  #m() {}\n}\n' }, ['a.ts 2:2 #m'], {}],
    [
      'the body of an overloaded function, once',
      {
        'a.ts':
          'export {};\nfunction f(a: string): void;\nfunction f(a: number): void;\nfunction f(a: unknown): void {}\n',
      },
      ['a.ts 4:9 f'],
      {},
    ],
    ['a private Python function', { 'a.py': PY }, ['a.py 1:4 _f'], {}],
    [
      'a Python function in a function',
      { 'a.py': 'def g():\n    def f():\n        pass\n' },
      ['a.py 2:8 f'],
      { exported: 1 },
    ],
    [
      'private methods of a class with no base',
      {
        'a.py': 'class C:\n    def _m(self):\n        pass\n\n    def __n(self):\n        pass\n',
      },
      ['a.py 2:8 _m', 'a.py 5:8 __n'],
      {},
    ],
    [
      'one of a class whose bases are classes of the workspace',
      {
        'a.py': 'class A:\n    pass\n',
        'b.py': 'from a import A\n\nclass B(A):\n    pass\n',
        'c.py': 'from b import B\n\nclass C(B):\n    def _m(self):\n        pass\n',
      },
      ['c.py 4:8 _m'],
      {},
    ],
    [
      'one of a class below object, ABC and Generic, which call no hook',
      {
        'a.py': 'class C(object):\n    def _m(self):\n        pass\n',
        'b.py': 'from abc import ABC\n\nclass C(ABC):\n    def _n(self):\n        pass\n',
        'c.py': 'import abc\n\nclass C(abc.ABC):\n    def _o(self):\n        pass\n',
        'd.py':
          'from typing import Generic, TypeVar\n\nT = TypeVar("T")\n\nclass C(Generic[T]):\n    def _p(self):\n        pass\n',
        'e.py':
          'import os, typing_extensions as t\n\nclass C(t.Generic[t.T]):\n    def _q(self):\n        pass\n',
      },
      ['a.py 2:8 _m', 'b.py 4:8 _n', 'c.py 4:8 _o', 'd.py 6:8 _p', 'e.py 4:8 _q'],
      {},
    ],
    [
      'one of a class with classes of the workspace above, below and beside it',
      {
        'a.py': 'class A:\n    def _m(self):\n        pass\n\nclass B(A):\n    pass\n',
        'b.py': 'from a import B\n\nclass M:\n    pass\n\nclass C(M, B):\n    pass\n',
      },
      ['a.py 2:8 _m'],
      {},
    ],
    [
      'one whose class has the name of a base in TypeScript',
      {
        'a.py': 'class Lines:\n    def _m(self):\n        pass\n',
        'b.ts': "import { Lines } from 'lib';\nexport class F extends Lines {}\n",
      },
      ['a.py 2:8 _m'],
      {},
    ],
    [
      'one of a class no file that lists names has to do with',
      {
        'a.py': 'class A:\n    def _m(self):\n        pass\n',
        'b.py': 'class B:\n    def go(self):\n        return vars(self)\n',
      },
      ['a.py 2:8 _m'],
      { 'public-member': 1 },
    ],
    [
      'several, by file and place',
      {
        'b.ts': 'export {};\nfunction f() {}\n',
        'a.ts': 'export {};\nconst b = () => 1;\nfunction a() {}\n',
      },
      ['a.ts 2:6 b', 'a.ts 3:9 a', 'b.ts 2:9 f'],
      {},
    ],
  ])('%s', async (_what, files, found, kept) => {
    expect(await judged(files)).toEqual({ found, kept });
  });

  it('a function that only a test uses: tests are not in the graph', async () => {
    const test = 'from pkg.a import _f\n\n\ndef test_f():\n    assert _f() is None\n';
    expect(
      await judged({ 'pkg/__init__.py': '', 'pkg/a.py': PY, 'tests/test_a.py': test }),
    ).toEqual({ found: ['pkg/a.py 1:4 _f'], kept: {} });
  });
});

describe('unused-function: what is used, or no function by a name, is not counted either', () => {
  it.each<[string, Files]>([
    ['called', { 'a.ts': 'export {};\nfunction f() {}\nf();\n' }],
    ['read as a value', { 'a.ts': 'export {};\nfunction f() {}\nsetTimeout(f, 1);\n' }],
    ['called through this', { 'a.ts': 'export class C {\n  #m() {}\n  x = this.#m();\n}\n' }],
    ['called in Python', { 'a.py': `${PY}\n_f()\n` }],
    ['an entry point', { 'a.py': `${PY}\nif __name__ == "__main__":\n    _f()\n` }],
    ['called from another file', { 'a.py': PY, 'b.py': 'from a import _f\n\n_f()\n' }],
    ['a callback', { 'a.ts': 'export const x = [1].map(() => 2);\n' }],
    ['a function called where it stands', { 'a.ts': '(() => 1)();\n' }],
    ['a declaration with no body', { 'a.ts': 'export {};\ndeclare function f(): void;\n' }],
    ['no function at all', { 'a.ts': 'export const x = 1;\n' }],
  ])('%s', async (_what, files) => {
    const payload = await indexedPayload(files);
    expect(judge(payload)).toEqual({ found: [], kept: {} });
  });
});

const projectWith = (script: string): Files => ({
  'pyproject.toml': `[project]\nname = "p"\n${script}`,
  'pkg/__init__.py': '',
  'pkg/mod.py': 'def _main():\n    pass\n',
});
const isUse = ({ type }: GraphEdge): boolean => type === 'CALLS' || type === 'REFERENCES';

describe('unused-function: what the graph cannot know is counted, by reason', () => {
  const lib = 'from lib import thing\n\n';
  it.each<[string, Files, Readonly<Record<string, number>>]>([
    // `constructor` is also the name of a property every object has.
    ['a constructor', { 'a.ts': 'export class C {\n  constructor() {}\n}\n' }, { constructor: 1 }],
    [
      'accessors',
      { 'a.ts': 'export class C {\n  get a() { return 1; }\n  set #b(v: number) {}\n}\n' },
      { accessor: 2 },
    ],
    [
      'dunders and the names a protocol calls',
      {
        'a.py':
          'class C:\n    def __call__(self):\n        pass\n\n    def _repr_html_(self):\n        pass\n\n\ndef __getattr__(name):\n    pass\n',
      },
      { 'python-dunder': 3 },
    ],
    [
      'the names LLDB and Jupyter call',
      {
        'pkg/__init__.py':
          'def __lldb_init_module(debugger, internal_dict):\n    pass\n\n\ndef _jupyter_server_extension_points():\n    return []\n\n\ndef _load_jupyter_server_extension(app):\n    pass\n',
      },
      { 'python-dunder': 3 },
    ],
    [
      "public members, TypeScript's private ones too, whatever they start with",
      {
        'a.ts':
          'class C {\n  a() {}\n  private b() {}\n  protected c() {}\n  private _e() {}\n}\nexport { C };\n',
        'b.py': 'class C:\n    def d(self):\n        pass\n',
      },
      { 'public-member': 5 },
    ],
    [
      'what implements an interface',
      {
        'a.ts':
          'export interface I { run(): void }\nexport class C implements I {\n  run() {}\n}\n',
      },
      { 'public-member': 1 },
    ],
    [
      'exported functions',
      {
        'a.ts':
          'export function a() {}\nfunction b() {}\nexport { b as c };\nexport default function d() {}\n',
        'b.py': 'def e():\n    pass\n',
      },
      { exported: 4 },
    ],
    [
      'the exports a package names as its entry',
      { 'package.json': '{ "name": "p", "main": "./a.js" }\n', 'a.js': 'export function f() {}\n' },
      { exported: 1 },
    ],
    [
      'a function in a file with damage, in TypeScript',
      { 'a.ts': 'export {};\nfunction f() {}\nconst x = = 1;\n' },
      { 'unread-file': 1 },
    ],
    ['and in Python', { 'a.py': `${PY}\nx = = 1\n` }, { 'unread-file': 1 }],
    [
      'decorated functions and methods',
      {
        'a.py': `${lib}@thing\ndef _f():\n    pass\n\n\n@thing.route("/")\nasync def _g():\n    pass\n\n\nclass C:\n    @thing\n    def _m(self):\n        pass\n\n\ndef g():\n    @thing\n    def h():\n        pass\n`,
      },
      { decorated: 4, exported: 1 },
    ],
    [
      'the methods of a decorated class',
      { 'a.py': `${lib}@thing\nclass C:\n    def _m(self):\n        pass\n` },
      { decorated: 1 },
    ],
    [
      'even one its file names',
      { 'a.py': `${lib}@thing\nclass C:\n    def _m(self):\n        pass\n\n\nx = "_m"\n` },
      { decorated: 1 },
    ],
    [
      'a method of a class with a decorated one below it, or above',
      {
        'a.py': 'class A:\n    def _m(self):\n        pass\n',
        'b.py': `${lib}from a import A\n\nclass B(A):\n    pass\n\n\n@thing\nclass C(B):\n    pass\n`,
        'c.py': 'from b import C\n\nclass D(C):\n    def _n(self):\n        pass\n',
      },
      { decorated: 2 },
    ],
    [
      'the functions of a classic script, which are globals of the page',
      { 'a.js': 'function f() {}\n' },
      { 'name-read': 1 },
    ],
    [
      'one that only calls itself where the call has no edge, and one a file evaluates',
      { 'a.js': "export {};\nfunction f() {}\neval('f' + '()');\n" },
      { 'name-read': 1 },
    ],
    [
      'a function a file names only in a string',
      { 'a.py': `${PY}\ngetattr(x, "_f")\n` },
      { 'name-read': 1 },
    ],
    [
      'a method another file names on an object it does not know',
      {
        'a.py': 'class C:\n    def _m(self):\n        pass\n',
        'b.py': 'def g(o):\n    return o._m()\n',
      },
      { 'name-read-elsewhere': 1, exported: 1 },
    ],
    [
      'a function another file names in a string',
      { 'a.py': PY, 'b.py': 'HOOK = "a._f"\n' },
      { 'name-read-elsewhere': 1 },
    ],
    [
      'a function a file with damage names',
      { 'a.py': PY, 'b.py': 'x = = _f()\n' },
      { 'name-read-elsewhere': 1 },
    ],
    [
      'a method a mangled name names',
      {
        'a.py': 'class _C:\n    def __m(self):\n        pass\n',
        'b.py': 'def g(o):\n    return o._C__m()\n',
      },
      { 'name-read-elsewhere': 1, exported: 1 },
    ],
    [
      'the methods of a class with a base outside the workspace',
      { 'a.py': `${lib}class C(thing.Base):\n    def _m(self):\n        pass\n` },
      { 'outside-base': 1 },
    ],
    [
      'with one of its bases there',
      {
        'a.py': `${lib}class A:\n    pass\n\n\nclass C(A, thing.Base):\n    def _m(self):\n        pass\n`,
      },
      { 'outside-base': 1 },
    ],
    [
      'with a base of a base there, two files away',
      {
        'a.py': `${lib}class A(thing.Base):\n    pass\n`,
        'b.py': 'from a import A\n\nclass B(A):\n    pass\n',
        'c.py': 'from b import B\n\nclass C(B):\n    def _m(self):\n        pass\n',
      },
      { 'outside-base': 1 },
    ],
    [
      'with a base that is worked out',
      { 'a.py': `${lib}class C(thing()):\n    def _m(self):\n        pass\n` },
      { 'outside-base': 1 },
    ],
    [
      'with a base of the standard library',
      { 'a.py': 'class C(Exception):\n    def _m(self):\n        pass\n' },
      { 'outside-base': 1 },
    ],
    [
      'with a base above it whose own bases are worked out',
      {
        'a.py': `${lib}class A(thing()):\n    pass\n`,
        'b.py': 'from a import A\n\nclass C(A):\n    def _m(self):\n        pass\n',
      },
      { 'outside-base': 1 },
    ],
    [
      'a mixin, whose hook the base beside it calls',
      {
        'a.py': 'class Lines:\n    def _split_lines(self):\n        pass\n',
        'b.py':
          'import argparse\nfrom a import Lines\n\nclass F(Lines, argparse.HelpFormatter):\n    pass\n',
      },
      { 'outside-base': 1 },
    ],
    [
      'a mixin two classes above the one with that base',
      {
        'a.py': 'class Lines:\n    def _split_lines(self):\n        pass\n',
        'b.py': 'from a import Lines\n\nclass More(Lines):\n    pass\n',
        'c.py': `${lib}from b import More\n\nclass F(More, thing.Base):\n    pass\n`,
      },
      { 'outside-base': 1 },
    ],
    [
      'a mixin beside a class that has it above',
      {
        'a.py': 'class Lines:\n    def _split_lines(self):\n        pass\n',
        'b.py': `${lib}class Base(thing.Base):\n    pass\n`,
        'c.py': 'from a import Lines\nfrom b import Base\n\nclass F(Lines, Base):\n    pass\n',
      },
      { 'outside-base': 1 },
    ],
    [
      'a mixin a class has by a name the graph could not link',
      {
        'a.py': 'class Lines:\n    def _split_lines(self):\n        pass\n',
        'b.py': `${lib}class F(thing.a.Lines, thing.Base):\n    pass\n`,
      },
      { 'outside-base': 1 },
    ],
    [
      'with a base that is a class of the file or an import, by what ran',
      {
        'a.py':
          'import sys\n\nif sys.version_info >= (3, 8):\n    from lib import Base\nelse:\n    class Base:\n        pass\n\n\nclass C(Base):\n    def _m(self):\n        pass\n',
        'b.py': 'from a import Base\n\nclass D(Base):\n    def _n(self):\n        pass\n',
      },
      { 'outside-base': 2 },
    ],
    [
      'with a base that takes the name of its own',
      {
        'a.py':
          'from lib import Base\n\nclass Base(Base):\n    pass\n\n\nclass C(Base):\n    def _m(self):\n        pass\n',
      },
      { 'outside-base': 1 },
    ],
    [
      "with another library's ABC or Generic",
      {
        'a.py': 'from lib import ABC\n\nclass C(ABC):\n    def _m(self):\n        pass\n',
        'b.py': 'import lib\n\nclass C(lib.Generic):\n    def _n(self):\n        pass\n',
        'c.py':
          'try:\n    from typing import Generic\nexcept ImportError:\n    from lib import Generic\n\nclass C(Generic):\n    def _o(self):\n        pass\n',
        'd.py': 'from lib import *\n\nclass C(ABC):\n    def _p(self):\n        pass\n',
      },
      { 'outside-base': 4 },
    ],
    [
      'the first of these that holds, for a class above',
      {
        'a.py': `${lib}@thing\nclass A(thing.Base):\n    def go(self):\n        return vars(self)\n`,
        'b.py': 'from a import A\n\nclass B(A):\n    def _m(self):\n        pass\n',
        'c.py': `${lib}@thing\nclass C(thing.Base):\n    pass\n`,
        'd.py': 'from c import C\n\nclass D(C):\n    def _n(self):\n        pass\n',
      },
      { 'public-member': 1, 'name-read-elsewhere': 1, decorated: 1 },
    ],
    [
      'one the class above it calls, from a list of its names',
      {
        'a.py':
          'class Base:\n    def go(self):\n        for n in dir(self):\n            if n.endswith("_task"):\n                getattr(self, n)()\n',
        'b.py':
          'from a import Base\n\nclass C(Base):\n    pass\n\nclass D(C):\n    def _sync_task(self):\n        pass\n',
      },
      { 'name-read-elsewhere': 1, 'public-member': 1 },
    ],
    [
      'one of a mixin, which the class beside it calls so',
      {
        'a.py':
          'class Base:\n    def go(self):\n        return [f() for f in vars(type(self)).values()]\n',
        'b.py': 'class Tasks:\n    def _sync(self):\n        pass\n',
        'c.py': 'from a import Base\nfrom b import Tasks\n\nclass C(Tasks, Base):\n    pass\n',
      },
      { 'name-read-elsewhere': 1, 'public-member': 1 },
    ],
    [
      "one the metaclass of the class above is handed, the workspace's own or another",
      {
        'a.py':
          'class Meta(type):\n    def __new__(mcs, name, bases, ns):\n        return super().__new__(mcs, name, bases, ns)\n\nclass Base(metaclass=Meta):\n    pass\n',
        'b.py': 'from a import Base\n\nclass C(Base):\n    def _step(self):\n        pass\n',
        'c.py': `${lib}class Other(metaclass=thing.Meta):\n    pass\n`,
        'd.py': 'from c import Other\n\nclass D(Other):\n    def _step(self):\n        pass\n',
      },
      { 'name-read-elsewhere': 2, 'python-dunder': 1 },
    ],
    [
      'one the start of whose mangled name another file writes',
      {
        'a.py': 'class Parser:\n    def __parse_int(self):\n        pass\n',
        'b.py': 'def g(p, k):\n    return getattr(p, "_Parser__parse_" + k)()\n',
      },
      { 'name-read-elsewhere': 1, exported: 1 },
    ],
    [
      'one that takes the mangled name of a method of the class above',
      {
        'a.py':
          'class Base:\n    def __setup(self):\n        pass\n\n    def run(self, other):\n        other.__setup()\n',
        'b.py':
          'from a import Base\n\nclass Sub(Base):\n    def _Base__setup(self):\n        pass\n',
      },
      { 'name-read-elsewhere': 1, 'name-read': 1, 'public-member': 1 },
    ],
    [
      'names beyond ASCII',
      {
        'a.py': 'class C:\n    def _größe(self):\n        pass\n\n\ndef _länge():\n    pass\n',
        'b.py': 'def g(o):\n    return o._größe()\n',
        'pyproject.toml': '[project]\nname = "p"\n[project.scripts]\np = "a:_länge"\n',
      },
      { 'name-read-elsewhere': 2, exported: 1 },
    ],
    [
      "with the workspace's own ABC, whose base is outside",
      {
        'a.py': `${lib}class ABC(thing.Base):\n    pass\n`,
        'b.py': 'from a import ABC\n\nclass C(ABC):\n    def _m(self):\n        pass\n',
      },
      { 'outside-base': 1 },
    ],
  ])('%s', async (_what, files, kept) => {
    expect(await judged(files)).toStrictEqual({ found: [], kept });
  });

  it('a start of a name that another file builds keeps the names that start so, and no other', async () => {
    const files = {
      'a.py': 'def _on_save():\n    pass\n\n\ndef _off():\n    pass\n\n\ndef _on():\n    pass\n',
      'b.py': 'def g(o, name):\n    return getattr(o, "_on_%s" % name)\n',
    };
    expect(await judged(files)).toEqual({
      found: ['a.py 5:4 _off', 'a.py 9:4 _on'],
      kept: { 'name-read-elsewhere': 1, exported: 1 },
    });
  });

  it('a file that reads any `_` name keeps every one of the workspace', async () => {
    const files = { 'a.py': PY, 'b.py': 'def g(o, name):\n    return getattr(o, "_" + name)\n' };
    expect(await judged(files)).toEqual({
      found: [],
      kept: { 'name-read-elsewhere': 1, exported: 1 },
    });
  });

  it('the mangled name is that of its own class', async () => {
    const files = {
      'a.py': 'class C:\n    def __m(self):\n        pass\n',
      'b.py': 'def g(o):\n    return o._D__m()\n',
    };
    expect(await judged(files)).toEqual({ found: ['a.py 2:8 __m'], kept: { exported: 1 } });
  });

  it('no other file can name a function in a function, nor a TypeScript one', async () => {
    const files = {
      'a.py': 'def g():\n    def _f():\n        pass\n',
      'b.py': 'def h(o):\n    return o._f(o._lone, "_lone")\n',
      'c.ts': 'export {};\nfunction _lone() {}\n',
      'd.ts': 'export const x = (o: any) => o._lone();\n',
    };
    const want = { found: ['a.py 2:8 _f', 'c.ts 2:9 _lone'], kept: { exported: 3 } };
    expect(await judged(files)).toEqual(want);
    // Nor can a manifest that cannot be read.
    expect(await judged({ ...files, 'pyproject.toml': '[project]\ndependencies = [1]\n' })).toEqual(
      want,
    );
  });

  it("a pyproject.toml's script keeps the function it runs; without the script it is a finding", async () => {
    expect(await judged(projectWith('[project.scripts]\np = "pkg.mod:_main"\n'))).toEqual({
      found: [],
      kept: { 'name-read-elsewhere': 1 },
    });
    expect(await judged(projectWith(''))).toEqual({ found: ['pkg/mod.py 1:4 _main'], kept: {} });
  });

  it('a pyproject.toml that cannot be read may name any', async () => {
    const files = { 'pyproject.toml': '[project]\ndependencies = [1]\n', 'a.py': PY };
    expect(await judged(files)).toEqual({ found: [], kept: { 'unread-file': 1 } });
  });

  it('with no CALLS or REFERENCES edge at all, a used function is kept by its name', async () => {
    const { nodes, edges, ...rest } = await indexedPayload({
      'a.ts':
        'export {};\nfunction called() {}\ncalled();\nfunction passed() {}\nsetTimeout(passed, 1);\nfunction lone() {}\n',
      'b.py': 'def _called():\n    pass\n\n\ndef _lone():\n    pass\n',
      'c.py': 'from b import _called\n\n_called()\n',
    });
    // Not vacuous: the three uses did have their edges.
    expect(new Set(edges.filter(isUse).map((e) => e.target)).size).toBeGreaterThanOrEqual(3);
    const found = ['a.ts 6:9 lone', 'b.py 5:4 _lone'];
    expect(judge({ ...rest, nodes, edges })).toEqual({ found, kept: {} });
    expect(judge({ ...rest, nodes, edges: edges.filter((e) => !isUse(e)) })).toEqual({
      found,
      kept: { 'name-read': 2, 'name-read-elsewhere': 1 },
    });
  });
});

// Hand-built: one Python method that every reason holds for, and then each taken away in the doc's order.
interface Shape {
  readonly name: string;
  readonly method: Readonly<Record<string, unknown>>;
  /** The METHOD's data `range`; its name is on line 5. */
  readonly range: string;
  readonly parent: 'TYPE_DECL' | 'METHOD' | 'MODULE';
  readonly type: Readonly<Record<string, unknown>>;
  readonly file: Readonly<Record<string, unknown>>;
  readonly module: Readonly<Record<string, unknown>>;
  /** What the workspace holds besides a.py. */
  readonly others: readonly GraphNode[];
}

const CLOSED = { base_names: [], base_target_symbol: [], bases_complete: true };
const ALONE: Shape = {
  name: '_m',
  method: { kind: 'method', name_unread: true },
  range: '5:4-6:8',
  parent: 'TYPE_DECL',
  type: { range: '4:0-6:8', name_range: '4:6-4:7', ...CLOSED },
  file: { status: 'ready' },
  module: {},
  others: [],
};

function payloadOf(shape: Partial<Shape>): GraphPayload {
  const s: Shape = { ...ALONE, ...shape };
  const file = 'a.py';
  const nodes: GraphNode[] = [
    { id: 'F', type: 'FILE', data: { path: file, language: 'python', ...s.file } },
    { id: 'MOD', type: 'MODULE', name: file, data: { file, range: '1:0-9:0', ...s.module } },
    { id: 'T', type: 'TYPE_DECL', name: 'C', data: { file, ...s.type } },
    { id: 'G', type: 'METHOD', name: 'g', data: { file, range: '2:0-9:0', name_range: '2:4-2:5' } },
    {
      id: 'M',
      type: 'METHOD',
      name: s.name,
      data: { file, range: s.range, name_range: '5:8-5:10', ...s.method },
    },
    { id: 'S', type: 'SYMBOL', data: { fqn: 'S' } },
    ...s.others,
  ];
  const parent = { TYPE_DECL: 'T', METHOD: 'G', MODULE: 'MOD' }[s.parent];
  const edges: GraphEdge[] = [
    { source: 'M', target: 'S', type: 'DEFINES' },
    { source: parent, target: 'M', type: 'DECLARES' },
  ];
  return { seq: 1, nodes, edges };
}

const UNREAD_FILE: GraphNode = {
  id: 'F2',
  type: 'FILE',
  data: { path: 'b.py', language: 'python', status: 'error' },
};

/** A METHOD `_n` of a.py, at `place` and no more. */
const methodAt = (id: string, place: string): GraphNode => ({
  id,
  type: 'METHOD',
  name: '_n',
  data: { file: 'a.py', range: place, name_range: place, kind: 'method', name_unread: true },
});

// Loop 13 decision 630: nothing reads a C# call yet, so nothing can be said to be uncalled.
describe('unused-function: a FILE whose calls are not read', () => {
  it('reports no C# function, private or not, and counts them as unread-file', async () => {
    const code = [
      'class C',
      '{',
      '    private void Lone() { }',
      '    static int Helper(int a) => a;',
      '    public void Api() { }',
      '    public C() { }',
      '    int P => 1;',
      '}',
      '',
    ].join('\n');
    expect(await judged({ 'C.cs': code })).toEqual({ found: [], kept: { 'unread-file': 5 } });
  });

  it('is kept for its FILE, whatever else the METHOD says', () => {
    const file = { status: 'ready', unextracted: ['calls'] };
    const payload = payloadOf({ file });
    expect(judge(payload)).toEqual({ found: [], kept: { 'unread-file': 1 } });
    // A list that does not name the calls holds nothing against the rule: `_m` is still found.
    const readCalls = payloadOf({ file: { status: 'ready', unextracted: ['lambdas'] } });
    expect(judge(readCalls)).toEqual({ found: ['a.py 5:8 _m'], kept: {} });
  });
});

describe('unused-function: the reasons in their order (hand-built)', () => {
  const FOUND = { found: ['a.py 5:8 _m'], kept: {} };

  it('the first reason that holds is the one counted', () => {
    const { base_names: _names, ...outside } = CLOSED;
    let shape: Partial<Shape> = {
      name: '__m__',
      method: { kind: 'constructor', exported: true, inline: true },
      range: '4:4-6:8',
      type: { ...ALONE.type, ...outside, base_names: ['Out'], base_target_symbol: [''] },
      file: { status: 'ready', syntax_error: '9:0' },
      module: { private_names: ['_m'] },
      others: [UNREAD_FILE],
    };
    const reasons: string[] = [];
    const next = (change: Partial<Shape>): void => {
      shape = { ...shape, ...change };
      const { found, kept } = judge(payloadOf(shape));
      reasons.push([...found, ...Object.entries(kept).map((e) => e.join(' '))].join());
    };
    next({});
    next({ method: { kind: 'getter', exported: true, inline: true } });
    next({ method: { kind: 'setter', exported: true, inline: true } });
    next({ method: { kind: 'method', exported: true, inline: true } });
    next({ name: 'm' });
    next({ parent: 'MODULE' });
    next({ parent: 'TYPE_DECL', name: '_m' });
    next({ method: { kind: 'method', exported: true } });
    next({ file: { status: 'ready' } });
    next({ range: '5:4-6:8' });
    next({ method: { kind: 'method', exported: true, name_unread: true } });
    next({ others: [] });
    next({ module: {} });
    next({ type: ALONE.type });
    expect(reasons).toEqual([
      'constructor 1',
      'accessor 1',
      'accessor 1',
      'python-dunder 1',
      'public-member 1',
      'exported 1',
      'object-member 1',
      'unread-file 1',
      'decorated 1',
      'name-read 1',
      'unread-file 1',
      'name-read-elsewhere 1',
      'outside-base 1',
      'a.py 5:8 _m',
    ]);
  });

  it.each<[string, Partial<Shape>, string]>([
    ['its FILE is stale', { file: { status: 'stale' } }, 'unread-file'],
    [
      'it has no FILE',
      { file: { status: 'ready', path: 'z.py' }, parent: 'MODULE' },
      'unread-file',
    ],
    ['name_unread is no true', { method: { kind: 'method', name_unread: 'yes' } }, 'name-read'],
    ['a Python FILE failed', { others: [UNREAD_FILE] }, 'unread-file'],
    [
      'a Python FILE has no MODULE',
      { others: [{ ...UNREAD_FILE, data: { ...UNREAD_FILE.data, status: 'ready' } }] },
      'unread-file',
    ],
    [
      'a pypi MANIFEST failed',
      {
        others: [
          {
            id: 'P',
            type: 'MANIFEST',
            data: { ecosystem: 'pypi', status: 'error', file: 'p.toml' },
          },
        ],
      },
      'unread-file',
    ],
    [
      'a MANIFEST names it',
      {
        others: [
          {
            id: 'P',
            type: 'MANIFEST',
            data: { ecosystem: 'pypi', status: 'ready', file: 'p.toml', private_names: ['_m'] },
          },
        ],
      },
      'name-read-elsewhere',
    ],
    ['`_*` is written', { module: { private_names: ['_*'] } }, 'name-read-elsewhere'],
    ['the whole name is a start', { module: { private_names: ['_m*'] } }, 'name-read-elsewhere'],
    [
      'the file of its class may reach any',
      { module: { private_names: ['*'] } },
      'name-read-elsewhere',
    ],
    [
      'the bases are not all known',
      { type: { ...ALONE.type, bases_complete: false } },
      'outside-base',
    ],
    [
      'a base names a SYMBOL no class DEFINES',
      { type: { ...ALONE.type, base_names: ['B'], base_target_symbol: ['gone'] } },
      'outside-base',
    ],
    [
      'the class says nothing of its bases',
      { type: { range: '4:0-6:8', name_range: '4:6-4:7' } },
      'outside-base',
    ],
  ])('kept when %s', (_what, shape, reason) => {
    expect(judge(payloadOf(shape))).toEqual({ found: [], kept: { [reason]: 1 } });
  });

  it.each<[string, Partial<Shape>]>([
    ['nothing else', {}],
    [
      'a TypeScript FILE failed',
      {
        others: [
          {
            id: 'F2',
            type: 'FILE',
            data: { path: 'b.ts', language: 'typescript', status: 'error' },
          },
        ],
      },
    ],
    [
      'an npm MANIFEST failed',
      {
        others: [
          {
            id: 'P',
            type: 'MANIFEST',
            data: { ecosystem: 'npm', status: 'error', file: 'package.json' },
          },
        ],
      },
    ],
    ['a longer name is written', { module: { private_names: ['_mm', '_', '_m_*'] } }],
    [
      'a Python FILE failed, and it is a function in a function',
      { others: [UNREAD_FILE], parent: 'METHOD', name: '_m' },
    ],
    [
      'the file may reach any method, and it is a function of the module',
      { module: { private_names: ['*'] }, parent: 'MODULE' },
    ],
    [
      'a base is a class below itself',
      { type: { ...ALONE.type, base_names: ['C'], base_target_symbol: ['T#'] }, others: [] },
    ],
  ])('found when %s', (_what, shape) => {
    const payload = payloadOf(shape);
    const edges = [...payload.edges, { source: 'T', target: 'T#', type: 'DEFINES' } as const];
    expect(judge({ ...payload, edges })).toEqual(FOUND);
  });

  it('the findings go by place, whatever the order of the nodes', () => {
    const { nodes, edges, ...rest } = payloadOf({});
    const more: GraphEdge[] = ['M9', 'M1'].flatMap((id) => [
      { source: id, target: `S${id}`, type: 'DEFINES' },
      { source: 'T', target: id, type: 'DECLARES' },
    ]);
    const all = { ...rest, edges: [...edges, ...more] };
    const last = methodAt('M9', '9:0-9:2');
    const first = methodAt('M1', '1:0-1:2');
    const found = ['a.py 1:0 _n', 'a.py 5:8 _m', 'a.py 9:0 _n'];
    expect(judge({ ...all, nodes: [last, ...nodes, first] })).toEqual({ found, kept: {} });
  });

  it('a METHOD given twice is one', () => {
    const payload = payloadOf({});
    const twice = { ...payload, nodes: [...payload.nodes, ...payload.nodes] };
    expect(judge(twice)).toEqual(FOUND);
    const kept = payloadOf({ name: 'm' });
    expect(judge({ ...kept, nodes: [...kept.nodes, ...kept.nodes] })).toEqual({
      found: [],
      kept: { 'public-member': 1 },
    });
  });

  it.each(['CALLS', 'REFERENCES'] as const)('a %s edge of any status is a use', (type) => {
    const payload = payloadOf({});
    const use: GraphEdge = { source: 'G', target: 'S', type, data: { status: 'ambiguous' } };
    expect(judge({ ...payload, edges: [...payload.edges, use] })).toEqual({ found: [], kept: {} });
  });

  it('no other edge is one', () => {
    const payload = payloadOf({});
    const other: GraphEdge = {
      source: 'MOD',
      target: 'S',
      type: 'IMPORTS',
      data: { status: 'resolved' },
    };
    expect(judge({ ...payload, edges: [...payload.edges, other] })).toEqual(FOUND);
  });
});
