// RefSite.localFunction and localFunctionDecorators on Python (BMO-257, controller decision 491),
// through the Extractor on real wasm parse trees. Every expected value is worked by hand from
// python-local-functions.ts's rules, the language reference's 4.2 (Naming and binding), 8.7 (function
// definitions: decorators, defaults and annotations are evaluated outside the def's own scope), 6.2.4
// (a comprehension's first iterable is evaluated in the enclosing scope) and 6.2.1 (private name
// mangling), and from the SYMBOL fqns decisions 193 (4) and 350 give nested declarations
// (`outer().f().`, `C#m().f().`: a compound statement adds nothing). None is read from running code.
//
// Each case lists every `call` ref site with exactly one name part and no computedReceiver (a bare
// decorator is one), as `L<line> <name> <localFunction without the file's prefix, or -> [decorators]`,
// lines 1-based. Every case also checks that no other site carries either field.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, PythonDecorator, RefSite, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonLocalFunctionsOf } from './python-local-functions';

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
async function extract<T>(
  source: string,
  then: (file: ExtractedFile, root: SyntaxNode) => T,
): Promise<T> {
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
    return then(withoutUses(outcome.file), parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const isListed = (s: RefSite): boolean =>
  s.kind === 'call' && s.nameParts.length === 1 && s.computedReceiver !== true;

const decorator = (d: PythonDecorator): string =>
  `@${d.parts?.join('.') ?? '?'}${d.call ? '()' : ''}`;

function listed(file: ExtractedFile): string[] {
  const misplaced = file.refSites.filter(
    (s) =>
      (s.localFunction !== undefined && (!isListed(s) || s.boundLocally !== true)) ||
      (s.localFunctionDecorators !== undefined && s.localFunction === undefined),
  );
  if (misplaced.length > 0) throw new Error(`misplaced: ${misplaced.map((s) => s.id).join()}`);
  return file.refSites
    .filter(isListed)
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) =>
      [
        `L${String(s.position.row + 1)}`,
        s.nameParts.join('.'),
        s.localFunction?.replace('`m.py`/', '') ?? '-',
        ...(s.localFunctionDecorators ?? []).map(decorator),
      ].join(' '),
    );
}

const rows = async (program: string): Promise<string[]> => extract(dedent(program), listed);

/** The `f` sites alone of a program, each as its carrier or `-`. */
const fs = async (program: string): Promise<string[]> =>
  (await rows(program))
    .filter((r) => r.split(' ')[1] === 'f')
    .map((r) => r.slice(r.indexOf('f') + 2));

describe('localFunction names the one def that binds the name (decision 491 a, b, e)', () => {
  it('a def before and after the call, an async def, recursion, and calls from nested defs, lambdas and comprehensions', async () => {
    expect(
      await rows(`
        def outer():
            early()
            def early():
                early()
            async def co():
                early()
                def deep():
                    co()
                deep()
            lambda: early()
            [early() for q in early()]
            (co() for q in [])
            return early()
        early()
      `),
    ).toEqual([
      'L2 early outer().early().',
      'L4 early outer().early().',
      'L6 early outer().early().',
      'L8 co outer().co().',
      'L9 deep outer().co().deep().',
      'L10 early outer().early().',
      'L11 early outer().early().',
      'L11 early outer().early().',
      'L12 co outer().co().',
      'L13 early outer().early().',
      'L14 early -',
    ]);
  });

  it('a sibling nested def reaches it through the closure, in a method of a class too', async () => {
    expect(
      await rows(`
        class Editor:
            def build(self):
                def member():
                    pass
                def choose():
                    member()
                choose()
      `),
    ).toEqual(['L6 member Editor#build().member().', 'L7 choose Editor#build().choose().']);
  });

  it('a def in a compound statement of the deciding scope is still its only binding', async () => {
    expect(
      await rows(`
        def outer(xs, c):
            if c:
                def a(): pass
            else:
                pass
            for x in xs:
                def b(): pass
            while c:
                def d(): pass
            with c:
                def e(): pass
            try:
                def g(): pass
            except E:
                def h(): pass
            match c:
                case 1:
                    def i(): pass
            a(), b(), d(), e(), g(), h(), i()
      `),
    ).toEqual(['a', 'b', 'd', 'e', 'g', 'h', 'i'].map((n) => `L19 ${n} outer().${n}().`));
  });

  it('the innermost scope that binds the name decides; a nearer binding is never skipped', async () => {
    expect(
      await rows(`
        def f(): pass
        def outer():
            def f(): pass
            def mid():
                def f(): pass
                def inner():
                    f()
                f()
            def param(f):
                f()
            def param_in():
                f = 1
                def q():
                    f()
            def imported():
                import f
                def q():
                    f()
            f()
            [f() for f in []]
            [0 for f in f()]
            [[f() for x in f()] for f in []]
            (lambda f: f())
            (lambda f=f(): 0)
            (lambda: f())
        f()
      `),
    ).toEqual([
      'L7 f outer().mid().f().',
      'L8 f outer().mid().f().',
      'L10 f -',
      'L14 f -',
      'L18 f -',
      'L19 f outer().f().',
      'L20 f -',
      'L21 f outer().f().',
      'L22 f -',
      'L22 f -',
      'L23 f -',
      'L24 f outer().f().',
      'L25 f outer().f().',
      'L26 f -',
    ]);
  });

  it('a decorator, a default, an annotation and a base are read outside the def or class they belong to', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            @f
            def a(x=f()):
                f = 1
            @f()
            class K(f()):
                f = 1
      `),
    ).toEqual(Array.from({ length: 4 }, () => 'outer().f().'));
  });

  it('a column after an astral character, in UTF-16 units, finds the same token', async () => {
    expect(
      await rows(`
        def outer():
            def f(): pass
            x = '😀é', f(), g()
      `),
    ).toEqual(['L3 f outer().f().', 'L3 g -']);
  });

  // Round two (test review, 5, 6, 18).
  it('every part of a comprehension but its first iterable, and every parameter of a lambda, is inside it', async () => {
    expect(
      await fs(`
        def outer(x):
            def f(): pass
            [0 for a in x for f in f()]
            [0 for f in x if f()]
            [f() for a, f in x]
            [f() for a in x for f in a]
            {f: f() for f in x}
            (lambda *f: f())
            (lambda a, **f: f())
      `),
    ).toEqual(Array.from({ length: 7 }, () => '-'));
  });

  it('a def’s own annotations are read outside it, whatever its body and parameters bind', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            def a(x: f()) -> f():
                def f(): pass
            def b(f: f()): pass
      `),
    ).toEqual(Array.from({ length: 3 }, () => 'outer().f().'));
  });

  it('exec and locals() in a function bind nothing; a walrus outside the deciding def is not its own', async () => {
    expect(await lastF(beside('exec(src)'))).toBe('outer().f().');
    expect(await lastF(beside("locals()['f'] = 1"))).toBe('outer().f().');
    expect(
      await fs(`
        def top():
            (f := 1)
            def outer():
                def f(): pass
                f()
      `),
    ).toEqual(['top().outer().f().']);
  });
});

/** A call of outer's `f` directly in a class body after `body`, and one in a method of the class. */
const direct = (head: string, body = 'pass'): string => `
        def outer():
            def f(): pass
            class ${head}:
                ${body}
                f()
                def m(self):
                    f()
      `;

/** A generic class whose base calls `f`, after `own` in the body of class `around`. */
const generic = (around: string, own: string): string => `
        def outer():
            def f(): pass
            class ${around}:
                ${own}
                class K[T](f()): pass
      `;

describe('class bodies (decision 491 a)', () => {
  it('are passed over from a method, a lambda or a comprehension; a call directly in one reads its own names first', async () => {
    expect(
      await rows(`
        def outer():
            def f(): pass
            class K:
                f()
                def f(self):
                    f()
                a = [f() for q in f()]
                b = lambda: f()
            class L:
                a = f()
                @f
                def m(self, x=f()):
                    f()
                class N:
                    f()
            class P():
                f()
      `),
    ).toEqual([
      'L4 f -',
      'L6 f outer().f().',
      'L7 f outer().f().',
      'L7 f -',
      'L8 f outer().f().',
      'L10 f outer().f().',
      'L11 f outer().f().',
      'L12 f outer().f().',
      'L13 f outer().f().',
      'L15 f outer().f().',
      'L17 f outer().f().',
    ]);
  });

  it('a call directly in the body of a class with a base or a keyword, or a dynamic body, gets none; code in its methods does', async () => {
    const all = await Promise.all(
      [
        direct('K(Base)'),
        direct('K(metaclass=M)'),
        direct('K(**kw)'),
        direct('K', 'exec(src)'),
        direct('K', 'eval(src)'),
        direct('K', "locals()['f'] = 1"),
        direct('K', 'vars().update(x)'),
        direct('K', 'vars(x)'),
      ].map(fs),
    );
    const refused = ['-', 'outer().f().'];
    expect(all).toEqual([
      ...Array.from({ length: 7 }, () => refused),
      ['outer().f().', 'outer().f().'],
    ]);
  });

  // Round two (test review, 4, 14, 17). Each row was also read off CPython 3.12 for the generic bases.
  it('a default, a decorator, a first iterable and a nested class’s base stand directly in the class that holds them', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            class K(Base):
                @f
                def m(self, x=f()): pass
                a = [f() for q in f()]
                b = lambda y=f(): f()
                class N(f()): pass
                class O:
                    f()
      `),
    ).toEqual(['-', '-', 'outer().f().', '-', '-', 'outer().f().', '-', 'outer().f().']);
  });

  it('only the innermost class body is read: a class around it is passed over', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            class L:
                def f(self): pass
                class N:
                    f()
      `),
    ).toEqual(['outer().f().']);
  });

  it('a generic class’s bases see the names of the class body that holds it, not of a class further out', async () => {
    expect(await fs(generic('A', 'def f(): return object'))).toEqual(['-']);
    expect(await fs(generic('A(Base)', 'pass'))).toEqual(['-']);
    expect(await fs(generic('A', 'exec(src)'))).toEqual(['-']);
    expect(await fs(generic('A', 'pass'))).toEqual(['outer().f().']);
    expect(
      await fs(`
        def outer():
            def f(): pass
            class A:
                f = 1
                class B:
                    class K[T](f()): pass
                def m(self):
                    class K[T](f()): pass
      `),
    ).toEqual(['outer().f().', 'outer().f().']);
  });

  // Sabotage gap.
  it('parentheses that hold only a comment are no base', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            class K(
                # no base
            ):
                f()
      `),
    ).toEqual(['outer().f().']);
  });
});

/** `text` between outer's def `f` and its call. */
const writer = (text: string): string => `
        def outer():
            def f(): pass
            ${text}
            f()
      `;

describe('global and nonlocal (decision 491 a, d)', () => {
  it('global sends the name to the module, for the scope and those inside it; nonlocal alone goes outward', async () => {
    expect(
      await rows(`
        def f(): pass
        def outer():
            def f(): pass
            def a():
                global f
                f()
                def b():
                    f()
            def c():
                nonlocal f
                f()
            f()
        def whole():
            global g
            def g(): pass
            g()
      `),
    ).toEqual(['L6 f -', 'L8 f -', 'L11 f outer().f().', 'L12 f outer().f().', 'L16 g -']);
  });

  it('a nested scope that binds the name through nonlocal is another binding of it', async () => {
    const all = await Promise.all(
      [
        writer('def w():\n                nonlocal f\n                f = 1'),
        writer('def w():\n                nonlocal f\n                def f(): pass'),
        writer('class W:\n                nonlocal f\n                f = 1'),
        writer(
          'def w():\n                def v():\n                    nonlocal f\n                    del f',
        ),
        // Reads only, and a nonlocal that stops at a nearer binding: outer's f keeps one binding.
        writer('def w():\n                nonlocal f\n                g = f'),
        writer(
          'def w():\n                f = 0\n                def v():\n                    nonlocal f\n                    f = 1',
        ),
      ].map(fs),
    );
    expect(all.map((r) => r.at(-1))).toEqual(['-', '-', '-', '-', 'outer().f().', 'outer().f().']);
  });

  // Round two (test review, 7 to 10).
  it('nonlocal skips a class body and goes on through another nonlocal; a declaration may stand in a block', async () => {
    const all = await Promise.all(
      [
        'class W:;;    f = 0;;    def m(self):;;        nonlocal f;;        f = 1',
        'def w():;;    nonlocal f;;    def v():;;        nonlocal f;;        f = 1',
        'def w():;;    if c:;;        nonlocal f;;    f = 1',
        // A global writer is no other binding of outer's f.
        'def w():;;    global f;;    f = 1',
      ].map(async (text) => lastF(beside(text))),
    );
    expect(all).toEqual(['-', '-', '-', 'outer().f().']);
  });

  it('a scope that declares the name nonlocal and defines it binds the outer one', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            def w():
                nonlocal f
                def f(): pass
                f()
            f()
      `),
    ).toEqual(['-', '-']);
  });

  it('a global declaration in a block, beside another name, and in a class body', async () => {
    expect(
      await rows(`
        def f(): pass
        def outer(c):
            def f(): pass
            def a():
                if c:
                    global f
                f()
            def b():
                global g, f
                f()
            class K:
                global f
                f()
                def m(self):
                    f()
            class N:
                nonlocal f
                f()
      `),
    ).toEqual(['L7 f -', 'L10 f -', 'L13 f -', 'L15 f outer().f().', 'L18 f outer().f().']);
  });
});

/** `def outer(): def f(): pass; <statement>; f()`, the statement's lines split at `;;`. */
const beside = (statement: string): string =>
  [
    'def outer():',
    '    def f(): pass',
    ...statement.split(';;').map((l) => `    ${l}`),
    '    f()',
  ].join('\n');

const lastF = async (program: string): Promise<string | undefined> => (await fs(program)).at(-1);

describe('another binding of the name in the deciding scope (decision 491 d)', () => {
  const REFUSED = [
    'f = 1',
    'f: int = 1',
    'f: int',
    'f += 1',
    'a = f = 1',
    '(a, [f, *b]) = x',
    'a, *f = x',
    'for f in x: pass',
    'for a, f in x: pass',
    'with x as f: pass',
    'with x as (a, f): pass',
    'try: pass;;except E as f: pass',
    'try: pass;;except* E as f: pass',
    'import f',
    'import f.g',
    'import g as f',
    'from g import f',
    'from g import h as f',
    'del f',
    'del a, f',
    '(f := 1)',
    'x[(f := 1)] = 2',
    '[(f := q) for q in x]',
    'if c:;;    f = 1',
    'class f: pass',
    'def f(): pass',
    'if c:;;    def f(): pass',
    'async def f(): pass',
    'type f = int',
    'match x:;;    case f: pass',
    'match x:;;    case [a, *f]: pass',
    'match x:;;    case {**f}: pass',
    'match x:;;    case K(a=f): pass',
    'match x:;;    case K() as f: pass',
    // A walrus in a nested def's or class's header binds in the scope that holds the statement.
    'def g(a=(f := 1)): pass',
    'def g(a: (f := 1)): pass',
    'def g() -> (f := 1): pass',
    'class g((f := K)): pass',
    '@(f := g);;def h(): pass',
    'lambda a=(f := 1): 0',
    // One of a nested scope's own does not, but refuses all the same: no walrus of the name at any depth.
    'lambda: (f := 1)',
    'def g(): (f := 1)',
  ];
  it.each(REFUSED)('%s: none', async (statement) => {
    expect(await lastF(beside(statement))).toBe('-');
  });

  const KEPT = [
    'x.f = 1',
    'f.x = 1',
    'f[0] = 1',
    'g(f=1)',
    'lambda f: 1',
    '[f for f in x]',
    'def g(f): pass',
    'def g(): f = 1',
    'import x.f',
    'import f as g',
    'from f import g',
    'from m import f as g',
    'for x.f in y: pass',
    'class g: f = 1',
    'match x:;;    case a.f: pass',
    'match x:;;    case K(f=1): pass',
    'return f',
  ];
  it.each(KEPT)('%s: not a binding, so the def links', async (statement) => {
    expect(await lastF(beside(statement))).toBe('outer().f().');
  });

  it.each(['f', 'f=1', 'f: int', 'f: int = 1', '*f', '**f', 'a, /, f', '*, f'])(
    'a parameter (%s): none',
    async (params) => {
      expect(await lastF(`def outer(${params}):\n    def f(): pass\n    f()`)).toBe('-');
    },
  );

  // Loop 15 item 4 (C1): an import that stands before the def binds the name first, so the def is what a
  // call after it reaches.
  it.each<readonly [string, string, readonly string[]]>([
    ['a call after both', 'from g import f;;def f(): pass;;f()', ['outer().f().']],
    ['two imports', 'import f;;from g import f;;def f(): pass;;f()', ['outer().f().']],
    [
      'an import in a branch',
      'try:;;    from g import f;;except E: pass;;def f(): pass;;f()',
      ['outer().f().'],
    ],
    [
      'a call from a def that stands after both, and from its own body',
      'from g import f;;def f():;;    f();;def h():;;    f()',
      ['outer().f().', 'outer().f().'],
    ],
    ['a call between them', 'from g import f;;f();;def f(): pass', ['-']],
    [
      'a def between them may run before the second or after it',
      'from g import f;;def h():;;    f();;def f(): pass',
      ['-'],
    ],
    ['a default of the def is read before it is bound', 'import f;;def f(a=f()): pass', ['-']],
    ['the def is in a branch', 'from g import f;;if c:;;    def f(): pass;;f()', ['-']],
    ['the import comes last', 'def f(): pass;;from g import f;;f()', ['-']],
    ['an import on either side', 'import f;;def f(): pass;;from g import f;;f()', ['-']],
    ['another binding too', 'from g import f;;def f(): pass;;f = 1;;f()', ['-']],
    ['another binding first', 'f = 1;;from g import f;;def f(): pass;;f()', ['-']],
  ])('an import before the def: %s', async (_, body, expected) => {
    const lines = body.split(';;').map((line) => `    ${line}`);
    expect(await fs(['def outer(c):', ...lines].join('\n'))).toEqual(expected);
  });

  it('the other binding counts wherever it stands: after the call, and for a call from a nested def', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            def g():
                f()
            f()
            f = 1
      `),
    ).toEqual(['-', '-']);
  });

  it('a nested class, an assigned lambda and an import are no def', async () => {
    expect(
      await rows(`
        def outer():
            class K: pass
            f = lambda: 1
            from m import g
            def q():
                K(), f(), g()
      `),
    ).toEqual(['L6 K -', 'L6 f -', 'L6 g -']);
  });
});

describe('names the rule cannot read (decision 491, the source settles nothing)', () => {
  it('`_X__y` anywhere, and a name that starts with `__` inside a class; a single underscore and a `__y` outside a class link', async () => {
    expect(
      await rows(`
        class C:
            def m(self):
                def __h(): pass
                def _C__k(): pass
                def _p(): pass
                def __d__(): pass
                def _e__(): pass
                __h(), _C__k(), _p(), __d__(), _e__()
        def outer():
            def __h(): pass
            def _C__k(): pass
            __h(), _C__k()
            class K:
                __h()
                def m(self):
                    __h()
            class G[T](__h()): pass
      `),
    ).toEqual([
      'L8 __h -',
      'L8 _C__k -',
      'L8 _p C#m()._p().',
      'L8 __d__ -',
      'L8 _e__ C#m()._e__().',
      'L12 __h outer().__h().',
      'L12 _C__k -',
      'L14 __h -',
      'L16 __h -',
      'L17 __h -',
    ]);
  });

  it('a type parameter around the call, and a type alias', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            def g[f]():
                f()
            class K[f](f()):
                def m(self):
                    f()
            class L[T](f()):
                def m(self):
                    f()
            f()
        def generic[f]():
            def f(): pass
            f()
      `),
    ).toEqual(['-', '-', '-', 'outer().f().', 'outer().f().', 'outer().f().', '-']);
    expect(await fs(beside('type A = f()'))).toEqual(['-', 'outer().f().']);
    // A generic def's annotations are read in its type parameters' scope; its default is refused too.
    expect(
      await rows(`
        def outer():
            def T(): pass
            def g[T](x: T(), y=T()) -> T(): pass
            def h[U](x: T(), y=T()) -> T(): pass
            T()
      `),
    ).toEqual([
      'L3 T -',
      'L3 T -',
      'L3 T -',
      'L4 T outer().T().',
      'L4 T outer().T().',
      'L4 T outer().T().',
      'L5 T outer().T().',
    ]);
  });

  it('a syntax error anywhere in the file: none', async () => {
    const source = beside('pass');
    expect(await lastF(source)).toBe('outer().f().');
    expect(await lastF(`${source}\ndef broken(:\n    pass`)).toBe('-');
  });

  it('two definitions of the enclosing function share the SYMBOL: none, and the others still link', async () => {
    expect(
      await rows(`
        if c:
            def outer():
                def f(): pass
                f()
        else:
            def outer():
                def f(): pass
                def g(): pass
                f(), g()
      `),
    ).toEqual(['L4 f -', 'L9 f -', 'L9 g outer().g().']);
  });

  // Round two (test review, 13, 18, and its two specification gaps; each wrong edge checked on CPython).
  it('a type parameter of every form', async () => {
    expect(
      await fs(`
        def outer():
            def f(): pass
            def g[*f]():
                f()
            def h[**f]():
                f()
            def i[f: int]():
                f()
      `),
    ).toEqual(['-', '-', '-']);
  });

  it('`_K__h`, which a `nonlocal __h` in class K rebinds, and `__class__` in a method', async () => {
    expect(
      await rows(`
        def outer():
            def _K__h(): pass
            def __class__(): pass
            def __h(): pass
            def a__b(): pass
            class K:
                def m(self):
                    nonlocal __h
                    __h = 1
                    __class__(), a__b()
            _K__h(), __class__(), __h()
            class G(__h()): pass
      `),
    ).toEqual([
      'L10 __class__ -',
      'L10 a__b outer().a__b().',
      'L11 _K__h -',
      'L11 __class__ outer().__class__().',
      'L11 __h -',
      'L12 __h -',
    ]);
    expect(
      await rows(`
        def outer():
            def __h(): pass
            class G(__h()): pass
      `),
    ).toEqual(['L3 __h outer().__h().']);
  });

  // After the implementation's review: CPython compiles a generic class's bounds with its private name.
  it('a private name in the bound of a class’s type parameter is mangled; in a def’s it is not', async () => {
    expect(
      await rows(`
        def outer():
            def __h(): pass
            def f(): pass
            class K[T: __h()]: pass
            class L[T: f()]: pass
            def g[T: __h()](): pass
      `),
    ).toEqual(['L4 __h -', 'L5 f outer().f().', 'L6 __h outer().__h().']);
  });
});

/** The carrier of `f`'s last call, `f` decorated by `@d` and one more line of context each. */
const decorated = (context: { module?: string; body?: string; params?: string; line?: string }) =>
  [
    ...(context.module ?? 'from m import d').split(';;'),
    `def outer(${context.params ?? ''}):`,
    ...(context.body ?? 'pass').split(';;').map((l) => `    ${l}`),
    `    ${context.line ?? '@d'}`,
    '    def f(): pass',
    '    f()',
  ].join('\n');

/** A def decorated by `@d` in a function that `head` holds, after `binding`. */
const around = (head: string, binding: string): string => `
        from m import d
        ${head}
            ${binding}
            def outer(self):
                @d
                def f(): pass
                f()
      `;

describe('localFunctionDecorators (decision 491 c)', () => {
  it('every decorator in source order, its dotted name and whether it is a call; none on an undecorated def', async () => {
    expect(
      await rows(`
        import functools
        from contextlib import contextmanager as cm
        from wraps import other
        def outer():
            @cm
            def a(): pass
            @functools.cache
            @functools.lru_cache(maxsize=1)
            @other.deep.name
            async def b(): pass
            @staticmethod
            @unknown()
            def c(): pass
            def d(): pass
            if x:
                @cm
                def e(): pass
            a(), b(), c(), d(), e()
      `),
    ).toEqual([
      'L5 cm -',
      'L11 staticmethod -',
      'L12 unknown -',
      'L16 cm -',
      'L18 a outer().a(). @cm',
      'L18 b outer().b(). @functools.cache @functools.lru_cache() @other.deep.name',
      'L18 c outer().c(). @staticmethod @unknown()',
      'L18 d outer().d().',
      'L18 e outer().e(). @cm',
    ]);
  });

  it.each([
    ['an expression that is no dotted name', { line: '@d[0]' }],
    ['an attribute of a call', { line: '@d().x' }],
    ['a name the function imports', { body: 'from m import d' }],
    ['a name the function assigns', { body: 'd = 1' }],
    ['a parameter', { params: 'd' }],
    ['a def of the function', { body: 'def d(g): return g' }],
    ['a module-level def', { module: 'def d(g): return g' }],
    ['a module-level assignment', { module: 'd = 1' }],
    ['an import and an assignment', { module: 'from m import d;;d = 1' }],
    ['two imports', { module: 'from m import d;;from n import d' }],
    [
      'an import in a try and its fallback',
      { module: 'try:;;    from m import d;;except ImportError:;;    from n import d' },
    ],
    ['a global write', { module: 'from m import d;;def w():;;    global d;;    d = 1' }],
    [
      'a class body that writes it as a global',
      { module: 'from m import d;;class W:;;    global d;;    d = 1' },
    ],
  ])('%s: no carrier', async (_name, context) => {
    expect(await lastF(decorated(context))).toBe('-');
  });

  it.each([
    ['one import', {}, '@d'],
    ['one import under an if', { module: 'if c:;;    from m import d' }, '@d'],
    ['bound nowhere (a builtin, or a wildcard import)', { module: 'from m import *' }, '@d'],
    [
      'a global that is only read',
      { module: 'from m import d;;def w():;;    global d;;    d()' },
      '@d',
    ],
    ['an argument bound in the function', { body: 'n = 1', line: '@d(n)' }, '@d()'],
    ['an import of the def’s own name before it', { body: 'from g import f' }, '@d'],
  ])('%s: carried', async (_name, context, shown) => {
    expect(await lastF(decorated(context))).toBe(`outer().f(). ${shown}`);
  });

  it('an enclosing function’s own binding of the decorator’s name refuses; a class body’s is passed over', async () => {
    expect(await lastF(around('def top():', 'd = 1'))).toBe('-');
    expect(await lastF(around('class K:', 'd = 1'))).toBe('K#outer().f(). @d');
  });

  it('a mangled decorator name inside a class refuses', async () => {
    expect(
      await fs(`
        from m import __d
        class K:
            def m(self):
                @__d
                def f(): pass
                f()
      `),
    ).toEqual(['-']);
  });

  // Round two (test review, 2, 3, 11, 12, 15).
  it.each([
    [
      'a dotted name whose first part is a parameter',
      { module: 'import d', params: 'd', line: '@d.x' },
    ],
    [
      'a dotted name whose first part is assigned',
      { module: 'import d', body: 'd = 1', line: '@d.x' },
    ],
    ['a called dotted name the module rebinds', { module: 'import d;;d = 1', line: '@d.x()' }],
    [
      'the second of two is local',
      { module: 'from m import d, e', body: 'e = 1', line: '@d\n    @e' },
    ],
    [
      'the first of two is local',
      { module: 'from m import d, e', body: 'e = 1', line: '@e\n    @d' },
    ],
    ['the second of two is no dotted name', { line: '@d\n    @d[0]' }],
    ['the first of two is no dotted name', { line: '@d[0]\n    @d' }],
    ['a module-level for', { module: 'from m import d;;for d in x: pass' }],
    ['a module-level with', { module: 'from m import d;;with x as d: pass' }],
    ['a module-level walrus', { module: 'from m import d;;if (d := x): pass' }],
    [
      'a walrus in a module-level comprehension',
      { module: 'from m import d;;[(d := q) for q in x]' },
    ],
    [
      'a walrus in a def’s header at module level',
      { module: 'from m import d;;def g(a=(d := 1)): pass' },
    ],
    ['a walrus in a nested def’s header', { body: 'def g(a=(d := 1)): pass' }],
    ['a module-level del', { module: 'from m import d;;del d' }],
    ['a module-level class', { module: 'from m import d;;class d: pass' }],
    [
      'a global write in a method',
      { module: 'from m import d;;class W:;;    def w(self):;;        global d;;        d = 1' },
    ],
    ['a global import', { module: 'from m import d;;def w():;;    global d;;    from n import d' }],
    ['a global write in the function itself', { body: 'global d;;d = 1' }],
    ['a `_X__y` name', { module: 'from m import _K__d', line: '@_K__d' }],
  ])('%s: no carrier', async (_name, context) => {
    expect(await lastF(decorated(context))).toBe('-');
  });

  it('a type parameter of the function refuses; the function’s own unwritten global does not', async () => {
    expect(
      await lastF('from m import d\ndef outer[d]():\n    @d\n    def f(): pass\n    f()'),
    ).toBe('-');
    expect(await lastF(decorated({ body: 'global d' }))).toBe('outer().f(). @d');
  });

  // Sabotage gaps.
  it('a global declaration takes the decorator’s name past an enclosing function’s own', async () => {
    expect(
      await fs(`
        from m import d
        def top():
            d = 1
            def outer():
                global d
                @d
                def f(): pass
                f()
      `),
    ).toEqual(['top().outer().f(). @d']);
  });

  it('an undecorated def’s site has no localFunctionDecorators key', async () => {
    const keys = await extract(beside('pass'), (file) =>
      file.refSites.filter((r) => r.localFunction !== undefined).map((r) => Object.keys(r)),
    );
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain('localFunctionDecorators');
  });
});

describe('pythonLocalFunctionsOf on planted sites', () => {
  const SOURCE = 'def outer():\n    def f(): pass\n    f()';
  const planted = async (
    change: (site: RefSite) => RefSite,
    keep: { readonly defines?: boolean; readonly methods?: boolean } = {},
  ): Promise<readonly [string | undefined, boolean]> =>
    extract(SOURCE, (file, root) => {
      const { localFunction: _f, ...bare } =
        file.refSites.find(isListed) ??
        ((): never => {
          throw new Error('no site');
        })();
      const sites = [change(bare)];
      const out = pythonLocalFunctionsOf(
        root,
        keep.methods === false ? file.nodes.filter((n) => n.label !== 'METHOD') : file.nodes,
        keep.defines === false ? file.edges.filter((e) => e.type !== 'DEFINES') : file.edges,
        sites,
      );
      return [out[0]?.localFunction, out === sites] as const;
    });

  it('a candidate gets the field in a new array; every gate left out gives the same array back', async () => {
    const none = [undefined, true];
    expect(await planted((s) => s)).toEqual(['`m.py`/outer().f().', false]);
    expect(
      await Promise.all([
        planted(({ boundLocally: _b, ...s }) => s),
        planted((s) => ({ ...s, kind: 'base' })),
        planted((s) => ({ ...s, computedReceiver: true })),
        planted((s) => ({ ...s, nameParts: ['f', 'g'] })),
        planted((s) => ({ ...s, nameParts: ['g'] })),
        planted((s) => ({ ...s, position: { row: 2, column: 5 } })),
        planted((s) => s, { methods: false }),
        planted((s) => s, { defines: false }),
      ]),
    ).toEqual([none, none, none, none, none, none, none, none]);
  });

  it('keeps the order and every other site by identity', async () => {
    await extract(`${SOURCE}\n    g(f())`, (file, root) => {
      const bare = file.refSites.map(({ localFunction: _f, ...s }): RefSite => s);
      const out = pythonLocalFunctionsOf(root, file.nodes, file.edges, bare);
      expect(out.map((s) => s.id)).toEqual(bare.map((s) => s.id));
      expect(out.map((s, i) => s === bare[i])).toEqual(
        bare.map((s) => !(s.nameParts.length === 1 && s.nameParts[0] === 'f')),
      );
    });
  });

  // Sabotage gap.
  it('a position inside the name, not at its start, is no token', async () => {
    await extract('def outer():\n    def ff(): pass\n    ff()', (file, root) => {
      const at = (column: number): (string | undefined)[] =>
        pythonLocalFunctionsOf(
          root,
          file.nodes,
          file.edges,
          file.refSites.map(({ localFunction: _f, ...s }): RefSite => ({
            ...s,
            position: { row: 2, column },
          })),
        ).map((s) => s.localFunction);
      expect([at(4), at(5)]).toEqual([['`m.py`/outer().ff().'], [undefined]]);
    });
  });
});
