// L4b.2 (U11.4.1, controller decisions 281 and 282): the extractor writes each walked METHOD's
// statement-level REACHING_DEF, and Pass B's sparse edges change (decision 281 Q-B (b) and Q-C).
// - With a statement tier, a METHOD's locals flow only from the analysis (cfg/dataflow.ts): its PARAM
//   and stored nodes reach the statements and CALLs that read them. Pass B adds no sparse edge for a
//   local of such a METHOD.
// - Without one (tiers.cfg false, or a METHOD the tier skips), the sparse rule is the full local rule:
//   a parameter reaches a CALL taking it only if the body never rebinds it (nor a nested scope as
//   nonlocal); any other local reaches nothing. It may miss flows; it never invents one.
// - Q-C, CPython's resolution: a name a lambda, a comprehension or a type-parameter list binds is not
//   the METHOD's; a global the METHOD writes gets no MEMBER edge; a global it only reads, or only
//   declares, keeps its MEMBER edge. A class body between the module and a method binds nothing the
//   method can see.
// Every expected value is derived by hand from CPython's semantics and the contract, never from a run.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractRequest } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';
import { namesFor, statementsFor } from './registry';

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

const REV = 'cd'.repeat(32);
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

async function extractOk(source: string, tiers?: ExtractRequest['tiers']): Promise<ExtractedFile> {
  const path = 'main.py';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: REV,
      lineCount: source.split('\n').length,
      ...(tiers !== undefined ? { tiers } : {}),
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const short = (id: string) => id.replace(/^file:main\.py:/, '');

/**
 * Each REACHING_DEF as `<from> -> <to> <variable>`, ids without the file prefix, a CALL endpoint as
 * `CALL <callee_name>` (so no expected value leans on a CALL's ordinal), sorted.
 */
function reaching(file: ExtractedFile): string[] {
  const callee = new Map(
    file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => [n.id, `CALL ${String(n.properties['callee_name'])}`]),
  );
  return file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${callee.get(e.from.key) ?? short(e.from.key)} -> ${callee.get(e.to.key) ?? short(e.to.key)} ${String(e.properties['variable'])}`,
    )
    .toSorted();
}

const sorted = (rows: readonly string[]) => rows.toSorted();
const tierIds = (file: ExtractedFile) =>
  file.nodes.filter((n) => n.tier === 'cfg').map((n) => short(n.id));

describe('a walked METHOD with a statement tier: its locals flow from the analysis alone', () => {
  // f: STATEMENT f:0 b = a; CONTROL_STRUCTURE f:0 if b; STATEMENT f:1 g(b, a); RETURN f:0 return b.
  const SOURCE = lines('def f(a):', '    b = a', '    if b:', '        g(b, a)', '    return b');

  it('each definition reaches each node that reads it and each CALL taking it, once', async () => {
    expect(reaching(await extractOk(SOURCE))).toEqual(
      sorted([
        'PARAM:f.a -> STATEMENT:f:0 a',
        'PARAM:f.a -> STATEMENT:f:1 a',
        'PARAM:f.a -> CALL g a',
        'STATEMENT:f:0 -> CONTROL_STRUCTURE:f:0 b',
        'STATEMENT:f:0 -> STATEMENT:f:1 b',
        'STATEMENT:f:0 -> CALL g b',
        'STATEMENT:f:0 -> RETURN:f:0 b',
      ]),
    );
  });

  it('tiers.cfg true is the default', async () => {
    expect(reaching(await extractOk(SOURCE, { cfg: true }))).toEqual(
      reaching(await extractOk(SOURCE)),
    );
  });

  it('with tiers.cfg false: the full local rule, a parameter never rebound reaches its CALL; b nothing', async () => {
    const file = await extractOk(SOURCE, { cfg: false });
    expect(tierIds(file)).toEqual([]);
    expect(reaching(file)).toEqual(['PARAM:f.a -> CALL g a']);
  });

  it("every edge's endpoints carry their labels (the schema's REACHING_DEF endpoints)", async () => {
    const file = await extractOk(SOURCE);
    expect(
      file.edges
        .filter((e) => e.type === 'REACHING_DEF')
        .map((e) => `${e.from.label} ${e.to.label}`)
        .toSorted(),
    ).toEqual(
      sorted([
        'PARAM STATEMENT',
        'PARAM STATEMENT',
        'PARAM CALL',
        'STATEMENT CONTROL_STRUCTURE',
        'STATEMENT STATEMENT',
        'STATEMENT CALL',
        'STATEMENT RETURN',
      ]),
    );
  });

  it("an IMPORT in the body is a definition (Pass B's IMPORT id)", async () => {
    // CPython: os is f's local; the module MEMBER os does not reach g(os) (round two: a MEMBER, not
    // an import, so the sparse rule could reach it).
    const file = await extractOk(lines('os = None', 'def f():', '    import os', '    g(os)'));
    expect(reaching(file)).toEqual(
      sorted(['IMPORT:f:0 -> STATEMENT:f:0 os', 'IMPORT:f:0 -> CALL g os']),
    );
  });
});

describe('decision 281 Q-B (b): a rebound parameter', () => {
  it('rebound on every path: the old PARAM edge was false; the analysis gives the rebinding', async () => {
    const source = lines('def f(a):', '    a = 1', '    g(a)');
    expect(reaching(await extractOk(source))).toEqual(
      sorted(['STATEMENT:f:0 -> STATEMENT:f:1 a', 'STATEMENT:f:0 -> CALL g a']),
    );
    expect(reaching(await extractOk(source, { cfg: false }))).toEqual([]);
  });

  it('rebound on one path: both flows with the tier; none without it (the recall cost)', async () => {
    // CONTROL_STRUCTURE f:0 if a; STATEMENT f:0 a = 2; STATEMENT f:1 g(a).
    const source = lines('def f(a):', '    if a:', '        a = 2', '    g(a)');
    expect(reaching(await extractOk(source))).toEqual(
      sorted([
        'PARAM:f.a -> CONTROL_STRUCTURE:f:0 a',
        'PARAM:f.a -> STATEMENT:f:1 a',
        'PARAM:f.a -> CALL g a',
        'STATEMENT:f:0 -> STATEMENT:f:1 a',
        'STATEMENT:f:0 -> CALL g a',
      ]),
    );
    expect(reaching(await extractOk(source, { cfg: false }))).toEqual([]);
  });

  it.each([
    ['assigned', ['    a += 1']],
    ['a for target', ['    for a in []:', '        pass']],
    ['deleted', ['    del a']],
    ['a with target', ['    with h() as a:', '        pass']],
    ['an except name', ['    try:', '        pass', '    except E as a:', '        pass']],
    ['a walrus', ['    if (a := 3):', '        pass']],
    ['imported', ['    import a']],
    [
      'written by a nested scope as nonlocal',
      ['    def inner():', '        nonlocal a', '        a = 2'],
    ],
    // Round two (both reviews): the remaining binding forms, and a nonlocal write two levels down.
    ['a tuple target', ['    a, b2 = 1, 2']],
    ['a starred target', ['    *a, b2 = [1, 2]']],
    ['a for tuple target', ['    for a, b2 in []:', '        pass']],
    ['an annotated assignment', ['    a: int = 1']],
    ['a match capture', ['    match 1:', '        case a:', '            pass']],
    ['a def name', ['    def a():', '        pass']],
    ['a class name', ['    class a:', '        pass']],
    ['an aliased import', ['    from m import x as a']],
    ['a dotted import (binds its first name)', ['    import a.b']],
    [
      'written as nonlocal two scopes down',
      ['    def inner():', '        def deeper():', '            nonlocal a', '            a = 2'],
    ],
    // Post-implementation gap (sabotage of c486ee3): a walrus in a nested def's or class's header is
    // evaluated in, and binds in, the METHOD (CPython symtable: a is assigned in f).
    ['a walrus in a nested def default', ['    def inner(x=(a := 2)):', '        pass']],
    ['a walrus in a nested def annotation', ['    def inner(x: (a := int)):', '        pass']],
    [
      'a walrus in a nested def return annotation',
      ['    def inner() -> (a := int):', '        pass'],
    ],
    ['a walrus in a nested class base list', ['    class C((a := object)):', '        pass']],
  ])('tiers off, %s: no PARAM edge to g(a)', async (_title, body) => {
    const file = await extractOk(lines('def f(a):', ...body, '    g(a)'), { cfg: false });
    expect(reaching(file)).toEqual([]);
  });

  it.each([
    ['only read', ['    k(a)']],
    ['read by a nested scope', ['    def inner():', '        return a']],
    ['a lambda parameter of its name', ['    h = lambda a: a']],
    ['a comprehension target of its name', ['    h = [a for a in []]']],
    ['an attribute of it assigned', ['    a.x = 1']],
    ['an item of it assigned', ['    a[0] = 1']],
    // Round two (both reviews): a nonlocal that only reads, and one an inner parameter intercepts.
    [
      'declared nonlocal by a nested scope that only reads it',
      ['    def inner():', '        nonlocal a', '        return a'],
    ],
    [
      "written as nonlocal below a nested function's own parameter a",
      ['    def inner(a):', '        def deeper():', '            nonlocal a', '            a = 2'],
    ],
  ])('tiers off, %s: the PARAM edge to g(a) stays', async (_title, body) => {
    const file = await extractOk(lines('def f(a):', ...body, '    g(a)'), { cfg: false });
    expect(reaching(file).filter((e) => e.endsWith('-> CALL g a'))).toEqual([
      'PARAM:f.a -> CALL g a',
    ]);
  });

  it('a METHOD the tier skips (a damaged body) takes the full local rule with tiers on', async () => {
    const file = await extractOk(
      // Round two: b += 2, which the old rule's shadow set does not see, so only the new rule drops b.
      lines('def f(a, b):', '    b += 2', '    g(a, b)', '    x = 1 +', 'def k():', '    pass'),
    );
    expect(tierIds(file)).toEqual(['METHOD_RETURN:k', 'STATEMENT:k:0']);
    expect(reaching(file)).toEqual(['PARAM:f.a -> CALL g a']);
  });

  // Round two (both reviews).
  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'tiers %j: a nested scope writing the parameter as nonlocal drops it from both rules',
    async (tiers) => {
      const file = await extractOk(
        lines('def f(a):', '    def inner():', '        nonlocal a', '        a = 2', '    g(a)'),
        tiers,
      );
      expect(reaching(file)).toEqual([]);
    },
  );

  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    "tiers %j: a lambda or comprehension binding the parameter's name hides it from calls inside",
    async (tiers) => {
      for (const body of [['    h = lambda a: g(a)'], ['    return [g(a) for a in x]']]) {
        // oxlint-disable-next-line no-await-in-loop -- two small sources, one at a time
        expect(reaching(await extractOk(lines('def f(a):', ...body), tiers))).toEqual([]);
      }
    },
  );

  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'tiers %j: a call inside a lambda still takes the parameter and a module MEMBER it does not bind',
    async (tiers) => {
      // With the tier, a's edge is the analysis's deferred edge (Option B: a has one definition).
      const file = await extractOk(lines('X = 1', 'def f(a):', '    h = lambda: g(a, X)'), tiers);
      expect(reaching(file)).toEqual(sorted(['MEMBER:X -> CALL g X', 'PARAM:f.a -> CALL g a']));
    },
  );

  it('a call no path reaches: no edge with the tier; the full local rule keeps it (its one exception to never inventing)', async () => {
    const source = lines('def f(a):', '    return 1', '    g(a)');
    expect(reaching(await extractOk(source))).toEqual([]);
    expect(reaching(await extractOk(source, { cfg: false }))).toEqual(['PARAM:f.a -> CALL g a']);
  });

  // N2 (BMO-196, controller decision 350): was ['PARAM:f.a -> STATEMENT:f:0 a'] (the decorator call
  // had no CALL). Now d(a) is a CALL of f (CPython evaluates it when the def statement runs, in f's
  // scope), and the tier's call event gives it a's definition: the PARAM.
  it("a nested def's decorator call is a CALL of the METHOD: it and the statement read a", async () => {
    const file = await extractOk(
      lines('def f(a):', '    @d(a)', '    def inner():', '        pass'),
    );
    expect(reaching(file)).toEqual(['PARAM:f.a -> CALL d a', 'PARAM:f.a -> STATEMENT:f:0 a']);
  });
});

describe("decision 281 Q-C: CPython resolution of a name that is not the METHOD's local", () => {
  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'tiers %j: a comprehension target is not the module MEMBER; the free X after it is',
    async (tiers) => {
      const file = await extractOk(
        lines('X = 1', 'def f():', '    a = [g(X) for X in h()]', '    k(X)'),
        tiers,
      );
      expect(reaching(file)).toEqual(['MEMBER:X -> CALL k X']);
    },
  );

  it('a lambda parameter is not the module MEMBER', async () => {
    const file = await extractOk(lines('X = 1', 'def f():', '    return lambda X: g(X)'));
    expect(reaching(file)).toEqual([]);
  });

  it('a type parameter is not the module MEMBER (PEP 695)', async () => {
    const file = await extractOk(lines('X = 1', 'def f[X]():', '    g(X)'));
    expect(reaching(file)).toEqual([]);
  });

  it.each([
    ['assigns', ['    X = 2']],
    ['augments', ['    X += 2']],
    ['deletes', ['    del X']],
    ['iterates into', ['    for X in []:', '        pass']],
  ])('a global the METHOD %s gets no MEMBER edge', async (_title, body) => {
    const file = await extractOk(lines('X = 1', 'def f():', '    global X', ...body, '    g(X)'));
    expect(reaching(file)).toEqual([]);
  });

  // Round two (reviewer 1): the rule is the symtable's, not flow-sensitive.
  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'tiers %j: a global the METHOD writes after the call gets no MEMBER edge',
    async (tiers) => {
      const file = await extractOk(
        lines('X = 1', 'def f():', '    global X', '    g(X)', '    X = 2'),
        tiers,
      );
      expect(reaching(file)).toEqual([]);
    },
  );

  it.each([
    [
      'a nested function declares it global and writes it',
      ['    def inner():', '        global X', '        X = 2'],
    ],
    [
      'the METHOD declares it global and only a nested function binds its own X',
      ['    global X', '    def inner():', '        X = 2'],
    ],
  ])('%s: the MEMBER edge stays', async (_title, body) => {
    const file = await extractOk(lines('X = 1', 'def f():', ...body, '    g(X)'));
    expect(reaching(file)).toEqual(['MEMBER:X -> CALL g X']);
  });

  // Post-implementation gap (sabotage of c486ee3): the METHOD declares X global and a walrus in a nested
  // def's default writes it in the METHOD's scope (CPython symtable: X global and assigned in f).
  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'a global written by a walrus in a nested def header: no MEMBER edge (tiers %o)',
    async (tiers) => {
      const file = await extractOk(
        lines(
          'X = 1',
          'def f():',
          '    global X',
          '    def inner(y=(X := 2)):',
          '        pass',
          '    g(X)',
        ),
        tiers,
      );
      expect(reaching(file).filter((edge) => edge.startsWith('MEMBER'))).toEqual([]);
    },
  );

  it.each([
    ['a for target', ['    for X in h():', '        pass']],
    ['a with target', ['    with h() as X:', '        pass']],
    ['an import', ['    import X']],
    ['an except name', ['    try:', '        pass', '    except E as X:', '        pass']],
    ['a walrus', ['    if (X := 3):', '        pass']],
    ['a tuple target', ['    X, Y = 1, 2']],
    ['an augmented assignment', ['    X += 1']],
  ])('tiers off, a local bound by %s hides the module MEMBER', async (_title, body) => {
    const file = await extractOk(lines('X = 1', 'def f():', ...body, '    g(X)'), { cfg: false });
    expect(reaching(file)).toEqual([]);
  });

  it('tiers on, a for target: the analysis gives the local flows, no MEMBER edge', async () => {
    const file = await extractOk(lines('X = 1', 'def f():', '    for X in h():', '        g(X)'));
    expect(reaching(file)).toEqual(
      sorted(['CONTROL_STRUCTURE:f:0 -> STATEMENT:f:0 X', 'CONTROL_STRUCTURE:f:0 -> CALL g X']),
    );
  });

  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    "tiers %j: a comprehension's first iterable and a lambda's defaults run in the METHOD",
    async (tiers) => {
      const file = await extractOk(
        lines('X = 1', 'def f():', '    a = [X for X in g(X)]', '    return lambda X=h(X): k(X)'),
        tiers,
      );
      expect(reaching(file)).toEqual(sorted(['MEMBER:X -> CALL g X', 'MEMBER:X -> CALL h X']));
    },
  );

  it("a class's type parameter is seen from its methods (PEP 695)", async () => {
    const file = await extractOk(lines('X = 1', 'class K[X]:', '    def m(self):', '        g(X)'));
    expect(reaching(file).filter((e) => e.endsWith(' X'))).toEqual([]);
  });

  it('a global the METHOD declares but never writes keeps its MEMBER edge (the prototype slips)', async () => {
    // As cgi.initlog's logfile and _strptime._strptime's _regex_cache: global, then only read.
    const file = await extractOk(lines('X = 1', 'def f():', '    global X', '    g(X)'));
    expect(reaching(file)).toEqual(['MEMBER:X -> CALL g X']);
  });

  it('a global written only in another function keeps its MEMBER edge here', async () => {
    const file = await extractOk(
      lines('X = 1', 'def w():', '    global X', '    X = 2', 'def f():', '    g(X)'),
    );
    expect(reaching(file)).toEqual(['MEMBER:X -> CALL g X']);
  });

  it('a class attribute is not visible to its methods: the module MEMBER reaches', async () => {
    const file = await extractOk(
      lines('X = 1', 'class K:', '    X = 2', '    def m(self):', '        g(X)'),
    );
    expect(reaching(file).filter((e) => e.endsWith(' X'))).toEqual(['MEMBER:X -> CALL g X']);
  });

  it.each([[{ cfg: true }], [{ cfg: false }]] as const)(
    'tiers %j: a local the METHOD binds after the call is still local: no MEMBER edge',
    async (tiers) => {
      // CPython: X is f's local throughout, so g(X) raises UnboundLocalError; nothing reaches it.
      const file = await extractOk(lines('X = 1', 'def f():', '    g(X)', '    X = 2'), tiers);
      expect(reaching(file)).toEqual([]);
    },
  );

  it('the module body and a class body keep the sparse rule', async () => {
    const file = await extractOk(lines('X = 1', 'g(X)', 'class K:', '    h(X)'));
    expect(reaching(file)).toEqual(sorted(['MEMBER:X -> CALL g X', 'MEMBER:X -> CALL h X']));
  });
});

describe('a sole generator-expression argument has no bare-name argument (C-EXTRACT: a bare name or a keyword value)', () => {
  // tuple(x for x in y): tree-sitter makes the generator expression the call's arguments node, so its
  // own parts are not arguments. Found by the L4b.2 corpus check (inspect.classify_class_attrs).
  it("tiers off: the generator's own target is not the parameter", async () => {
    const file = await extractOk(lines('def f(cls):', '    return tuple(cls for cls in g())'), {
      cfg: false,
    });
    expect(reaching(file)).toEqual([]);
  });

  it('module level and in a tiered METHOD: no MEMBER edge for a name inside the generator', async () => {
    const file = await extractOk(
      lines(
        'X = 1',
        'a = tuple(X for X in y)',
        'b = tuple(X for z in y)',
        'def f():',
        '    return set(X for z in y)',
      ),
    );
    expect(reaching(file)).toEqual([]);
  });

  it('a parenthesized generator among other arguments is not a name either; a bare one beside it is', async () => {
    const file = await extractOk(lines('X = 1', 'g((X for z in y), X)'));
    expect(reaching(file)).toEqual(['MEMBER:X -> CALL g X']);
  });
});

// Decision 287 (controller C6): the inner-scope rule reaches module and class-body regions too. A name a
// comprehension or lambda binds gets no MEMBER edge from the uses it binds; the module MEMBER still
// reaches uses outside that frame. Expected values from CPython's scoping, confirmed by running each
// source with recording callees: the module X (1) reaches exactly h, k (nested), g (class) and h (default).
describe('decision 287: module and class bodies, a name a comprehension or lambda binds', () => {
  it.each([
    ['a comprehension', ['X = 1', 'a = [g(X) for X in y]', 'h(X)'], ['MEMBER:X -> CALL h X']],
    ['a lambda', ['X = 1', 'b = lambda X: k(X)', 'h(X)'], ['MEMBER:X -> CALL h X']],
    [
      'nested comprehensions (the outer target, then a generator in the first iterable)',
      ['X = 1', 'c = [[g(X) for z in w] for X in y]', 'd = [k(X) for z in (m(X) for X in y)]'],
      ['MEMBER:X -> CALL k X'],
    ],
    [
      "a lambda's default runs outside it",
      ['X = 1', 'e = lambda X=h(X): k(X)'],
      ['MEMBER:X -> CALL h X'],
    ],
  ])('module level, %s', async (_title, source, expected) => {
    expect(reaching(await extractOk(lines(...source)))).toEqual(expected);
  });

  it('a class body: its comprehension cannot see class names, so the module X reaches g; a comprehension target hides it from k', async () => {
    const file = await extractOk(
      lines(
        'X = 1',
        'class K:',
        '    X = 2',
        '    a = [g(X) for z in y]',
        '    b = [k(X) for X in y]',
      ),
    );
    expect(reaching(file).filter((e) => / -> CALL [gk] /.test(e))).toEqual([
      'MEMBER:X -> CALL g X',
    ]);
  });

  // Post-implementation gap (sabotage B10): a lambda directly in a class body takes Pass B's detached
  // path; its parameter X hides the module X from k (CPython symtable: X is the lambda's parameter and a
  // global in the class body, so h(X) reads the module X).
  it('a class body: a lambda parameter hides the module X from its call; the class-level use keeps it', async () => {
    const file = await extractOk(lines('X = 1', 'class C:', '    f = lambda X: k(X)', '    h(X)'));
    expect(reaching(file)).toEqual(['MEMBER:X -> CALL h X']);
  });
});

// Decision 286 (C5): a CALL whose only argument is a generator expression has args_count 1, as
// CPython passes one argument. Every expected count is CPython's: len(call.args) + len(call.keywords)
// from Python's ast, never the extractor's.
describe('decision 286: args_count of a call whose only argument is a generator', () => {
  it('counts the generator once; other argument lists as before', async () => {
    const file = await extractOk(
      lines(
        'a = tuple(x for x in y)',
        'b = frozenset(x for x in y if z)',
        'c = h(x for x in y for w in x)',
        'g((x for x in y), 2)',
        'k(v=(x for x in y))',
        'm(a, *b, kw=1, **c)',
        'n()',
        '@deco(x for x in y)',
        'def f():',
        '    return sum(v for v in w)',
      ),
    );
    expect(
      file.nodes
        .filter((n) => n.label === 'CALL')
        .map((n) => `${String(n.properties['callee_name'])} ${String(n.properties['args_count'])}`)
        .toSorted(),
    ).toEqual(
      sorted(['tuple 1', 'frozenset 1', 'h 1', 'g 2', 'k 1', 'm 4', 'n 0', 'deco 1', 'sum 1']),
    );
  });
});

describe('the Python hooks are registered (L4b.2 wiring)', () => {
  it('statementsFor(python) carries the flow hook; namesFor(python) is a function', () => {
    expect(statementsFor('python', pythonAdapter)?.flow).toBeDefined();
    expect(typeof namesFor('python')).toBe('function');
  });

  it('TypeScript and TSX have neither (their tier is phase 5)', () => {
    expect([namesFor('typescript'), namesFor('tsx')]).toEqual([undefined, undefined]);
  });
});
