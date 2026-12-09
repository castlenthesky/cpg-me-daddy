// Python's dotted-site rule (controller decision 278, sprint 89d; C-EXTRACT, the 278 amendment): a
// Python call or base site with two or more name parts (no computedReceiver) carries `boundLocally`
// when its FIRST name part may be bound, at that site, by something other than the import statements
// of the site's own ref scope or of the module. Stated apart from decision 147b's bare-name rule,
// which is unchanged. And `aliased` on a Python whole-module import written with `as`.
//
// Expected values come from CPython's scoping rules (the language reference §4.2.2: a name bound
// anywhere in a function block is local to the whole block unless declared global or nonlocal; a
// class block is not an enclosing scope for the functions, lambdas and comprehensions in it; a
// comprehension's targets bind only inside it and its first iterable is evaluated outside; a walrus
// binds the enclosing function, or the module, PEP 572; decorators, defaults and annotations are
// evaluated in the enclosing scope) and from the amendment's text (position-blind; an annotated name
// without a value counts as bound; decision 166's import-fallback exemption does not apply to a
// handler binding that is not an import), never from running the code.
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

async function extractOk(source: string, path = 'main.py'): Promise<ExtractedFile> {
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
 * Every call or base site with two or more name parts and no computedReceiver, in source order:
 * `a.b` for a call, `base a.b` for a base, then ` L` when it carries boundLocally.
 */
function dotted(file: ExtractedFile): string[] {
  return file.refSites
    .filter(
      (s) =>
        (s.kind === 'call' || s.kind === 'base') &&
        s.nameParts.length > 1 &&
        s.computedReceiver !== true,
    )
    .toSorted(bySource)
    .map(
      (s) =>
        `${s.kind === 'base' ? 'base ' : ''}${s.nameParts.join('.')}${s.boundLocally === true ? ' L' : ''}`,
    );
}

/** [what, source lines, the dotted sites as dotted() gives them]. */
type Row = readonly [string, readonly string[], readonly string[]];

const MODULE_SCOPE: readonly Row[] = [
  ['an import alone', ['import base', 'base.f()'], ['base.f']],
  ['a later assignment (position-blind)', ['import base', 'base.f()', 'base = 1'], ['base.f L']],
  ['a for target', ['import base', 'for base in xs:', '    pass', 'base.f()'], ['base.f L']],
  ['a with target', ['import base', 'with g() as base:', '    pass', 'base.f()'], ['base.f L']],
  [
    'an except target',
    ['import base', 'try:', '    pass', 'except E as base:', '    pass', 'base.f()'],
    ['base.f L'],
  ],
  ['a del', ['import base', 'base.f()', 'del base'], ['base.f L']],
  ['a walrus', ['import base', 'if (base := g()):', '    pass', 'base.f()'], ['base.f L']],
  [
    'a walrus in a comprehension binds the module (PEP 572)',
    ['import base', 'ys = [(base := y) for y in xs]', 'base.f()'],
    ['base.f L'],
  ],
  [
    'a match capture',
    ['import base', 'match v:', '    case base:', '        pass', 'base.f()'],
    ['base.f L'],
  ],
  ['an augmented assignment', ['import base', 'base += 1', 'base.f()'], ['base.f L']],
  ['an annotation without a value', ['import base', 'base: int', 'base.f()'], ['base.f L']],
  ['a def', ['import base', 'def base():', '    pass', 'base.f()'], ['base.f L']],
  ['a class', ['import base', 'class base:', '    pass', 'base.f()'], ['base.f L']],
  ['a type alias', ['import base', 'type base = int', 'base.f()'], ['base.f L']],
  ['a tuple target', ['import base', 'base, x = 1, 2', 'base.f()'], ['base.f L']],
  ['an attribute target binds nothing', ['import base', 'base.x = 1', 'base.f()'], ['base.f']],
  [
    'a function that declares it global and assigns it',
    ['import base', 'def g():', '    global base', '    base = 1', 'base.f()'],
    ['base.f L'],
  ],
  [
    'a function that declares it global and imports it',
    ['import base', 'def g():', '    global base', '    import other as base', 'base.f()'],
    ['base.f L'],
  ],
  [
    'a global declaration that writes nothing',
    ['import base', 'def g():', '    global base', '    base.f()', 'base.h()'],
    ['base.f', 'base.h'],
  ],
  [
    "a function's own local is not the module's",
    ['import base', 'def g():', '    base = 1', 'base.f()'],
    ['base.f'],
  ],
  [
    'an import fallback that imports (decision 166) is an import',
    [
      'try:',
      '    import json',
      'except ImportError:',
      '    import simplejson as json',
      'json.dumps()',
    ],
    ['json.dumps'],
  ],
  [
    'an import fallback that assigns is not (no 166 exemption here)',
    ['try:', '    import ssl', 'except ImportError:', '    ssl = None', 'ssl.wrap()'],
    ['ssl.wrap L'],
  ],
  [
    'two conditional imports are imports (the resolver decides)',
    ['if c:', '    import base', 'else:', '    import other as base', 'base.f()'],
    ['base.f'],
  ],
  [
    'a wildcard import is the resolver’s question',
    ['import base', 'from x import *', 'base.f()'],
    ['base.f'],
  ],
  ['a name nothing binds', ['os.path.join(a)'], ['os.path.join']],
  ['the first part decides, three parts', ['import a.b', 'a.b.c()', 'a = 1'], ['a.b.c L']],
  [
    'a decorator',
    ['import base', 'for base in xs:', '    pass', '@base.wrap', 'def f():', '    pass'],
    ['base.wrap L'],
  ],
];

const FUNCTION_SCOPE: readonly Row[] = [
  ['a parameter', ['def f(base):', '    base.g()'], ['base.g L']],
  ['a *parameter', ['def f(*base):', '    base.g()'], ['base.g L']],
  ['a **parameter', ['def f(**base):', '    base.g()'], ['base.g L']],
  ['a type parameter', ['def f[base]():', '    base.g()'], ['base.g L']],
  [
    'a local assigned after the site',
    ['import base', 'def f():', '    base.g()', '    base = 1'],
    ['base.g L'],
  ],
  ['a local import', ['def f():', '    import base', '    base.g()'], ['base.g']],
  [
    'a local import and a local assignment',
    ['def f():', '    import base', '    base = 1', '    base.g()'],
    ['base.g L'],
  ],
  ['the module import, nothing local', ['import base', 'def f():', '    base.g()'], ['base.g']],
  [
    'global, the module binds it by import alone',
    ['import base', 'def f():', '    global base', '    base.g()'],
    ['base.g'],
  ],
  // N2 (BMO-196, controller decision 350): nested bodies are walked, so the tripwire row (was: no call
  // site) gives its own rows. A nested region's ref scope is the nested METHOD; a nested class body's
  // (in a function) is its TYPE_DECL, unless a lambda detaches it (decisions 129, 133).
  [
    "an enclosing function's import: base resolves in f, not g's ref scope or the module",
    ['def f():', '    import base', '    def g():', '        base.h()'],
    ['base.h L'],
  ],
  [
    'the module import, seen from a nested def',
    ['import base', 'def f():', '    def g():', '        base.h()'],
    ['base.h'],
  ],
  [
    "a nested def's own import",
    ['def f():', '    def g():', '        import base', '        base.h()'],
    ['base.h'],
  ],
  [
    "a nested def's global skips the enclosing function's binding",
    [
      'import base',
      'def f():',
      '    base = 1',
      '    def g():',
      '        global base',
      '        base.h()',
    ],
    ['base.h'],
  ],
  [
    "a nested def's decorator is evaluated in f, which imports base",
    ['def f():', '    import base', '    @base.wrap', '    def g():', '        pass'],
    ['base.wrap'],
  ],
  [
    "a class body in a function: the class's own import",
    ['def f():', '    class C:', '        import base', '        base.g()'],
    ['base.g'],
  ],
  [
    "a class body in a function: the function's import is no import of the class's ref scope",
    ['def f():', '    import base', '    class C:', '        base.g()'],
    ['base.g L'],
  ],
  [
    'a lambda in a class body in a function: detached to f, whose import it is',
    ['def f():', '    import base', '    class C:', '        h = lambda: base.g()'],
    ['base.g'],
  ],
  ['a lambda parameter', ['f = lambda base: base.g()'], ['base.g L']],
  [
    "a lambda's default is evaluated outside",
    ['import base', 'f = lambda x=base.g(): x'],
    ['base.g'],
  ],
  [
    "a walrus in a lambda's body binds the lambda",
    ['import base', 'f = lambda: (base := 1) and base.g()'],
    ['base.g L'],
  ],
  [
    'a lambda in a function sees its import (a lambda is no ref scope)',
    ['def f():', '    import base', '    return lambda: base.g()'],
    ['base.g'],
  ],
  ['a comprehension target', ['import base', 'ys = [base.g() for base in xs]'], ['base.g L']],
  [
    "a comprehension's first iterable is evaluated outside",
    ['import base', 'ys = [x for x in base.items()]'],
    ['base.items'],
  ],
  [
    "a comprehension's later iterable is inside",
    ['import base', 'ys = [y for base in xs for y in base.items()]'],
    ['base.items L'],
  ],
  [
    'an except target in a function',
    [
      'import base',
      'def f():',
      '    try:',
      '        pass',
      '    except E as base:',
      '        pass',
      '    base.g()',
    ],
    ['base.g L'],
  ],
  [
    'another function writes the module global',
    ['import base', 'def g():', '    global base', '    base = 2', 'def f():', '    base.h()'],
    ['base.h L'],
  ],
  // Round two (the two Opus reviews of RED).
  [
    'r2: global in a function over a module-level for target',
    ['import base', 'for base in xs:', '    pass', 'def f():', '    global base', '    base.g()'],
    ['base.g L'],
  ],
  [
    'r2: a function site over a module-level assignment',
    ['import base', 'base = None', 'def f():', '    base.g()'],
    ['base.g L'],
  ],
  [
    "r2: a lambda over the function's parameter",
    ['import base', 'def f(base):', '    return lambda: base.g()'],
    ['base.g L'],
  ],
  [
    "r2: a lambda over the function's local",
    ['import base', 'def f():', '    base = 1', '    return lambda: base.g()'],
    ['base.g L'],
  ],
  [
    "r2: a comprehension over the function's parameter",
    ['import base', 'def f(base):', '    return [x for x in xs if base.ok(x)]'],
    ['base.ok L'],
  ],
  [
    "r2: a comprehension over the function's local",
    ['import base', 'def f():', '    base = 1', '    return [x for x in xs if base.ok(x)]'],
    ['base.ok L'],
  ],
  [
    "r2: a nested function writes the function's import through nonlocal",
    [
      'def f():',
      '    import base',
      '    def g():',
      '        nonlocal base',
      '        base = 1',
      '    base.h()',
    ],
    ['base.h L'],
  ],
  [
    'r2: a nonlocal declaration that writes nothing',
    [
      'def f():',
      '    import base',
      '    def g():',
      '        nonlocal base',
      '        return 1',
      '    base.h()',
    ],
    ['base.h'],
  ],
  // Post-implementation (sabotage survivors).
  [
    'post: a function that declares it global and imports it reads the module',
    ['def f():', '    global base', '    import base', '    base.g()'],
    ['base.g L'],
  ],
  // Post-implementation (C3, branch coverage on master 7fd0163): expected values from CPython.
  [
    "post: a method's nonlocal write skips its class and reaches the function",
    [
      'def f():',
      '    import base',
      '    class K:',
      '        def m(self):',
      '            nonlocal base',
      '            base = 1',
      '    base.h()',
    ],
    ['base.h L'],
  ],
  [
    'post: a nonlocal write through a function that is itself nonlocal',
    [
      'def f():',
      '    import base',
      '    def g():',
      '        nonlocal base',
      '        def h():',
      '            nonlocal base',
      '            base = 1',
      '    base.h()',
    ],
    ['base.h L'],
  ],
  [
    'post: a nonlocal write through a function that does not bind the name',
    [
      'def f():',
      '    import base',
      '    def g():',
      '        def h():',
      '            nonlocal base',
      '            base = 1',
      '    base.h()',
    ],
    ['base.h L'],
  ],
];

const CLASS_SCOPE: readonly Row[] = [
  [
    'a class-body binding',
    ['import base', 'class K:', '    base = 1', '    x = base.f()'],
    ['base.f L'],
  ],
  [
    "a class-body binding is not a method's",
    ['import base', 'class K:', '    base = 1', '    def m(self):', '        return base.f()'],
    ['base.f'],
  ],
  ['a class-body import', ['class K:', '    import base', '    x = base.f()'], ['base.f']],
  [
    "a class-body import is not a method's",
    ['class K:', '    import base', '    def m(self):', '        return base.f()'],
    ['base.f'],
  ],
  [
    'a property setter decorator: the class body binds the def',
    [
      'class K:',
      '    def m(self):',
      '        pass',
      '    @m.setter',
      '    def m(self, v):',
      '        pass',
    ],
    ['m.setter L'],
  ],
  [
    "a nested class's base is read in the outer class body",
    ['class O:', '    base = 1', '    class I(base.B):', '        pass'],
    ['base base.B L'],
  ],
  [
    'a module-level base, import alone',
    ['import base', 'class K(base.B):', '    pass'],
    ['base base.B'],
  ],
  [
    'a module-level base, rebound later',
    ['import base', 'class K(base.B):', '    pass', 'base = None'],
    ['base base.B L'],
  ],
  [
    "a comprehension in a class body does not see the class's binding",
    ['import base', 'class K:', '    base = 1', '    ys = [y for y in xs if base.ok(y)]'],
    ['base.ok'],
  ],
  [
    "a comprehension's first iterable in a class body does",
    ['import base', 'class K:', '    base = 1', '    ys = [y for y in base.items()]'],
    ['base.items L'],
  ],
  // Round two (the two Opus reviews of RED). A class body reads its own names first and then falls
  // through to the enclosing lookup, so its import is definitely in effect only when that lookup
  // finds no binding of the name.
  [
    "r2: a comprehension in a class body that imports the name reads the module's",
    [
      'import base',
      'class K:',
      '    import other as base',
      '    ys = [y for y in xs if base.ok(y)]',
    ],
    ['base.ok L'],
  ],
  [
    "r2: a lambda in a class body is the module's site and reads the module's import",
    ['import base', 'class K:', '    import other as base', '    f = lambda: base.ok()'],
    ['base.ok'],
  ],
  [
    'r2: a class-body import after the site',
    ['import base', 'class K:', '    x = base.f()', '    import other as base'],
    ['base.f L'],
  ],
  [
    'r2: a class-body import before the site, the module binding it too',
    ['import base', 'class K:', '    import other as base', '    x = base.f()'],
    ['base.f L'],
  ],
  [
    'r2: a class-body import beside a module wildcard',
    ['from star import *', 'class K:', '    import base', '    x = base.f()'],
    ['base.f L'],
  ],
  [
    'r2: a conditional class-body import, nothing outside binds the name',
    ['class K:', '    if c:', '        import base', '    x = base.f()'],
    ['base.f'],
  ],
  [
    'r2: a class body that writes the module name through global',
    ['import base', 'class G:', '    global base', '    base = None', 'base.f()'],
    ['base.f L'],
  ],
  [
    "r2: a class's type parameter binds its bases",
    ['import base', 'class K[base](base.B):', '    pass'],
    ['base base.B L'],
  ],
  [
    "r2: a class's type parameter binds its body",
    ['import base', 'class K[base]:', '    x = base.f()'],
    ['base.f L'],
  ],
  [
    "r2: a class's type parameter binds its methods",
    ['import base', 'class K[base]:', '    def m(self):', '        return base.f()'],
    ['base.f L'],
  ],
  // Post-implementation (sabotage survivor): the module binds nothing, so only T is not R marks it.
  [
    'post: a comprehension over a class import, nothing outside binds the name',
    ['class K:', '    import other as base', '    ys = [y for y in xs if base.ok(y)]'],
    ['base.ok L'],
  ],
];

describe('the dotted-site rule at module scope (decision 278)', () => {
  it.each(MODULE_SCOPE)('%s', async (_what, lines, want) => {
    expect(dotted(await extractOk(`${lines.join('\n')}\n`))).toStrictEqual(want);
  });
});

describe('the dotted-site rule in functions, lambdas and comprehensions (decision 278)', () => {
  it.each(FUNCTION_SCOPE)('%s', async (_what, lines, want) => {
    expect(dotted(await extractOk(`${lines.join('\n')}\n`))).toStrictEqual(want);
  });
});

describe('the dotted-site rule in class bodies (decision 278)', () => {
  it.each(CLASS_SCOPE)('%s', async (_what, lines, want) => {
    expect(dotted(await extractOk(`${lines.join('\n')}\n`))).toStrictEqual(want);
  });
});

describe('the bare-name rule is unchanged (decision 147b, function scopes only)', () => {
  it('a module-level rebinding does not mark a bare-name call; a function local does', async () => {
    const file = await extractOk(
      ['import base', 'for base in xs:', '    pass', 'base()', 'def f(g):', '    g()', ''].join(
        '\n',
      ),
    );
    const bare = file.refSites
      .filter((s) => s.kind === 'call' && s.nameParts.length === 1)
      .toSorted(bySource)
      .map((s) => `${s.nameParts.join('.')}${s.boundLocally === true ? ' L' : ''}`);
    expect(bare).toStrictEqual(['base', 'g L']);
  });

  it('a computed receiver carries no mark: only its name-chain call is a dotted site', async () => {
    const file = await extractOk(['import base', 'base = 1', 'base.f().g()', ''].join('\n'));
    expect(dotted(file)).toStrictEqual(['base.f L']);
    const computed = file.refSites.filter((s) => s.computedReceiver === true);
    expect(computed.map((s) => [s.nameParts, s.boundLocally])).toStrictEqual([[['g'], undefined]]);
  });
});

describe('aliased: a Python whole-module import written with `as` (decision 278)', () => {
  it('marks exactly the aliased whole-module bindings, one statement or several', async () => {
    const file = await extractOk(
      [
        'import a.b as a',
        'import a.b',
        'import a as x',
        'from m import y as z',
        'import c.d, e.f as g',
        '',
      ].join('\n'),
    );
    const imports = file.refSites
      .filter((s) => s.kind === 'import')
      .toSorted(bySource)
      .map(
        (s) =>
          `${s.importBinding?.module ?? ''}>${s.importBinding?.local ?? ''}${s.aliased === true ? ' aliased' : ''}`,
      );
    expect(imports).toStrictEqual([
      'a.b>a aliased',
      'a.b>a',
      'a>x aliased',
      'm>z',
      'c.d>c',
      'e.f>g aliased',
    ]);
  });
});
