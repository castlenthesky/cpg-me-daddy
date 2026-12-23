// What a change could break. Every graph here is the real engine's, indexed from sources written to a
// temporary directory; every expected value is read off those sources and the rules in
// change-impact.ts's header (U1, U2) and doc comments, never off a run.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfig, toCpgConfigInput } from '../config/resolve';
import { createEngine } from '../engine';
import { changeSeeds, declarationAt, declarationsNamed, impactOf } from './change-impact';
import type { FileChange, ImpactReport } from './change-impact';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Files = Readonly<Record<string, string>>;

async function graphOf(files: Files): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-impact-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }),
  );
  const config = toCpgConfigInput(
    resolveConfig([{ layer: 'flag', source: 'test', values: { root } }]),
  );
  const engine = createEngine({ version: '0', consumers: config.consumers, tiers: config.tiers });
  const target = { host: 'unused', port: 1, graph: 'unused' };
  const write = await engine.connect(target, { readOnly: false });
  await engine.index(
    { config, session: write, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  await write.close();
  const read = await engine.connect(target, { readOnly: true });
  const payload = await engine.inspect(read, config);
  await read.close();
  return payload;
}

const pick = (text: string | null, lines: readonly number[]) =>
  lines.map((line) => ({ line, text: (text ?? '').split('\n')[line - 1] ?? '' }));

/** The changed lines of one file, their text read from the source they are lines of. */
function change(
  path: string,
  before: string | null,
  beforeLines: readonly number[],
  after: string | null,
  afterLines: readonly number[],
): FileChange {
  const lines = { path, before: pick(before, beforeLines), after: pick(after, afterLines) };
  return after === null ? { ...lines, deleted: true } : lines;
}

const names = (list: readonly { readonly name: string }[]): string[] => list.map((d) => d.name);

/** Every row as `file:line name hops via`, `?` when not certain. */
const rowsOf = (r: ImpactReport): string[] =>
  r.files.flatMap((f) =>
    f.rows.map(
      (row) =>
        `${f.file}:${row.line} ${row.name} ${row.hops} ${row.via}${row.certain ? '' : ' ?'}${row.uses.length > 0 ? ` <- ${row.uses.join(',')}` : ''}`,
    ),
  );

const impactOfNamed = (g: GraphPayload, ...wanted: string[]): ImpactReport =>
  impactOf(g, { changed: wanted.flatMap((n) => declarationsNamed(g, n)), removed: [] });

const LIB = [
  "import { join } from 'node:path';", // 1
  'export const LIMIT = 3;', // 2
  '', // 3
  '/** Adds. */', // 4
  'export function add(n: number): number {', // 5
  '  return [n].map((v) => {', // 6
  '    return v + LIMIT;', // 7
  '  })[0] ?? 0;', // 8
  '}', // 9
  'export class Box {', // 10
  '  // a comment', // 11
  '  open(): number {', // 12
  '    return add(1);', // 13
  '  }', // 14
  '}', // 15
  'console.log(join);', // 16
  '',
].join('\n');

describe('declarationAt', () => {
  it.each([
    [2, 'member', 'LIMIT'],
    [5, 'function', 'add'],
    [6, 'function', 'add'],
    [7, 'function', 'add'], // in the callback: the function it is written in stands for it (U1)
    [9, 'function', 'add'],
    [10, 'class', 'Box'],
    [11, 'class', 'Box'],
    [12, 'method', 'Box.open'],
    [14, 'method', 'Box.open'],
    [15, 'class', 'Box'],
    [16, 'module', 'lib'],
  ])('line %i is the %s %s', async (line, kind, name) => {
    const at = declarationAt(await graphOf({ 'lib.ts': LIB }), 'lib.ts', line);
    expect(at).toMatchObject({ kind, name, file: 'lib.ts' });
  });

  it('a line outside every declaration, or in a file the graph does not hold, is null', async () => {
    const g = await graphOf({ 'lib.ts': LIB });
    expect(declarationAt(g, 'lib.ts', 900)).toBeNull();
    expect(declarationAt(g, 'other.ts', 1)).toBeNull();
  });

  it('a decorator line and the last line of a Python function are the function', async () => {
    const g = await graphOf({ 'm.py': 'import x\n\n@x.dec\ndef f(a):\n    return a\n\ny = 1\n' });
    expect(declarationAt(g, 'm.py', 3)?.name).toBe('f');
    expect(declarationAt(g, 'm.py', 5)?.name).toBe('f');
    expect(declarationAt(g, 'm.py', 6)?.kind).toBe('module');
    expect(declarationAt(g, 'm.py', 7)?.name).toBe('y');
  });
});

describe('declarationsNamed', () => {
  const files = {
    'a.ts': 'export function run() {}\nexport class A { run() {} go() {} }\n',
    'b.ts': 'export class B { run() {} }\n',
  };
  it('prefers an exact qualified name, else every declaration whose own name it is', async () => {
    const g = await graphOf(files);
    expect(names(declarationsNamed(g, 'run'))).toEqual(['run']);
    expect(names(declarationsNamed(g, 'A.run'))).toEqual(['A.run']);
    expect(names(declarationsNamed(g, 'go'))).toEqual(['A.go']);
    expect(declarationsNamed(g, 'nope')).toEqual([]);
  });
  it('never names a module: f.ts is not f', async () => {
    const g = await graphOf({ 'f.ts': 'export function f() {}\n' });
    expect(declarationsNamed(g, 'f').map((d) => d.kind)).toEqual(['function']);
  });
  it('gives every match of an own name, by file then line', async () => {
    const g = await graphOf({ ...files, 'a.ts': 'export class A { run() {} }\n' });
    expect(declarationsNamed(g, 'run').map((d) => `${d.file} ${d.name}`)).toEqual([
      'a.ts A.run',
      'b.ts B.run',
    ]);
  });
});

describe('changeSeeds', () => {
  it('maps new lines to the declarations holding them, once each, in line order', async () => {
    const g = await graphOf({ 'lib.ts': LIB });
    const s = changeSeeds(g, g, [change('lib.ts', LIB, [], LIB, [13, 7, 6, 2])]);
    expect(names(s.changed)).toEqual(['LIMIT', 'add', 'Box.open']);
    expect(s).toMatchObject({ removed: [], notIndexed: [], damaged: [], importsOnly: [] });
  });

  it('a deleted line marks the function it was in, not the one now at that line number', async () => {
    const before = 'export function f() {\n  one();\n  two();\n}\nexport function g() {}\n';
    const after = 'export function f() {\n  one();\n}\nexport function g() {}\n';
    const s = changeSeeds(await graphOf({ 'a.ts': after }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [3], after, []),
    ]);
    expect(names(s.changed)).toEqual(['f']);
    expect(s.removed).toEqual([]);
  });

  it('a removed function is removed, at its old line, and touches no neighbour', async () => {
    const before = 'export function f() {}\nexport function gone() {}\nexport function g() {}\n';
    const after = 'export function f() {}\nexport function g() {}\n';
    const s = changeSeeds(await graphOf({ 'a.ts': after }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [2], after, []),
    ]);
    expect(s.changed).toEqual([]);
    expect(s.removed).toMatchObject([{ name: 'gone', kind: 'function', file: 'a.ts', line: 2 }]);
  });

  it('a renamed class removes its members too, though only its header line changed', async () => {
    const before = 'export class A {\n  m() {}\n}\n';
    const after = 'export class B {\n  m() {}\n}\n';
    const s = changeSeeds(await graphOf({ 'a.ts': after }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1], after, [1]),
    ]);
    expect(names(s.changed)).toEqual(['B']);
    expect(names(s.removed)).toEqual(['A', 'A.m']);
  });

  it('a deleted file removes its declarations and its module', async () => {
    const before = 'export function gone() {\n  return [1].map((v) => v);\n}\n';
    const s = changeSeeds(await graphOf({ 'b.ts': '' }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1, 2, 3], null, []),
    ]);
    expect(s.changed).toEqual([]);
    expect(names(s.removed)).toEqual(['a', 'gone']);
    expect(s.notIndexed).toEqual([]);
  });

  it('a new file touches everything it declares, callbacks aside', async () => {
    const g = await graphOf({ 'lib.ts': LIB });
    const s = changeSeeds(g, await graphOf({}), [{ path: 'lib.ts', before: [], after: 'all' }]);
    expect(names(s.changed)).toEqual(['lib', 'LIMIT', 'add', 'Box', 'Box.open']);
  });

  it('blank lines, and comments outside functions, change nothing', async () => {
    const g = await graphOf({ 'lib.ts': LIB });
    const s = changeSeeds(g, g, [change('lib.ts', LIB, [3, 4], LIB, [3, 4, 11])]);
    expect(s).toMatchObject({ changed: [], removed: [], importsOnly: [] });
  });

  it('a line that looks like a comment inside a function counts: it may be a string', async () => {
    const text = 'def f():\n    return """\n# not a comment\n"""\n';
    const g = await graphOf({ 'm.py': text });
    expect(names(changeSeeds(g, g, [change('m.py', text, [], text, [3])]).changed)).toEqual(['f']);
  });

  it('import lines alone are importsOnly; a top-level statement is the module', async () => {
    const g = await graphOf({ 'lib.ts': LIB });
    const imports = changeSeeds(g, g, [change('lib.ts', LIB, [1], LIB, [1])]);
    expect(imports).toMatchObject({ changed: [], importsOnly: ['lib.ts'] });
    const both = changeSeeds(g, g, [change('lib.ts', LIB, [], LIB, [1, 16])]);
    expect(both).toMatchObject({ changed: [{ kind: 'module', name: 'lib' }], importsOnly: [] });
  });

  it('a file whose imports changed and that lost a function is not importsOnly', async () => {
    const before = "import { x } from './x';\nexport function gone() {}\n";
    const after = "import { y } from './x';\n";
    const s = changeSeeds(await graphOf({ 'a.ts': after }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1, 2], after, [1]),
    ]);
    expect(names(s.removed)).toEqual(['gone']);
    expect(s.importsOnly).toEqual([]);
  });

  it('a file the graph holds no code for is notIndexed', async () => {
    const g = await graphOf({ 'lib.ts': LIB, 'README.md': 'x\n' });
    const s = changeSeeds(g, await graphOf({}), [
      change('src/lib.test.ts', null, [], 'x', [1]),
      change('README.md', null, [], 'x', [1]),
    ]);
    expect(s).toMatchObject({ changed: [], removed: [], damaged: [] });
    expect(s.notIndexed).toEqual(['README.md', 'src/lib.test.ts']);
  });

  // Loop 13 decision 630: what a C# file calls is not read, so an answer about it is never whole.
  it('a C# file is damaged: not every declaration of it is read', async () => {
    const before = 'class A\n{\n    void M() { }\n}\n';
    const after = 'class A\n{\n    void M() { M(); }\n}\n';
    const s = changeSeeds(await graphOf({ 'A.cs': after }), await graphOf({ 'A.cs': before }), [
      change('A.cs', before, [3], after, [3]),
    ]);
    expect([s.damaged, s.removed]).toEqual([['A.cs'], []]);
  });

  it('a file that does not parse is damaged, and nothing is claimed removed', async () => {
    const before = 'export function f() {}\nexport function g() {}\n';
    const after = 'export function f() {}\nexport function (((\n';
    const s = changeSeeds(await graphOf({ 'a.ts': after }), await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [2], after, [2]),
    ]);
    expect(s.damaged).toEqual(['a.ts']);
    expect(s.removed).toEqual([]);
  });
});

describe('impactOf', () => {
  const CHAIN: Files = {
    'a.ts': 'export function f() {}\nexport function other() {}\n',
    'b.ts': "import { f } from './a';\nexport function g() {\n  f();\n}\n",
    'c.ts': "import { g } from './b';\nexport function h() {\n  g();\n}\n",
    'd.ts': "import { other } from './a';\nexport function unrelated() {\n  other();\n}\n",
  };

  it('lists callers by hops, and nothing that only shares a file or its imports (U1, U2)', async () => {
    const r = impactOfNamed(await graphOf(CHAIN), 'f');
    expect(rowsOf(r)).toEqual(['b.ts:2 g 1 call <- f', 'c.ts:2 h 2 call']);
    expect(r).toMatchObject({ declarations: 2, direct: 1, complete: true, unlinked: [] });
    expect(r.changed).toMatchObject([{ name: 'f', direct: 1 }]);
  });

  it('a changed declaration is never its own dependent, and still leads to its callers', async () => {
    const r = impactOfNamed(await graphOf(CHAIN), 'f', 'g');
    expect(rowsOf(r)).toEqual(['c.ts:2 h 1 call <- g']);
    expect(r.changed).toMatchObject([
      { name: 'f', direct: 0 },
      { name: 'g', direct: 1 },
    ]);
  });

  it('keeps two changes with one name apart', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export class A {\n  static run() {}\n}\nexport function run() {}\n',
        'b.ts': 'export function run() {}\n',
        'c.ts': "import { run } from './b';\nexport function g() {\n  run();\n}\n",
      }),
      'run',
    );
    expect(r.changed.map((d) => [d.file, d.direct])).toEqual([
      ['a.ts', 0],
      ['b.ts', 1],
    ]);
  });

  it('names every change a direct row uses', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export function f() {}\nexport function e() {}\n',
        'b.ts': "import { e, f } from './a';\nexport const g = () => {\n  f();\n  e();\n};\n",
      }),
      'f',
      'e',
    );
    expect(rowsOf(r)).toEqual(['b.ts:2 g 1 call <- f,e']);
  });

  it('a call in a callback is the enclosing function calling (U1)', async () => {
    const r = impactOfNamed(
      await graphOf({
        ...CHAIN,
        'b.ts':
          "import { f } from './a';\nexport function g() {\n  [1].forEach(() => {\n    f();\n  });\n}\n",
      }),
      'f',
    );
    expect(rowsOf(r)).toEqual(['b.ts:2 g 1 call <- f', 'c.ts:2 h 2 call']);
  });

  it('a module is listed for an import only when nothing in it is linked to the change', async () => {
    const r = impactOfNamed(
      await graphOf({
        ...CHAIN,
        'e.ts': "import { f } from './a';\nexport const table = { f };\n",
        'z.ts': "import { table } from './e';\nconsole.log(table);\n",
      }),
      'f',
    );
    expect(rowsOf(r)).toEqual([
      'b.ts:2 g 1 call <- f',
      'e.ts:1 e 1 import <- f',
      'c.ts:2 h 2 call',
    ]);
  });

  it('a module that imports a dependent and links no use of it is listed too', async () => {
    const r = impactOfNamed(
      await graphOf({ ...CHAIN, 'e.ts': "import { g } from './b';\nexport const t = { g };\n" }),
      'f',
    );
    expect(rowsOf(r)).toEqual(['b.ts:2 g 1 call <- f', 'c.ts:2 h 2 call', 'e.ts:1 e 2 import']);
  });

  it('a top-level call lists the module as a caller and does not follow its importers (U2)', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export function f() {}\n',
        'b.ts': "import { f } from './a';\nexport const v = 1;\nf();\n",
        'c.ts': "import { v } from './b';\nconsole.log(v);\n",
      }),
      'f',
    );
    expect(rowsOf(r)).toEqual(['b.ts:1 b 1 call <- f']);
  });

  it('a changed module lists its importers', async () => {
    const g = await graphOf(CHAIN);
    const at = declarationAt({ ...g }, 'a.ts', 1);
    expect(at?.name).toBe('f');
    const module = g.nodes.find((n) => n.type === 'MODULE' && n.data?.['file'] === 'b.ts');
    const r = impactOf(g, {
      changed: [{ id: module?.id ?? '', kind: 'module', name: 'b', file: 'b.ts', line: 1 }],
      removed: [],
    });
    expect(rowsOf(r)).toEqual(['c.ts:1 c 1 import <- b']);
  });

  it('a base class reaches its subclasses and what constructs them', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export class Base {}\n',
        'b.ts':
          "import { Base } from './a';\nexport class Sub extends Base {}\nexport function make() {\n  return new Sub();\n}\n",
      }),
      'Base',
    );
    expect(rowsOf(r)).toEqual(['b.ts:2 Sub 1 inherits <- Base', 'b.ts:3 make 2 call']);
  });

  it.each([
    [
      'a.ts',
      "import { f } from './f';\nexport class C {\n  constructor() {\n    f();\n  }\n}\nexport function mk() {\n  return new C();\n}\n",
      'C.constructor',
      { 'f.ts': 'export function f() {}\n' },
      7,
      2,
    ],
    [
      'a.py',
      'from f import f\nclass C:\n    def __init__(self):\n        f()\n\ndef mk():\n    return C()\n',
      'C.__init__',
      { 'f.py': 'def f():\n    pass\n' },
      6,
      2,
    ],
  ] as const)(
    'a constructor in %s is reached through its class: `new C()` names the class (U3)',
    async (file, text, ctor, rest, mk, cls) => {
      const g = await graphOf({ ...rest, [file]: text });
      expect(rowsOf(impactOfNamed(g, ctor))).toEqual([`${file}:${mk} mk 1 call <- ${ctor}`]);
      expect(rowsOf(impactOfNamed(g, 'f'))).toEqual([
        `${file}:${cls} C 1 call <- f`,
        `${file}:${mk} mk 2 call`,
      ]);
    },
  );

  it('an unlinked call with a change’s name is listed apart, and the answer is not complete', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export class C {\n  save() {}\n}\n',
        'b.ts': 'export function g(c: any) {\n  c.save();\n}\n',
        'm.py': 'def h(c):\n    c.save()\n',
      }),
      'C.save',
    );
    expect(r).toMatchObject({ declarations: 0, complete: false });
    // Python cannot call TypeScript: m.py's c.save() is no candidate.
    expect(r.unlinked).toEqual([
      { file: 'b.ts', line: 2, name: 'save', kind: 'call', inside: 'g' },
    ]);
  });

  it('a call the resolver knows goes elsewhere is no candidate', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export function map() {}\nexport function g() {\n  return [1].map((v) => v);\n}\n',
      }),
      'map',
    );
    expect(r).toMatchObject({ unlinked: [], declarations: 0 });
  });

  it('counts unlinked calls further out without listing them', async () => {
    const r = impactOfNamed(
      await graphOf({
        ...CHAIN,
        'e.ts': 'export function k(c: any) {\n  c.g();\n}\n',
      }),
      'f',
    );
    expect(r).toMatchObject({ unlinked: [], unlinkedFurther: 1, complete: false });
  });

  it('an ambiguous call is a use, not a certain one', async () => {
    const r = impactOfNamed(
      await graphOf({
        'm.py':
          'class A:\n    def go(self):\n        self.step()\n\n    def step(self):\n        pass\n\n\nclass B(A):\n    def step(self):\n        pass\n',
      }),
      'B.step',
    );
    expect(rowsOf(r)).toEqual(['m.py:2 A.go 1 call ? <- B.step']);
  });

  it('a removed function lists the imports it broke and the calls left behind', async () => {
    const before = 'export function gone() {}\nexport function f() {}\n';
    const g = await graphOf({
      'a.ts': 'export function f() {}\n',
      'b.ts': "import { f, gone } from './a';\nexport function g() {\n  gone();\n  f();\n}\n",
      'c.ts': 'function gone() {}\nexport function own() {\n  gone();\n}\n',
    });
    const seeds = changeSeeds(g, await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1], null, []),
    ]);
    const r = impactOf(g, seeds);
    // c.ts calls its own gone(): linked, so no candidate.
    expect(r.removed).toMatchObject([
      {
        name: 'gone',
        sites: [
          { file: 'b.ts', line: 1, name: 'gone', kind: 'import', inside: null },
          { file: 'b.ts', line: 3, name: 'gone', kind: 'call', inside: 'g' },
        ],
      },
    ]);
    expect(r).toMatchObject({ declarations: 0, complete: false });
  });

  it('a deleted file’s importers are its sites, by the names they import', async () => {
    const before = 'export function gone() {}\n';
    const g = await graphOf({ 'b.ts': "import { gone } from './a';\ngone();\n" });
    const seeds = changeSeeds(g, await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1], null, []),
    ]);
    const gone = impactOf(g, seeds).removed.find((d) => d.name === 'gone');
    expect(gone?.sites).toEqual([
      { file: 'b.ts', line: 1, name: 'gone', kind: 'import', inside: null },
      { file: 'b.ts', line: 2, name: 'gone', kind: 'call', inside: null },
    ]);
  });

  it('an import of the same name from another module that does export it is no site', async () => {
    const before = 'export function gone() {}\n';
    const g = await graphOf({
      'a.ts': '',
      'x.ts': 'export const y = 1;\n',
      'b.ts': "import { gone } from './x';\nconsole.log(gone);\n",
    });
    const seeds = changeSeeds(g, await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1], '', []),
    ]);
    // b.ts's import is broken, but it is x.ts it names: its target module is known.
    expect(impactOf(g, seeds).removed).toMatchObject([{ name: 'gone', sites: [] }]);
  });

  it('an import that another module answers is no site, though it has the name', async () => {
    const before = 'export function gone() {}\n';
    const g = await graphOf({
      'a.ts': '',
      'x.ts': 'export function gone() {}\n',
      // The missing name beside it makes the import carry a status for both.
      'b.ts': "import { gone, missing } from './x';\ngone();\nmissing();\n",
    });
    const seeds = changeSeeds(g, await graphOf({ 'a.ts': before }), [
      change('a.ts', before, [1], '', []),
    ]);
    expect(impactOf(g, seeds).removed).toMatchObject([{ name: 'gone', sites: [] }]);
  });

  // Loop 13 decision 630: a call is looked for in the family of the file that is gone, and C# is its own.
  it('a deleted C# file: no call of another language is a site of what it declared', async () => {
    const before = 'class A\n{\n    public void Save() { }\n}\n';
    const user = { 'a.ts': 'export function f(x: any) {\n  x.Save();\n}\n' };
    const g = await graphOf(user);
    const seeds = changeSeeds(g, await graphOf({ ...user, 'A.cs': before }), [
      change('A.cs', before, [1, 2, 3, 4], null, []),
    ]);
    // The file's MODULE, its class and the method.
    expect(names(seeds.removed)).toEqual(['A', 'A', 'A.Save']);
    expect(impactOf(g, seeds).removed.map((d) => d.sites)).toEqual([[], [], []]);
  });

  it('a broken import inside a function names the function', async () => {
    const before = 'def gone():\n    pass\n';
    const g = await graphOf({ 'a.py': '', 'b.py': 'def g():\n    from a import gone\n' });
    const seeds = changeSeeds(g, await graphOf({ 'a.py': before }), [
      change('a.py', before, [1, 2], '', []),
    ]);
    expect(impactOf(g, seeds).removed[0]?.sites).toEqual([
      { file: 'b.py', line: 2, name: 'gone', kind: 'import', inside: 'g' },
    ]);
  });

  it('an unlinked construction is a candidate for a changed constructor', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export class C {\n  constructor() {}\n}\n',
        'b.ts': 'export function g(m: any) {\n  return new m.C();\n}\n',
      }),
      'C.constructor',
    );
    expect(r.unlinked).toMatchObject([{ file: 'b.ts', line: 2, inside: 'g' }]);
  });

  it('an unlinked call is counted once: with the change it names, else with what was removed', async () => {
    const files = {
      'a.ts': 'export class A {\n  static save() {}\n}\n',
      'b.ts':
        "import { A } from './a';\nexport class B {\n  static save() {\n    A.save();\n  }\n}\n",
      'c.ts': 'export function g(x: any) {\n  x.save();\n}\n',
    };
    const r = impactOfNamed(await graphOf(files), 'A.save');
    expect(rowsOf(r)).toEqual(['b.ts:3 B.save 1 call <- A.save']);
    expect(r).toMatchObject({ unlinked: [{ file: 'c.ts', line: 2 }], unlinkedFurther: 0 });

    const before = 'export function g() {}\n';
    const g = await graphOf({
      ...CHAIN,
      'z.ts': '',
      'e.ts': 'export function k(c: any) {\n  c.g();\n}\n',
    });
    const { removed } = changeSeeds(g, await graphOf({ 'z.ts': before }), [
      change('z.ts', before, [1], '', []),
    ]);
    const both = impactOf(g, { changed: declarationsNamed(g, 'f'), removed });
    expect(both.removed[0]?.sites).toMatchObject([{ file: 'e.ts', line: 2 }]);
    expect(both.unlinkedFurther).toBe(0);
  });

  it('a changed variable is never complete: the graph does not record who reads one', async () => {
    const r = impactOfNamed(
      await graphOf({ 'a.ts': 'const LIMIT = 1;\nexport function f() {\n  return LIMIT;\n}\n' }),
      'LIMIT',
    );
    expect(r).toMatchObject({ declarations: 0, complete: false });
  });

  it('a file of the same language that does not parse makes the answer a lower bound', async () => {
    const r = impactOfNamed(await graphOf({ ...CHAIN, 'bad.ts': 'export function (((\n' }), 'f');
    expect(r).toMatchObject({ declarations: 2, unreadable: 1, complete: false });
  });
});

/** The line numbers of `x` whose text `y` does not have. */
const only = (x: string[], y: string[]) =>
  x.flatMap((text, i) => (y.includes(text) ? [] : [i + 1]));

/** What a change from `before` to `after` broke, every line of each changed file's difference marked. */
async function impactOfEdit(before: Files, after: Files) {
  const paths = Object.keys({ ...before, ...after }).filter((p) => before[p] !== after[p]);
  const g = await graphOf(after);
  const old = await graphOf(
    Object.fromEntries(paths.flatMap((p) => (before[p] === undefined ? [] : [[p, before[p]]]))),
  );
  const seeds = changeSeeds(
    g,
    old,
    paths.map((path) => {
      const [was, is] = [before[path] ?? null, after[path] ?? null];
      const [a, b] = [(was ?? '').split('\n'), (is ?? '').split('\n')];
      return change(path, was, only(a, b), is, only(b, a));
    }),
  );
  return { seeds, report: impactOf(g, seeds) };
}

describe('changes with no use the graph links are never called safe', () => {
  it('a re-export that went away is removed, and its importers are its sites', async () => {
    const files = {
      'a.ts': 'export function f() {}\nexport function h() {}\n',
      'index.ts': "export { f } from './a';\nexport { h } from './a';\n",
      'use.ts': "import { f } from './index';\nexport function g() {\n  f();\n}\n",
    };
    const { seeds, report } = await impactOfEdit(files, {
      ...files,
      'index.ts': "export { h } from './a';\n",
    });
    expect(seeds.importsOnly).toEqual([]);
    expect(report.removed).toMatchObject([
      {
        kind: 'import',
        name: 'f',
        file: 'index.ts',
        line: 1,
        sites: [
          { file: 'use.ts', line: 1, kind: 'import' },
          { file: 'use.ts', line: 3, kind: 'call', inside: 'g' },
        ],
      },
    ]);
    expect(report.complete).toBe(false);
  });

  it('a name imported from elsewhere now changes what calls it, and only that', async () => {
    const files = {
      'a.py': 'def f():\n    pass\n',
      'b.py': 'def f():\n    pass\n',
      'm.py': 'from a import f\ndef g():\n    f()\ndef other():\n    len([])\n',
      'n.py': 'from m import g\ndef main():\n    g()\n',
    };
    const { seeds, report } = await impactOfEdit(files, {
      ...files,
      'm.py': files['m.py'].replace('from a', 'from b'),
    });
    expect(names(seeds.changed)).toEqual(['g']);
    expect(rowsOf(report)).toEqual(['n.py:2 main 1 call <- g']);
  });

  it('an import change with no effect found is importsOnly, and not complete', async () => {
    const files = { 'a.ts': 'export const x = 1;\n', 'b.ts': 'export function g() {}\n' };
    const { seeds, report } = await impactOfEdit(files, {
      ...files,
      'b.ts': "import { x } from './a';\nexport function g() {}\n",
    });
    expect(seeds).toMatchObject({ changed: [], removed: [], importsOnly: ['b.ts'] });
    expect(report.complete).toBe(false);
  });

  it('a call through an interface could run a changed method of its name', async () => {
    const r = impactOfNamed(
      await graphOf({
        's.ts':
          'export interface Store {\n  save(): void;\n}\nexport class Disk implements Store {\n  save() {}\n}\nexport class Other {\n  keep() {}\n}\n',
        'u.ts':
          "import type { Store } from './s';\nexport function p(s: Store) {\n  s.save();\n}\n",
      }),
      'Disk.save',
    );
    expect(r.unlinked).toMatchObject([{ file: 'u.ts', line: 3, name: 'save', inside: 'p' }]);
    expect(r.complete).toBe(false);
  });

  it('a call of another method, or of another class’s, could not', async () => {
    const r = impactOfNamed(
      await graphOf({
        's.ts':
          'export interface Store {\n  load(): void;\n}\nexport class Disk implements Store {\n  save() {}\n  load() {}\n}\nexport class Other {\n  save() {}\n}\n',
        'u.ts':
          "import { Other, type Store } from './s';\nexport function p(s: Store) {\n  s.load();\n  new Other().save();\n}\n",
      }),
      'Disk.save',
    );
    expect(r.unlinked).toEqual([]);
  });

  it('a name newly imported changes the calls that were already there', async () => {
    const files = { 'a.py': 'def f():\n    pass\n', 'm.py': 'def g():\n    f()\n' };
    const { seeds } = await impactOfEdit(files, {
      ...files,
      'm.py': `from a import f\n${files['m.py']}`,
    });
    expect(names(seeds.changed)).toEqual(['g']);
  });

  it('a re-export still there is not removed, though it was broken already', async () => {
    const files = {
      'a.ts': 'export const x = 1;\n',
      'index.ts': "export { f } from './none';\nexport { x } from './a';\n",
      'use.ts': "import { f } from './index';\nf();\n",
    };
    const { seeds } = await impactOfEdit(files, {
      ...files,
      'index.ts': "export { f } from './none';\nexport { x as y } from './a';\n",
    });
    expect(seeds.removed).toEqual([]);
  });

  it('a changed module nothing imports is a complete answer: every import is an edge', async () => {
    const files = { 'm.py': 'print(1)\n' };
    const { report } = await impactOfEdit(files, { 'm.py': 'print(2)\n' });
    expect(report).toMatchObject({
      changed: [{ kind: 'module' }],
      declarations: 0,
      complete: true,
    });
  });

  it('an imported variable is not complete either: its readers are not recorded', async () => {
    const r = impactOfNamed(
      await graphOf({
        'a.ts': 'export const LIMIT = 1;\n',
        'b.ts': "import { LIMIT } from './a';\nexport function g() {\n  return LIMIT;\n}\n",
      }),
      'LIMIT',
    );
    expect(r).toMatchObject({ declarations: 1, complete: false });
  });

  it('a function only passed as a value has no use found, so the answer is not complete', async () => {
    const files = { 'a.py': 'def f(x):\n    return x\ndef g(xs):\n    return map(f, xs)\n' };
    const r = impactOfNamed(await graphOf(files), 'f');
    expect(r).toMatchObject({ declarations: 0, unlinked: [], complete: false });
    // One that only another changed declaration calls has a use.
    const pair = await graphOf({ 'a.py': 'def f():\n    pass\ndef g():\n    f()\ng()\n' });
    expect(impactOfNamed(pair, 'f', 'g').complete).toBe(true);
  });

  it('a change in a nested function changes the function around it', async () => {
    const files = {
      'd.py': 'def deco(fn):\n    def wrapper():\n        print(1)\n    return wrapper\n',
      'u.py': 'from d import deco\ndef main():\n    deco(1)\n',
    };
    const { seeds, report } = await impactOfEdit(files, {
      ...files,
      'd.py': files['d.py'].replace('print(1)', 'print(2)'),
    });
    expect(names(seeds.changed)).toEqual(['deco', 'deco.wrapper']);
    expect(rowsOf(report)).toEqual(['u.py:2 main 1 call <- deco']);
  });

  it('a deleted module is still named by its whole and default imports, and by no other', async () => {
    const files = {
      'lib/h.ts': 'export default function d() {}\n',
      'helpers.py': 'def f():\n    pass\n',
      'u.ts':
        "import * as h from './lib/h';\nimport def from './lib/h';\nimport no from './lib/nope';\nimport { e } from './lib/h';\n",
      'u.py': 'import helpers\nimport helpers as hp\nimport nohelpers\n',
    };
    const { report } = await impactOfEdit(files, { 'u.ts': files['u.ts'], 'u.py': files['u.py'] });
    const sites = report.removed.flatMap((d) =>
      d.kind === 'module' ? d.sites.map((s) => `${s.file}:${s.line} ${s.name}`) : [],
    );
    expect(sites).toEqual(['u.py:1 helpers', 'u.py:2 hp', 'u.ts:1 h', 'u.ts:2 def']);
  });

  it('a top-level callback is its module; an object’s member is itself and its module', async () => {
    const files = {
      'm.ts':
        'declare function boot(f: () => void): void;\nboot(() => {\n  1;\n});\nexport const api = {\n  get() {\n    return 1;\n  },\n};\n',
      'u.ts': "import './m';\n",
    };
    const callback = await impactOfEdit(files, {
      ...files,
      'm.ts': files['m.ts'].replace('  1;', '  2;'),
    });
    expect(names(callback.seeds.changed)).toEqual(['m']);
    expect(rowsOf(callback.report)).toEqual(['u.ts:1 u 1 import <- m']);
    const member = await impactOfEdit(files, {
      ...files,
      'm.ts': files['m.ts'].replace('return 1', 'return 2'),
    });
    expect(names(member.seeds.changed)).toContain('m');
    expect(names(member.seeds.changed)).toHaveLength(2);
  });

  it('a comment-like line inside a top-level call’s text counts', async () => {
    const files = { 'm.ts': 'console.log(`\n// one\n`);\n// a comment\n' };
    const text = await impactOfEdit(files, { 'm.ts': files['m.ts'].replace('one', 'two') });
    expect(names(text.seeds.changed)).toEqual(['m']);
    const comment = await impactOfEdit(files, { 'm.ts': files['m.ts'].replace('a comment', 'b') });
    expect(comment.seeds.changed).toEqual([]);
  });

  it('an edited file the graph leaves out is notIndexed, not removed', async () => {
    const before = 'def f():\n    return 1\n';
    const after = 'def f():\n    return 2\n';
    const s = changeSeeds(
      await graphOf({ 'u.py': 'x = 1\n' }),
      await graphOf({ 'gen.py': before }),
      [change('gen.py', before, [2], after, [2])],
    );
    expect(s).toMatchObject({ removed: [], notIndexed: ['gen.py'] });
  });
});

// Loop 13 decision 596, ruling 5: until the readers' unit (13O-b), a use of a function as a value is
// no way a change travels, so the impact of a change is what it was before the edge existed.
describe('REFERENCES edges change no impact', () => {
  it('a function called in one file and passed in another: the impact of the call alone', async () => {
    const LIBRARY = 'export function helper(): number {\n  return 1;\n}\n';
    const g = await graphOf({
      'lib.ts': LIBRARY,
      'call.ts':
        "import { helper } from './lib';\nexport function runs() {\n  return helper();\n}\n",
      'pass.ts':
        "import { helper } from './lib';\nexport function gives(on: (f: unknown) => void) {\n  on(helper);\n}\n",
    });
    const without = { ...g, edges: g.edges.filter((e) => e.type !== 'REFERENCES') };
    const edit = [change('lib.ts', LIBRARY, [2], LIBRARY.replace('1', '2'), [2])];
    expect(g.edges.length - without.edges.length).toBe(1);
    expect(impactOfNamed(g, 'helper')).toEqual(impactOfNamed(without, 'helper'));
    const seeds = changeSeeds(g, g, edit);
    expect(names(seeds.changed)).toEqual(['helper']);
    expect(seeds).toEqual(changeSeeds(without, without, edit));
  });
});
