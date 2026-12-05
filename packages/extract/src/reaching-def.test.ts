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
    // CPython: os is f's local; the module's import does not reach g(os).
    const file = await extractOk(lines('import os', 'def f():', '    import os', '    g(os)'));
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
  ])('tiers off, %s: the PARAM edge to g(a) stays', async (_title, body) => {
    const file = await extractOk(lines('def f(a):', ...body, '    g(a)'), { cfg: false });
    expect(reaching(file).filter((e) => e.endsWith('-> CALL g a'))).toEqual([
      'PARAM:f.a -> CALL g a',
    ]);
  });

  it('a METHOD the tier skips (a damaged body) takes the full local rule with tiers on', async () => {
    const file = await extractOk(
      lines('def f(a, b):', '    b = 2', '    g(a, b)', '    x = 1 +', 'def k():', '    pass'),
    );
    expect(tierIds(file)).toEqual(['METHOD_RETURN:k', 'STATEMENT:k:0']);
    expect(reaching(file)).toEqual(['PARAM:f.a -> CALL g a']);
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

  it('a local the METHOD binds after the call is still local: no MEMBER edge', async () => {
    // CPython: X is f's local throughout, so g(X) raises UnboundLocalError; nothing reaches it.
    const file = await extractOk(lines('X = 1', 'def f():', '    g(X)', '    X = 2'));
    expect(reaching(file)).toEqual([]);
  });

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

describe('the Python hooks are registered (L4b.2 wiring)', () => {
  it('statementsFor(python) carries the flow hook; namesFor(python) is a function', () => {
    expect(statementsFor('python')?.flow).toBeDefined();
    expect(typeof namesFor('python')).toBe('function');
  });

  it('TypeScript and TSX have neither (their tier is phase 5)', () => {
    expect([namesFor('typescript'), namesFor('tsx')]).toEqual([undefined, undefined]);
  });
});
