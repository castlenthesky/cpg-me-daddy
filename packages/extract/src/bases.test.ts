// Base ref sites (controller decision 126), every ref site's scope (decisions 129, 133), a builtin
// type base's SYMBOL (decision 132) and a literal `__all__`'s MEMBER property (decision 134), on real
// trees (the pinned wasm grammar) through createExtractor. Expected values come from the decisions'
// text, the RefSite contract (I12, I19, I20, I21) and Python's own reading of a class (positional
// arguments are bases; `metaclass=` and other keywords are not; a class body's names are visible to
// the class body alone, never to a function nested in it, a lambda included), never from running
// the code:
// - one `base` site per positional superclass argument of a DECLARED TYPE_DECL whose expression is a
//   dotted name, or a subscript whose value is one; nodeId the TYPE_DECL, position the LAST segment,
//   nameParts the segments, no `declined`, id `<TYPE_DECL id>#base<k>`;
// - scope: the enclosing METHOD's node id for a site in a METHOD body (a lambda is transparent
//   there); else the TYPE_DECL id of the class body that holds the site (class-level statements,
//   imports, MEMBER initializers, the decorators of class-level declarations, the bases of a class
//   declared in a class body), except a class-level lambda's body (CPython evaluates it in a
//   function scope; its parameters' defaults stay the class body's), which is `$root`; else `$root`
//   (module level, module-level decorators, a module-level class's bases);
// - a base that is ONE name in Python 3.12's builtin types mints the SYMBOL
//   `site:python-stdlib`<name>#` (origin builtin, language python, properties { kind: 'class',
//   scheme: 'site', package: 'python-stdlib' }) once, and no edge;
// - a module-level `__all__` MEMBER whose value is a literal list or tuple of names carries them as
//   `all_names`.
// Rows are 0-based, columns UTF-16, counted by hand.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ExtractOutcome, ExtractRequest, RefSite } from './contract';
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

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

async function extractPy(
  source: string,
  budget?: ExtractRequest['budget'],
): Promise<ExtractOutcome> {
  const path = 'main.py';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: 'ab'.repeat(32),
      lineCount: source.split('\n').length,
      ...(budget !== undefined ? { budget } : {}),
    });
  } finally {
    parsed.handle.release();
  }
}

async function extractOk(source: string): Promise<ExtractedFile> {
  const outcome = await extractPy(source);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return withoutUses(outcome.file);
}

const T = (name: string) => `file:main.py:TYPE_DECL:${name}`;
const M = (name: string) => `file:main.py:METHOD:${name}`;

/** One base site exactly as decision 126 spells it; scope `$root` unless a class body holds it. */
function base(
  typeDecl: string,
  k: number,
  row: number,
  column: number,
  nameParts: string[],
  scope = '$root',
  builtin?: RefSite['builtin'],
): RefSite {
  const filePath = 'main.py';
  if (!isWorkspacePath(filePath)) throw new Error('not a workspace path');
  return {
    id: `${T(typeDecl)}#base${String(k)}`,
    nodeId: T(typeDecl),
    filePath,
    kind: 'base',
    scope,
    position: { row, column },
    nameParts,
    ...(builtin === undefined ? {} : { builtin }),
  };
}

const basesOf = (file: ExtractedFile) => file.refSites.filter((s) => s.kind === 'base');

describe('base ref sites: one per positional dotted-name superclass (decision 126)', () => {
  it('a name and a dotted name are bases at their last segment; a keyword argument is not', async () => {
    // `class A(` is 8 columns: B at 8; `B, ` then c at 11, `.` 12, D at 13.
    const file = await extractOk(lines('class A(B, c.D, metaclass=M):', '    pass'));
    expect(basesOf(file)).toStrictEqual([
      base('A', 0, 0, 8, ['B']),
      base('A', 1, 0, 13, ['c', 'D']),
    ]);
  });

  it("a subscript's value is the base when it is a dotted name; a subscripted subscript is none", async () => {
    // Generic 8-14, `[T], ` to 19, t 20, `.` 21, G 22.
    const file = await extractOk(lines('class A(Generic[T], t.G[int], X[a][b]):', '    pass'));
    expect(basesOf(file)).toStrictEqual([
      base('A', 0, 0, 8, ['Generic']),
      base('A', 1, 0, 22, ['t', 'G']),
    ]);
  });

  it('calls, parentheses, splats, literals and attribute calls are no base', async () => {
    const file = await extractOk(
      lines('class A(f(), (B), *bs, **kw, 1, "s", g.h(), x[0].y):', '    pass'),
    );
    expect(basesOf(file)).toEqual([]);
  });

  it('a class with empty parentheses or none has no base site', async () => {
    const file = await extractOk(lines('class A():', '    pass', '', '', 'class B:', '    pass'));
    expect(basesOf(file)).toEqual([]);
  });

  it('a comment inside the list is skipped and the base after it keeps its own row', async () => {
    const file = await extractOk(lines('class A(  # note', '        E):', '    pass'));
    expect(basesOf(file)).toStrictEqual([base('A', 0, 1, 8, ['E'])]);
  });

  it('keeps the bases tree-sitter recovered: a MISSING `)`, a stray `.`, a U+0000 (I19)', async () => {
    const missing = await extractOk(lines('class C(Base:', '    def m(self):', '        pass'));
    const stray = await extractOk(lines('class A(B.):', '    pass'));
    const nul = await extractOk(lines('class A(B\u0000C):', '    pass'));
    expect([basesOf(missing), basesOf(stray), basesOf(nul)]).toStrictEqual([
      [base('C', 0, 0, 8, ['Base'])],
      [base('A', 0, 0, 8, ['B'])],
      [base('A', 0, 0, 8, ['B'])],
    ]);
    expect(JSON.stringify(nul.refSites).includes('\u0000')).toBe(false);
  });

  it('a PEP 695 class: its type parameters are no base', async () => {
    // `class A[T](` is 11 columns.
    const file = await extractOk(lines('class A[T](B):', '    pass'));
    expect(basesOf(file)).toStrictEqual([base('A', 0, 0, 11, ['B'])]);
  });

  it('every declared class: decorated, nested in a class, in a compound block; after decorators', async () => {
    const file = await extractOk(
      lines(
        '@deco',
        'class Outer(Base):',
        '    class Inner(Outer.Mixin):',
        '        pass',
        '',
        '',
        'if X:',
        '    class Cond(Base):',
        '        pass',
      ),
    );
    // `class Outer(` 12; `    class Inner(` 16, Outer 16-20, `.` 21, Mixin 22; `    class Cond(` 15.
    expect(basesOf(file)).toStrictEqual([
      base('Outer', 0, 1, 12, ['Base']),
      // Decision 133: a class nested in Outer's body has its bases evaluated there.
      // Decision 278 (sprint 89d): its first part Outer is bound at module level by a class
      // statement, not an import, so the dotted-site rule marks it.
      { ...base('Outer.Inner', 0, 2, 22, ['Outer', 'Mixin'], T('Outer')), boundLocally: true },
      base('Cond', 0, 7, 15, ['Base']),
    ]);
    // The decorator's CALL site comes before its class's bases.
    expect(file.refSites.map((s) => s.kind)).toEqual(['call', 'base', 'base', 'base']);
  });

  // Controller decision 193 (4): a class in a function body is a nested TYPE_DECL with no base site
  // (N2 walks its bases for calls only, in the function's region).
  it('a class inside a function body is declared (decision 193 (4)) but has no base site', async () => {
    const file = await extractOk(
      lines('def f():', '    class Local(Base):', '        pass', '    return Local'),
    );
    expect(file.nodes.filter((n) => n.label === 'TYPE_DECL').map((n) => n.id)).toEqual([
      T('f.Local'),
    ]);
    expect(basesOf(file)).toEqual([]);
  });

  it('a repeated class keeps its own TYPE_DECL id, so every site id is unique', async () => {
    const file = await extractOk(
      lines('class A(B):', '    pass', '', '', 'class A(C):', '    pass'),
    );
    const typeDecls = file.nodes.filter((n) => n.label === 'TYPE_DECL').map((n) => n.id);
    expect(typeDecls).toEqual([T('A'), T('A:1')]);
    expect(basesOf(file)).toStrictEqual([base('A', 0, 0, 8, ['B']), base('A:1', 0, 4, 8, ['C'])]);
    expect(new Set(file.refSites.map((s) => s.id)).size).toBe(file.refSites.length);
  });

  // N2 (BMO-196, controller decision 350; LanguageAdapter.definitionParts): was no CALL and no ref site.
  // CPython evaluates the bases when the module runs the class statement, so mk(B) is a CALL of the
  // MODULE (after the main walk: $root:0 here), its call site `$root`; a call is still no base.
  it('a call in the bases is a CALL of the scope that runs the class statement, and no base', async () => {
    const file = await extractOk(lines('class A(mk(B)):', '    pass'));
    expect(
      file.nodes
        .filter((n) => n.label === 'CALL')
        .map((n) => [n.id, n.range, n.properties['callee_name'], n.properties['args_count']]),
    ).toEqual([
      [
        'file:main.py:CALL:$root:0',
        { startRow: 0, startColumn: 8, endRow: 0, endColumn: 13 },
        'mk',
        1,
      ],
    ]);
    expect(
      file.edges.filter((e) => e.type === 'IN_SCOPE').map((e) => `${e.from.key} -> ${e.to.key}`),
    ).toEqual(['file:main.py:CALL:$root:0 -> file:main.py:MODULE:$root']);
    expect(file.refSites.map((s) => [s.kind, s.scope, s.position, s.nameParts])).toEqual([
      ['call', '$root', { row: 0, column: 8 }, ['mk']],
    ]);
  });

  it('none after a budget hit (I21: Pass B runs only on a completed file)', async () => {
    // r2 (review 2): maxNodes 2 visits the root and class A, so A is declared and its bases known;
    // A's `pass` would be the third. Pass B never runs on the truncated file: no base site for A.
    const source = lines('class A(B):', '    pass', '', '', 'class C(D):', '    pass');
    const outcome = await extractPy(source, { maxNodes: 2 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.file.nodes.map((n) => n.id)).toContain(T('A'));
    expect(withoutUses(outcome.file).refSites).toEqual([]);
  });

  it('r2 (review 5): a three-segment name and its subscript are bases at the last segment', async () => {
    // `class A(` 8: a 8, b 10, C 12; `, ` then a 15, b 17, C 19.
    const file = await extractOk(lines('class A(a.b.C, a.b.C[int]):', '    pass'));
    expect(basesOf(file)).toStrictEqual([
      base('A', 0, 0, 12, ['a', 'b', 'C']),
      base('A', 1, 0, 19, ['a', 'b', 'C']),
    ]);
  });

  it("gives ladder rung 13's two classes their bases, and metaclass= none", async () => {
    const path = join(__dirname, '../../../fixtures/ladder/13-inherits/ws/main.py');
    const file = await extractOk(readFileSync(path, 'utf8'));
    // `class Square(` is 13 columns, `class Tile(` 11.
    expect(basesOf(file)).toStrictEqual([
      base('Square', 0, 3, 13, ['Shape']),
      base('Tile', 0, 7, 11, ['Square']),
    ]);
  });
});

describe('every ref site names its scope: its METHOD, else its class, else $root (decisions 129, 133)', () => {
  const SRC = lines(
    'import os', // 0
    '',
    '',
    'def f(x):', // 3
    '    from m import g',
    '    g(x)',
    '    y.h()',
    '    k(lambda: z())',
    '',
    '',
    '@dec', // 10
    'def h():',
    '    pass',
    '',
    '',
    'class K:', // 15
    '    from m import w',
    '    v = u()',
    '',
    '    @property',
    '    def p(self):', // 20
    '        self.q()',
    '',
    '    @p.setter',
    '    def p(self, value):',
    '        r()', // 25
  );

  it('a METHOD body is its METHOD (a repeated one its own id); a class body its TYPE_DECL; else $root', async () => {
    const file = await extractOk(SRC);
    const got = file.refSites.map((s) => `${s.kind} ${s.nameParts.join('.')} ${s.scope}`);
    expect(got.toSorted()).toEqual(
      [
        'import os $root',
        `import g ${M('f')}`,
        `call g ${M('f')}`,
        `call y.h ${M('f')}`,
        `receiver y ${M('f')}`,
        `receiver-type y ${M('f')}`,
        `call k ${M('f')}`,
        `call z ${M('f')}`,
        'call dec $root',
        `import w ${T('K')}`,
        `call u ${T('K')}`,
        `call property ${T('K')}`,
        `call p.setter ${T('K')}`,
        `receiver p ${T('K')}`,
        `receiver-type p ${T('K')}`,
        `call self.q ${M('K.p')}`,
        `receiver self ${M('K.p')}`,
        `receiver-type self ${M('K.p')}`,
        `call r ${M('K.p:1')}`,
      ].toSorted(),
    );
  });

  it("every scope is $root or the id of one of the file's METHOD or TYPE_DECL nodes", async () => {
    const file = await extractOk(SRC);
    const scopeNodes = new Set(
      file.nodes.filter((n) => n.label === 'METHOD' || n.label === 'TYPE_DECL').map((n) => n.id),
    );
    const scopes = new Set(file.refSites.map((s) => s.scope));
    expect([...scopes].filter((s) => s !== '$root' && !scopeNodes.has(s))).toEqual([]);
    expect([...scopes].toSorted()).toEqual(
      ['$root', M('K.p'), M('K.p:1'), M('f'), T('K')].toSorted(),
    );
  });

  // Decision 133 on CPython 3.12: a class body sees its own imports, and a nested class's bases are
  // evaluated in the enclosing class body; a method, a nested class's body and a class-level lambda
  // do not see them (NameError).
  it('decision 133: a compound block in a class body, a nested class, its method, a class-level lambda', async () => {
    // r2 (review 1, 6): a nested class's decorator, a bare class-body statement, a lambda's default
    // (the class body's, as CPython evaluates it) and a site after the lambda (no leaked scope).
    const file = await extractOk(
      lines(
        'class A:', // 0
        '    from m import w', // 1
        '    if X:', // 2
        '        from n import z', // 3
        '        q = z()', // 4
        '    @w', // 5
        '    class B(w):', // 6
        '        y = w()', // 7
        '        def f(self):', // 8
        '            w()', // 9
        '    lam = lambda x=w(): w()', // 10
        '    k = w()', // 11
        '    w()', // 12
        '', // 13
        '', // 14
        '@d', // 15
        'class C(A):', // 16
        '    pass', // 17
      ),
    );
    const got = file.refSites.map(
      (s) => `${String(s.position.row)} ${s.kind} ${s.nameParts.join('.')} ${s.scope}`,
    );
    expect(got.toSorted()).toEqual(
      [
        `1 import w ${T('A')}`,
        `3 import z ${T('A')}`,
        `4 call z ${T('A')}`,
        `5 call w ${T('A')}`,
        `6 base w ${T('A')}`,
        `7 call w ${T('A.B')}`,
        `9 call w ${M('A.B.f')}`,
        `10 call w ${T('A')}`,
        '10 call w $root',
        `11 call w ${T('A')}`,
        `12 call w ${T('A')}`,
        '15 call d $root',
        '16 base A $root',
      ].toSorted(),
    );
  });
});

const BUILTIN = (name: string) => `site:python-stdlib\`${name}#`;
const builtinType = (name: string) => ({
  fqn: BUILTIN(name),
  origin: 'builtin',
  language: 'python',
  properties: { kind: 'class', scheme: 'site', package: 'python-stdlib' },
});
const builtinsOf = (file: ExtractedFile) => file.symbols.filter((s) => s.origin === 'builtin');

describe('decision 132: a base naming a builtin type mints its type SYMBOL', () => {
  it('one SYMBOL per builtin type the bases name, kept once; no edge; the base sites unchanged', async () => {
    const file = await extractOk(
      lines(
        'class A(Exception, Foo):', // 0
        '    class I(ValueError):', // 1
        '        pass',
        '',
        '',
        'class B(Exception, list[int], builtins.KeyError, len, G[T]):', // 5
        '    pass',
      ),
    );
    expect(builtinsOf(file)).toStrictEqual([
      builtinType('Exception'),
      builtinType('ValueError'),
      builtinType('list'),
    ]);
    const fqns = new Set(builtinsOf(file).map((s) => s.fqn));
    expect(file.edges.filter((e) => fqns.has(e.to.key) || fqns.has(e.from.key))).toEqual([]);
    // `class A(` 8; Foo 19; `    class I(` 12; `class B(` 8: list 19, builtins 30 KeyError 39, len 49, G 54.
    expect(basesOf(file)).toStrictEqual([
      base('A', 0, 0, 8, ['Exception'], '$root', 'certain'),
      base('A', 1, 0, 19, ['Foo']),
      base('A.I', 0, 1, 12, ['ValueError'], T('A'), 'certain'),
      base('B', 0, 5, 8, ['Exception'], '$root', 'certain'),
      base('B', 1, 5, 19, ['list'], '$root', 'certain'),
      base('B', 2, 5, 39, ['builtins', 'KeyError']),
      base('B', 3, 5, 49, ['len']),
      base('B', 4, 5, 54, ['G']),
    ]);
  });

  // Decision 347e (BMO-187) supersedes 132's "mints whatever the file binds the name to": a base whose
  // name the module binds (an import, a class) is not the builtin, so no builtin SYMBOL and no carrier.
  it('mints none for a name the module binds: the base sites carry no builtin', async () => {
    const file = await extractOk(
      lines(
        'from errors import ValueError',
        'class Exception:',
        '    pass',
        'class E(Exception, ValueError):',
        '    pass',
      ),
    );
    expect(builtinsOf(file)).toStrictEqual([]);
    expect(file.symbols.map((s) => s.fqn)).toContain('`main.py`/Exception#');
    expect(basesOf(file).map((s) => s.builtin)).toStrictEqual([undefined, undefined]);
  });

  it('a call and a base of one builtin name: the call form and the type form', async () => {
    const file = await extractOk(lines('class A(object):', '    pass', '', '', 'object()'));
    expect(builtinsOf(file).map((s) => [s.fqn, s.properties['kind']])).toEqual([
      [BUILTIN('object'), 'class'],
      ['site:python-stdlib`object().', 'function'],
    ]);
    expect(
      file.edges
        .filter((e) => e.type === 'CALLS')
        .map((e) => `${e.to.key} ${String(e.properties['status'])}`),
    ).toEqual(['site:python-stdlib`object(). external']);
  });

  it('none after a budget hit (I21)', async () => {
    const source = lines('class A(Exception):', '    pass', '', '', 'class C(D):', '    pass');
    const outcome = await extractPy(source, { maxNodes: 2 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.file.nodes.map((n) => n.id)).toContain(T('A'));
    expect(builtinsOf(outcome.file)).toEqual([]);
  });
});

const memberProps = (file: ExtractedFile) =>
  file.nodes.filter((n) => n.label === 'MEMBER').map((n) => n.properties);

describe("decision 134: a module-level literal __all__ is its MEMBER's all_names", () => {
  it('a literal list or tuple of names; a non-literal value or a class-level one has none', async () => {
    const file = await extractOk(
      lines(
        "__all__ = ['a', 'b']",
        "__all__: tuple[str, ...] = ('c',)",
        '__all__ = []',
        '__all__ = base.__all__',
        'class K:',
        "    __all__ = ['k']",
      ),
    );
    expect(memberProps(file)).toStrictEqual([
      { name: '__all__', all_names: ['a', 'b'] },
      { name: '__all__', type_text: 'tuple[str, ...]', all_names: ['c'] },
      { name: '__all__', all_names: [] },
      { name: '__all__' },
      { name: '__all__' },
    ]);
  });
});

// Post-implementation (sabotage #12): only ONE name in the table mints its type SYMBOL.
describe('post-implementation (sabotage #12): a dotted base mints no type SYMBOL', () => {
  it('a dotted base whose first segment names a builtin type mints none', async () => {
    const file = await extractOk(lines('class A(Exception.Sub, object.Mixin):', '    pass'));
    expect(builtinsOf(file)).toEqual([]);
  });
});
