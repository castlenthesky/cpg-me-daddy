// Code that ty misjudges though the source settles it (loop 15, sprint 15C2-1), through the whole engine and
// the REAL `ty server` (CPG_TY; in CI it must be there). What each line reaches is marked beside it
// (test/support/marked-python.ts) and read off Python's own rules by hand, never captured from running cpg:
// - functools: `cached_property` runs the method once and keeps the value on the object, under its name,
//   where a value the object is given takes its place; `cache` and `lru_cache` give what the function gave.
// - 3.3.2.4: a property with a setter answers a read whatever was assigned; a value of a class in between
//   hides it.
// - `super().p` looks p up in the classes after this one, and never on a metaclass.
// - 8.4 `Generic[T]`: T is a type parameter, whatever package it comes from.
// - PEP 563 and typing.get_type_hints: a name in an annotation that is not evaluated is the module's.
// - PEP 723: a script with a metadata block still has its own folder first on `sys.path`.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { describe, expect, it } from 'vitest';
import { textsOf, unmetIn, type Project } from '../test/support/marked-python';
import { createTy, nodeProcessHost } from './checker';
import { createEngine } from './engine';

const TY = process.env['CPG_TY'] ?? '';

/** The marks of `project` that its graph, made with the real ty, does not meet, and the index's warnings. */
async function unmetOf(project: Project): Promise<readonly string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-ty-text-'));
  const handles: SubprocessHandle[] = [];
  try {
    const texts = textsOf(project);
    await Promise.all(
      [...texts].map(async ([path, text]) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }),
    );
    const memory = createMemoryStore();
    const host = nodeProcessHost();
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
        createTy,
      },
    );
    const session = await engine.connect(
      { host: 'localhost', port: 6382, graph: 'cpg' },
      { readOnly: false },
    );
    const { warnings } = await engine.index(
      {
        config: {
          root,
          resolve: {
            checker: { perFileMs: 60_000, perSiteMs: 20_000 },
            python: { checker: 'fill', basedpyright: 'off' },
          },
        },
        session,
        resumeFrom: null,
      },
      () => {},
      new AbortController().signal,
    );
    return [...warnings, ...unmetIn(texts, await memory.readAll())];
  } finally {
    for (const handle of handles) handle.kill();
    await rm(root, { recursive: true, force: true });
  }
}

const LIB = [
  'class Value:',
  '    def go(self): return 1',
  'class Other:',
  '    def go(self): return 2',
  'def make(): return Value()',
  'def other(): return Other()',
];
const HEAD = 'from lib import Value, Other, make, other';

type Case = readonly [string, readonly string[]];
/** `rows` under HEAD in `m.py`, beside `lib.py`. */
const inM = (rows: readonly string[]): Project => ({ 'lib.py': LIB, 'm.py': [HEAD, ...rows] });

describe.skipIf(TY === '' && process.env['CI'] === undefined)(
  'code that ty misjudges (skipped when CPG_TY is not set)',
  () => {
    describe('cached_property over a method with no return annotation', () => {
      const BY_NAME = 'from functools import cached_property';
      const P = ['    @cached_property', '    def p(self): return make()'];
      const USE = '    def u(self): self.p.go()';
      it.each<Case>([
        ['by its name', [BY_NAME, 'class A:', ...P, `${USE}  #= go: Value#go`]],
        [
          'by the name of its module',
          [
            'import functools',
            'class A:',
            '    @functools.cached_property',
            '    def p(self): return make()',
            `${USE}  #= go: Value#go`,
          ],
        ],
        [
          'by a name shorter than `property`, with a comment behind it',
          [
            'from functools import cached_property as cp',
            'class A:',
            '    @cp  # once',
            '    def p(self): return make()',
            `${USE}  #= go: Value#go`,
          ],
        ],
        [
          'a comment and an empty line between the decorator and the method',
          [
            BY_NAME,
            'class A:',
            '    @cached_property',
            '    # once',
            '',
            '    def p(self):',
            '        return make()',
            `${USE}  #= go: Value#go`,
          ],
        ],
        [
          'read on an object, and of a subclass that has its own',
          [
            BY_NAME,
            'class A:',
            ...P,
            'class B(A):',
            '    @cached_property',
            '    def p(self): return other()',
            '[A()][0].p.go()  #= go: Value#go',
            '[B()][0].p.go()  #= go: Other#go',
          ],
        ],
        [
          'an unrelated class writes an attribute of that name',
          [
            BY_NAME,
            'class A:',
            ...P,
            `${USE}  #= go: Value#go`,
            'class Z:',
            '    def __init__(self): self.p = other()',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });

      // The object's own value is read there, or may be: what the method gives is not the one answer.
      it.each<Case>([
        [
          'the class writes the name',
          [
            BY_NAME,
            'class A:',
            '    def __init__(self): self.p = other()',
            ...P,
            `${USE}  #= go: !Value#go`,
          ],
        ],
        [
          'a class above writes it',
          [
            BY_NAME,
            'class Top:',
            '    def __init__(self): self.p = other()',
            'class Mid(Top): pass',
            'class A(Mid):',
            ...P,
            `${USE}  #= go: !Value#go`,
          ],
        ],
        [
          'a class below writes it',
          [
            BY_NAME,
            'class A:',
            ...P,
            `${USE}  #= go: open`,
            'class Mid(A): pass',
            'class B(Mid):',
            '    def __init__(self): self.p = other()',
            'B().u()',
          ],
        ],
        [
          'setattr with the name, with a name the source does not spell, and the dict of the object',
          [
            BY_NAME,
            'class A:',
            '    def __init__(self): setattr(self, "p", other())',
            ...P,
            `${USE}  #= go: !Value#go`,
            'class B:',
            '    def __init__(self, n): setattr(self, n, other())',
            ...P,
            `${USE}  #= go: !Value#go`,
            'class C:',
            '    def __init__(self): self.__dict__["p"] = other()',
            ...P,
            `${USE}  #= go: !Value#go`,
          ],
        ],
        [
          'a base beside it writes it, in a class below both',
          [
            BY_NAME,
            'class A:',
            ...P,
            `${USE}  #= go: open`,
            'class W:',
            '    def __init__(self): self.p = other()',
            'class B(A, W): pass',
            'B().u()',
          ],
        ],
        [
          'it is written through another name than `self`: outside, and in the class',
          [
            BY_NAME,
            'class A:',
            ...P,
            `${USE}  #= go: open`,
            'a = A()',
            'a.p = other()',
            'a.p.go()  #= go: !Value#go',
            'class B:',
            '    @cached_property',
            '    def q(self): return make()',
            '    def copy(self):',
            '        new = B()',
            '        new.q = other()',
            '        return new',
            '    def u(self): self.q.go()  #= go: open',
          ],
        ],
        [
          'a decorator of that name that is not the one of functools',
          ['def cached_property(f): return other()', 'class A:', ...P, `${USE}  #= go: !Value#go`],
        ],
        [
          'the name of functools bound again',
          [
            BY_NAME,
            'def cached_property(f): return other()',
            'class A:',
            ...P,
            `${USE}  #= go: !Value#go`,
          ],
        ],
      ])('%s: not what the method gives', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });

      // A limit: `del self.p` makes the next read run the method again, and counts as a write (`writes`).
      it('a method that only deletes the kept value: left open', async () => {
        expect(
          await unmetOf(
            inM([
              BY_NAME,
              'class A:',
              ...P,
              '    def reset(self): del self.p',
              `${USE}  #= go: open`,
            ]),
          ),
        ).toEqual([]);
      });

      // What a class declares itself is certain under a base that is not known (decision 715).
      it('under a base that nothing is known of, and under one of the library', async () => {
        expect(
          await unmetOf(
            inM([
              BY_NAME,
              'from absent import Unres',
              'class A(Unres):',
              ...P,
              `${USE}  #= go: Value#go`,
              'class B(dict):',
              ...P,
              `${USE}  #= go: Value#go`,
            ]),
          ),
        ).toEqual([]);
      });

      it.each<Case>([
        ['a def of the module', [BY_NAME, 'def property(f): return other()']],
        ['an import', [BY_NAME, 'from mine import property']],
      ])('`property` is %s: nothing wrong is linked', async (_, rows) => {
        const project = inM([...rows, 'class A:', ...P, `${USE}  #= go: !Other#go`]);
        const mine = ['from lib import other', 'def property(f): return other()'];
        expect(await unmetOf({ ...project, 'mine.py': mine })).toEqual([]);
      });

      it('`property` is a method of the class: nothing wrong is linked', async () => {
        expect(
          await unmetOf(
            inM([
              BY_NAME,
              'class A:',
              '    def property(self): return other()',
              ...P,
              `${USE}  #= go: !Other#go`,
            ]),
          ),
        ).toEqual([]);
      });
    });

    describe('cache and lru_cache over a function with no return annotation', () => {
      it.each<Case>([
        [
          'cache, and what the wrapper has itself',
          [
            'from functools import cache',
            '@cache',
            'def c(): return make()',
            'c().go()  #= go: Value#go; c: c',
            'c.cache_clear()  #= cache_clear: external',
          ],
        ],
        [
          'lru_cache, bare, called, and called over several lines',
          [
            'import functools',
            'from functools import lru_cache',
            '@lru_cache',
            'def a(): return make()',
            '@lru_cache(maxsize=None)',
            'def b(): return make()',
            '@functools.lru_cache(',
            '    maxsize=1,  # one (only',
            ')',
            'def c(): return make()',
            'a().go()  #= go: Value#go; a: a',
            'b().go()  #= go: Value#go; b: b',
            'c().go()  #= go: Value#go; c: c',
          ],
        ],
        [
          'a method, and under another decorator',
          [
            'from functools import cache',
            'class A:',
            '    @cache',
            '    def q(self): return make()',
            '    @staticmethod',
            '    @cache',
            '    def s(): return make()',
            '    def u(self): self.q().go()  #= go: Value#go; q: A#q',
            '    def v(self): self.s().go()  #= go: Value#go; s: A#s',
          ],
        ],
        [
          'a decorator of that name that gives something else',
          [
            'def cache(f): return other',
            '@cache',
            'def c(): return make()',
            'c().go()  #= go: !Value#go',
          ],
        ],
        [
          'the name of functools bound again',
          [
            'from functools import cache',
            'def cache(f): return other',
            '@cache',
            'def c(): return make()',
            'c().go()  #= go: !Value#go',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });
    });

    describe('a method of a class compared with one of the same name', () => {
      const BASE = ['class Base:', '    def m(self): return 1'];
      it.each<Case>([
        [
          'both sides of each comparison run',
          [
            ...BASE,
            '    def a(self):',
            '        if type(self).m is not Base.m: make().go()  #= go: Value#go',
            '        make().go()  #= go: Value#go',
            '    def b(self):',
            '        if type(self).m != Base.m: return make().go()  #= go: Value#go',
            '        return make().go()  #= go: Value#go',
            '    def c(self):',
            '        if type(self).m is Base.m: return make().go()  #= go: Value#go',
            '        return make().go()  #= go: Value#go',
            '    def d(self):',
            '        if type(self).m == Base.m: return make().go()  #= go: Value#go',
            '        return make().go()  #= go: Value#go',
          ],
        ],
        [
          'what one side gives joins what was there',
          [
            ...BASE,
            '    def a(self):',
            '        r = make()',
            '        if type(self).m is not Base.m: r = other()',
            '        r.go()  #= go: Other#go | Value#go',
            '    def b(self):',
            '        r = make()',
            '        if not hasattr(self, "_v"): r = other()',
            '        r.go()  #= go: Other#go | Value#go',
            '        self._v = 1',
          ],
        ],
        [
          'the class by `__class__`, by `cls`, and on the right',
          [
            ...BASE,
            '    def a(self):',
            '        if self.__class__.m is Base.m: return 1',
            '        return make().go()  #= go: Value#go',
            '    @classmethod',
            '    def b(cls):',
            '        if cls.m is Base.m: return 1',
            '        return make().go()  #= go: Value#go',
            '    def c(self):',
            '        if Base.m is type(self).m: return 1',
            '        return make().go()  #= go: Value#go',
          ],
        ],
        [
          'a comparison among others, over two lines',
          [
            ...BASE,
            '    def a(self, x):',
            '        if x and (',
            '            type(self).m',
            '            is Base.m',
            '        ) and x != 2:',
            '            return 1',
            '        return make().go()  #= go: Value#go',
            '    def b(self):',
            '        if not type(self).m is Base.m: return make().go()  #= go: Value#go',
            '        return 1',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });

      it('hasattr on the object or its own class: an attribute that a method sets may be missing', async () => {
        expect(
          await unmetOf(
            inM([
              'class A:',
              '    def build(self): return make()',
              '    def get(self):',
              '        if not hasattr(self, "_v"):',
              '            self._v = 1',
              '            self.build().go()  #= build: A#build; go: Value#go',
              '        return self._v',
              '    def has(self):',
              '        if hasattr(self, "_v"): return 1',
              '        return self.build().go()  #= build: A#build; go: Value#go',
              'class B:',
              '    @staticmethod',
              '    def build(): return make()',
              '    @classmethod',
              '    def get(cls):',
              '        if not hasattr(cls, "_v"):',
              '            cls._v = 1',
              '            cls.build().go()  #= build: B#build; go: Value#go',
              '        return cls._v',
            ]),
          ),
        ).toEqual([]);
      });
    });

    describe('a parameter declared `x: T = None` and compared with None', () => {
      it.each<Case>([
        [
          'is, is not, and what follows',
          [
            'def f(x: int = None):',
            '    if x is None: return make().go()  #= go: Value#go',
            '    return x.bit_length()',
            'def g(v: Value = None):',
            '    if v is not None: return 1',
            '    return make().go()  #= go: Value#go',
          ],
        ],
        [
          'what one side gives joins what was there',
          [
            'def f(x: int = None):',
            '    r = make()',
            '    if x is None: r = other()',
            '    r.go()  #= go: Other#go | Value#go',
            'def g(x: int = None):',
            '    r = make()',
            '    if x is not None: r = other()',
            '    r.go()  #= go: Other#go | Value#go',
          ],
        ],
        [
          'a value of the type itself, which the test leaves',
          [
            'Maybe = Value | None',
            'def f(v: Value = None):',
            '    if v is not None: v.go()  #= go: Value#go',
            'def g(v: Maybe = None):',
            '    if v is not None: v.go()  #= go: Value#go',
            'def h(v: Value = None):',
            '    if v is None: v = Value()',
            '    v.go()  #= go: Value#go',
          ],
        ],
        [
          'one of several parameters over several lines, by its name only, in a method',
          [
            'class A:',
            '    def f(',
            '        self,',
            '        a: "dict[str, int]" = {"b": 1},  # of (two',
            '        *,',
            '        x: list[int] = None,',
            '    ) -> int:',
            '        if x is None:',
            '            make().go()  #= go: Value#go',
            '        return 1',
          ],
        ],
        [
          'a parameter that may be None by its type',
          [
            'def f(v: Value | None = None):',
            '    if v is not None: return [v][0].go()  #= go: Value#go',
            '    return make().go()  #= go: Value#go',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });
    });

    describe('a member read of `super()`, not called', () => {
      const A = [
        'class A:',
        '    @property',
        '    def p(self): return make()',
        '    def m(self): return 1',
        '    @staticmethod',
        '    def s(): return 1',
        '    @classmethod',
        '    def k(cls): return 1',
      ];
      it.each<Case>([
        [
          'a property, a method, a static one, a class one',
          [
            ...A,
            'class Mid(A): pass',
            'class B(Mid):',
            '    def p(self): return super().p  #= reads: A#p',
            '    def m(self): return super().m  #= reads: A#m',
            '    def s(self): return super().s  #= reads: A#s',
            '    def k(self): return super().k  #= reads: A#k',
            '    def u(self): super().p.go()  #= reads: A#p; go: Value#go',
          ],
        ],
        [
          'a field of a class in between is what is read',
          [
            ...A,
            'class Mid(A): p = None',
            'class B(Mid):',
            '    def u(self): return super().p  #= reads: none',
          ],
        ],
        [
          'a base that nothing is known of comes first, or last',
          [
            'from absent import Unres',
            ...A,
            'class B(Unres, A):',
            '    def u(self): return super().p  #= reads: none',
            'class C(A, Unres):',
            '    def u(self): return super().p  #= reads: A#p',
          ],
        ],
        [
          'a metaclass has the name: an object does not',
          [
            'class Meta(type):',
            '    @property',
            '    def p(cls): return 1',
            'class A(metaclass=Meta): pass',
            'class B(A):',
            '    def u(self): return super().p  #= reads: none',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });
    });

    describe('Generic[T], T from a package that is not installed', () => {
      it.each<Case>([
        [
          'the class and its members',
          [
            'from typing import Generic, Protocol',
            'from gone import T',
            'class Box(Generic[T]):',
            '    def go(self): return 1',
            '    def item(self) -> T: ...',
            'class Like(Protocol[T]):',
            '    def go(self): return 1',
            'def f(b: Box[Value], c: Like[Value]):',
            '    [b][0].go()  #= go: Box#go',
            '    [b][0].item().go()  #= go: Value#go',
            '    [c][0].go()  #= go: Like#go',
          ],
        ],
        [
          'beside a parameter that is known: each keeps its place',
          [
            'from typing import Generic, TypeVar',
            'from gone import (',
            '    T,  # (the second',
            '    Unused,',
            ')',
            'S = TypeVar("S")',
            'class Pair(Generic[S, T]):',
            '    def one(self) -> S: ...',
            '    def two(self) -> T: ...',
            'def f(p: Pair[Value, Other]):',
            '    [p][0].one().go()  #= go: Value#go',
            '    [p][0].two().go()  #= go: Other#go',
          ],
        ],
        [
          'where annotations are read late',
          [
            'from __future__ import annotations',
            'from typing import Generic',
            'from gone import Item',
            'class Box(Generic[Item]):',
            '    def item(self) -> Item: ...',
            'def f(b: Box[Value]):',
            '    [b][0].item().go()  #= go: Value#go',
          ],
        ],
        [
          'where annotations are read late, under another name',
          [
            'from __future__ import annotations',
            'from typing import Generic',
            'from gone import A as T',
            'class Box(Generic[T]):',
            '    def item(self) -> T: ...',
            'def f(b: Box[Value]):',
            '    [b][0].item().go()  #= go: Value#go',
          ],
        ],
        [
          'where annotations are read late, two of one import',
          [
            'from __future__ import annotations',
            'from typing import Generic',
            'from gone import T, U',
            'class Pair(Generic[T, U]):',
            '    def one(self) -> T: ...',
            '    def two(self) -> U: ...',
            'def f(p: Pair[Value, Other]):',
            '    [p][0].one().go()  #= go: Value#go',
            '    [p][0].two().go()  #= go: Other#go',
          ],
        ],
        [
          'under another name, two of them, on a line with more',
          [
            'from typing import Generic',
            'from gone import A as T, B as U; READY = 1  # both',
            'class Pair(Generic[T, U]):',
            '    def one(self) -> T: ...',
            '    def two(self) -> U: ...',
            'def f(p: Pair[Value, Other]):',
            '    [p][0].one().go()  #= go: Value#go',
            '    [p][0].two().go()  #= go: Other#go',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });
      it.each<Case>([
        ['', []],
        [' that is read late', ['from __future__ import annotations']],
      ])('imported from a file of the workspace that takes it too%s', async (_, late) => {
        const takes = [
          'class Box(Generic[T]):',
          '    def item(self) -> T: ...',
          'def f(b: Box[Value]):',
          '    [b][0].item().go()  #= go: Value#go',
        ];
        const project = {
          'lib.py': LIB,
          'own.py': [
            ...late,
            'from typing import Generic',
            'from lib import Value',
            'from gone import T',
            ...takes,
          ],
          'm.py': [...late, 'from typing import Generic', HEAD, 'from own import T', ...takes],
        };
        expect(await unmetOf(project)).toEqual([]);
      });
    });

    describe('an inherited property with a setter, assigned in a subclass', () => {
      const BASE = [
        'class Base:',
        '    @property',
        '    def ptr(self): return self._p',
        '    @ptr.setter',
        '    def ptr(self, v): self._p = v',
      ];
      it.each<Case>([
        [
          'a read is the property’s',
          [
            ...BASE,
            'class Mid(Base): pass',
            'class A(Mid):',
            '    def __init__(self, v):',
            '        self.ptr = v',
            '    def u(self): return self.ptr  #= reads: Base#ptr',
          ],
        ],
        [
          'what is assigned: over several lines, another name too, a yield, beside other statements',
          [
            ...BASE,
            'class A(Base):',
            '    def a(self):',
            '        self.ptr = [',
            '            1,',
            '        ]',
            '        return self.ptr  #= reads: Base#ptr',
            'class B(Base):',
            '    def a(self):',
            '        self.ptr = y = make()',
            '        y.go()  #= go: Value#go',
            '        return self.ptr  #= reads: Base#ptr',
            'class C(Base):',
            '    def a(self):',
            '        self.ptr = yield 1',
            '        return self.ptr  #= reads: Base#ptr',
            'class D(Base):',
            '    def a(self, v):',
            '        if v: v = 1; self.ptr = v; v = 2',
            '        return self.ptr  #= reads: Base#ptr',
          ],
        ],
        [
          'a class in between has a field of that name: the property is hidden',
          [
            ...BASE,
            'class Mid(Base): ptr = None',
            'class A(Mid):',
            '    def __init__(self, v): self.ptr = v',
            '    def u(self): return self.ptr  #= reads: !Base#ptr',
          ],
        ],
        [
          'two bases: a field of the first hides the property, an empty one does not',
          [
            ...BASE,
            'class M1: ptr = None',
            'class M2: pass',
            'class A(M1, Base):',
            '    def a(self, v): self.ptr = v',
            '    def u(self): return self.ptr  #= reads: !Base#ptr',
            'class B(M2, Base):',
            '    def a(self, v): self.ptr = v',
            '    def u(self): return self.ptr  #= reads: Base#ptr',
          ],
        ],
        [
          'a class inside, with a field of that name and a `self` of its own',
          [
            ...BASE,
            'class A(Base):',
            '    class In:',
            '        def __init__(self): self.ptr = make()',
            '        def u(self): [self][0].ptr.go()  #= go: Value#go',
            '    def __init__(self, v): self.ptr = v',
            '    def u(self): return self.ptr  #= reads: Base#ptr',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });

      it('the base is another file’s', async () => {
        expect(
          await unmetOf({
            'base.py': BASE,
            'm.py': [
              'from base import Base',
              'class A(Base):',
              '    def __init__(self, v): self.ptr = v',
              '    def u(self): return self.ptr  #= reads: Base#ptr',
            ],
          }),
        ).toEqual([]);
      });
    });

    describe('a member of a final generic class', () => {
      it('its property, and what a test of its class leaves', async () => {
        expect(
          await unmetOf(
            inM([
              'from typing import Generic, TypeVar, final',
              'T = TypeVar("T", covariant=True)',
              '@final',
              'class K(Generic[T]):',
              '    @property',
              '    def id(self) -> int: return 1',
              '    def go(self): return 1',
              'def f(k: K, x: K[int]):',
              '    k.id  #= reads: K#id',
              '    x.id  #= reads: K#id',
              'def g(v: Value | K):',
              '    if isinstance(v, Value): return [v][0].go()  #= go: Value#go',
              '    return [v][0].go()  #= go: K#go',
            ]),
          ),
        ).toEqual([]);
      });
    });

    describe('a type variable bound to a Protocol', () => {
      it.each<Case>([
        [
          'a member read of it is the Protocol’s',
          [
            'from typing import Protocol, TypeVar',
            'class S(Protocol):',
            '    @property',
            '    def p(self) -> int: ...',
            'T = TypeVar("T", bound=S)',
            'U = TypeVar("U", bound="S")',
            'def f(c: T) -> T:',
            '    c.p  #= reads: S#p',
            '    return c',
            'def g(c: U) -> U:',
            '    c.p  #= reads: S#p',
            '    return c',
          ],
        ],
        [
          'a class that fits it by its members alone keeps its own',
          [
            'from typing import Protocol, TypeVar',
            'class S(Protocol):',
            '    def go(self) -> int: ...',
            'T = TypeVar("T", bound=S)',
            'def f(c: T) -> T: return c',
            'f(make()).go()  #= go: Value#go',
          ],
        ],
      ])('%s', async (_, rows) => {
        expect(await unmetOf(inM(rows))).toEqual([]);
      });
    });

    describe('a name in an annotation that a member of the class has too', () => {
      const FUTURE = 'from __future__ import annotations';
      it('annotations are not evaluated: it is the module’s', async () => {
        expect(
          await unmetOf({
            'lib.py': LIB,
            'm.py': [
              FUTURE,
              'import lib as _lib',
              'from lib import Other as x',
              'class D:',
              '    _lib: list[_lib.Value] = []  #= types: Value',
              '    x: x = None  #= types: Other',
              '    def a(self, v: _lib.Value) -> x:  #= types: Other | Value',
              '        [v][0].go()  #= go: Value#go',
              '        return self._lib  #= reads: none',
              '    def b(self): [self.a(1)][0].go()  #= go: Other#go',
            ],
          }),
        ).toEqual([]);
      });
      it('a quoted one, of a class of the module', async () => {
        expect(
          await unmetOf({
            'm.py': [
              'class items:',
              '    def z(self): return 1',
              'class E:',
              '    def items(self): return 1',
              '    def a(self) -> "items": return items()',
              '    def b(self): [self.a()][0].z()  #= z: items#z',
            ],
          }),
        ).toEqual([]);
      });
      it('the member is a class, or may be one: it is the one meant', async () => {
        expect(
          await unmetOf({
            'lib.py': LIB,
            'm.py': [
              FUTURE,
              'from lib import Value as x, Other',
              'class Kind:',
              '    def z(self): return 1',
              'class E:',
              '    class Kind:',
              '        def z(self): return 2',
              '    x = Other',
              '    def a(self) -> "Kind": return self.Kind()',
              '    def b(self) -> x: return self.x()',
              '    def c(self):',
              '        [self.a()][0].z()  #= z: E#Kind#z',
              '        [self.b()][0].go()  #= go: !Value#go',
            ],
          }),
        ).toEqual([]);
      });
      it('a package that is read by its first name', async () => {
        expect(
          await unmetOf({
            'pack/__init__.py': [],
            'pack/lib.py': LIB,
            'm.py': [
              'import pack.lib',
              'class E:',
              '    def pack(self): return 1',
              '    def a(self, v: "pack.lib.Value"): [v][0].go()  #= go: Value#go',
            ],
          }),
        ).toEqual([]);
      });
      it('annotations are evaluated in the class: it is the member', async () => {
        expect(
          await unmetOf({
            'lib.py': LIB,
            'm.py': [
              'from lib import Value as x, Other',
              'class D:',
              '    x = Other',
              '    def a(self, v: x): [v][0].go()  #= go: !Value#go',
            ],
          }),
        ).toEqual([]);
      });
    });

    describe('a script with a metadata block (PEP 723)', () => {
      it('a module beside it is found', async () => {
        expect(
          await unmetOf({
            'tools/helper.py': [
              'class H:',
              '    def go(self): return 1',
              'def both(): return [H()]',
            ],
            'tools/run.py': [
              '# /// script',
              '# requires-python = ">=3.11"',
              '# dependencies = []',
              '# ///',
              'from helper import both',
              'both()[0].go()  #= go: H#go',
            ],
          }),
        ).toEqual([]);
      });
    });

    // C13: it ended the whole pass, and every file lost what ty links.
    it('a def with 10,000 parameters: its file and the one beside it are linked', async () => {
      const parameters = Array.from({ length: 10_000 }, (_, i) => `a${String(i)}: int = None`);
      expect(
        await unmetOf({
          'lib.py': LIB,
          'data.py': [
            HEAD,
            `def f(${parameters.join(', ')}):`,
            '    if a9999 is None: [make()][0].go()  #= go: Value#go',
          ],
          'm.py': [
            HEAD,
            'from functools import cached_property',
            'class A:',
            '    @cached_property',
            '    def p(self): return make()',
            '    def u(self): self.p.go()  #= go: Value#go',
          ],
        }),
      ).toEqual([]);
    }, 60_000);

    it('a file with carriage returns, one rule of each kind', async () => {
      expect(
        await unmetOf({
          'lib.py': LIB,
          'm.py': [
            HEAD,
            'from functools import cache, cached_property',
            'from typing import Generic',
            'from gone import T',
            'class Box(Generic[T]):',
            '    def item(self) -> T: ...',
            'class Own:',
            '    @cached_property',
            '    def p(self): return make()',
            '    @cache',
            '    def q(self): return make()',
            'def f(b: Box[Value], o: Own, v: int = None):',
            '    if v is None: [b][0].item().go()  #= go: Value#go',
            '    o.p.go()  #= go: Value#go',
            '    o.q().go()  #= go: Value#go',
            '',
          ].join('\r\n'),
        }),
      ).toEqual([]);
    });
  },
);
