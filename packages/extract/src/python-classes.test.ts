// BMO-244 part 1 (sprint 11A-1, controller decisions 432 and 437): ExtractedFile.pythonClasses through
// createExtractor on real trees. Expected values come from two places only, never from running our
// code:
// - test/fixtures/python-classes/cpython-3.12.jsonl, which cpython-truth.py wrote from CPython's own ast
//   and symtable over forms/*.py (one line per form file). It omits the cpg-only fields (typeFqn,
//   damaged, site, boundLocally, fqn, node), gives a class's position as row and column and names a
//   captured def by its dotted path, so each class is projected to the truth's fields before the
//   comparison;
// - for what CPython cannot see, the rules of C-EXTRACT's PythonClasses docs (contract.ts) and of
//   python-classes.ts, worked out by hand, with ids and fqns written from the existing schemes: a
//   TYPE_DECL id `file:<path>:TYPE_DECL:<A.B>`, a METHOD id `file:<path>:METHOD:<A.m>`, a class fqn
//   `<path>`/A#, a class in a class `<path>`/A#N#, a class in a method `<path>`/A#m().L#, a method
//   `<path>`/A#m()., and a base site `<TYPE_DECL id>#base<k>`, k counting only the bases Pass B reads
//   (decision 126: a splat, a call or a parenthesised base takes no k; a class in a function or a
//   method body has no base site, decision 193 (4)). Rows are 0-based, columns UTF-16, by hand.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  ExtractedFile,
  PythonClass,
  PythonClassBase,
  PythonClasses,
  PythonClassMember,
  PythonDecorator,
  SyntaxNode,
} from './contract';
import { elementDigest } from './digest';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';
import { pythonClassesOf } from './python-classes';

const FIXTURE = join(__dirname, '../test/fixtures/python-classes');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

const REV = '4c'.repeat(32);
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Parses `text` as `path`, extracts it through createExtractor, and runs `use` while the tree lives. */
async function withFile<T>(
  path: string,
  text: string,
  use: (root: SyntaxNode, file: ExtractedFile) => T,
): Promise<T> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const root = parsed.handle.root;
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root,
      revision_id: REV,
      lineCount: text.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`${path}: extract ${outcome.kind}`);
    return use(root, outcome.file);
  } finally {
    parsed.handle.release();
  }
}
const extracted = (path: string, text: string): Promise<ExtractedFile> =>
  withFile(path, text, (_root, file) => file);
/** pythonClassesOf over the tree the extractor reads (Python's treeFor view) and the file's elements. */
const direct = (root: SyntaxNode, file: ExtractedFile): PythonClasses | undefined =>
  pythonClassesOf(
    pythonAdapter.treeFor?.(root, file.path) ?? root,
    file.nodes,
    file.edges,
    file.refSites,
  );
const classesOf = (file: ExtractedFile): readonly PythonClass[] =>
  file.pythonClasses?.classes ?? [];

// ── The CPython oracle ──

interface TruthLine {
  readonly file: string;
  readonly python: string;
  /** CPython's reading: `null` when the file has no class statement and no rename. */
  readonly pythonClasses: unknown;
}

const field = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null && key in v ? Reflect.get(v, key) : undefined;

function readTruth(): TruthLine[] {
  const text = readFileSync(join(FIXTURE, 'cpython-3.12.jsonl'), 'utf8');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const row: unknown = JSON.parse(line);
      const [file, python] = [field(row, 'file'), field(row, 'python')];
      const facts = field(row, 'pythonClasses');
      if (typeof file !== 'string' || typeof python !== 'string' || facts === undefined)
        throw new Error(`bad truth line: ${line}`);
      return { file, python, pythonClasses: facts };
    });
}

const TRUTH = readTruth();
const FORMS = readdirSync(join(FIXTURE, 'forms')).filter((name) => name.endsWith('.py'));

const withParts = (parts: readonly string[] | undefined) => (parts === undefined ? {} : { parts });
const truthBase = (b: PythonClassBase) => ({ subscript: b.subscript, ...withParts(b.parts) });
const truthDecorator = (d: PythonDecorator) => ({ call: d.call, ...withParts(d.parts) });
/** A METHOD id's dotted path in its file, as the truth names a nested def. */
const dottedPath = (id: string) => id.replace(/^file:[^:]*:METHOD:/, '');
const truthMember = (m: PythonClassMember) => ({
  name: m.name,
  kind: m.kind,
  conditional: m.conditional,
  ...(m.decorators === undefined ? {} : { decorators: m.decorators.map(truthDecorator) }),
  ...(m.receiver === undefined ? {} : { receiver: m.receiver }),
  ...(m.captures === undefined ? {} : { captures: m.captures.map(dottedPath) }),
});
/** A class as the truth spells it: row and column for `position`; typeFqn, damaged, site, boundLocally, fqn and node dropped. */
const truthClass = (c: PythonClass) => ({
  name: c.name,
  row: c.position.row,
  column: c.position.column,
  container: c.container,
  decorators: c.decorators.map(truthDecorator),
  bases: c.bases.map(truthBase),
  ...(c.metaclass === undefined ? {} : { metaclass: truthBase(c.metaclass) }),
  members: c.members.map(truthMember),
  writes: [...c.writes],
  ...(c.dynamicWrites === undefined ? {} : { dynamicWrites: c.dynamicWrites }),
  ...(c.dynamicBody === undefined ? {} : { dynamicBody: c.dynamicBody }),
});
const truthOf = (facts: PythonClasses | undefined) =>
  facts === undefined
    ? null
    : {
        classes: facts.classes.map(truthClass),
        renames: facts.renames.map((r) => ({ imported: r.imported, local: r.local })),
      };

describe('the oracle: cpython-3.12.jsonl', () => {
  it('names every form file once, each read by CPython 3.12', () => {
    expect(TRUTH.map((line) => line.file).toSorted()).toEqual(FORMS.toSorted());
    expect(TRUTH.filter((line) => !line.python.startsWith('3.12.')).map((l) => l.file)).toEqual([]);
  });
});

describe('ExtractedFile.pythonClasses agrees with CPython on every form file', () => {
  for (const truth of TRUTH) {
    it(`forms/${truth.file}`, async () => {
      const text = readFileSync(join(FIXTURE, 'forms', truth.file), 'utf8');
      const got = await withFile(`forms/${truth.file}`, text, (root, file) => [
        'pythonClasses' in file,
        truthOf(file.pythonClasses),
        truthOf(direct(root, file)),
      ]);
      // A null truth (no class, no rename): no key, and pythonClassesOf itself answers undefined.
      const want = truth.pythonClasses;
      expect(got).toStrictEqual([want !== null, want, want]);
    });
  }
});

// ── What the oracle cannot see ──

// `class A(` puts A at 6; `    class N(` N at 10; `        class L(` L at 14.
const SHAPES = lines(
  'import m',
  '',
  'Base = make()',
  '',
  '',
  'class A(*xs, Base.X, m.Y):',
  '    class N(m.Y):',
  '        pass',
  '',
  '    def run(self):',
  '        class L(Base.X):',
  '            pass',
  '',
  '        return L',
  '',
  '',
  'def f():',
  '    class N(Base.X, m.Y):',
  '        pass',
  '',
  '    return N',
  '',
  '',
  'class E(Base.X, metaclass=m.Meta):',
  '    pass',
);

/** A `v` def member of `pkg/prop.py`'s P with its own METHOD node and decorator. */
const propDef = (node: string, parts: readonly string[]) => ({
  name: 'v',
  kind: 'def',
  conditional: false,
  decorators: [{ call: false, parts }],
  fqn: '`pkg/prop.py`/P#v().',
  node,
  receiver: 'self',
});

describe('the cpg-only fields', () => {
  it("typeFqn is the TYPE_DECL's SYMBOL at the name: a module class, a class in a class, in a method, in a function", async () => {
    const file = await extracted('pkg/shapes.py', SHAPES);
    expect(classesOf(file).map((c) => [c.name, c.position, c.container, c.typeFqn])).toStrictEqual([
      ['A', { row: 5, column: 6 }, 'module', '`pkg/shapes.py`/A#'],
      ['N', { row: 6, column: 10 }, 'class', '`pkg/shapes.py`/A#N#'],
      ['L', { row: 10, column: 14 }, 'function', '`pkg/shapes.py`/A#run().L#'],
      ['N', { row: 17, column: 10 }, 'function', '`pkg/shapes.py`/f().N#'],
      ['E', { row: 23, column: 6 }, 'module', '`pkg/shapes.py`/E#'],
    ]);
  });

  it("a def member carries its METHOD's fqn and id; a class member its TYPE_DECL's fqn alone", async () => {
    const file = await extracted('pkg/shapes.py', SHAPES);
    expect(classesOf(file)[0]?.members).toStrictEqual([
      { name: 'N', kind: 'class', conditional: false, fqn: '`pkg/shapes.py`/A#N#' },
      {
        name: 'run',
        kind: 'def',
        conditional: false,
        decorators: [],
        fqn: '`pkg/shapes.py`/A#run().',
        node: 'file:pkg/shapes.py:METHOD:A.run',
        receiver: 'self',
      },
    ]);
  });

  it('a base Pass B reads carries its site (k counts read bases) and boundLocally; a class in a function or method, and a metaclass, none', async () => {
    const file = await extracted('pkg/shapes.py', SHAPES);
    const baseX = { parts: ['Base', 'X'], subscript: false };
    const mY = { parts: ['m', 'Y'], subscript: false };
    expect(classesOf(file).map((c) => [c.name, c.bases, c.metaclass])).toStrictEqual([
      [
        'A',
        [
          { subscript: false },
          { ...baseX, site: 'file:pkg/shapes.py:TYPE_DECL:A#base0', boundLocally: true },
          { ...mY, site: 'file:pkg/shapes.py:TYPE_DECL:A#base1' },
        ],
        undefined,
      ],
      ['N', [{ ...mY, site: 'file:pkg/shapes.py:TYPE_DECL:A.N#base0' }], undefined],
      ['L', [baseX], undefined],
      ['N', [baseX, mY], undefined],
      [
        'E',
        [{ ...baseX, site: 'file:pkg/shapes.py:TYPE_DECL:E#base0', boundLocally: true }],
        { parts: ['m', 'Meta'], subscript: false },
      ],
    ]);
  });

  // Round two (BMO-256 test review): decision 278's dotted-site rule on a metaclass, which has no
  // RefSite. `metas` is also the loop's target, so `metas.Reg` may be any object; `plain` is the import
  // alone; a one-part name is not asked (as a one-part base is not at module level).
  it('a dotted metaclass whose first name something else binds carries boundLocally', async () => {
    const file = await extracted(
      'pkg/meta.py',
      lines(
        'import metas, plain',
        'from metas import Reg',
        '',
        'for metas, Reg in fake():',
        '    pass',
        '',
        '',
        'class A(metaclass=metas.Reg):',
        '    pass',
        '',
        '',
        'class B(metaclass=metas.Reg[int]):',
        '    pass',
        '',
        '',
        'class C(metaclass=plain.Reg):',
        '    pass',
        '',
        '',
        'class D(metaclass=Reg):',
        '    pass',
      ),
    );
    expect(classesOf(file).map((c) => [c.name, c.metaclass])).toStrictEqual([
      ['A', { parts: ['metas', 'Reg'], subscript: false, boundLocally: true }],
      ['B', { parts: ['metas', 'Reg'], subscript: true, boundLocally: true }],
      ['C', { parts: ['plain', 'Reg'], subscript: false }],
      ['D', { parts: ['Reg'], subscript: false }],
    ]);
  });

  it('two defs of one name keep their own METHOD node (the second takes the :1 ordinal) under one fqn', async () => {
    const file = await extracted(
      'pkg/prop.py',
      lines(
        'class P:',
        '    @property',
        '    def v(self):',
        '        return 1',
        '',
        '    @v.setter',
        '    def v(self, x):',
        '        pass',
      ),
    );
    expect(classesOf(file)[0]?.members).toStrictEqual([
      propDef('file:pkg/prop.py:METHOD:P.v', ['property']),
      propDef('file:pkg/prop.py:METHOD:P.v:1', ['v', 'setter']),
    ]);
  });

  // BMO-256 (controller decision 482): `captures` holds the METHOD node's own id, so the second of two
  // nested defs of one name keeps its ordinal. A def with no capture has no `captures` key at all.
  it("captures are the nested defs' METHOD ids, absent when there is none", async () => {
    const file = await extracted(
      'pkg/nested.py',
      lines(
        'class W:',
        '    def run(self, flag):',
        '        if flag:',
        '            def inner():',
        '                return self.a()',
        '        else:',
        '            def inner():',
        '                return self.b()',
        '        return inner',
        '',
        '    def plain(self):',
        '        def own(self):',
        '            return self',
        '        return own',
      ),
    );
    const methods = file.nodes.filter((n) => n.label === 'METHOD').map((n) => n.id);
    expect(methods).toContain('file:pkg/nested.py:METHOD:W.run.inner:1');
    expect(classesOf(file)[0]?.members).toStrictEqual([
      {
        name: 'run',
        kind: 'def',
        conditional: false,
        decorators: [],
        fqn: '`pkg/nested.py`/W#run().',
        node: 'file:pkg/nested.py:METHOD:W.run',
        receiver: 'self',
        captures: [
          'file:pkg/nested.py:METHOD:W.run.inner',
          'file:pkg/nested.py:METHOD:W.run.inner:1',
        ],
      },
      {
        name: 'plain',
        kind: 'def',
        conditional: false,
        decorators: [],
        fqn: '`pkg/nested.py`/W#plain().',
        node: 'file:pkg/nested.py:METHOD:W.plain',
        receiver: 'self',
      },
    ]);
  });

  // CPython rejects `global` on a parameter, so no oracle form can hold it; the grammar reads it.
  it('a def that declares its first parameter global has no receiver, and still writes through it', async () => {
    const file = await extracted(
      'pkg/glob.py',
      lines('class G:', '    def m(self):', '        global self', '        self.x = 1'),
    );
    expect(classesOf(file).map((c) => [c.members, c.writes])).toStrictEqual([
      [
        [
          {
            name: 'm',
            kind: 'def',
            conditional: false,
            decorators: [],
            fqn: '`pkg/glob.py`/G#m().',
            node: 'file:pkg/glob.py:METHOD:G.m',
          },
        ],
        ['x'],
      ],
    ]);
  });

  // Sabotage gap (sprint 11A-1): a subscripted base keeps its site; Pass B counts it in k (decision 126)
  // and places the site at the last segment of its `value`, as for a plain base.
  it('a subscripted base carries the site at the last segment of its value', async () => {
    const file = await extracted(
      'pkg/generic.py',
      lines('class A(Generic[T], m.Base[int], Plain):', '    pass'),
    );
    expect(classesOf(file).map((c) => c.bases)).toStrictEqual([
      [
        { parts: ['Generic'], subscript: true, site: 'file:pkg/generic.py:TYPE_DECL:A#base0' },
        { parts: ['m', 'Base'], subscript: true, site: 'file:pkg/generic.py:TYPE_DECL:A#base1' },
        { parts: ['Plain'], subscript: false, site: 'file:pkg/generic.py:TYPE_DECL:A#base2' },
      ],
    ]);
  });

  it('a line break with a backslash is no base', async () => {
    const file = await extracted(
      'pkg/broken.py',
      lines(
        'class A(Base, \\',
        '        Generic[T], Late):',
        '    pass',
        'class B( \\',
        '  ):',
        '    pass',
      ),
    );
    expect(classesOf(file).map((c) => c.bases)).toStrictEqual([
      [
        { parts: ['Base'], subscript: false, site: 'file:pkg/broken.py:TYPE_DECL:A#base0' },
        { parts: ['Generic'], subscript: true, site: 'file:pkg/broken.py:TYPE_DECL:A#base1' },
        { parts: ['Late'], subscript: false, site: 'file:pkg/broken.py:TYPE_DECL:A#base2' },
      ],
      [],
    ]);
  });

  // CPython's ast drops the parentheses, so the oracle reads `(Plain)` as `Plain`; the contract does not.
  it('a parenthesised base and a parenthesised decorator have no parts; the parenthesised base takes no k', async () => {
    const file = await extracted(
      'pkg/parens.py',
      lines(
        '@(deco)',
        '@deco',
        'class P((Plain), Plain):',
        '    @(deco)',
        '    def run(self):',
        '        pass',
      ),
    );
    expect(file.pythonClasses).toStrictEqual({
      classes: [
        {
          name: 'P',
          position: { row: 2, column: 6 },
          typeFqn: '`pkg/parens.py`/P#',
          container: 'module',
          decorators: [{ call: false }, { call: false, parts: ['deco'] }],
          bases: [
            { subscript: false },
            { parts: ['Plain'], subscript: false, site: 'file:pkg/parens.py:TYPE_DECL:P#base0' },
          ],
          members: [
            {
              name: 'run',
              kind: 'def',
              conditional: false,
              decorators: [{ call: false }],
              fqn: '`pkg/parens.py`/P#run().',
              node: 'file:pkg/parens.py:METHOD:P.run',
              receiver: 'self',
            },
          ],
          writes: [],
        },
      ],
      renames: [],
    });
  });
});

// BMO-271 (controller decision 526c). Expected values are the data model's: which defs take the class as
// their first argument (3.3.1 __new__, 3.3.3 __init_subclass__, 3.3.5 __class_getitem__, a decorated def
// unless its decorator is property's or cached_property's), and what each annotation says of the argument.
const get = (name: string, ...body: string[]): string[] => [
  `class ${name}(classmethod):`,
  '    def __get__(self, obj, cls=None):',
  ...body.map((l) => `        ${l}`),
];

describe('what a class’s defs write on the class itself (BMO-271)', () => {
  it('classWrites: by a def that may take the class; dynamicClassWrites: without a spelled name', async () => {
    const file = await extracted(
      'pkg/writes.py',
      lines(
        'class A:',
        '    def plain(self): self.a = 1',
        '    @property',
        '    def b(self): self.b1 = 1',
        '    @b.setter',
        '    def b(self, v): self.b2 = v',
        '    @functools.cached_property',
        '    def c(self): self.c1 = 1',
        '    @classmethod',
        '    def d(cls): cls.d1 = cls.a = 1',
        '    @deco()',
        '    def e(self): self.e1 = 1',
        '    def __new__(cls): cls.f1 = 1',
        '    def __init_subclass__(cls): cls.g1 = 1',
        '    def __class_getitem__(cls, k): cls.h1 = 1',
        '    def __init__(self): self.i1 = 1',
        'class B:',
        '    def plain(self, n): setattr(self, n, 1)',
        'class C:',
        '    @classmethod',
        '    def fill(cls, n): setattr(cls, n, 1)',
      ),
    );
    expect(
      classesOf(file).map((c) => [c.name, c.classWrites, c.dynamicWrites, c.dynamicClassWrites]),
    ).toStrictEqual([
      ['A', ['d1', 'a', 'e1', 'f1', 'g1', 'h1'], undefined, undefined],
      ['B', undefined, true, undefined],
      ['C', undefined, true, true],
    ]);
    expect(classesOf(file)[0]?.writes).toStrictEqual([
      'a',
      'b1',
      'b2',
      'c1',
      'd1',
      'e1',
      'f1',
      'g1',
      'h1',
      'i1',
    ]);
    expect(classesOf(file).map((c) => 'classWrites' in c)).toStrictEqual([true, false, false]);
  });

  it('superGet: a __get__ that returns super().__get__(..) and nothing else', async () => {
    const file = await extracted(
      'pkg/get.py',
      lines(
        ...get('Yes', 'if obj:', '    raise E', 'return super().__get__(obj, cls)'),
        ...get(
          'Two',
          'if obj:',
          '    return super().__get__(obj)',
          'return super().__get__(obj, cls)',
        ),
        ...get('Other', 'if obj:', '    return obj', 'return super().__get__(obj, cls)'),
        ...get('Bare', 'if obj:', '    return', 'return super().__get__(obj, cls)'),
        ...get('None_', 'super().__get__(obj, cls)'),
        ...get('Inner', 'def f():', '    return 1', 'return super().__get__(obj, cls)'),
        ...get('Wrapped', 'return wrap(super().__get__(obj, cls))'),
        'class Named:',
        '    def get(self, obj): return super().__get__(obj)',
      ),
    );
    expect(classesOf(file).map((c) => [c.name, c.members.map((m) => m.superGet)])).toStrictEqual([
      ['Yes', [true]],
      ['Two', [true]],
      ['Other', [undefined]],
      ['Bare', [undefined]],
      ['None_', [undefined]],
      ['Inner', [true]],
      ['Wrapped', [undefined]],
      ['Named', [undefined]],
    ]);
  });
});

// BMO-271 (controller decision 526, C3): what a decorator's annotations say it gives back. The expected
// values are typing's: a type variable stands for one type in one signature, `type[T]` for its class.
const givesBack = async (source: string): Promise<string | undefined> =>
  (
    await extracted(
      'pkg/deco.py',
      `import typing as t\nfrom typing import *\nT = TypeVar("T")\nU = t.TypeVar("U")\n${source}\n`,
    )
  ).pythonClasses?.givesBack
    ?.map((g) => `${g.name}${g.bare === true ? ' bare' : ''}${g.called === true ? ' called' : ''}`)
    .join(', ');

describe('givesBack: the module’s functions typed to give back what they are given (BMO-271)', () => {
  it.each<readonly [title: string, source: string, expected: string | undefined]>([
    ['the argument itself', 'def f(c: T) -> T: ...', 'f bare'],
    ['a class', 'def f(c: type[T]) -> type[T]: ...', 'f bare'],
    ['Type, in a string', 'def f(c: t.Type[U]) -> "Type[U]": ...', 'f bare'],
    ['a parameter of its own', 'def f[X](c: X) -> X: ...', 'f bare'],
    ['with more parameters', 'def f(c: T, *, n: int = 0) -> T: ...', 'f bare'],
    ['a maker', 'def f(n: int) -> Callable[[T], T]: ...', 'f called'],
    ['a maker of a class', 'def f(n) -> t.Callable[[type[T]], type[T]]: ...', 'f called'],
    ['both', 'def f(c: Optional[T] = None) -> Union[T, Callable[[T], T]]: ...', 'f bare called'],
    ['both, with |', 'def f(c: T | None = None) -> T | Callable[[T], T]: ...', 'f bare called'],
    [
      'overloads, with an implementation that says nothing',
      '@overload\ndef f(c: None) -> Callable[[T], T]: ...\n@t.overload\ndef f(c: T) -> T: ...\ndef f(c): return c',
      'f bare called',
    ],
    [
      'overloads, the other way round',
      '@overload\ndef f(c: T) -> T: ...\n@overload\ndef f(c: None) -> Callable[[T], T]: ...\ndef f(c): return c',
      'f bare called',
    ],
    ['two functions, in order', 'def g(c: T) -> T: ...\ndef f(c: T) -> T: ...', 'g bare, f bare'],
    ['an object of the class', 'def f(c: type[T]) -> T: ...', undefined],
    ['another variable', 'def f(c: T) -> U: ...', undefined],
    ['a maker of another', 'def f(n) -> Callable[[T], U]: ...', undefined],
    ['a second parameter', 'def f(n: int, c: T) -> T: ...', undefined],
    ['a class that is no type variable', 'def f(c: int) -> int: ...', undefined],
    ['the argument or another value', 'def f(c: T) -> T | int: ...', undefined],
    ['the argument or nothing', 'def f(c: T) -> Optional[T]: ...', undefined],
    ['a maker or nothing', 'def f(n) -> Optional[Callable[[T], T]]: ...', undefined],
    ['a coroutine of it', 'async def f(c: T) -> T: ...', undefined],
    ['a container of it', 'def f(c: T) -> list[T]: ...', undefined],
    ['no annotation', 'def f(c): return c', undefined],
    ['no return annotation', 'def f(c: T): return c', undefined],
    ['a decorated one', '@deco\ndef f(c: T) -> T: ...', undefined],
    ['the name bound again', 'def f(c: T) -> T: ...\nf = g', undefined],
    ['defined again', 'def f(c: T) -> T: ...\ndef f(c: T) -> U: ...', undefined],
    ['a method', 'class K:\n    def f(c: T) -> T: ...', undefined],
  ])('%s', async (_title, source, expected) => {
    // `ok` is there in every file, so a row that expects nothing of f still sees the list.
    expect(await givesBack(`${source}\ndef ok(c: T) -> T: ...`)).toBe(
      [...(expected === undefined ? [] : [expected]), 'ok bare'].join(', '),
    );
  });
});

// The class statement's own error, or an ERROR ancestor, damages it; nothing else does (contract.ts
// PythonClass.damaged, python-classes.ts). The trees were checked as the preconditions below state.
const DAMAGED = lines(
  'class Clean:',
  '    pass',
  '',
  '',
  'class Broken:',
  '    class Inner:',
  '        x = (1 +',
  '',
  '    class Kept:',
  '        pass',
);
const ENCLOSED = lines(
  'class Wrapped:',
  '    pass',
  '',
  '',
  'else:',
  '    from m import A as B',
  '',
  '    class Inside:',
  '        pass',
);
/** `[name, hasError, an ERROR node encloses it]` for every class_definition of the tree, pre-order. */
function classShapes(root: SyntaxNode): (string | boolean)[][] {
  const out: (string | boolean)[][] = [];
  const visit = (node: SyntaxNode, underError: boolean): void => {
    if (node.type === 'class_definition') {
      out.push([node.childForFieldName('name')?.text ?? '', node.hasError === true, underError]);
    }
    for (const child of node.namedChildren) visit(child, underError || node.type === 'ERROR');
  };
  visit(root, false);
  return out;
}
/** `[name, damaged]` per class, `-` when the key is absent. */
const damage = (file: ExtractedFile) =>
  classesOf(file).map((c) => [c.name, 'damaged' in c ? c.damaged : '-']);

describe('damaged', () => {
  it('a class whose body holds an error, and the nested class that holds it; not a clean sibling or a clean nested class', async () => {
    const [rootType, shapes, got] = await withFile('pkg/damaged.py', DAMAGED, (root, file) => [
      root.type,
      classShapes(root),
      damage(file),
    ]);
    expect(rootType).toBe('module');
    // The tree: Broken and Inner hold the error; Kept is clean and no ERROR node encloses it.
    expect(shapes).toStrictEqual([
      ['Clean', false, false],
      ['Broken', true, false],
      ['Inner', true, false],
      ['Kept', false, false],
    ]);
    // Kept: its own statement holds no error and no ERROR node encloses it (contract.ts: damaged is
    // the statement's error or an enclosing ERROR, not an enclosing damaged class).
    expect(got).toStrictEqual([
      ['Clean', '-'],
      ['Broken', true],
      ['Inner', true],
      ['Kept', '-'],
    ]);
  });

  it('a class an ERROR node encloses, though its own statement is clean; a rename there counts', async () => {
    const [shape, got, renames] = await withFile('pkg/enclosed.py', ENCLOSED, (root, file) => [
      [
        root.type,
        root.namedChildren.map((n) => n.type),
        root.namedChildren[0]?.namedChildren
          .filter((n) => n.type === 'class_definition')
          .map((n) => n.hasError),
      ],
      damage(file),
      file.pythonClasses?.renames,
    ]);
    expect(shape).toStrictEqual(['module', ['ERROR'], [false, false]]);
    expect(got).toStrictEqual([
      ['Wrapped', true],
      ['Inside', true],
    ]);
    expect(renames).toStrictEqual([{ imported: 'A', local: 'B' }]);
  });

  it("a decorated class is damaged by its decorator's error: the statement is the decorated_definition", async () => {
    const [shape, got] = await withFile(
      'pkg/decorated.py',
      lines('@deco(1 +)', 'class C:', '    pass'),
      (root, file) => [
        root.namedChildren.map((n) => [
          n.type,
          n.hasError,
          n.childForFieldName('definition')?.type,
          n.childForFieldName('definition')?.hasError,
        ]),
        damage(file),
      ],
    );
    expect(shape).toStrictEqual([['decorated_definition', true, 'class_definition', false]]);
    expect(got).toStrictEqual([['C', true]]);
  });
});

describe('when the channel is there', () => {
  it('Python with a rename alone has it; TypeScript, and Python with neither a class nor a rename, do not', async () => {
    const ts = await extracted(
      'src/v.ts',
      'export class Base {}\nexport class V extends Base {}\n',
    );
    const neither = await extracted(
      'pkg/neither.py',
      lines('from m import A as A', 'import a.b as c', '', '', 'def f():', '    pass'),
    );
    const renamed = await extracted('pkg/alias.py', lines('from m import A as B'));
    expect([
      'pythonClasses' in ts,
      'pythonClasses' in neither,
      renamed.pythonClasses,
    ]).toStrictEqual([false, false, { classes: [], renames: [{ imported: 'A', local: 'B' }] }]);
  });

  it('an ERROR root has none, though a rename is in it; pythonClassesOf answers undefined', async () => {
    const got = await withFile(
      'pkg/broken.py',
      lines('from m import A as B', 'class C:', '    def f(self'),
      (root, file) => [root.type, 'pythonClasses' in file, direct(root, file)],
    );
    expect(got).toStrictEqual(['ERROR', false, undefined]);
  });

  // Loop 15 item 3: the file says that it is run as a script (the blocks of decision 164b).
  it('a file with a script-only block has it, `script` on it; one without has no `script`', async () => {
    const guard = "if __name__ == '__main__':";
    const alone = await extracted('pkg/run.py', lines('import a', guard, '    a.go()'));
    expect(alone.pythonClasses).toStrictEqual({ classes: [], renames: [], script: true });
    const beside = await extracted(
      'pkg/both.py',
      lines('from m import A as B', 'class C: pass', 'def f():', `    ${guard}`, '        C()'),
    );
    expect(beside.pythonClasses).toMatchObject({
      classes: [{ name: 'C' }],
      renames: [{ imported: 'A', local: 'B' }],
      script: true,
    });
    const other = await extracted(
      'pkg/other.py',
      lines('class C: pass', "if __name__ == 'pkg.other':", '    C()', '__name__ = "__main__"'),
    );
    expect(other.pythonClasses?.classes).toHaveLength(1);
    expect(other.pythonClasses).not.toHaveProperty('script');
    // A tree that is one ERROR has no channel (decision 163a's rule for the whole of it).
    const text = lines(guard, '    f()', 'class C:', '    def f(self');
    const [rootType, broken] = await withFile('pkg/broken.py', text, (root, file) => [
      root.type,
      file,
    ]);
    expect(rootType).toBe('ERROR');
    expect(broken).not.toHaveProperty('pythonClasses');
    const ts = await extracted('src/run.ts', "if (__name__ == '__main__') { go(); }\n");
    expect(ts).not.toHaveProperty('pythonClasses');
  });

  it('stays out of the digest: elementDigest is the digest of the four arrays alone', async () => {
    const file = await extracted('pkg/shapes.py', SHAPES);
    expect(classesOf(file).map((c) => c.name)).toEqual(['A', 'N', 'L', 'N', 'E']);
    const { nodes, symbols, edges, refSites } = file;
    expect(elementDigest(file)).toBe(elementDigest({ nodes, symbols, edges, refSites }));
  });
});
