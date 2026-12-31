// The two texts ty is shown of code it misjudges (loop 15, sprint 15C2-1). What the texts lead to is
// engine-ty-text-real.test.ts's, with the real ty; here is what each is, written out by hand. The rule all of
// them keep: no token of the file moves, but for what is added at the end of a line or of the file.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { LookupPythonClass, RefSite } from './contract';
import type { PythonFile } from './python-scripts';
import type { BaseAnswer } from './ty-bases';
import { namesIn, parameterImports, textsOf, type TextFacts } from './ty-text';

const M = wsPath('m.py');
const BASE = wsPath('base.py');

const classAt = (
  name: string,
  row: number,
  over: Partial<LookupPythonClass> = {},
): LookupPythonClass => ({
  name,
  position: { row, column: 6 },
  container: 'module',
  decorators: [],
  bases: [],
  members: [],
  writes: [],
  ...over,
});
const baseOf = (...sites: string[]): Pick<LookupPythonClass, 'bases'> => ({
  bases: sites.map((site) => ({ parts: [site], subscript: false, site })),
});
type Member = LookupPythonClass['members'][number];
const def = (name: string, ...decorators: string[][]): Member => ({
  name,
  kind: 'def',
  conditional: false,
  decorators: decorators.map((parts) => ({ parts, call: false })),
  receiver: 'self',
});
const field = (name: string): Member => ({ name, kind: 'assign', conditional: false });
const siteOf = (
  over: Partial<RefSite> & Pick<RefSite, 'id' | 'kind' | 'nameParts' | 'position'>,
): RefSite => ({ nodeId: over.id, filePath: M, scope: '$root', ...over });
const importAt = (
  row: number,
  column: number,
  module: string,
  imported: string | undefined,
  local = imported ?? module,
): RefSite =>
  siteOf({
    id: `${local}@${String(row)}`,
    kind: 'import',
    nameParts: [local],
    position: { row, column },
    importBinding: {
      module,
      relativeDepth: 0,
      local,
      ...(imported === undefined ? {} : { imported }),
    },
  });
const fileOf = (refSites: readonly RefSite[], ...classes: LookupPythonClass[]): PythonFile => ({
  refSites,
  pythonClasses: { classes, renames: [] },
});
const NOTHING: TextFacts = {
  answerOf: () => undefined,
  isUnknown: () => false,
  bounds: new Set(),
  written: new Set(),
};

/** Both texts of `lines` as `m.py`, line by line. */
function shownOf(
  lines: readonly string[],
  file: PythonFile = fileOf([]),
  facts: Partial<TextFacts> = {},
  others: ReadonlyMap<typeof M, PythonFile> = new Map(),
) {
  const texts = textsOf(new Map([[M, file], ...others]), { ...NOTHING, ...facts });
  const text = lines.join('\n');
  return {
    first: texts.first(M, text).split('\n'),
    second: texts.second(M, text).split('\n'),
  };
}

describe('a decorator of functools over a def with no return annotation', () => {
  const FROM = importAt(0, 22, 'functools', 'cached_property');
  const IMPORT = 'from functools import cached_property';

  it.each<readonly [string, string, RefSite, string, string]>([
    ['by name', IMPORT, FROM, '    @cached_property', '    @property       '],
    [
      'by the module’s name: the last name stays where it is',
      'import functools',
      importAt(0, 7, 'functools', undefined),
      '    @functools.cached_property',
      '    @          property       ',
    ],
    [
      'by a short name, before a comment',
      `${IMPORT} as cp`,
      importAt(0, 22, 'functools', 'cached_property', 'cp'),
      '    @cp  # once',
      '    @property  # once',
    ],
  ])('cached_property %s: `property`, in both texts', (_, statement, site, line, expected) => {
    const lines = [statement, 'class A:', line, '    def p(self): return 1'];
    const { first, second } = shownOf(
      lines,
      fileOf([site], classAt('A', 1, { members: [def('p', line.trim().slice(1).split('.'))] })),
    );
    expect(first).toEqual([statement, 'class A:', expected, '    def p(self): return 1']);
    expect(second).toEqual(first);
  });

  const LINES = [IMPORT, 'class A:', '    @cached_property', '    def p(self): return 1'];
  const P = def('p', ['cached_property']);
  it.each<readonly [string, readonly string[], PythonFile, Partial<TextFacts>]>([
    [
      'an annotated one',
      [...LINES.slice(0, 3), '    def p(self, x: "a)->" = ")") -> int: return 1'],
      fileOf([FROM], classAt('A', 1, { members: [P] })),
      {},
    ],
    [
      'one of another module',
      ['from other import cached_property', ...LINES.slice(1)],
      fileOf([importAt(0, 18, 'other', 'cached_property')], classAt('A', 1, { members: [P] })),
      {},
    ],
    [
      'a name bound again by an import',
      [...LINES, 'from other import cached_property'],
      fileOf(
        [FROM, importAt(4, 18, 'other', 'cached_property')],
        classAt('A', 1, { members: [P] }),
      ),
      {},
    ],
    [
      'a name bound again by an assignment',
      [...LINES, 'cached_property = 1'],
      fileOf([FROM], classAt('A', 1, { members: [P] })),
      {},
    ],
    [
      'a class that writes the name',
      LINES,
      fileOf([FROM], classAt('A', 1, { members: [P], writes: ['q', 'p'] })),
      {},
    ],
    [
      'a class that writes a name it does not spell',
      LINES,
      fileOf([FROM], classAt('A', 1, { members: [P], dynamicWrites: true })),
      {},
    ],
    [
      'a class two above writes it',
      [...LINES, 'class Mid(Top): pass', 'class Top: pass'],
      fileOf(
        [FROM],
        classAt('A', 1, { members: [P], ...baseOf('mid') }),
        classAt('Mid', 4, baseOf('top')),
        classAt('Top', 5, { writes: ['p'] }),
      ),
      { answerOf: (_, site) => ({ isUnknown: false, places: [at(M, site === 'mid' ? 4 : 5)] }) },
    ],
    [
      'a class below writes it',
      [...LINES, 'class B(A): pass'],
      fileOf(
        [FROM],
        classAt('A', 1, { members: [P] }),
        classAt('B', 4, { writes: ['p'], ...baseOf('a') }),
      ),
      { answerOf: () => ({ isUnknown: false, places: [at(M, 1)] }) },
    ],
    [
      'a name that is written through another name than `self`',
      LINES,
      fileOf([FROM], classAt('A', 1, { members: [P] })),
      { written: new Set(['p']) },
    ],
    [
      'a base beside it writes the name, in a class below both',
      [...LINES, 'class W: pass', 'class B(A, W): pass'],
      fileOf(
        [FROM],
        classAt('A', 1, { members: [P] }),
        classAt('W', 4, { writes: ['p'] }),
        classAt('B', 5, baseOf('a', 'w')),
      ),
      { answerOf: (_, site) => ({ isUnknown: false, places: [at(M, site === 'a' ? 1 : 4)] }) },
    ],
    [
      'where the module binds `property`',
      [...LINES, 'def property(f): return f'],
      fileOf([FROM], classAt('A', 1, { members: [P] })),
      {},
    ],
    [
      'where the module imports a `property`',
      [...LINES, 'from mine import property'],
      fileOf([FROM, importAt(4, 17, 'mine', 'property')], classAt('A', 1, { members: [P] })),
      {},
    ],
    [
      'where `property` means something else',
      [...LINES, '    def property(self): return 1'],
      fileOf([FROM], classAt('A', 1, { members: [P, def('property')] })),
      {},
    ],
  ])('cached_property, %s: as written', (_, lines, file, facts) => {
    const { first, second } = shownOf(lines, file, facts);
    expect(first).toEqual(lines);
    expect(second).toEqual(lines);
  });

  const CACHES = [
    importAt(0, 22, 'functools', 'cache'),
    importAt(0, 29, 'functools', 'lru_cache'),
    importAt(1, 7, 'functools', undefined),
  ];
  const HEAD = ['from functools import cache, lru_cache', 'import functools'];
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['bare', ['@cache', 'def f(): return 1'], ['+cache', 'def f(): return 1']],
    [
      'called over several lines, a comment behind it',
      ['@functools.lru_cache(', '    maxsize=1,  # (', ')', '# c', 'async def f(): return 1'],
      ['+functools.lru_cache(', '    maxsize=1,  # (', ')', '# c', 'async def f(): return 1'],
    ],
    [
      'above another decorator',
      ['@cache', '@other', 'def f(): return 1'],
      ['+cache', '@other', 'def f(): return 1'],
    ],
    [
      'below another: it is not there',
      ['@other', '@lru_cache(', '    maxsize=1)', 'def f(): return 1'],
      ['@other', '           ', '              ', 'def f(): return 1'],
    ],
    [
      'below another, with carriage returns: they stay',
      ['@other\r', '@lru_cache(\r', '    maxsize=1)\r', 'def f(): return 1\r'],
      ['@other\r', '           \r', '              \r', 'def f(): return 1\r'],
    ],
    [
      'below a def that has a name of its own for it',
      ['def g(cache): cache = 1', '@cache', 'def f(): return 1'],
      ['def g(cache): cache = 1', '+cache', 'def f(): return 1'],
    ],
    [
      'over an annotated def: as written',
      ['@cache', 'def f() -> int: return 1'],
      ['@cache', 'def f() -> int: return 1'],
    ],
  ])('cache and lru_cache %s: the first text alone changes', (_, lines, expected) => {
    const { first, second } = shownOf([...HEAD, ...lines], fileOf(CACHES));
    expect(first).toEqual([...HEAD, ...expected]);
    expect(second).toEqual([...HEAD, ...lines]);
  });

  it('a `cache` that is not the one of functools stays, or not any more', () => {
    const lines = ['def cache(f): return f', '@cache', 'def f(): return 1'];
    expect(shownOf(lines).first).toEqual(lines);
    const again = [...HEAD, ...lines];
    expect(shownOf(again, fileOf(CACHES)).first).toEqual(again);
  });

  it.each([
    ['binds the name', ['def g():', '    cache = other', '    @cache', '    def f(): return 1']],
    ['has a parameter of it', ['def g(cache):', '    @cache', '    def f(): return 1']],
  ])('a def around it %s: as written', (_, inner) => {
    const lines = [...HEAD, ...inner];
    expect(shownOf(lines, fileOf(CACHES)).first).toEqual(lines);
  });

  it('a `functools` of the package itself is another module: as written', () => {
    const lines = ['from .functools import cache', '@cache', 'def f(): return 1'];
    const own: RefSite = {
      ...importAt(0, 23, 'functools', 'cache'),
      importBinding: { module: 'functools', relativeDepth: 1, imported: 'cache', local: 'cache' },
    };
    expect(shownOf(lines, fileOf([own])).first).toEqual(lines);
  });
});

const at = (filePath: typeof M, row: number, column = 6) => ({
  filePath,
  position: { row, column },
});

describe('a comparison of a method that a class gives with one of the same name', () => {
  it.each([
    ['if type(self).m is Base.m: pass', 'if type(self).m @  Base.m: pass'],
    ['if type(self).m is not Base.m: pass', 'if type(self).m @      Base.m: pass'],
    ['if self.__class__.m == a.Base.m: pass', 'if self.__class__.m @  a.Base.m: pass'],
    ['if cls.m != Base.m: pass', 'if cls.m @  Base.m: pass'],
    ['if type(self).m is cls.m: pass', 'if type(self).m @  cls.m: pass'],
    ['if Base.m is type(x).m: pass', 'if Base.m @  type(x).m: pass'],
    ['if type(self.f()[0](1)).m is Base.m: pass', 'if type(self.f()[0](1)).m @  Base.m: pass'],
    ['if x.m.__func__ is Base.m: pass', 'if x.m.__func__ @  Base.m: pass'],
    ['if not hasattr(self, "_v"): pass', 'if not \u01c3      (self, "_v"): pass'],
    ['if hasattr(cls, "_v"): pass', 'if \u01c3      (cls, "_v"): pass'],
  ])('%s', (line, expected) => {
    const { first, second } = shownOf([line]);
    expect(first).toEqual([expected]);
    expect(second).toEqual([expected]);
  });

  it.each([
    'if type(self).m is Base.other: pass',
    'if type(self) is Base: pass',
    'if self.m == other.m: pass',
    'if hasattr(other, "_v"): pass',
    'if my.hasattr(self, "_v"): pass',
    'def hasattr(self, name): pass',
    'x = "type(self).m is Base.m"  # type(self).m is Base.m',
  ])('%s: as written', (line) => {
    const { first, second } = shownOf([line]);
    expect(first).toEqual([line]);
    expect(second).toEqual([line]);
  });
});

describe('`x: T = None`, then `x is None`', () => {
  // ty drops the code after a test that it holds for always false, and what that code gives with it: in
  // `r = a()`, `if x is None: r = b()`, `r.go()` it names one of two. So ty itself is not shown the test.
  it('in both texts: the tests of the names whose type has no None', () => {
    const lines = [
      'def f(a, x: int = None, *, y: list[int] = None, z: int | None = None, w: int = 1):',
      '    if x is None and y is not None: pass',
      '    if z is None or w is None or a is None or b.x is None: pass',
      'def g(a: Optional[int] = None, b: Any = None, c: object = None):',
      '    if a is None or b is None or c is None: pass',
      'if x is None: pass',
    ];
    const { first, second } = shownOf(lines);
    expect(first).toEqual([
      lines[0],
      '    if x @  None and y @      None: pass',
      ...lines.slice(2),
    ]);
    expect(second).toEqual(first);
  });

  it.each<readonly [string, readonly string[], readonly string[]]>([
    [
      'the body on the line of the def',
      ['def f(x: int = None): return 1 if x is None else 2'],
      ['def f(x: int = None): return 1 if x @  None else 2'],
    ],
    [
      'right behind a comma',
      ['def f(a,x: int = None): return x is None'],
      ['def f(a,x: int = None): return x @  None'],
    ],
    [
      'a comma in the type',
      ['def f(x: dict[str, int] = None): return x is None'],
      ['def f(x: dict[str, int] = None): return x @  None'],
    ],
    [
      'carriage returns, and an empty line in the body',
      ['def f(x: int = None):\r', '    y = x is None\r', '\r', '    return x is None\r'],
      ['def f(x: int = None):\r', '    y = x @  None\r', '\r', '    return x @  None\r'],
    ],
  ])('%s', (_, lines, expected) => {
    expect(shownOf(lines).first).toEqual(expected);
  });

  it('parameters over several lines, with strings and comments; the body ends where its indent does', () => {
    const lines = [
      'class A:',
      '    async def f(',
      '        self,',
      '        a: "dict[str, int]" = {"b": 1},  # x: int = None, (',
      '        x: int = None,',
      '    ) -> int:',
      '        def g(): return x is None',
      '',
      '        return x is None',
      '    y = x is None',
    ];
    expect(shownOf(lines).first).toEqual([
      ...lines.slice(0, 6),
      '        def g(): return x @  None',
      '',
      '        return x @  None',
      '    y = x is None',
    ]);
  });
});

describe('a parameter of Generic[..] that ty knows nothing of', () => {
  const T = importAt(1, 17, 'gone', 'T');
  const ITEM = importAt(1, 17, 'gone', 'Item');
  it('the imports that give one, and none that `typing` gives', () => {
    const typing = importAt(0, 28, 'typing', 'S');
    const other = importAt(1, 20, 'gone', 'Other');
    const text =
      'from typing import Generic, S\nfrom gone import T, Other\nclass A(Generic[S, T]): pass';
    expect(parameterImports(fileOf([typing, T, other]), text)).toEqual([T]);
    expect(parameterImports(fileOf([typing, T, other]), 'x = Other[T]')).toEqual([]);
  });

  const DEFINED = ';from typing import TypeVar as \u01c3T;T=\u01c3T("T")';
  // The import binds a name of its own: read late, an annotation would have both values (decision 757).
  it.each<readonly [string, readonly string[], RefSite, Readonly<Record<number, string>>]>([
    [
      'at the end of its line',
      ['from gone import T'],
      T,
      { 1: `from gone import \u01c3${DEFINED}` },
    ],
    [
      'before a comment',
      ['from gone import T  # t'],
      T,
      { 1: `from gone import \u01c3${DEFINED}  # t` },
    ],
    [
      'after what else stands on the line',
      ['from gone import T; READY = 1  # t'],
      T,
      { 1: `from gone import \u01c3; READY = 1${DEFINED}  # t` },
    ],
    [
      'after the bracket',
      ['from gone import (', '    T,  # (t', ')  # u'],
      importAt(2, 4, 'gone', 'T'),
      { 2: '    \u01c3,  # (t', 3: `)${DEFINED}  # u` },
    ],
    [
      'after the line that goes on',
      ['from gone import T, \\', '    U'],
      T,
      { 1: 'from gone import \u01c3, \\', 2: `    U${DEFINED}` },
    ],
    [
      'under another name, on the next line',
      ['from gone import Item as \\', '    T'],
      importAt(1, 17, 'gone', 'Item', 'T'),
      { 2: `    \u01c3${DEFINED}` },
    ],
    [
      'before a carriage return',
      ['from gone import T\r'],
      T,
      { 1: `from gone import \u01c3${DEFINED}\r` },
    ],
  ])('the second text defines it %s', (_, statement, site, changed) => {
    const lines = ['from typing import Generic', ...statement, 'class A(Generic[T]): pass'];
    const { first, second } = shownOf(lines, fileOf([site]), {
      isUnknown: (_file, id) => id === site.id,
    });
    expect(first).toEqual(lines);
    expect(second).toEqual(lines.map((line, i) => changed[i] ?? line));
  });

  it('what stands behind the import keeps its place', () => {
    const lines = ['from typing import Generic', 'from gone import Item; READY = 1'];
    const { second } = shownOf([...lines, 'class A(Generic[Item]): pass'], fileOf([ITEM]), {
      isUnknown: () => true,
    });
    expect(second[1]).toBe(
      'from gone import \u01c3   ; READY = 1;from typing import TypeVar as \u01c3Item;Item=\u01c3Item("Item")',
    );
  });

  it('an import that is not where it is said to be stays as it is', () => {
    const lines = ['from typing import Generic', 'from gone import A', 'class A(Generic[T]): pass'];
    const { second } = shownOf(lines, fileOf([T]), { isUnknown: () => true });
    expect(second).toEqual(lines);
  });

  it('the last of 20,000', () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `T${String(i)}`);
    const site = importAt(1, 17, 'gone', 'T19999');
    const lines = ['from typing import Generic', 'from gone import T19999'];
    const text = [...lines, `class A(Generic[${names.join(', ')}]): pass`].join('\n');
    expect(parameterImports(fileOf([site]), text)).toEqual([site]);
  });

  it('one that ty knows stays as it is', () => {
    const lines = ['from typing import Generic', 'from gone import T', 'class A(Generic[T]): pass'];
    expect(shownOf(lines, fileOf([T])).second).toEqual(lines);
  });
});

describe('`self.N = v`, N an inherited property with a setter', () => {
  const OTHERS = new Map([
    [
      BASE,
      fileOf(
        [],
        classAt('Base', 0, {
          members: [
            def('ptr', ['property']),
            def('ptr', ['ptr', 'setter']),
            def('ro', ['property']),
          ],
        }),
      ),
    ],
  ]);
  const toBase: Partial<TextFacts> = {
    answerOf: (): BaseAnswer => ({ isUnknown: false, places: [at(BASE, 0)] }),
  };
  const A = (over: Partial<LookupPythonClass> = {}) =>
    fileOf([], classAt('A', 0, { writes: ['ptr', 'ro', 'z'], ...baseOf('b'), ...over }));

  it('is a read, in both texts', () => {
    const lines = [
      'class A(Base):',
      '    def f(self, v):',
      '        self.ptr = v',
      '        if v: self.ptr = [',
      '            1]; self.ptr = y = v',
      '        self.z = self.ptr == v',
      '        self.ro = v',
      '        x = self.ptr = v',
      '        self.ptr, x = v',
      '        other.self.ptr = v',
      '        print(f"{self.ptr = }", f"{self.ptr=}")',
      '    @classmethod',
      '    def g(cls, v): cls.ptr = v',
      'self.ptr = 1',
    ];
    const expected = [
      ...lines.slice(0, 2),
      '        self.ptr ; v',
      '        if v: self.ptr ; [',
      '            1]; self.ptr ; y = v',
      ...lines.slice(5),
    ];
    const { first, second } = shownOf(lines, A(), toBase, OTHERS);
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
  });

  const LINES = ['class A(Base):', '    def f(self, v): self.ptr = v'];
  it.each<readonly [string, PythonFile, Partial<TextFacts>]>([
    ['the class binds the name itself', A({ members: [field('ptr')] }), toBase],
    ['nothing is known of the base', A(), { answerOf: () => ({ isUnknown: true, places: [] }) }],
    [
      'the base is outside the workspace',
      A(),
      { answerOf: () => ({ isUnknown: false, places: [undefined] }) },
    ],
  ])('%s: as written', (_, file, facts) => {
    expect(shownOf(LINES, file, facts, OTHERS).first).toEqual(LINES);
  });

  it('the first of two bases binds the name: as written', () => {
    const lines = ['class A(Plain, Base):', LINES[1] ?? '', 'class Plain: ptr = None'];
    const file = fileOf(
      [],
      classAt('A', 0, { writes: ['ptr'], ...baseOf('plain', 'base') }),
      classAt('Plain', 2, { members: [field('ptr')] }),
    );
    const facts: Partial<TextFacts> = {
      answerOf: (_, site) => ({
        isUnknown: false,
        places: [site === 'plain' ? at(M, 2) : at(BASE, 0)],
      }),
    };
    expect(shownOf(lines, file, facts, OTHERS).first).toEqual(lines);
  });

  it('a class in between binds the name: as written', () => {
    const lines = [...LINES, 'class Mid(Base): ptr = None'];
    const file = fileOf(
      [],
      classAt('A', 0, { writes: ['ptr'], ...baseOf('mid') }),
      classAt('Mid', 2, { members: [field('ptr')], ...baseOf('base') }),
    );
    const facts: Partial<TextFacts> = {
      answerOf: (_, site) => ({
        isUnknown: false,
        places: [site === 'mid' ? at(M, 2) : at(BASE, 0)],
      }),
    };
    expect(shownOf(lines, file, facts, OTHERS).first).toEqual(lines);
  });
});

describe('`@final` on a generic class', () => {
  const HEAD = 'from typing import Generic, final';
  const FINAL = importAt(0, 28, 'typing', 'final');
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['by its bases', ['@final', 'class A(B, Generic[T]):'], ['      ', 'class A(B, Generic[T]):']],
    [
      'by its parameters, under another decorator',
      ['@d(1)', '@final  # f', 'class A[T]: pass'],
      ['@d(1)', '        # f', 'class A[T]: pass'],
    ],
    [
      'its bases over several lines, and carriage returns',
      ['@final\r', 'class A(\r', '    B,\r', '    Generic[T],\r', '):\r'],
      ['      \r', 'class A(\r', '    B,\r', '    Generic[T],\r', '):\r'],
    ],
    [
      'by the parameters it gives a base',
      ['@final', 'class A(B[T]):'],
      ['      ', 'class A(B[T]):'],
    ],
    ['none of the two', ['@final', 'class A(B): pass'], ['@final', 'class A(B): pass']],
  ])('%s: the second text alone changes', (_, lines, expected) => {
    const { first, second } = shownOf([HEAD, ...lines], fileOf([FINAL]));
    expect(first).toEqual([HEAD, ...lines]);
    expect(second).toEqual([HEAD, ...expected]);
  });

  it('by the name of its module', () => {
    const lines = ['import typing', '@typing.final', 'class A[T]: pass'];
    const { second } = shownOf(lines, fileOf([importAt(0, 7, 'typing', undefined)]));
    expect(second).toEqual(['import typing', '             ', 'class A[T]: pass']);
  });

  it('a `final` that is not the one of typing stays', () => {
    const lines = ['from mine import final', '@final', 'class A[T]: pass'];
    expect(shownOf(lines, fileOf([importAt(0, 17, 'mine', 'final')])).second).toEqual(lines);
  });
});

describe('what the files say of names of the whole workspace', () => {
  it('the bounds of type variables, by their last name', () => {
    const { bounds } = namesIn(
      [
        'T = TypeVar("T", bound=S)',
        'U = t.TypeVar("U", bound="m.V")  # TypeVar("X", bound=X)',
        'W = TypeVar(',
        '    "W",',
        '    rebound=X,',
        '    bound = k.Y,',
        ')',
        'f(bound=X)',
        'def g[P: Q, O](c: P): pass',
        'class A[P: n.R]: pass',
      ].join('\n'),
    );
    expect([...bounds].toSorted()).toEqual(['Q', 'R', 'S', 'V', 'Y']);
  });

  it('the attributes written through another name than `self`', () => {
    const { written } = namesIn(
      [
        'class A:',
        '    def f(self, new):',
        '        self.no = new.a = 1',
        '        self.x.b, y = 1, 2',
        '        g(new).c += 1',
        '        setattr(new, "d", 1); setattr(self, "no", 1)',
        '        new.__dict__["e"] = 1',
        '        object.__setattr__(new, "f", 1)',
        '        del new.g',
        '        if new.no == 1 or new.no <= 2: h(no=new.no)',
        '        return "new.no = 1"  # new.no = 1',
      ].join('\n'),
    );
    expect([...written].toSorted()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('the same with carriage returns', () => {
    const { written } = namesIn('del new.a\r\nnew.b = 1\r\ndel self.no, new.c\r\n');
    expect([...written].toSorted()).toEqual(['a', 'b', 'c']);
  });
});

const proto = (over: readonly string[], ...before: string[]) => ({
  bases: [
    ...before.map((name) => ({ parts: [name], subscript: false })),
    { parts: over, subscript: false },
  ],
});

describe('a Protocol that a type variable is bound to', () => {
  const SITES = [importAt(0, 19, 'typing', 'Protocol'), importAt(1, 7, 'typing', undefined)];
  const HEAD = ['from typing import Protocol', 'import typing'];
  it.each<readonly [string, readonly string[], LookupPythonClass, readonly string[]]>([
    ['alone', ['class S(Protocol):'], classAt('S', 2, proto(['Protocol'])), ['class S(        ):']],
    [
      'last, by the name of its module',
      ['class S(Sized, typing.Protocol):'],
      classAt('S', 2, proto(['typing', 'Protocol'], 'Sized')),
      ['class S(Sized,                ):'],
    ],
    [
      'first, over several lines',
      ['class S(', '    Protocol,', '    Sized,', '):'],
      classAt('S', 2, {
        bases: [
          { parts: ['Protocol'], subscript: false },
          { parts: ['Sized'], subscript: false },
        ],
      }),
      ['class S(', '             ', '    Sized,', '):'],
    ],
  ])('%s: a class of its own in the second text', (_, lines, entry, expected) => {
    const bounds = new Set(['S']);
    const { first, second } = shownOf([...HEAD, ...lines], fileOf(SITES, entry), { bounds });
    expect(first).toEqual([...HEAD, ...lines]);
    expect(second).toEqual([...HEAD, ...expected]);
  });

  it.each<readonly [string, readonly RefSite[], ReadonlySet<string>]>([
    ['no type variable is bound to it', SITES, new Set(['Other'])],
    ['a `Protocol` of the workspace', [importAt(0, 17, 'mine', 'Protocol')], new Set(['S'])],
  ])('%s: as written', (_, sites, bounds) => {
    const lines = ['from mine import Protocol', '', 'class S(Protocol):'];
    const file = fileOf(sites, classAt('S', 2, proto(['Protocol'])));
    expect(shownOf(lines, file, { bounds }).second).toEqual(lines);
  });

  it('beside a base that the second look leaves out', () => {
    const lines = [...HEAD, 'class S(Protocol, Unres): pass'];
    const file = fileOf(
      SITES,
      classAt('S', 2, {
        bases: [
          { parts: ['Protocol'], subscript: false },
          { parts: ['Unres'], subscript: false },
        ],
      }),
    );
    const texts = textsOf(new Map([[M, file]]), { ...NOTHING, bounds: new Set(['S']) });
    const cut = { position: { row: 2, column: 6 }, bases: new Set([1]) };
    expect(texts.second(M, lines.join('\n'), [cut]).split('\n').at(-1)).toBe(
      'class S(               ): pass',
    );
  });
});

const typeAt = (
  row: number,
  column: number,
  nameParts: readonly string[],
  over: Partial<RefSite> = {},
): RefSite =>
  siteOf({ id: `t${String(row)}`, kind: 'type', nameParts, position: { row, column }, ...over });

describe('a name in an annotation that a member of the class has too', () => {
  const FUTURE = importAt(0, 23, '__future__', 'annotations');
  const IN = { scope: 'file:m.py:TYPE_DECL:D', boundLocally: true as const };
  const LINES = [
    'from __future__ import annotations',
    'import a.lib as _x',
    'class D:',
    '    _x: list[_x.V] = []',
    '    def f(self, v: _x.V): u: _x.V = _x',
  ];
  const D = classAt('D', 2, { members: [field('_x'), def('f')] });
  const X: RefSite = { ...importAt(1, 7, 'a.lib', undefined, '_x'), aliased: true };
  const SITES = [typeAt(3, 16, ['_x', 'V'], IN), typeAt(4, 22, ['_x', 'V'], IN)];

  it('is another name of what the module has, added after the last line, in both texts', () => {
    const { first, second } = shownOf(LINES, fileOf([FUTURE, X, ...SITES], D));
    expect(first).toEqual([
      ...LINES.slice(0, 3),
      '    _x: list[\u4e00x.V] = []',
      '    def f(self, v: \u4e00x.V): u: _x.V = _x',
      'import a.lib as \u4e00x',
    ]);
    expect(second).toEqual(first);
  });

  it('also where the `annotations` of `__future__` have another name', () => {
    const lines = [`${LINES[0] ?? ''} as _annotations`, ...LINES.slice(1)];
    const future = importAt(0, 23, '__future__', 'annotations', '_annotations');
    const { first } = shownOf(lines, fileOf([future, X, ...SITES], D));
    expect(first.slice(3)).toEqual([
      '    _x: list[\u4e00x.V] = []',
      '    def f(self, v: \u4e00x.V): u: _x.V = _x',
      'import a.lib as \u4e00x',
    ]);
  });

  it('a name of a `from` import, of a relative one, and of a class of the module', () => {
    const lines = [LINES[0] ?? '', 'from ..p import C as x', 'class y: pass', 'class D:'];
    const uses = ['    x: x = 1', '    y: y = 1'];
    const from: RefSite = {
      ...importAt(1, 16, 'p', 'C', 'x'),
      importBinding: { module: 'p', relativeDepth: 2, imported: 'C', local: 'x' },
    };
    const file = fileOf(
      [FUTURE, from, typeAt(4, 7, ['x'], IN), typeAt(5, 7, ['y'], IN)],
      classAt('y', 2),
      classAt('D', 3, { members: [field('x'), field('y')] }),
    );
    expect(shownOf([...lines, ...uses], file).first).toEqual([
      ...lines,
      '    x: \u4e00 = 1',
      '    y: \u4e01 = 1',
      'from ..p import C as \u4e00',
      '\u4e01=y',
    ]);
  });

  it.each<readonly [string, PythonFile]>([
    ['annotations are evaluated', fileOf([X, ...SITES], D)],
    ['the class has no member of that name', fileOf([FUTURE, X, ...SITES], classAt('D', 2))],
    ['the module does not have the name', fileOf([FUTURE, ...SITES], D)],
    [
      'the module has two things of that name',
      fileOf([FUTURE, X, importAt(9, 15, 'b', '_x'), ...SITES], D),
    ],
  ])('%s: as written', (_, file) => {
    expect(shownOf(LINES, file).first).toEqual(LINES);
  });

  it('quoted, it is not evaluated either; a Literal and a default are no types', () => {
    const lines = [
      'class items: pass',
      'class E:',
      '    def items(self): return "items"',
      '    def a(self, x: "items" = None) -> "list[items]": return {"items": self.items}',
      '    def k(self, x: Literal["items"], y: "items" = "items"): ...  # y: "items"',
    ];
    const file = fileOf(
      [],
      classAt('items', 0),
      classAt('E', 1, { members: [def('items'), def('a'), def('k')] }),
    );
    expect(shownOf(lines, file).first).toEqual([
      ...lines.slice(0, 3),
      '    def a(self, x: "\u4e00tems" = None) -> "list[\u4e00tems]": return {"items": self.items}',
      '    def k(self, x: Literal["items"], y: "\u4e00tems" = "items"): ...  # y: "items"',
      '\u4e00tems=items',
    ]);
  });

  // Then the class's own may be the type that is meant.
  it.each<readonly [string, string, Member]>([
    ['a class', '    class V: pass', { name: 'V', kind: 'class', conditional: false }],
    ['a value that may be a class', '    V = make()', field('V')],
    ['another name of a type', '    V: TypeAlias = "W"', field('V')],
  ])('the member is %s: as written', (_, member, entry) => {
    const lines = ['class V: pass', 'class E:', member, '    def a(self) -> "V": ...'];
    const file = fileOf([], classAt('V', 0), classAt('E', 1, { members: [entry, def('a')] }));
    expect(shownOf(lines, file).first).toEqual(lines);
  });

  it('the member is a def and a value too: as written', () => {
    const lines = [
      'class V: pass',
      'class E:',
      '    def V(self): ...',
      '    V = make()',
      '    def a(self) -> "V": ...',
    ];
    const members = [def('V'), field('V'), def('a')];
    const file = fileOf([], classAt('V', 0), classAt('E', 1, { members }));
    expect(shownOf(lines, file).first).toEqual(lines);
  });

  it('what stands after `try:`, `else:` or `finally:` is no annotation', () => {
    const lines = [
      LINES[0] ?? '',
      'class go: pass',
      'class D:',
      '    def go(): ...',
      '    try: go()',
      '    except E: pass',
      '    else: go()',
      '    finally: go()',
    ];
    const file = fileOf([FUTURE], classAt('D', 2, { members: [def('go')] }));
    expect(shownOf(lines, file).first).toEqual(lines);
  });

  it('with carriage returns', () => {
    const lines = LINES.map((line) => `${line}\r`);
    const { first } = shownOf(lines, fileOf([FUTURE, X, ...SITES], D));
    expect(first.slice(3)).toEqual([
      '    _x: list[\u4e00x.V] = []\r',
      '    def f(self, v: \u4e00x.V): u: _x.V = _x\r',
      'import a.lib as \u4e00x',
    ]);
  });
});

describe('a script with a metadata block', () => {
  it('is an ordinary file in both texts', () => {
    const lines = [
      '#!/usr/bin/env python',
      '# /// script',
      '# dependencies = []',
      '# ///',
      'x = 1',
    ];
    const { first, second } = shownOf(lines);
    expect(first).toEqual([lines[0], '# ///       ', ...lines.slice(2)]);
    expect(second).toEqual(first);
  });
  it('with carriage returns', () => {
    expect(shownOf(['# /// script\r', '# ///\r']).first).toEqual(['# ///       \r', '# ///\r']);
  });
  it.each(['x = 1  # /// script', '# /// scripts', '# /// other'])('%s: as written', (line) => {
    expect(shownOf([line]).first).toEqual([line]);
  });
});

it('a file of which nothing is known beside its text: the rules that need no more still hold', () => {
  const texts = textsOf(new Map(), NOTHING);
  expect(texts.first(M, 'if cls.m is A.m: pass')).toBe('if cls.m @  A.m: pass');
  expect(texts.second(M, 'x = 1\n')).toBe('x = 1\n');
});
