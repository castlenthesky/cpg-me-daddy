// Base ref sites (controller decision 126) and every ref site's scope (decision 129), on real trees
// (the pinned wasm grammar) through createExtractor. Expected values come from the decisions' text,
// the RefSite contract (I12, I19, I20, I21) and Python's own reading of a class header (positional
// arguments are bases; `metaclass=` and other keywords are not), never from running the code:
// - one `base` site per positional superclass argument of a DECLARED TYPE_DECL whose expression is a
//   dotted name, or a subscript whose value is one; nodeId the TYPE_DECL, position the LAST segment,
//   nameParts the segments, scope `$root`, no `declined`, id `<TYPE_DECL id>#base<k>`;
// - scope: the enclosing METHOD's node id for a site in a METHOD body (a lambda is transparent),
//   else `$root` (module level, class level, decorators, MEMBER initializers, bases).
// Rows are 0-based, columns UTF-16, counted by hand.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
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
  return outcome.file;
}

const T = (name: string) => `file:main.py:TYPE_DECL:${name}`;
const M = (name: string) => `file:main.py:METHOD:${name}`;

/** One base site exactly as decision 126 spells it. */
function base(
  typeDecl: string,
  k: number,
  row: number,
  column: number,
  nameParts: string[],
): RefSite {
  const filePath = 'main.py';
  if (!isWorkspacePath(filePath)) throw new Error('not a workspace path');
  return {
    id: `${T(typeDecl)}#base${String(k)}`,
    nodeId: T(typeDecl),
    filePath,
    kind: 'base',
    scope: '$root',
    position: { row, column },
    nameParts,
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
      base('Outer.Inner', 0, 2, 22, ['Outer', 'Mixin']),
      base('Cond', 0, 7, 15, ['Base']),
    ]);
    // The decorator's CALL site comes before its class's bases.
    expect(file.refSites.map((s) => s.kind)).toEqual(['call', 'base', 'base', 'base']);
  });

  it('a class inside a function body is not declared (decision 92): no base site', async () => {
    const file = await extractOk(
      lines('def f():', '    class Local(Base):', '        pass', '    return Local'),
    );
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

  it('bases are still not walked for calls (pass-b.ts): no CALL, no base for a call', async () => {
    const file = await extractOk(lines('class A(mk(B)):', '    pass'));
    expect([file.nodes.filter((n) => n.label === 'CALL'), file.refSites]).toEqual([[], []]);
  });

  it('none after a budget hit (I21: Pass B runs only on a completed file)', async () => {
    // r2 (review 2): maxNodes 2 visits the root and class A, so A is declared and its bases known;
    // A's `pass` would be the third. Pass B never runs on the truncated file: no base site for A.
    const source = lines('class A(B):', '    pass', '', '', 'class C(D):', '    pass');
    const outcome = await extractPy(source, { maxNodes: 2 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.file.nodes.map((n) => n.id)).toContain(T('A'));
    expect(outcome.file.refSites).toEqual([]);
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

describe('every ref site names its scope: its METHOD, else $root (decision 129)', () => {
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

  it('a METHOD body is its METHOD (a repeated one its own id); everything else is $root', async () => {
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
        'import w $root',
        'call u $root',
        'call property $root',
        'call p.setter $root',
        'receiver p $root',
        'receiver-type p $root',
        `call self.q ${M('K.p')}`,
        `receiver self ${M('K.p')}`,
        `receiver-type self ${M('K.p')}`,
        `call r ${M('K.p:1')}`,
      ].toSorted(),
    );
  });

  it("every METHOD scope is the id of one of the file's METHOD nodes", async () => {
    const file = await extractOk(SRC);
    const methods = new Set(file.nodes.filter((n) => n.label === 'METHOD').map((n) => n.id));
    const scopes = new Set(file.refSites.map((s) => s.scope));
    expect([...scopes].filter((s) => s !== '$root' && !methods.has(s))).toEqual([]);
    expect([...scopes].toSorted()).toEqual(['$root', M('K.p'), M('K.p:1'), M('f')].toSorted());
  });
});
