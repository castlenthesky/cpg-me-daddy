// Python calls with no CALL (BMO-196, sprint N2; controller decision 350 and its answers C4 and C5),
// through the Extractor on real trees. Expected values were written by hand, before any code ran, from
// CPython's evaluation rules and the C-EXTRACT amendment "controller decision 350":
// - Every CPython Call has one CALL at its span, IN_SCOPE the METHOD whose code evaluates it, or the
//   MODULE. A def's decorators, defaults, annotations and type parameters, and a class's bases and
//   keywords, run when the statement that defines it runs, in the scope that holds that statement; a
//   class body runs then too, in that scope (class bodies and lambdas are transparent as today); a
//   def's body runs in its own frame.
// - Pass A declares a def or class at any depth of a METHOD body (walksNestedBodies 'every-depth').
// - Walk order, so no existing id moves: (1) every container child as today, and right after a METHOD's
//   body the definitions it stopped at, in source order (decorators, then definitionParts, then a
//   class's body statement by statement; a definition found in such a class body is walked after,
//   in that class body's region); (2) then the definitionParts of each module- and class-level
//   definer and annotated MEMBER, in Pass A's order, in its container's `$root` region with the module
//   MEMBERs declared before it; (3) then each nested METHOD body (decision 339's regions, Pass A's
//   order), each followed by the definitions it stopped at.
// - A class body in a function: site scope its TYPE_DECL (decisions 129 and 133), a lambda there
//   detaches to the function; REACHING_DEF from the function's PARAM unless the class body binds the
//   name anywhere (CPython's LOAD_NAME then skips the function), written whatever the tier (the flow
//   reader does not read class bodies). Any class-level region (C5): a name the class body binds before
//   the statement gives no module MEMBER REACHING_DEF.
// - boundLocally: a frame that declares the name global ends the search (not local); an import of a
//   scope other than the site's own ref scope is a closure local (local), the site's own scope's import
//   is not (the resolver reads it). CPython skips class scopes: a class in a class sees none of the
//   outer class's names, and a name a class body binds anywhere is LOAD_NAME (the class, then the
//   module), never the function's (not local).
// - Statement tier (C4 Q3): a def or class statement has HAS_CALL to what it runs (decorators, defaults,
//   bases and keywords, a class body's statements by the same rules), never annotations or type
//   parameters (C4 Q2), never a lambda's body.
// Ranges are 1-based lines and 0-based UTF-16 columns, counted by hand from each source.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';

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

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}
const PATH = wsPath('main.py');

async function extract(source: string): Promise<ExtractedFile> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const src = (...rows: string[]): string => `${rows.join('\n')}\n`;
const bare = (id: string): string =>
  id.startsWith(`file:${PATH}:`) ? id.slice(`file:${PATH}:`.length) : id;

/** Each CALL as `<scope>:<n> <kind> <callee> args=<n> <range> -> <IN_SCOPE target>`, in node order. */
function calls(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      const p = n.properties;
      return `${bare(n.id).slice('CALL:'.length)} ${String(p.kind)} ${String(p.callee_name)} args=${String(p.args_count)} ${formatRange(n.range)} -> ${bare(scopes[0]?.to.key ?? '')}`;
    });
}

/** Each call site as `<id> <nameParts> @<line>:<column> <scope>[ local]`, in emission order. */
const sites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call')
    .map(
      (s) =>
        `${bare(s.id)} ${s.nameParts.join('.')} @${String(s.position.row + 1)}:${String(s.position.column)} ${bare(s.scope)}${s.boundLocally === true ? ' local' : ''}`,
    );

/** Each REACHING_DEF as `<source> -> <target> variable=<name>`, sorted. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) => `${bare(e.from.key)} -> ${bare(e.to.key)} variable=${String(e.properties.variable)}`,
    )
    .toSorted();

/** `<from> -> <to>` of every edge of `type`, in edge order. */
const edgesOf = (file: ExtractedFile, type: string): string[] =>
  file.edges.filter((e) => e.type === type).map((e) => `${bare(e.from.key)} -> ${bare(e.to.key)}`);

const labelled = (file: ExtractedFile, label: string): string[] =>
  file.nodes.filter((n) => n.label === label).map((n) => bare(n.id));

describe('module- and class-level definitions: their parts are $root CALLs after the main walk', () => {
  // b is bound three times: line 1 (MEMBER:b), line 5 (MEMBER:b:1) and in C's body (line 8).
  const SOURCE = src(
    'b = 1',
    '@deco(b)',
    'def f(x=mk(b), *, y: t() = k(b)) -> r():',
    '    g()',
    'b = 2',
    'class C(base(b)):',
    '    early = e(b)',
    '    b = 3',
    '    @cdeco(b)',
    '    def m(self, q=dm(b)) -> cr():',
    '        pass',
    '    size = sz(b)',
    'z = v(b)',
  );

  it('ordinals: the main walk keeps its ids; then f, C and C.m parts in Pass A order; IN_SCOPE MODULE', async () => {
    expect(calls(await extract(SOURCE))).toEqual([
      '$root:0 decorator deco args=1 2:0-2:8 -> MODULE:$root',
      'f:0 call g args=0 4:4-4:7 -> METHOD:f',
      '$root:1 call e args=1 7:12-7:16 -> MODULE:$root',
      '$root:2 decorator cdeco args=1 9:4-9:13 -> MODULE:$root',
      '$root:3 call sz args=1 12:11-12:16 -> MODULE:$root',
      '$root:4 call v args=1 13:4-13:8 -> MODULE:$root',
      '$root:5 call mk args=1 3:8-3:13 -> MODULE:$root',
      '$root:6 call t args=0 3:21-3:24 -> MODULE:$root',
      '$root:7 call k args=1 3:27-3:31 -> MODULE:$root',
      '$root:8 call r args=0 3:36-3:39 -> MODULE:$root',
      '$root:9 call base args=1 6:8-6:15 -> MODULE:$root',
      '$root:10 call dm args=1 10:18-10:23 -> MODULE:$root',
      '$root:11 call cr args=0 10:28-10:32 -> MODULE:$root',
    ]);
  });

  it("site scope: $root for f's parts and C's bases; C's TYPE_DECL for what C's body evaluates", async () => {
    expect(sites(await extract(SOURCE))).toEqual([
      'CALL:$root:0 deco @2:1 $root',
      'CALL:f:0 g @4:4 METHOD:f',
      'CALL:$root:1 e @7:12 TYPE_DECL:C',
      'CALL:$root:2 cdeco @9:5 TYPE_DECL:C',
      'CALL:$root:3 sz @12:11 TYPE_DECL:C',
      'CALL:$root:4 v @13:4 $root',
      'CALL:$root:5 mk @3:8 $root',
      'CALL:$root:6 t @3:21 $root',
      'CALL:$root:7 k @3:27 $root',
      'CALL:$root:8 r @3:36 $root',
      'CALL:$root:9 base @6:8 $root',
      'CALL:$root:10 dm @10:18 TYPE_DECL:C',
      'CALL:$root:11 cr @10:28 TYPE_DECL:C',
    ]);
  });

  // f's defaults run before line 5 (MEMBER:b, not b:1, though they are walked last); C's bases and
  // early's e(b) read the module's b:1 (C has not bound b yet); cdeco, dm and sz read C's b = 3 (C5).
  it('REACHING_DEF: the MEMBER before the definition; none where the class body has bound the name', async () => {
    expect(reaching(await extract(SOURCE))).toEqual([
      'MEMBER:b -> CALL:$root:0 variable=b',
      'MEMBER:b -> CALL:$root:5 variable=b',
      'MEMBER:b -> CALL:$root:7 variable=b',
      'MEMBER:b:1 -> CALL:$root:1 variable=b',
      'MEMBER:b:1 -> CALL:$root:4 variable=b',
      'MEMBER:b:1 -> CALL:$root:9 variable=b',
    ]);
  });
});

describe('annotations are CALLs where they are evaluated (C4 Q2); the tier never runs them', () => {
  it("a MEMBER's annotation (with or without a value), a return annotation; a future import changes nothing", async () => {
    const file = await extract(
      src(
        'from __future__ import annotations',
        'a: mka() = mkv()',
        'b: mkb()',
        'class K:',
        '    c: mkc() = 1',
        '    def m(self) -> mr():',
        '        d: mkd() = 2',
      ),
    );
    expect(calls(file)).toEqual([
      '$root:0 call mkv args=0 2:11-2:16 -> MODULE:$root',
      'K.m:0 call mkd args=0 7:11-7:16 -> METHOD:K.m',
      '$root:1 call mka args=0 2:3-2:8 -> MODULE:$root',
      '$root:2 call mkb args=0 3:3-3:8 -> MODULE:$root',
      '$root:3 call mkc args=0 5:7-5:12 -> MODULE:$root',
      '$root:4 call mr args=0 6:19-6:23 -> MODULE:$root',
    ]);
    expect(sites(file).map((s) => s.split(' ').slice(-1)[0])).toEqual([
      '$root',
      'METHOD:K.m',
      '$root',
      '$root',
      'TYPE_DECL:K',
      'TYPE_DECL:K',
    ]);
    expect(edgesOf(file, 'HAS_CALL')).toEqual([]);
  });
});

describe('a nested def or class statement: its parts and a class body are CALLs of the function', () => {
  const SOURCE = src(
    'def f(a):',
    '    @deco(a)',
    '    def g(p=mk(a), q: ann() = 1) -> ret():',
    '        inner()',
    '    class K(base(a), metaclass=meta()):',
    '        y = val(a)',
    '        z = lambda: lam()',
    '        @md',
    '        def m(self, r=dflt()):',
    '            body()',
    '    last()',
  );

  it("f's body first, then g's decorator and parts, K's bases and body, m's decorator and default; then the nested bodies", async () => {
    expect(calls(await extract(SOURCE))).toEqual([
      'f:0 call last args=0 11:4-11:10 -> METHOD:f',
      'f:1 decorator deco args=1 2:4-2:12 -> METHOD:f',
      'f:2 call mk args=1 3:12-3:17 -> METHOD:f',
      'f:3 call ann args=0 3:22-3:27 -> METHOD:f',
      'f:4 call ret args=0 3:36-3:41 -> METHOD:f',
      'f:5 call base args=1 5:12-5:19 -> METHOD:f',
      'f:6 call meta args=0 5:31-5:37 -> METHOD:f',
      'f:7 call val args=1 6:12-6:18 -> METHOD:f',
      'f:8 call lam args=0 7:20-7:25 -> METHOD:f',
      'f:9 decorator md args=0 8:8-8:11 -> METHOD:f',
      'f:10 call dflt args=0 9:22-9:28 -> METHOD:f',
      'f.g:0 call inner args=0 4:8-4:15 -> METHOD:f.g',
      'f.K.m:0 call body args=0 10:12-10:18 -> METHOD:f.K.m',
    ]);
  });

  it("site scope: K's TYPE_DECL in K's body (a lambda there detaches to f); f for g's parts and K's bases", async () => {
    expect(sites(await extract(SOURCE))).toEqual([
      'CALL:f:0 last @11:4 METHOD:f',
      'CALL:f:1 deco @2:5 METHOD:f',
      'CALL:f:2 mk @3:12 METHOD:f',
      'CALL:f:3 ann @3:22 METHOD:f',
      'CALL:f:4 ret @3:36 METHOD:f',
      'CALL:f:5 base @5:12 METHOD:f',
      'CALL:f:6 meta @5:31 METHOD:f',
      'CALL:f:7 val @6:12 TYPE_DECL:f.K',
      'CALL:f:8 lam @7:20 METHOD:f',
      'CALL:f:9 md @8:9 TYPE_DECL:f.K',
      'CALL:f:10 dflt @9:22 TYPE_DECL:f.K',
      'CALL:f.g:0 inner @4:8 METHOD:f.g',
      'CALL:f.K.m:0 body @10:12 METHOD:f.K.m',
    ]);
  });

  // C4 Q3: the def statement runs @deco(a) and mk(a), not ann() or ret(); the class statement runs its
  // bases, its keyword, val(a), @md and dflt(), not lam() (the lambda's body runs later).
  it('HAS_CALL: each statement to what it runs now, in order', async () => {
    expect(edgesOf(await extract(SOURCE), 'HAS_CALL')).toEqual([
      'STATEMENT:f:0 -> CALL:f:1',
      'STATEMENT:f:0 -> CALL:f:2',
      'STATEMENT:f:1 -> CALL:f:5',
      'STATEMENT:f:1 -> CALL:f:6',
      'STATEMENT:f:1 -> CALL:f:7',
      'STATEMENT:f:1 -> CALL:f:9',
      'STATEMENT:f:1 -> CALL:f:10',
      'STATEMENT:f:2 -> CALL:f:0',
    ]);
  });

  // The flow reader's call events give @deco(a), mk(a) and base(a) their PARAM edge; val(a) in K's body
  // keeps the sparse one (the flow does not read class bodies; f never rebinds a).
  it("REACHING_DEF: f's PARAM a to every call that reads it, and to the def and class statements", async () => {
    expect(reaching(await extract(SOURCE))).toEqual([
      'PARAM:f.a -> CALL:f:1 variable=a',
      'PARAM:f.a -> CALL:f:2 variable=a',
      'PARAM:f.a -> CALL:f:5 variable=a',
      'PARAM:f.a -> CALL:f:7 variable=a',
      'PARAM:f.a -> STATEMENT:f:0 variable=a',
      'PARAM:f.a -> STATEMENT:f:1 variable=a',
    ]);
  });
});

describe('REACHING_DEF at the closure boundary and in a class body (decision 339b, C4)', () => {
  // cw(b): K binds b (line 7, after the call), so CPython's LOAD_NAME looks in K, then the module,
  // never in f: f's PARAM b does not reach it. use(a, p): a is f's (a closure): no edge; p is g's own.
  it('a default reads f; a nested body reads only its own PARAMs; a name the class body binds anywhere reaches nothing', async () => {
    const file = await extract(
      src(
        'def f(a, b):',
        '    def g(p=mk(a)):',
        '        use(a, p)',
        '    class K:',
        '        x = cv(a)',
        '        y = cw(b)',
        '        b = 1',
        '    return g',
      ),
    );
    expect(calls(file)).toEqual([
      'f:0 call mk args=1 2:12-2:17 -> METHOD:f',
      'f:1 call cv args=1 5:12-5:17 -> METHOD:f',
      'f:2 call cw args=1 6:12-6:17 -> METHOD:f',
      'f.g:0 call use args=2 3:8-3:17 -> METHOD:f.g',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:f.a -> CALL:f:0 variable=a',
      'PARAM:f.a -> CALL:f:1 variable=a',
      'PARAM:f.a -> STATEMENT:f:0 variable=a',
      'PARAM:f.g.p -> CALL:f.g:0 variable=p',
      'STATEMENT:f:0 -> RETURN:f:0 variable=g',
    ]);
  });
});

describe('definers at every depth (decision 350 Q1), each body its own region', () => {
  const SOURCE = src(
    'def f():',
    '    def g():',
    '        def h(p=hd()):',
    '            hb()',
    '        gb()',
    '    class K:',
    '        class J:',
    '            def m(self):',
    '                mb()',
    '    if True:',
    '        def c():',
    '            cb()',
  );

  it('Pass A: a def two deep, a class in a nested class and its method, a def in a compound statement', async () => {
    const file = await extract(SOURCE);
    expect(labelled(file, 'METHOD')).toEqual([
      'METHOD:f',
      'METHOD:f.g',
      'METHOD:f.g.h',
      'METHOD:f.K.J.m',
      'METHOD:f.c',
    ]);
    expect(labelled(file, 'TYPE_DECL')).toEqual(['TYPE_DECL:f.K', 'TYPE_DECL:f.K.J']);
    expect(edgesOf(file, 'DECLARES').toSorted()).toEqual([
      'METHOD:f -> METHOD:f.c',
      'METHOD:f -> METHOD:f.g',
      'METHOD:f -> TYPE_DECL:f.K',
      'METHOD:f.g -> METHOD:f.g.h',
      'MODULE:$root -> METHOD:f',
      'TYPE_DECL:f.K -> TYPE_DECL:f.K.J',
      'TYPE_DECL:f.K.J -> METHOD:f.K.J.m',
    ]);
    expect(edgesOf(file, 'HAS_PARAM')).toEqual([
      'METHOD:f.g.h -> PARAM:f.g.h.p',
      'METHOD:f.K.J.m -> PARAM:f.K.J.m.self',
    ]);
    const exported = file.nodes
      .filter((n) => n.label === 'METHOD' || n.label === 'TYPE_DECL')
      .map((n) => `${bare(n.id)} ${String(n.properties.exported)}`);
    expect(exported).toEqual([
      'METHOD:f true',
      'METHOD:f.g false',
      'METHOD:f.g.h false',
      'TYPE_DECL:f.K false',
      'TYPE_DECL:f.K.J false',
      'METHOD:f.K.J.m false',
      'METHOD:f.c false',
    ]);
    expect(file.symbols.map((s) => `${s.fqn} ${String(s.properties.kind)}`)).toEqual([
      '`main.py`/ module',
      '`main.py`/f(). function',
      '`main.py`/f().g(). function',
      '`main.py`/f().g().h(). function',
      '`main.py`/f().K# class',
      '`main.py`/f().K#J# class',
      '`main.py`/f().K#J#m(). method',
      '`main.py`/f().c(). function',
    ]);
  });

  it("Pass B: each nested body in Pass A's order, then the definitions it stopped at (h's default is g's)", async () => {
    expect(calls(await extract(SOURCE))).toEqual([
      'f.g:0 call gb args=0 5:8-5:12 -> METHOD:f.g',
      'f.g:1 call hd args=0 3:16-3:20 -> METHOD:f.g',
      'f.g.h:0 call hb args=0 4:12-4:16 -> METHOD:f.g.h',
      'f.K.J.m:0 call mb args=0 9:16-9:20 -> METHOD:f.K.J.m',
      'f.c:0 call cb args=0 12:12-12:16 -> METHOD:f.c',
    ]);
  });
});

describe('boundLocally in nested regions and class bodies (C4: global, an enclosing import)', () => {
  // h(): f declares h global, so g's free h is the module's, not e's local (CPython: LOAD_GLOBAL).
  // run() in g and in C: f's import, a closure local, not the module's `from m import run`, nor an
  // import of the site's own scope. run() in D: D's own import. run() in f: f's own import.
  it('a global declaration ends the search; an enclosing function import is local; an own import is not', async () => {
    const file = await extract(
      src(
        'from m import run',
        'def e():',
        '    h = 1',
        '    def f():',
        '        global h',
        '        from n import run',
        '        def g():',
        '            h()',
        '            run()',
        '        class C:',
        '            run()',
        '        class D:',
        '            from o import run',
        '            run()',
        '        run()',
      ),
    );
    expect(sites(file)).toEqual([
      'CALL:e.f:0 run @15:8 METHOD:e.f',
      'CALL:e.f:1 run @11:12 TYPE_DECL:e.f.C local',
      'CALL:e.f:2 run @14:12 TYPE_DECL:e.f.D',
      'CALL:e.f.g:0 h @8:12 METHOD:e.f.g',
      'CALL:e.f.g:1 run @9:12 METHOD:e.f.g local',
    ]);
    expect(labelled(file, 'IMPORT')).toEqual(['IMPORT:$root:0', 'IMPORT:e.f:0', 'IMPORT:e.f:1']);
    expect(edgesOf(file, 'DECLARES').filter((e) => e.includes('IMPORT:'))).toEqual([
      'MODULE:$root -> IMPORT:$root:0',
      'METHOD:e.f -> IMPORT:e.f:0',
      'TYPE_DECL:e.f.D -> IMPORT:e.f:1',
    ]);
  });

  // CPython skips class scopes: J's body never sees K's names. use(a) reads f's a (K's `a = 1` is
  // K's), so f's PARAM reaches it; run2() is K's import, invisible to J: the module's lookup, not
  // local; run() is f's import, a closure local. go(): K binds go (line 11), so CPython's LOAD_NAME
  // reads K's namespace, then the module: never f's import, not local. The lambda's body runs in f's
  // scope (its site scope is f): run there is f's own import, which the resolver reads, not local.
  // Walk order: K's body (go, the lambda's run), then J's body, which K's walk stopped at.
  it("a class in a class sees none of the outer class's names; a name the class binds later is not f's", async () => {
    const file = await extract(
      src(
        'def f(a):',
        '    from n import run, go',
        '    class K:',
        '        from m import run2',
        '        a = 1',
        '        class J:',
        '            x = use(a)',
        '            run2()',
        '            run()',
        '        go()',
        '        go = 2',
        '        z = lambda: run()',
      ),
    );
    expect(sites(file)).toEqual([
      'CALL:f:0 go @10:8 TYPE_DECL:f.K',
      'CALL:f:1 run @12:20 METHOD:f',
      'CALL:f:2 use @7:16 TYPE_DECL:f.K.J',
      'CALL:f:3 run2 @8:12 TYPE_DECL:f.K.J',
      'CALL:f:4 run @9:12 TYPE_DECL:f.K.J local',
    ]);
    expect(reaching(file)).toEqual(['PARAM:f.a -> CALL:f:2 variable=a']);
  });
});

/** The texts of `definitionParts(node)`; `absent` when the adapter has no hook. */
const partTexts = (node: SyntaxNode | null | undefined): string[] => {
  if (node === null || node === undefined) return ['missing'];
  const parts = pythonAdapter.definitionParts?.(node);
  return parts === undefined ? ['absent'] : parts.map((part) => part.text);
};

describe('LanguageAdapter.definitionParts (python.ts)', () => {
  it("a def's type parameters, parameters and return type; a class's type parameters and bases; a MEMBER's annotation", async () => {
    const source = src(
      '@d',
      'def f[T](a=1) -> R: pass',
      'class C[U](B, k=v): pass',
      'x: A = 1',
      'y = 2',
      'z: Z',
      'def h(): pass',
      'class D: pass',
    );
    const parsed = await service.parse({ key: PATH, text: source });
    if (!parsed.ok) throw new Error(parsed.error.message);
    try {
      const statements = parsed.handle.root.namedChildren;
      expect(statements.map((statement) => partTexts(statement))).toEqual([
        ['[T]', '(a=1)', 'R'],
        ['[U]', '(B, k=v)'],
        ['A'],
        [],
        ['Z'],
        ['()'],
        [],
      ]);
      // The def a decorated_definition wraps answers the same.
      expect(partTexts(statements[0]?.childForFieldName('definition'))).toEqual([
        '[T]',
        '(a=1)',
        'R',
      ]);
    } finally {
      parsed.handle.release();
    }
  });
});
