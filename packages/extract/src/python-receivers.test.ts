// RefSite.pythonReceiver and PythonClasses.variables (BMO-265, controller decision 506), through the
// Extractor on real wasm parse trees. Every expected value is worked by hand from decision 506 (a to d),
// python-receivers.ts's rules, and the Python language reference: 4.2 (naming and binding), 6.11 and 6.13
// (`and`, `or` and conditional expressions give one of their operands), 6.12 (assignment expressions),
// 7.2 (assignment; an annotated name), 8.3 and 8.4 (`for`, `try`: which statements run), 6.2.8 (a
// generator's body runs later), 8.7 (parameters; `*args` is a tuple) and 3.3.2 (an instance attribute
// hides a function of the class). None is read from running code.
//
// Each case lists every `call` site that calls an attribute, as `L<line> <receiver>.<method> <values>`,
// lines 1-based; a computed receiver is `()`. A value is `C()` (exact), `C` (annotated), `?` (`{}`),
// `W[..]` (args), with `{module:name as local}` for a function's import and `C()/T` for a declared type;
// `-` is no carrier. `&C` is what the name C itself holds (`named`, BMO-271, controller decision 526),
// `&C@3:6` with `classAt` on line 3 at column 6, where the class statement's name starts.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, PythonValueType } from './contract';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

/** Drops the first line break and the common indentation of a program written in a template. */
function dedent(text: string): string {
  const lines = text.replace(/^\n/, '').trimEnd().split('\n');
  const margin = Math.min(
    ...lines.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
  );
  return lines.map((l) => l.slice(margin)).join('\n');
}

/** Extracts `source` as m.py (throws if not `ok`); `then` runs before the parse handle is released. */
async function extract<T>(source: string, then: (file: ExtractedFile) => T): Promise<T> {
  const path = 'm.py';
  if (!isWorkspacePath(path)) throw new Error(path);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return then(withoutUses(outcome.file));
  } finally {
    parsed.handle.release();
  }
}

function value(v: PythonValueType): string {
  if (v.parts === undefined) return '?';
  const b = v.binding;
  const from =
    b === undefined
      ? ''
      : `{${'.'.repeat(b.relativeDepth)}${b.module}:${b.imported ?? '*module*'} as ${b.local}${b.aliased === true ? ' aliased' : ''}}`;
  const { named, classAt } = v;
  const at = classAt === undefined ? '' : `@${String(classAt.row + 1)}:${String(classAt.column)}`;
  const args = v.args === undefined ? '' : `[${v.args.map(value).join(' | ')}]`;
  const declared = v.declared === undefined ? '' : `/${v.declared.map(value).join(' | ')}`;
  return `${named === true ? '&' : ''}${v.parts.join('.')}${at}${from}${args}${v.exact === true ? '()' : ''}${declared}`;
}
const values = (list: readonly PythonValueType[]): string => list.map(value).join(', ');

function sites(file: ExtractedFile): string[] {
  const others = file.refSites.filter((s) => s.pythonReceiver !== undefined && s.kind !== 'call');
  if (others.length > 0) throw new Error(`a carrier on a ${others[0]?.kind ?? ''} site`);
  return file.refSites
    .filter((s) => s.kind === 'call' && (s.computedReceiver === true || s.nameParts.length > 1))
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) =>
      [
        `L${String(s.position.row + 1)}`,
        `${s.computedReceiver === true ? '()' : s.nameParts.slice(0, -1).join('.')}.${s.nameParts.at(-1) ?? ''}`,
        s.pythonReceiver === undefined ? '-' : values(s.pythonReceiver),
      ].join(' '),
    );
}
const channel = (source: string) => extract(source, (f) => f.pythonClasses);
const variables = (file: ExtractedFile): string[] | undefined =>
  file.pythonClasses?.variables?.map(
    (v) =>
      `${v.name}: ${values(v.types)}${v.writes === undefined ? '' : ` writes ${v.writes.join()}`}`,
  );

type Case = readonly [title: string, source: string, expected: readonly string[]];
describe('a constructor call or an annotation names the class (decision 506a)', () => {
  const CASES: readonly Case[] = [
    [
      'a local built by a class; a dotted class; a generic class',
      `
        def f():
            x = C()
            x.m()
            y = a.b.C(1, k=2)
            y.m()
            z = C[int]()
            z.m()`,
      ['L3 x.m C()', 'L4 a.b.C -', 'L5 y.m a.b.C()', 'L7 z.m C()'],
    ],
    [
      'an annotated parameter, with and without a default, keyword-only and positional-only',
      `
        def f(a: C, b: C = None, /, c: m.D = E(), *, d: 'C'):
            a.m()
            b.m()
            c.m()
            d.m()`,
      ['L2 a.m C', 'L3 b.m C', 'L4 c.m m.D', 'L5 d.m C'],
    ],
    [
      'a starred parameter is a tuple or a dict, a bare parameter is anything',
      `
        def f(x, *a: C, **k: C):
            x.m()
            a.m()
            k.m()`,
      ['L2 x.m -', 'L3 a.m -', 'L4 k.m -'],
    ],
    [
      'an annotated local: the value wins, the annotation is kept beside it',
      `
        def f(g):
            x: T = C()
            x.m()
            y: T = g()
            y.m()
            z: T = g
            z.m()
            w: T
            w.m()
            v: T = None
            v.m()`,
      ['L3 x.m C()/T', 'L5 y.m T', 'L7 z.m T', 'L9 w.m T', 'L11 v.m T'],
    ],
    [
      "a variable's annotation covers its other bindings; a parameter's is the argument's alone",
      `
        def f(y: T, items):
            x: T = items[0]
            x = items[1]
            x.m()
            for x in items:
                x.m()
            x = C()
            x.m()
            y = str(y)
            y.m()
            y = items[0]
            y.m()
            for y in items:
                y.m()`,
      ['L4 x.m T', 'L6 x.m T', 'L8 x.m C()/T', 'L10 y.m str()', 'L12 y.m -', 'L14 y.m -'],
    ],
    [
      'an annotation without a value binds nothing',
      `
        def f(c):
            x = C()
            x: T
            x.m()
            y: T
            if c:
                y = D()
            y.m()
            z: T = C()
            del z
            z.m()`,
      ['L4 x.m C()/T', 'L8 y.m D()/T', 'L11 z.m -'],
    ],
    [
      'two annotations: each binding takes its own, another binding both',
      `
        def f(c, o):
            if c:
                x: A = g()
            else:
                x: B = o.h
            x.m()
            x = o.i
            x.m()`,
      ['L6 x.m g()/A, B', 'L8 x.m A, B'],
    ],
    [
      "an except class is its own binding's alone",
      `
        def f(items):
            try:
                g()
            except C as e:
                pass
            for e in items:
                e.m()`,
      ['L7 e.m -'],
    ],
    [
      'a default names no class; nor does what a binding after it gives',
      `
        def f(x=C(), o=None):
            x.m()
        def g(x, o):
            x = C()
            x += 1
            x.a()
            y = C()
            y, z = o
            y.a()
            w = C()
            import w
            w.a()
            v = C()
            def v(): pass
            v.a()
            u = C()
            class u: pass
            u.a()
            t = C()
            for i, t in o:
                pass
            t.a()
            s = C()
            match o:
                case s:
                    s.a()`,
      [
        'L2 x.m -',
        'L6 x.a -',
        'L9 y.a -',
        'L12 w.a &w{w:*module* as w}',
        'L15 v.a -',
        'L18 u.a &u@17:10',
        'L22 t.a C(), ?',
        'L26 s.a C(), ?',
      ],
    ],
    [
      'an except clause names the class it catches, a tuple several; except* a group',
      `
        def f():
            try:
                pass
            except C as e:
                e.m()
            except (D, a.E) as e:
                e.m()
        def g():
            try:
                pass
            except* C as e:
                e.m()`,
      ['L5 e.m C', 'L7 e.m D, a.E', 'L12 e.m -'],
    ],
    [
      'module level and async def',
      `
        x = C()
        x.m()
        async def f(y: D):
            y.m()
            x.m()`,
      ['L2 x.m C()', 'L4 y.m D', 'L5 x.m C()'],
    ],
    [
      'other bindings name no class',
      `
        def f(items, o):
            for a in items:
                a.m()
            with C() as b:
                b.m()
            c, d = C(), C()
            c.m()
            e = [C()]
            e.m()
            g = o.attr
            g.m()
            h = await_(C())()
            h.m()
            match o:
                case C() as i:
                    i.m()`,
      ['L3 a.m -', 'L5 b.m -', 'L7 c.m -', 'L9 e.m -', 'L11 g.m -', 'L13 h.m -', 'L16 i.m -'],
    ],
    [
      'a name that is not a variable: an import, a class, a def',
      `
        import a
        from b import c
        class K: pass
        def d(): pass
        a.m()
        c.m()
        K.m()
        d.m()`,
      ['L5 a.m -', 'L6 c.m -', 'L7 K.m &K', 'L8 d.m -'],
    ],
    [
      "a longer receiver chain is another rule's",
      `
        def f(x: C):
            x.a.m()`,
      ['L2 x.a.m -'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('annotation forms', () => {
  const CASES: readonly Case[] = [
    [
      'Optional, Union, | and None',
      `
        def f(a: Optional[C], b: Union[C, D, None], c: C | None, d: C | m.D, e: t.Optional[C], g: None):
            a.m()
            b.m()
            c.m()
            d.m()
            e.m()
            g.m()`,
      [
        'L2 a.m Optional[C]',
        'L3 b.m Union[C | D]',
        'L4 c.m C',
        'L5 d.m C, m.D',
        'L6 e.m t.Optional[C]',
        'L7 g.m -',
      ],
    ],
    [
      'Annotated reads its first argument; Final and ClassVar theirs',
      `
        def f(a: Annotated[C, D(), 'x'], b: Annotated[C | D, 1]):
            c: Final[C] = make()
            a.m()
            b.m()
            c.m()`,
      ['L3 a.m Annotated[C]', 'L4 b.m Annotated[C | D]', 'L5 c.m make()/Final[C]'],
    ],
    [
      'strings, whole or in part',
      `
        def f(a: 'C | None', b: "Optional['m.C']", c: Union['C', D], d: 'C[int]'):
            a.m()
            b.m()
            c.m()
            d.m()
        def g(a: 'Optional[C]', b: 'Union[C, D]', c: 'C D', d: 'C[', e: 'Union[C, D', f: ''):
            a.m()
            b.m()
            c.m()
            d.m()
            e.m()
            f.m()`,
      [
        'L2 a.m C',
        'L3 b.m Optional[m.C]',
        'L4 c.m Union[C | D]',
        'L5 d.m C',
        'L7 a.m Optional[C]',
        'L8 b.m Union[C | D]',
        'L9 c.m -',
        'L10 d.m -',
        'L11 e.m -',
        'L12 f.m -',
      ],
    ],
    [
      "a subscript names its own class, never an argument's; type[..] keeps its argument (BMO-271)",
      `
        def f(a: list[C], b: type[C], c: Callable[[C], D], d: Literal['C'], e: C[D]):
            a.m()
            b.m()
            c.m()
            d.m()
            e.m()`,
      ['L2 a.m list', 'L3 b.m type[C]', 'L4 c.m Callable', 'L5 d.m Literal', 'L6 e.m C'],
    ],
    [
      'written over several lines, with a comment',
      `
        def f(
            a: Union[
                C,
                D,
            ],
            b: m . C,
        ):
            a.m()
            b.m()`,
      ['L8 a.m Union[C | D]', 'L9 b.m m.C'],
    ],
    [
      'what is no class name is unread, beside one that is',
      `
        def f(a: g(C), b: C | 1, c: 1):
            a.m()
            b.m()
            c.m()`,
      ['L2 a.m -', 'L3 b.m C, ?', 'L4 c.m -'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('expressions that give one of several values', () => {
  const CASES: readonly Case[] = [
    [
      'or, and, a conditional, a walrus, parentheses',
      `
        def f(c, p: D):
            a = p or C()
            a.m()
            b = (C() if c else m.D())
            b.m()
            d = c and C()
            d.m()
            if (e := C()):
                e.m()
            g = h = C()
            g.m()
            h.m()
            i = C() if c else None
            i.m()`,
      [
        'L3 a.m D, C()',
        'L4 m.D -',
        'L5 b.m C(), m.D()',
        'L7 d.m ?, C()',
        'L9 e.m C()',
        'L11 g.m C()',
        'L12 h.m C()',
        'L14 i.m C()',
      ],
    ],
    [
      'an alias of a name, and of a name nobody can read',
      `
        def f(p: C, q):
            a = p
            b = a
            b.m()
            c = q
            c.m()`,
      ['L4 b.m C', 'L6 c.m -'],
    ],
    [
      'a name that refers to itself ends',
      `
        def f(p):
            x = None
            for _ in p:
                x = x or C()
                x.m()
            while p:
                a = b
                b = a
                b.m()`,
      ['L5 x.m C()', 'L9 b.m -'],
    ],
    [
      'computed receivers',
      `
        def f(x: C, c):
            C().m()
            (x or D()).m()
            (C() if c else D()).m()
            C().n().m()
            'a'.join([])
            x.n().m()
            a.C(1).m()`,
      [
        'L2 ().m C()',
        'L3 ().m C, D()',
        'L4 ().m C(), D()',
        'L5 ().n C()',
        'L5 ().m -',
        'L6 ().join -',
        'L7 x.n C',
        'L7 ().m -',
        'L8 a.C -',
        'L8 ().m a.C()',
      ],
    ],
    [
      'two equal values are one',
      `
        def f(c):
            if c:
                x = C(1)
            else:
                x = C(2)
            x.m()`,
      ['L6 x.m C()'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('which bindings reach the call (one function, its blocks)', () => {
  const CASES: readonly Case[] = [
    [
      'the last of a straight line, and the value before a rebinding',
      `
        def f(x: T):
            x.a()
            x = C()
            x.b()
            x = D()
            x.c()
            x = x.d()
            x.e()`,
      ['L2 x.a T', 'L4 x.b C()', 'L6 x.c D()', 'L7 x.d D()', 'L8 x.e -'],
    ],
    [
      'both arms of an if; one arm and the value before it',
      `
        def f(c):
            if c:
                x = C()
                x.a()
            else:
                x = D()
                x.b()
            x.c()
            y = C()
            if c:
                y = D()
            y.d()
            if c:
                y = E()
                y.e()`,
      ['L4 x.a C()', 'L7 x.b D()', 'L8 x.c C(), D()', 'L12 y.d C(), D()', 'L15 y.e E()'],
    ],
    [
      'an arm that binds nothing the source can read',
      `
        def f(c, o):
            x = C()
            if c:
                x = o.make()
            x.m()`,
      ['L4 o.make -', 'L5 x.m C(), ?'],
    ],
    [
      'a loop brings a later binding back, unless the body binds first',
      `
        def f(items):
            x = C()
            for _ in items:
                x.a()
                x = D()
            x.b()
            y = C()
            while items:
                y = D()
                y.c()
                y = E()`,
      ['L4 x.a C(), D()', 'L6 x.b C(), D()', 'L10 y.c D()'],
    ],
    [
      'a loop target rebinds on every turn',
      `
        def f(items):
            for x in items:
                x.a()
                x = C()
                x.b()`,
      ['L3 x.a -', 'L5 x.b C()'],
    ],
    [
      'elif, and a match arm',
      `
        def f(a, b, o):
            if a:
                x = C()
            elif b:
                x = C()
            else:
                x = D()
            x.a()
            y = C()
            match o:
                case 1:
                    y = D()
            y.b()`,
      ['L8 x.a C(), D()', 'L13 y.b C(), D()'],
    ],
    [
      'a walrus that may not run',
      `
        def f(c, items):
            x = C()
            if c and (x := D()):
                pass
            x.a()
            y = C()
            z = (y := D()) if c else 1
            y.b()
            w = C()
            v = [(w := D()) for _ in items]
            w.c()`,
      ['L5 x.a C(), D()', 'L8 y.b C(), D()', 'L11 w.c C(), D()'],
    ],
    [
      'break, continue and a while condition',
      `
        def f(items):
            x = D()
            for i in items:
                x = C()
                if i:
                    break
                x = D()
            x.a()
            y = D()
            for i in items:
                y.b()
                y = C()
                if i:
                    continue
                y = D()
            z = C()
            while z.c():
                z = D()`,
      ['L8 x.a D(), C()', 'L11 y.b D(), C()', 'L17 z.c C(), D()'],
    ],
    [
      'a branch that returns still counts',
      `
        def f(c):
            x = C()
            if c:
                x = D()
                return x
            x.a()`,
      ['L6 x.a C(), D()'],
    ],
    [
      'an alias holds what its name held then',
      `
        def f():
            a = C()
            b = a
            a = D()
            b.m()
            a.m()`,
      ['L5 b.m C()', 'L6 a.m D()'],
    ],
    [
      'every binding of a try body, in its handlers, its else and after it',
      `
        def f():
            x = C()
            try:
                x = D()
                x = E()
                x.a()
            except Err:
                x.b()
            else:
                x.c()
            x.d()`,
      ['L6 x.a E()', 'L8 x.b C(), D(), E()', 'L10 x.c C(), D(), E()', 'L11 x.d C(), D(), E()'],
    ],
    [
      'try, except and finally',
      `
        def f():
            try:
                x = C()
                x.a()
            except E:
                x = D()
                x.b()
            finally:
                x.c()
            x.d()`,
      ['L4 x.a C()', 'L7 x.b D()', 'L9 x.c C(), D()', 'L10 x.d C(), D()'],
    ],
    [
      'a with block may end early; its own target is bound first',
      `
        def f(o):
            x = C()
            with o:
                x = D()
                x.a()
                x = E()
            x.b()
            with o as x:
                x.c()`,
      ['L5 x.a D()', 'L7 x.b C(), D(), E()', 'L9 x.c -'],
    ],
    [
      'del leaves no value; a binding after it does',
      `
        def f(x: C):
            x.a()
            del x
            x.b()
            x = D()
            x.c()`,
      ['L2 x.a C', 'L4 x.b -', 'L6 x.c D()'],
    ],
    [
      'a nested function, lambda, class body or generator runs later: every binding counts',
      `
        def f(items):
            x = C()
            def g():
                x.a()
            h = lambda: x.b()
            class K:
                x.c()
            i = (x.d() for _ in items)
            j = [x.e() for _ in items]
            x = D()`,
      ['L4 x.a C(), D()', 'L5 x.b C(), D()', 'L7 x.c C(), D()', 'L8 x.d C(), D()', 'L9 x.e C()'],
    ],
    [
      'bindings of a module name, global writes included',
      `
        x = None
        def set_x():
            global x
            x = C()
        def use():
            x.a()
        x.b()
        def both():
            global x
            x = D()
            x.c()`,
      ['L6 x.a C(), D()', 'L7 x.b C(), D()', 'L11 x.c C(), D()'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('scopes (language reference 4.2)', () => {
  const CASES: readonly Case[] = [
    [
      "the function's own name, not the module's of that name",
      `
        x = C()
        def f(x: D):
            x.a()
        def g():
            x.b()
            x = E()
        def h():
            x.c()`,
      ['L3 x.a D', 'L5 x.b -', 'L8 x.c C()'],
    ],
    [
      'nonlocal writes are not followed',
      `
        def f():
            x = C()
            def g():
                nonlocal x
                x = make()
            x.a()
            def h():
                y = C()
                def i():
                    y.b()
        def j():
            z = C()
            class K:
                nonlocal z
                z = D()
            z.c()`,
      ['L6 x.a -', 'L10 y.b C()', 'L16 z.c -'],
    ],
    [
      "a class body's name is seen in that body alone, and is no variable here",
      `
        x = C()
        class K:
            x = D()
            x.a()
            def m(self):
                x.b()`,
      ['L4 x.a -', 'L6 x.b C()'],
    ],
    [
      'lambda parameters and comprehension targets hide the name',
      `
        def f(items):
            x = C()
            g = lambda x: x.a()
            h = [x.b() for x in items]
            x.c()
            i = [C().d() for C in items]
            j = lambda C: C().e()
            k = [C().f() for _ in items]`,
      ['L3 x.a -', 'L4 x.b -', 'L5 x.c C()', 'L6 ().d -', 'L7 ().e -', 'L8 ().f C()'],
    ],
    [
      'a class name bound in the function: an import is carried, anything else is unread',
      `
        def f(D, o):
            from a.b import C
            from ..p import C as E
            import q as r
            import s.t
            w = C()
            w.m()
            v: E = o
            v.m()
            u = r.C()
            u.m()
            t = s.t.C()
            t.m()
            z = D()
            z.m()
            class L: pass
            y = L()
            y.m()`,
      [
        'L7 w.m C{a.b:C as C}()',
        'L9 v.m E{..p:C as E}',
        'L10 r.C -',
        'L11 u.m r.C{q:*module* as r aliased}()',
        'L12 s.t.C -',
        'L13 t.m s.t.C{s.t:*module* as s}()',
        'L15 z.m -',
        'L18 y.m -',
      ],
    ],
    [
      'a class name the function imports twice, or imports and binds, is unread',
      `
        def f(c):
            if c:
                from a import C
            else:
                from b import C
            x = C()
            x.m()
        def g():
            from a import C
            C = wrap(C)
            x = C()
            x.m()`,
      ['L7 x.m -', 'L12 x.m -'],
    ],
    [
      'an annotation is read outside the function it is on',
      `
        def f(C: C, x: C):
            C.a()
            x.b()
            y = C()
            y.c()`,
      ['L2 C.a C', 'L3 x.b C', 'L5 y.c -'],
    ],
    [
      "an annotation in a class body reads that body's names first",
      `
        class K:
            class C: pass
            def g(self, x: C, y: 'C', z: D):
                x.m()
                y.m()
                z.m()
                w = C()
                w.m()`,
      ['L4 x.m -', 'L5 y.m -', 'L6 z.m D', 'L8 w.m C()'],
    ],
    [
      'a type parameter is no class',
      `
        def f[T: C](x: T):
            x.m()
        class K[T]:
            def g(self, y: T, z: Optional[T]):
                y.m()
                z.m()`,
      ['L2 x.m -', 'L5 y.m -', 'L6 z.m Optional[?]'],
    ],
    [
      'an import that the module also assigns',
      `
        from a import x
        if c:
            x = C()
        x.m()`,
      ['L4 x.m &x{a:x as x}, C()'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

// BMO-271 (controller decision 526b): the receiver is a class, or a name that holds one.
describe('the name of a class, as a value', () => {
  const CASES: readonly Case[] = [
    [
      'a class of the module, read anywhere; an attribute of it; a name an import alone binds needs none',
      `
        import m
        from a import D
        class K:
            def go(self):
                K.m()
        def f():
            K.m()
            K.I.m()
            D.m()
            m.K.m()
        K()`,
      ['L5 K.m &K', 'L7 K.m &K', 'L8 K.I.m &K.I', 'L9 D.m -', 'L10 m.K.m -'],
    ],
    [
      'a class of a function, and one the module binds beside another binding, say where',
      `
        def f():
            class K: pass
            K.m()
            def g():
                K.n()
        if c:
            class L: pass
        else:
            from a import L
        L.m()
        class M: pass
        M.m()
        M = wrap(M)
        M.n()
        def h():
            M.o()`,
      [
        'L3 K.m &K@2:10',
        'L5 K.n &K@2:10',
        'L10 L.m &L@7:10, &L{a:L as L}',
        'L12 M.m &M@11:6',
        'L14 M.n wrap()',
        'L16 M.o &M@11:6, wrap()',
      ],
    ],
    [
      'an alias of a class, an import, a module attribute; an annotation stays beside it',
      `
        import m
        from a import D
        class K: pass
        S = K
        S.m()
        T = D
        T.m()
        U = m.p.C
        U.m()
        V: type[K] = D
        V.m()
        W = K if c else None
        W.m()
        def f(x: K):
            from b import E as F
            s = F
            s.m()
            t = F.G
            t.m()
            u = x.G
            u.m()
            v = S
            v.m()`,
      [
        'L5 S.m &K',
        'L7 T.m &D',
        'L9 U.m &m.p.C',
        'L11 V.m &D/type[K]',
        'L13 W.m &K',
        'L17 s.m &F{b:E as F}',
        'L19 t.m &F.G{b:E as F}',
        'L21 u.m -',
        'L23 v.m &K',
      ],
    ],
    [
      'imports alone: either of two, the modules of one package; an import of the function around',
      `
        if c: from a import X
        else: from b import X
        S = X
        S.m()
        import p.a
        import p.b
        T = p.b.K
        T.m()
        def f():
            from a import D as E
            def g(): E.m()`,
      ['L4 S.m &X{a:X as X}, &X{b:X as X}', 'L8 T.m &p.b.K', 'L11 E.m &E{a:D as E}'],
    ],
    [
      'bound again by what is no class: unread beside it; del leaves nothing',
      `
        class K: pass
        class L: pass
        class M: pass
        for K in xs: pass
        with o as L: pass
        K.m()
        L.m()
        M.m()
        del M
        def f():
            global N
            N = make
        class N: pass
        N.m()
        def g():
            M.o()`,
      ['L6 K.m &K@1:6, ?', 'L7 L.m -', 'L8 M.m &M@3:6', 'L14 N.m &N@13:6, ?', 'L16 M.o &M@3:6'],
    ],
    [
      'type and Type take one argument, a union too',
      `
        def f(a: type[C | D], b: Type[C], c: t.Type['C'], d: type, e: Optional[type[C]]):
            a.m()
            b.m()
            c.m()
            d.m()
            e.m()`,
      [
        'L2 a.m type[C | D]',
        'L3 b.m Type[C]',
        'L4 c.m t.Type[C]',
        'L5 d.m type',
        'L6 e.m Optional[type[C]]',
      ],
    ],
    [
      'an attribute written on the class hides it for that name alone',
      `
        class K: pass
        K.m = f
        K.m()
        K.n()
        K.I.m()`,
      ['L3 K.m ?', 'L4 K.n &K', 'L5 K.I.m &K.I'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('an attribute written on the name hides the method (3.3.2)', () => {
  const CASES: readonly Case[] = [
    [
      'in the same scope, before or after, for that method alone',
      `
        def f():
            x = C()
            x.m()
            x.m = g
            x.n()`,
      ['L3 x.m ?', 'L5 x.n C()'],
    ],
    [
      "on another scope's name of the same spelling",
      `
        def f(x: C):
            x.m()
        def g(x: C):
            x.m = h`,
      ['L2 x.m C'],
    ],
    [
      'from a nested function, and on an imported name',
      `
        from a import s
        def f(x: C):
            def g():
                x.m = h
            x.m()
        def k():
            s.m = h
            s.m()
            s.n()`,
      ['L5 x.m ?', 'L8 s.m ?', 'L9 s.n -'],
    ],
    [
      'reading the attribute is no write',
      `
        def f(x: C):
            g = x.m
            x.m()
            x.m[0] = 1`,
      ['L3 x.m C'],
    ],
  ];
  it.each(CASES)('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), sites)).toEqual(expected);
  });
});

describe('limits', () => {
  it('a file with a syntax error gets no carrier and no variable', async () => {
    const source = dedent(`
      x = C()
      def f(y: D):
          y.m()
      def (:
    `);
    expect(await extract(source, (f) => [sites(f), variables(f)])).toEqual([
      ['L3 y.m -'],
      undefined,
    ]);
  });

  it('an alias chain that branches at every step ends, unread', async () => {
    const steps = Array.from(
      { length: 40 },
      (_, i) => `    x${String(i + 1)} = x${String(i)} or x${String(i)}`,
    );
    const source = ['def f():', '    x0 = C()', ...steps, '    x40.m()', '    x3.m()'].join('\n');
    const [deep, shallow] = await extract(source, sites);
    expect(deep).toMatch(/^L43 x40\.m (-|.*\?.*)$/);
    expect(shallow).toBe('L44 x3.m C()');
  }, 10_000);
});

describe('PythonClasses.variables: module names other files import (decision 506a)', () => {
  it.each<Case>([
    [
      'every binding of the name counts, global writes included; names with no class have no entry',
      `
        import os
        a = C()
        b: T = make()
        c: Optional[C] = None
        d = make
        e = C()
        e = D()
        f = 1
        g = None
        def set_g():
            global g
            g = C()
        class K:
            h = C()
        def k():
            i = C()`,
      ['a: C()', 'b: make()/T', 'c: Optional[C]', 'e: C(), D()', 'g: C()'],
    ],
    [
      'a value the source cannot read is kept beside one it can',
      `
        if c:
            a = C()
        else:
            a = o.x
        for b in C():
            pass
        del a`,
      ['a: C(), ?'],
    ],
    [
      'a value nobody can read beside a class; a def or an import alone is no variable',
      `
        from m import C
        def d(): pass
        x = C()
        for x in items: pass`,
      ['x: C(), ?'],
    ],
    [
      'an import of the writing function, a declaration apart, and the attributes written on the name',
      `
        a = None
        def start():
            global a
            from m import C
            a = C()
            b.y = 1
        b: T
        b = C()
        b.x = 1
        def other(b):
            b.z = 1`,
      ['a: C{m:C as C}()', 'b: C()/T writes y,x'],
    ],
    [
      'a name that holds a class (BMO-271); a class alone has no entry, unless it is written on',
      `
        import m
        from a import D
        class K: pass
        class L: pass
        L.x = 1
        D.y = 1
        S = K
        T = m.K
        U = D
        class M: pass
        M = wrap(M)
        try:
            from a import N
        except ImportError:
            class N: pass`,
      [
        'L: &L writes x',
        'S: &K',
        'T: &m.K',
        'U: &D',
        'M: &M@10:6, wrap()',
        'N: &N{a:N as N}, &N@15:10',
      ],
    ],
  ])('%s', async (_title, source, expected) => {
    expect(await extract(dedent(source), variables)).toEqual(expected);
  });

  it('is absent when there is none, and alone makes the channel present', async () => {
    expect(await channel('x = 1\n')).toBeUndefined();
    expect(Object.keys((await channel('class K: pass\n')) ?? {})).not.toContain('variables');
    expect(await channel('x = C()\n')).toEqual({
      classes: [],
      renames: [],
      variables: [{ name: 'x', types: [{ parts: ['C'], exact: true }] }],
    });
  });
});
