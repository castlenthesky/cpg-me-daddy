// Pass B's precision marks (U6c.2c, BMO-146) on real trees (the pinned wasm grammar) through
// createExtractor: `computedReceiver` (controller decision 147a), `boundLocally` (147b) and the I11
// CALLS a locally bound name no longer gets (decision 150). Expected values come from Python's
// scoping rules (the language reference §4.2.2, "Resolution of names": a name bound anywhere in a
// function block is local to the whole block unless declared global or nonlocal; a class block is
// not an enclosing scope for its methods; a comprehension's targets bind only inside it and its
// first iterable is evaluated outside; a walrus binds the enclosing function, PEP 572), from
// decision 147's text, and from its two examples (asyncio/events.py:813, copy.py:196), never from
// running the code. Each clause was checked against CPython 3.12's symtable (design notes).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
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

async function extractOk(source: string): Promise<ExtractedFile> {
  const path = 'main.py';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: 'ab'.repeat(32),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const bySource = (a: RefSite, b: RefSite) =>
  a.position.row - b.position.row || a.position.column - b.position.column;

/**
 * Every `call` site whose last name part is `name`, in source order, as one token each: `L` for
 * `boundLocally`, `C` for `computedReceiver`, `r` when the CALL has a receiver site, `+` when the
 * CALL has a CALLS edge, and that edge's target is `main.py`'s top-level `name` (anything else is
 * `?`); `-` when none of these hold.
 */
function marks(file: ExtractedFile, name: string): string {
  const own = `\`main.py\`/${name}().`;
  return file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === name)
    .toSorted(bySource)
    .map((site) => {
      const calls = file.edges.filter((e) => e.type === 'CALLS' && e.from.key === site.nodeId);
      const receiver = file.refSites.some((s) => s.id === `${site.nodeId}#recv`);
      const token = [
        site.boundLocally === true ? 'L' : '',
        site.computedReceiver === true ? 'C' : '',
        receiver ? 'r' : '',
        calls.length === 0 ? '' : calls.every((e) => e.to.key === own) ? '+' : '?',
      ].join('');
      return token === '' ? '-' : token;
    })
    .join(' ');
}

/** `what | source (\n for a newline) | marks`, one row per line; `|` never appears in a source. */
function rows(text: string): (readonly [string, string, string])[] {
  return text
    .trim()
    .split('\n')
    .map((line) => {
      const [what = '', source = '', expected = ''] = line.split('|').map((c) => c.trim());
      return [what, source.replaceAll('\\n', '\n'), expected] as const;
    });
}

// Every source follows `def g(): pass` (row 0), so a bare `g()` that is NOT bound locally keeps the
// I11 CALLS to `main.py`/g(). (`+`), and one that is bound locally is marked and has no CALLS (`L`).
const BOUND = rows(String.raw`
a parameter                                      | def f(g):\n    g()
a parameter whose default is the outer name      | def f(x, memo, g=g):\n    g(x, memo)
a typed parameter                                | def f(g: int):\n    g()
a typed parameter with a default                 | def f(g: int = 1):\n    g()
a star parameter                                 | def f(*g):\n    g()
a double-star parameter                          | def f(**g):\n    g()
a keyword-only parameter                         | def f(a, *, g):\n    g()
a positional-only parameter                      | def f(g, /):\n    g()
a method's parameter                             | class K:\n    def f(self, g):\n        g()
an assignment                                    | def f():\n    g = 1\n    g()
an assignment after the use                      | def f():\n    g()\n    g = 1
a chained assignment                             | def f():\n    a = g = 1\n    g()
a tuple unpacking                                | def f(x):\n    a, g = x\n    g()
a nested unpacking with a star                   | def f(x):\n    a, (b, *g) = x\n    g()
a list unpacking                                 | def f(x):\n    [a, g] = x\n    g()
a starred target first                           | def f(x):\n    *g, a = x\n    g()
an augmented assignment                          | def f():\n    g += 1\n    g()
an annotated assignment                          | def f():\n    g: int = 1\n    g()
a bare annotation                                | def f():\n    g: int\n    g()
a for target                                     | def f(x):\n    for g in x:\n        pass\n    g()
a for tuple target                               | def f(x):\n    for a, g in x:\n        g()
an async for target                              | async def f(x):\n    async for g in x:\n        g()
a with target                                    | def f(x):\n    with x as g:\n        g()
a with tuple target                              | def f(x):\n    with x as (a, g):\n        g()
the second with item                             | def f(x, y):\n    with x as a, y as g:\n        g()
an async with target                             | async def f(x):\n    async with x as g:\n        g()
an except target                                 | def f():\n    try:\n        pass\n    except E as g:\n        g()
an except-star target                            | def f():\n    try:\n        pass\n    except* E as g:\n        g()
a walrus                                         | def f(h):\n    if (g := h):\n        g()
a walrus inside a comprehension binds the function | def f(x):\n    [(g := y) for y in x]\n    g()
a del                                            | def f():\n    del g\n    g()
a del of several targets                         | def f(a):\n    del a, g\n    g()
a nested def                                     | def f():\n    def g():\n        pass\n    g()
a decorated nested def                           | def f(d):\n    @d\n    def g():\n        pass\n    g()
an async nested def                              | def f():\n    async def g():\n        pass\n    g()
a nested class                                   | def f():\n    class g:\n        pass\n    g()
a binding inside an if                           | def f(c):\n    if c:\n        g = 1\n    g()
a binding inside a while's else                  | def f(c):\n    while c:\n        pass\n    else:\n        g = 1\n    g()
a binding inside a try's finally                 | def f():\n    try:\n        pass\n    finally:\n        g = 1\n    g()
a lambda's parameter at module level             | h = lambda g: g()
a lambda's parameter with a default              | h = lambda g=1: g()
a lambda's star parameter                        | h = lambda *g: g()
a lambda in a function sees the function's name  | def f(g):\n    h = lambda: g()
a lambda's walrus binds the lambda               | h = lambda x: (g := x) and g()
a class-level lambda's parameter                 | class K:\n    h = staticmethod(lambda g: g())
a comprehension's target inside it               | [g() for g in x]
a comprehension's target inside a function       | def f(x):\n    return [g() for g in x]
a comprehension's target in its condition        | [y for g in x if g()]
a comprehension's target in a later iterable     | [y for g in x for y in g()]
a set comprehension's target                     | {g() for g in x}
a dict comprehension's target                    | {k: g() for k, g in x}
a generator expression's target                  | sum(g() for g in x)
an inner comprehension's target                  | [[g() for g in y] for y in x]
an outer comprehension's target in an inner one  | [[g() for y in x] for g in z]
a second for clause's target                     | [g() for y in x for g in y]
a target's subscript in the first for clause     | [y for g, a[g()] in x]
a decorated function's parameter                 | @d\ndef f(g):\n    g()
a decorated method's parameter                   | class K:\n    @staticmethod\n    def f(g):\n        g()
a binding inside a for body                      | def f(x):\n    for a in x:\n        g = a\n    g()
a binding inside an except handler               | def f():\n    try:\n        pass\n    except E:\n        g = 1\n    g()
a binding inside an except-as handler            | def f():\n    try:\n        pass\n    except E as e:\n        g = e\n    g()
a binding inside a with body                     | def f(x):\n    with x:\n        g = 1\n    g()
a walrus in a lambda's default binds the function | def f():\n    h = lambda x=(g := 1): x\n    g()
a comprehension's own walrus binds the function  | def f(x):\n    return [(g := y) and g() for y in x]
a walrus in a subscript target                   | def f(a):\n    a[(g := 0)] = 1\n    g()
a walrus in an augmented assignment's value      | def f(a):\n    a += (g := 1)\n    g()
a with list target with a star                   | def f(x):\n    with x as [a, *g]:\n        g()
a del of a parenthesised name                    | def f():\n    del (g)\n    g()
`);

const NOT_BOUND = rows(String.raw`
a module-level call                              | g()
an attribute target binds nothing                | def f(self):\n    self.g = 1\n    g()
a subscript target binds nothing                 | def f(x):\n    x[0] = 1\n    g()
a with attribute target binds nothing            | def f(self, x):\n    with x as self.g:\n        g()
a global name                                    | def f():\n    global g\n    g = 1\n    g()
a nonlocal name                                  | def f():\n    nonlocal g\n    g = 1\n    g()
a class body is not its methods' scope           | class K:\n    g = 1\n    def f(self):\n        g()
a nested def's own binding stays in it           | def f():\n    def h():\n        g = 1\n    g()
a nested class's own binding stays in it         | def f():\n    class H:\n        g = 1\n    g()
a lambda's parameter stays in the lambda         | def f():\n    h = lambda g: 1\n    g()
a lambda's walrus stays in the lambda            | def f():\n    h = lambda: (g := 1)\n    g()
a lambda's default is evaluated outside          | def f():\n    h = lambda x=g(): x
a comprehension's target stays in it             | def f(x):\n    [0 for g in x]\n    g()
the first iterable is evaluated outside          | [y for y in g()]
even when the target has the same name           | def f():\n    return [g for g in g()]
a decorator is evaluated outside the function    | @g\ndef f(g):\n    pass
another function's parameter                     | def h(g):\n    pass\ndef f():\n    g()
a lambda's default naming its own parameter      | h = lambda g=g(): 1
a subscript target on the name binds nothing     | def f():\n    g[0] = 1\n    g()
an attribute target on the name binds nothing    | def f():\n    g.x = 1\n    g()
a with target on the name's attribute            | def f(x):\n    with x as g.y:\n        g()
a del of the name's attribute binds nothing      | def f():\n    del g.x\n    g()
a del of the name's subscript binds nothing      | def f():\n    del g[0]\n    g()
a global statement of several names              | def f():\n    global a, g\n    g = 1\n    g()
a nonlocal statement of several names            | def f():\n    nonlocal a, g\n    g = 1\n    g()
`);

describe('boundLocally: a bare name bound in an enclosing function scope (decision 147b)', () => {
  it.each(BOUND)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('L');
  });

  it.each(NOT_BOUND)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('+');
  });

  it('the tables hold every row they were written with', () => {
    // Sprint 61 moved 'a class-body call is not in a function scope' to CLASS_BOUND (decision 154(3)).
    expect([BOUND.length, NOT_BOUND.length]).toEqual([68, 25]);
  });

  it('marks each call by its own place: before a comprehension and inside it', async () => {
    const file = await extractOk(
      'def g(): pass\ndef f(x):\n    g()\n    [g() for g in x]\n    return g()\n',
    );
    expect(marks(file, 'g')).toBe('+ L +');
  });

  it("marks a call in a lambda by the lambda's frame and then the function's", async () => {
    const file = await extractOk(
      'def g(): pass\ndef f(g):\n    h = lambda g: g()\n    k = lambda: g()\n    m = lambda: 1\n',
    );
    expect(marks(file, 'g')).toBe('L L');
  });

  // Post-implementation (sabotage gaps, after ba06ecd): a lambda with no parameters still opens a
  // frame, and a binding inside an ERROR region is never counted (decision 95: ERROR is not read).
  it("a parameterless lambda's walrus binds the lambda", async () => {
    const file = await extractOk('def g(): pass\nh = lambda: (g := 1) and g()\n');
    expect(marks(file, 'g')).toBe('L');
  });

  it('a walrus inside an ERROR region binds nothing', async () => {
    // `x = (g := 1))`: the grammar's recovery wraps the walrus in an ERROR and reads the next
    // line's g() as the assignment's right side, so only the ERROR can bind g here.
    const file = await extractOk('def g(): pass\ndef f():\n    x = (g := 1))\n    g()\n');
    expect(marks(file, 'g')).toBe('+');
  });

  it('an import and another binding in one function: marked', async () => {
    const file = await extractOk(
      'def g(): pass\ndef f(w):\n    from m import g\n    g = w(g)\n    g()\n',
    );
    // w(g) calls w; the one call of g is the last line's.
    expect(marks(file, 'g')).toBe('L');
  });

  it("a lambda's parameter shadows the METHOD's import: marked", async () => {
    const file = await extractOk(
      'def g(): pass\ndef f():\n    from m import g\n    h = lambda g: g()\n',
    );
    expect(marks(file, 'g')).toBe('L');
  });

  // Reworked for decision 278 (sprint 89d): 147b still marks only bare names; the dotted-site rule
  // now marks a receiver call whose first name part is a parameter, and its receiver sites stay.
  it('a receiver call on a local name has receiver sites; the dotted-site rule marks it (decision 278)', async () => {
    const file = await extractOk('def g(): pass\ndef f(g):\n    g.g()\n');
    expect(marks(file, 'g')).toBe('Lr');
  });

  it("copy.py:196's shape: both locally bound calls marked, neither gets CALLS", async () => {
    const file = await extractOk(
      [
        'def deepcopy(x, memo=None):',
        '    return x',
        'def append(x):',
        '    return x',
        'def _deepcopy_list(x, memo, deepcopy=deepcopy):',
        '    y = []',
        '    append = y.append',
        '    for a in x:',
        '        append(deepcopy(a, memo))',
        '    return y',
        '',
      ].join('\n'),
    );
    expect([marks(file, 'append'), marks(file, 'deepcopy')]).toEqual(['L', 'L']);
    expect(file.edges.filter((e) => e.type === 'CALLS')).toEqual([]);
  });

  it('a locally bound builtin name gets no external CALLS and mints no builtin SYMBOL', async () => {
    const file = await extractOk('def f(x, len=len):\n    return len(x)\n');
    const site = file.refSites.find((s) => s.kind === 'call' && s.nameParts[0] === 'len');
    expect([site?.boundLocally, file.edges.filter((e) => e.type === 'CALLS')]).toEqual([true, []]);
    expect(file.symbols.map((s) => s.fqn)).not.toContain('site:python-stdlib`len().');
  });

  it('the same builtin name not bound locally keeps its external CALLS', async () => {
    const file = await extractOk('def f(x):\n    return len(x)\n');
    const calls = file.edges.filter((e) => e.type === 'CALLS');
    expect(calls.map((e) => `${e.to.key} ${String(e.properties['status'])}`)).toEqual([
      'site:python-stdlib`len(). external',
    ]);
  });
});

// Controller decision 154 (sprint 61, U6c.2d): match captures, PEP 695 type parameters and `type`
// aliases join 147b's bindings, and a class body's bindings count for names used later in that same
// body (from its next statement on), never in its methods, lambdas or comprehensions (the language
// reference §4.2.2: a class block's names are not visible to the code blocks nested in it; PEP 695:
// type parameters live in an annotation scope around the def or class, visible to its body and its
// methods; PEP 634: a capture pattern binds its name). Every source follows `def g(): pass` (row 0).
const BOUND_154 = rows(String.raw`
a match capture                                  | def f(p):\n    match p:\n        case g:\n            pass\n    g()
a capture in a sequence                          | def f(p):\n    match p:\n        case [a, g]:\n            pass\n    g()
a capture in a tuple pattern (post-impl, sab #14) | def f(p):\n    match p:\n        case (a, g):\n            pass\n    g()
a star capture                                   | def f(p):\n    match p:\n        case [a, *g]:\n            pass\n    g()
a leading star capture (round two r2-4)          | def f(p):\n    match p:\n        case [*g, a]:\n            pass\n    g()
a middle star capture (round two r2-4)           | def f(p):\n    match p:\n        case [a, *g, b]:\n            pass\n    g()
a mapping value capture                          | def f(p):\n    match p:\n        case {"k": g}:\n            pass\n    g()
a double-star capture                            | def f(p):\n    match p:\n        case {"k": 1, **g}:\n            pass\n    g()
a keyword capture                                | def f(p):\n    match p:\n        case K(x=g):\n            pass\n    g()
a positional class-pattern capture               | def f(p):\n    match p:\n        case K(1, g):\n            pass\n    g()
an as capture                                    | def f(p):\n    match p:\n        case [1] as g:\n            pass\n    g()
a capture inside an as pattern (round two r2-2)  | def f(p):\n    match p:\n        case [g] as other:\n            pass\n    g()
a capture nested in a keyword pattern            | def f(p):\n    match p:\n        case K(x=[a, g]):\n            pass\n    g()
a capture used in its own guard                  | def f(p):\n    match p:\n        case g if g():\n            pass
a capture in a mapping inside a sequence         | def f(p):\n    match p:\n        case [{"k": g}]:\n            pass\n    g()
a capture in a later case                        | def f(p):\n    match p:\n        case 1:\n            pass\n        case g:\n            pass\n    g()
a def's type parameter                           | def f[g]():\n    g()
a bounded type parameter                         | def f[g: int]():\n    g()
a constrained type parameter                     | def f[g: (int, str)]():\n    g()
a TypeVarTuple                                   | def f[*g]():\n    g()
a ParamSpec                                      | def f[**g]():\n    g()
a later type parameter                           | def f[T, g]():\n    g()
a method's type parameter                        | class K:\n    def f[g](self):\n        g()
a lambda in a generic def sees its parameter     | def f[g]():\n    h = lambda: g()
a class's type parameter in its body             | class K[g]:\n    g()
a class's type parameter in its method           | class K[g]:\n    def f(self):\n        g()
a class's type parameter in a nested class body  | class K[g]:\n    class J:\n        g()
a class's type parameter in a nested method      | class K[g]:\n    class J:\n        def f(self):\n            g()
a class's type parameter in a class-level lambda | class K[g]:\n    h = lambda: g()
a class's type parameter in a comprehension      | class K[g]:\n    xs = [g() for y in z]
a class's star type parameter                    | class K[*g]:\n    g()
a decorated generic class's type parameter       | @d\nclass K[g]:\n    g()
a type alias in a def                            | def f():\n    type g = int\n    g()
a generic type alias in a def                    | def f():\n    type g[T] = list[T]\n    g()
a type alias after the use in a def              | def f():\n    g()\n    type g = int
a class body's earlier binding (was NOT_BOUND)   | class K:\n    g = 1\n    g()
an earlier class-level def                       | class K:\n    def g(self):\n        pass\n    g()
an earlier class-level def used as a decorator   | class K:\n    def g(f):\n        return f\n    @g\n    def m(self):\n        pass
an earlier nested class                          | class K:\n    class g:\n        pass\n    g()
an earlier class-level tuple target              | class K:\n    a, g = x\n    g()
a class-level for target in the for body         | class K:\n    for g in x:\n        g()
a class-level for's own iterable (round two r2-6) | class K:\n    for g in g():\n        pass
a class-level with target                        | class K:\n    with x as g:\n        g()
a class-level except target                      | class K:\n    try:\n        pass\n    except E as g:\n        g()
an earlier binding in a class-level if           | class K:\n    if c:\n        g = 1\n    g()
an earlier class-level match capture             | class K:\n    match p:\n        case g:\n            pass\n    g()
an earlier class-level type alias                | class K:\n    type g = int\n    g()
an earlier class-level walrus                    | class K:\n    (g := 1)\n    g()
an earlier class-level del                       | class K:\n    del g\n    g()
a class-level MEMBER initializer                 | class K:\n    g = 1\n    x = g()
a class-level comprehension's first iterable     | class K:\n    g = 1\n    xs = [y for y in g()]
a class-level lambda's default                   | class K:\n    g = 1\n    h = lambda x=g(): x
a class-level import and an assignment           | class K:\n    from m import g\n    g = w(g)\n    g()
a nested class's own earlier binding             | class K:\n    class J:\n        g = 1\n        g()
`);

const NOT_BOUND_154 = rows(String.raw`
a value pattern binds nothing                    | def f(p):\n    match p:\n        case g.x:\n            pass\n    g()
a class pattern's class binds nothing            | def f(p):\n    match p:\n        case g():\n            pass\n    g()
a keyword pattern's keyword binds nothing        | def f(p):\n    match p:\n        case K(g=0):\n            pass\n    g()
a mapping key binds nothing                      | def f(p):\n    match p:\n        case {"g": 1}:\n            pass\n    g()
the wildcard binds nothing                       | def f(p):\n    match p:\n        case [_, *_]:\n            pass\n    g()
another def's capture                            | def h(p):\n    match p:\n        case g:\n            pass\ndef f():\n    g()
another def's type parameter                     | def h[g]():\n    pass\ndef f():\n    g()
a def's type parameter after the def             | def f[g]():\n    pass\ng()
a class's type parameter after the class         | class K[g]:\n    pass\ng()
a generic class's decorator                      | @g\nclass K[g]:\n    pass
a use before the class-level binding             | class K:\n    g()\n    g = 1
the binding's own statement                      | class K:\n    g = g()
a decorator of the def it names                  | class K:\n    @g\n    def g(self):\n        pass
a class-level lambda's body                      | class K:\n    g = 1\n    h = lambda: g()
a class-level comprehension's body               | class K:\n    g = 1\n    xs = [g() for y in z]
an outer class body in a nested class            | class K:\n    g = 1\n    class J:\n        g()
a nested class body in its own method            | class K:\n    class J:\n        g = 1\n        def f(self):\n            g()
a class body after the class                     | class K:\n    g = 1\ng()
a class's body in its decorator                  | @g\nclass K:\n    g = 1
`);

// `g` is a def of the module in every row, and `f` or `K` imports the name again. `-`: Python calls the
// import, so there is no CALLS edge to the module's def; the import keeps its own binding (decisions
// 129/133), so there is no boundLocally mark either. `+`: Python's class scope does not give the import to
// that place (before the import runs, in a method, in a comprehension's body), so the def is called.
const IMPORTED_AGAIN = rows(String.raw`
a from-import in a function                      | def f():\n    from m import g\n    g()                                    | -
an import in a function                          | def f():\n    import g\n    g()                                           | -
an aliased import in a function                  | def f():\n    import m as g\n    g()                                      | -
a global import in a function                    | def f():\n    global g\n    import g\n    g()                            | -
a class-level import                             | class K:\n    from m import g\n    g()                                    | -
a call before the class-level import             | class K:\n    g()\n    from m import g                                    | +
a method of the class that imports it            | class K:\n    from m import g\n    def f(self):\n        g()             | +
a comprehension's body in that class             | class K:\n    from m import g\n    xs = [g() for y in z]                  | +
`);

describe("a call of a name imported again has no edge to the module's def (loop 15 decision 699)", () => {
  it.each(IMPORTED_AGAIN)('%s', async (_what, source, expected) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe(expected);
  });

  it('the table holds every row it was written with', () => {
    expect(IMPORTED_AGAIN.length).toBe(8);
  });
});

// `g` is a def of the module in every row, bound again before the call by something that is not a def: Python
// calls what is bound last (RefSite.reaches, loop 15 decision 764), so the def has no CALLS edge. A walrus in a
// comprehension counts as a binding that may not run, so there the def is one of two: no certain edge either.
const BOUND_AGAIN = rows(String.raw`
a module-level call after a module-level binding       | g = 1\ng()
a module-level comprehension's walrus binds the module | [(g := y) and g() for y in x]
a module-level capture                                 | match p:\n    case g:\n        pass\ng()
a module-level type alias                              | type g = int\ng()
a global name in a class body                          | class K:\n    global g\n    g = 1\n    g()
`);

describe('a call of a name the module binds again above it has no edge to the def', () => {
  it.each(BOUND_AGAIN)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('-');
  });

  it('the table holds every row it was written with', () => {
    expect(BOUND_AGAIN.length).toBe(5);
  });
});

describe('boundLocally: decision 154 (match captures, PEP 695, class bodies)', () => {
  it.each(BOUND_154)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('L');
  });

  it.each(NOT_BOUND_154)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('+');
  });

  it('the tables hold every row they were written with', () => {
    expect([BOUND_154.length, NOT_BOUND_154.length]).toEqual([54, 19]);
  });

  // The row tables split on `|`, so the two union patterns are written out here.
  it.each([
    ['an as capture of a union', 'case 1 | 2 as g:'],
    ['a capture in a union', 'case [g] | (g, 1):'],
    // Round two (review r2-3): only the right alternative names g (a syntax-level row: Python
    // requires every alternative to bind the same names; the grammar parses it).
    ["a capture in a union's right alternative", 'case 1 | g:'],
  ])('%s', async (_what, pattern) => {
    const source = `def f(p):\n    match p:\n        ${pattern}\n            pass\n    g()`;
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('L');
  });

  it('marks each class-level call by its own place: before the binding, after it, in a method', async () => {
    const file = await extractOk(
      'def g(): pass\nclass K:\n    g()\n    g = 1\n    g()\n    def m(self):\n        g()\n    g()\n',
    );
    expect(marks(file, 'g')).toBe('+ L + L');
  });

  it("a class-level call's scope and id are unchanged by the mark", async () => {
    const file = await extractOk('def g(): pass\nclass K:\n    g = 1\n    g()\n');
    const site = file.refSites.find((s) => s.kind === 'call');
    expect([site?.id, site?.scope, site?.boundLocally]).toEqual([
      'file:main.py:CALL:$root:0',
      'file:main.py:TYPE_DECL:K',
      true,
    ]);
  });
});

// Every source follows `def m(): pass` (row 0): a bare `m()` would get the I11 CALLS (`+`).
const COMPUTED = rows(String.raw`
a call result (asyncio/events.py:813's shape)    | def f():\n    return get_policy().m()
a subscript                                      | x[0].m()
a parenthesised expression                       | (a or b).m()
a parenthesised name                             | (a).m()
a string literal                                 | "".m(x)
a list literal                                   | [].m()
super()                                          | class K:\n    def f(self):\n        super().m()
a call on a name chain                           | a.b().m()
a subscript in a chain                           | x.y[0].m()
an await                                         | async def f(a):\n    (await a).m()
a decorator on a call result                     | @f().m\ndef h():\n    pass
a call result in a function that binds the name  | def f(m):\n    f().m()
`);

describe('computedReceiver: an attribute of an expression (decision 147a)', () => {
  it.each(COMPUTED)('%s', async (_what, source) => {
    const file = await extractOk(`def m(): pass\n${source}\n`);
    expect(marks(file, 'm')).toBe('C');
  });

  it('the table holds every row it was written with', () => {
    expect(COMPUTED.length).toBe(12);
  });

  it('its nameParts hold the attribute alone, and it has no receiver sites', async () => {
    const file = await extractOk('def f():\n    return get_policy().get_event_loop()\n');
    const site = file.refSites.find((s) => s.computedReceiver === true);
    expect([site?.nameParts, site?.kind]).toEqual([['get_event_loop'], 'call']);
    expect(file.refSites.filter((s) => s.kind !== 'call')).toEqual([]);
  });

  it('a name receiver, a name chain and a bare name are not marked', async () => {
    const file = await extractOk('def m(): pass\na.m()\na.b.m()\nm()\n');
    expect(marks(file, 'm')).toBe('r r +');
  });

  it('the inner call of a computed receiver is marked by its own shape', async () => {
    const file = await extractOk('def m(): pass\nm().m()\n');
    // In source order: the inner bare m() (column 0), then the outer attribute m (column 4).
    expect(marks(file, 'm')).toBe('+ C');
  });
});

const callId = (n: number) => `file:main.py:CALL:f:${String(n)}`;

describe('the marks move no CALL, IMPORT or ref site', () => {
  it('comprehension and lambda calls keep their pre-order ordinals and scope', async () => {
    const file = await extractOk(
      'def f(x):\n    [a() for v in b() if c() for w in d()]\n    h = lambda k=e(): i()\n',
    );
    const calls = file.refSites
      .filter((s) => s.kind === 'call')
      .map((s) => `${s.id} ${s.nameParts.join('.')} ${s.scope}`);
    const scope = 'file:main.py:METHOD:f';
    expect(calls.toSorted()).toEqual(
      ['a', 'b', 'c', 'd', 'e', 'i'].map((name, n) => `${callId(n)} ${name} ${scope}`),
    );
  });

  it("a class-level lambda's body keeps $root and its default keeps the class's scope", async () => {
    const file = await extractOk('class K:\n    h = staticmethod(lambda g=e(): g())\n');
    const scopes = file.refSites
      .filter((s) => s.kind === 'call')
      .toSorted(bySource)
      .map((s) => `${s.nameParts.join('.')} ${s.scope}${s.boundLocally === true ? ' L' : ''}`);
    expect(scopes).toEqual([
      'staticmethod file:main.py:TYPE_DECL:K',
      'e file:main.py:TYPE_DECL:K',
      'g $root L',
    ]);
  });
});

// L5c (decision 302): a one-item with written in parentheses binds its target as `with x as g:` does
// (CPython 3.12 ast: one withitem; tree-sitter wraps it in a parenthesized_expression or a one-element
// tuple, a comment beside it included).
const BOUND_L5C = rows(String.raw`
a parenthesized with target                      | def f(x):\n    with (x as g):\n        g()
a parenthesized with target, trailing comma      | def f(x):\n    with (x as g,):\n        g()
a parenthesized with tuple target                | def f(x):\n    with (x as (a, g)):\n        g()
an async parenthesized with target               | async def f(x):\n    async with (x as g):\n        g()
a parenthesized with target beside a comment     | def f(x):\n    with (x as g  # c\n          ):\n        g()
a class-level parenthesized with target          | class K:\n    with (x as g):\n        g()
`);

const NOT_BOUND_L5C = rows(String.raw`
a parenthesized with attribute target            | def f(self, x):\n    with (x as self.g):\n        g()
two parenthesized items with no target           | def f(x):\n    with (x, g):\n        g()
`);

describe('boundLocally: L5c, a parenthesized with item', () => {
  it.each(BOUND_L5C)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('L');
  });

  it.each(NOT_BOUND_L5C)('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('+');
  });

  it('the tables hold every row they were written with', () => {
    expect([BOUND_L5C.length, NOT_BOUND_L5C.length]).toEqual([6, 2]);
  });
});

// L5c round two (review B): a backslash continuation beside the item (the row tables cannot hold one).
describe('boundLocally: L5c round two, a line continuation beside the item', () => {
  it.each([
    [
      'a parenthesized with target before a continuation',
      'def f(x):\n    with (x as g \\\n    ):\n        g()',
    ],
    [
      'a trailing-comma with target after a continuation',
      'def f(x):\n    with ( \\\n        x as g,):\n        g()',
    ],
  ])('%s', async (_what, source) => {
    const file = await extractOk(`def g(): pass\n${source}\n`);
    expect(marks(file, 'g')).toBe('L');
  });
});
