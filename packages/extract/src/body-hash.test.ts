// METHOD.body_hash acceptance tests on real parse trees (BMO-226 U-a, sprint 9D1; controller
// decisions 373 and 398, reports/9D1-checkpoint.md section 2, reports/9D1-gherkin-amendments.md).
// Expected values come only from the spec and Gherkin, never from running code under test.
// C# (loop 13 decision 636, NET-2b): the same rule in a family of its own. What a pair says is ECMA-334's:
// an expression body is a block of one statement (15.6.11), a lambda's too (12.19.3), `@a` is the name `a`
// (6.4.3), and a name after a dot, in a type, before a colon or in `nameof` is no parameter's value.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, NodeElement, PropertyValue } from './contract';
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

/** Parses `source` at `path` (extension picks the grammar) and extracts declarations. */
async function extract(source: string, path = 'src/a.ts'): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      tiers: { cfg: false },
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const sha256Json = (input: unknown): string =>
  createHash('sha256').update(JSON.stringify(input)).digest('hex');

function methodOf(file: ExtractedFile, idSuffix?: string): NodeElement {
  const methods = file.nodes.filter((n) => n.label === 'METHOD');
  if (idSuffix === undefined) {
    if (methods.length !== 1 || methods[0] === undefined) {
      throw new Error(`expected 1 METHOD in ${file.path}, got ${methods.length}`);
    }
    return methods[0];
  }
  const want = `file:${file.path}:METHOD:${idSuffix}`;
  const found = methods.find((n) => n.id === want);
  if (found === undefined) throw new Error(`missing METHOD ${want}`);
  return found;
}

async function onlyHash(source: string, path = 'src/a.ts'): Promise<PropertyValue | undefined> {
  const file = await extract(source, path);
  if (file.syntaxError !== undefined) {
    throw new Error(`unexpected parse damage in ${path}: ${file.syntaxError}`);
  }
  return methodOf(file).properties['body_hash'];
}

function expectNoHash(node: NodeElement): void {
  expect('body_hash' in node.properties).toBe(false);
}

type Pair = readonly [label: string, pathA: string, srcA: string, pathB: string, srcB: string];
const ts = (l: string, a: string, b: string): Pair => [l, 'src/a.ts', a, 'src/b.ts', b];
const tsx = (l: string, a: string, b: string): Pair => [l, 'src/a.tsx', a, 'src/b.tsx', b];
const py = (l: string, a: string, b: string): Pair => [l, 'pkg/a.py', a, 'pkg/b.py', b];
const cs = (l: string, a: string, b: string): Pair => [
  l,
  'src/a.cs',
  `class C { ${a} }`,
  'src/b.cs',
  `class C { ${b} }`,
];
const tsFn = (body: string, head = 'export function f(n: number)'): string =>
  `${head} {\n  ${body}\n}\n`;
const pyFn = (body: string, head = 'def f(a):'): string => `${head}\n    ${body}\n`;
const pyMatch = (k: string): string =>
  `def f(${k}):\n    match x:\n        case C(${k}=1):\n            return 1\n`;

// Pinned JSON inputs copied literally from reports/9D1-checkpoint.md section 2 and the Gherkin table.
const PIN_TS_RET1 = [
  'ts',
  false,
  false,
  0,
  ['statement_block', '{', ['return_statement', 'return', ['number', '1']], '}'],
] as const;
const PIN_TS_GEN = [
  'ts',
  true,
  true,
  2,
  [
    'statement_block',
    '{',
    [
      'expression_statement',
      ['yield_expression', 'yield', ['binary_expression', ['$param', 0], '+', ['$param', 1]]],
    ],
    '}',
  ],
] as const;
const PIN_PY_RET1 = [
  'python',
  false,
  false,
  0,
  ['block', ['return_statement', 'return', ['integer', '1']]],
] as const;
// grok round 1: Python multi-word operator gap normalised to single space
const PIN_PY_NOT_IN = [
  'python',
  false,
  false,
  2,
  [
    'block',
    ['return_statement', 'return', ['comparison_operator', ['$param', 0], 'not in', ['$param', 1]]],
  ],
] as const;
// grok round 1: Python yield stays in body; generator flag is false
const PIN_PY_YIELD = [
  'python',
  false,
  false,
  0,
  ['block', ['expression_statement', ['yield', 'yield', ['integer', '1']]]],
] as const;
// grok round 1: `*` inside TS body does not set generator flag
const PIN_TS_MUL = [
  'ts',
  false,
  false,
  0,
  [
    'statement_block',
    '{',
    ['return_statement', 'return', ['binary_expression', ['number', '1'], '*', ['number', '2']]],
    '}',
  ],
] as const;
// sprint RED check: non-ASCII before gaps catches UTF-8 byte slicing vs UTF-16 startIndex
const PIN_TS_NON_ASCII = [
  'ts',
  false,
  false,
  0,
  [
    'statement_block',
    '{',
    [
      'lexical_declaration',
      'const',
      ['variable_declarator', ['identifier', 'é'], '=', ['number', '1']],
    ],
    ['return_statement', 'return', ['identifier', 'é']],
    '}',
  ],
] as const;

// NET-2b: a `;` is kept, as in Python; the block of a C# body holds its statements.
const PIN_CS_RET1 = [
  'csharp',
  false,
  false,
  0,
  ['block', '{', ['return_statement', 'return', ['integer_literal', '1'], ';'], '}'],
] as const;
// The `#if` is a line of its own before the statement; the grammar's node starts after its `#`.
const PIN_CS_IF = [
  'csharp',
  false,
  false,
  0,
  [
    'block',
    '{',
    ['preproc_if', 'if', ['identifier', 'X']],
    ['return_statement', 'return', ['integer_literal', '1'], ';'],
    '}',
  ],
] as const;
const PIN_CS_VOID = [
  'csharp',
  true,
  false,
  1,
  [
    'block',
    '{',
    [
      'expression_statement',
      [
        'await_expression',
        'await',
        ['invocation_expression', ['$param', 0], ['argument_list', '()']],
      ],
      ';',
    ],
    '}',
  ],
] as const;

const PINNED_CASES: ReadonlyArray<readonly [string, string, string, unknown]> = [
  ['TS function return 1', 'a.ts', 'function f() { return 1; }', PIN_TS_RET1],
  ['TS arrow => 1', 'a.ts', 'const f = () => 1;', PIN_TS_RET1],
  ['TS async generator', 'a.ts', 'async function* h(a, b) {\n  // c\n  yield a+b;\n}', PIN_TS_GEN],
  ['Python def return 1', 'a.py', 'def f():\n    return 1\n', PIN_PY_RET1],
  ['Python not in', 'a.py', 'def f(a, b):\n    return a not in b\n', PIN_PY_NOT_IN],
  ['Python yield: generator false', 'a.py', 'def f():\n    yield 1\n', PIN_PY_YIELD],
  ['TS * in body: generator false', 'a.ts', 'function f() { return 1 * 2; }', PIN_TS_MUL],
  ['TS non-ASCII before gaps', 'a.ts', 'function f() { const é = 1; return é; }', PIN_TS_NON_ASCII],
  ['C# block', 'a.cs', 'class C { int F() { return 1; } }', PIN_CS_RET1],
  ['C# expression body', 'a.cs', 'class C { int F() => 1; }', PIN_CS_RET1],
  ['C# getter', 'a.cs', 'class C { int P => 1; }', PIN_CS_RET1],
  ['C# lambda, its type unknown', 'a.cs', 'class C { D d = () => 1; }', PIN_CS_RET1],
  ['C# => #if', 'a.cs', 'class C { int F() =>\n#if X\n 1;\n#endif\n}', PIN_CS_IF],
  ['C# async void', 'a.cs', 'class C { async void F(D g) => await g(); }', PIN_CS_VOID],
];

const EMPTY_BODIES: ReadonlyArray<readonly [string, string]> = [
  ['pkg/a.py', 'def setup(self):\n    pass\n'],
  ['src/a.ts', 'export function noop(): void {}\n'],
  ['pkg/dots.py', 'def stub():\n    ...\n'],
  ['pkg/doc.py', 'def doc_only():\n    """Doc."""\n'],
  ['pkg/doc_pass.py', 'def doc_pass():\n    """Doc."""\n    pass\n'],
  ['pkg/doc_dots.py', 'def doc_dots():\n    """Doc."""\n    # comment\n    ...\n'],
  ['src/semi.ts', 'export function empty_semi(): void { ; }\n'],
  ['src/comment.ts', 'export function comment_only(): void { /* noop */ }\n'],
  // grok round 1: multi-statement empty and stub bodies
  ['src/semis.ts', 'export function semis(): void { ; ; }\n'],
  ['pkg/pass_dots.py', 'def pass_dots():\n    pass\n    ...\n'],
  ['src/a.cs', 'class C { void F() { } }\n'],
  ['src/b.cs', 'class C { void F() { /* none */ ; } }\n'],
  ['src/c.cs', 'class C { D d = delegate { }; }\n'],
];

const OVERLOAD_SRC =
  'export function one(): number {\n  return 1;\n}\nexport function two(a: string): void;\nexport function two(a: string | number): void {\n  console.log(a);\n}\n';

const IS_RECORD_X =
  "function isRecord(v: unknown): v is Record<string, unknown> {\n  return typeof v === 'object' && v !== null && !Array.isArray(v);\n}\n";
const IS_RECORD_Y =
  "const isRecord = (value: unknown): value is Record<string, unknown> =>\n  typeof value === 'object' && // not null\n  value !== null && !Array.isArray(value);\n";
const IS_RECORD_Z =
  "/** Plain object. */\nfunction isRecord(value: unknown): value is Record<string, unknown> {\n  return typeof value === 'object' && value !== null && !Array.isArray(value)\n}\n";
const IS_RECORD_P =
  "const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;\n";
const IS_RECORD_Q =
  "function isRecord(value: unknown): value is Record<string, unknown> {\n  return typeof value === 'object' && value !== null;\n}\n";

const KEPT_DIFFER_PAIRS: readonly Pair[] = [
  ts('string literal', tsFn("return 'hello' + n;"), tsFn("return 'hullo' + n;")),
  ts('number literal', tsFn('return n * 2;'), tsFn('return n * 3;')),
  ts('operator', tsFn('return n < 0;'), tsFn('return n <= 0;')),
  ts('local name', tsFn('const t = n * 2;\n  return t;'), tsFn('const u = n * 2;\n  return u;')),
  ts('cast', tsFn('return n as unknown as string;'), tsFn('return n as unknown as number;')),
  ts('async vs sync', tsFn('return n;', 'export async function f(n: number)'), tsFn('return n;')),
  ts('function*', tsFn('return n;', 'export function* f(n: number)'), tsFn('return n;')),
  ts('class *m vs m', 'class C { *m(n) { return n; } }', 'class C { m(n) { return n; } }'),
  ts('params_count', tsFn('return 1;'), tsFn('return 1;', 'export function f()')),
  py('py async vs sync', pyFn('return n', 'async def f(n):'), pyFn('return n', 'def f(n):')),
  py('py f-string kept', pyFn('f"x"\n    return 1', 'def f():'), pyFn('return 1', 'def f():')),
  // grok round 1: destructured parameter still occupies an ordinal slot
  ts(
    'destructured slot, ordinal',
    'function f([a], b) { return b; }',
    'function f(b) { return b; }',
  ),
  // grok round 1: `;` stripping is ts-family only, kept in Python
  py('py ; kept (ts only)', 'def f():\n    return 1;\n', 'def f():\n    return 1\n'),
  // grok round 1: only a leading Python string statement is skipped as docstring
  py('py later string kept', 'def f():\n    return 1\n    "kept"\n', 'def f():\n    return 1\n'),
  // 6.5.5: which code runs is the condition's; the grammar puts the directive before the expression.
  cs('cs => #if', 'int F() =>\n#if X\n 1;\n#endif\n', 'int F() =>\n#if X\n 2;\n#endif\n'),
  cs('cs => #if X, #if Y', 'int F() =>\n#if X\n 1;\n#endif\n', 'int F() =>\n#if Y\n 1;\n#endif\n'),
  cs('cs #if', 'int F() {\n#if X\n return 1;\n#endif\n }', 'int F() { return 1; }'),
  cs('cs literal', 'int F() => 1;', 'int F() => 2;'),
  cs('cs async', 'async Task F() { G(); }', 'Task F() { G(); }'),
  // 15.6.11: `=> e` of a void method runs e and gives nothing.
  cs('cs void', 'void F() => G();', 'int F() => G();'),
  cs('cs async Task', 'async Task F() => await G();', 'async Task<int> F() => await G();'),
  cs('cs string text', 'string F() => "a  b";', 'string F() => "a b";'),
  cs('cs interpolated text', 'string F() => $"a  {1}";', 'string F() => $"a {1}";'),
  cs('cs $-raw text', 'string F() => $$"""a  {{1}}""";', 'string F() => $$"""a {{1}}""";'),
];

const IGNORED_EQUAL_PAIRS: readonly Pair[] = [
  ts(
    'sig types',
    'export function f(n: number): number { return n; }',
    'function f(n) { return n; }',
  ),
  ts('defaults + *', 'function f(n = 2 * 3) { return n; }', 'function f(n = 6) { return n; }'),
  ts('* in comment', 'function /* * */ f(n) { return n; }', 'function f(n) { return n; }'),
  ts('TS empty array', 'function f() { return [ ]; }', 'function f() { return []; }'),
  py('py empty list', pyFn('return [ ]', 'def f():'), pyFn('return []', 'def f():')),
  py('py gap space', 'def f(a, b):\n    return a not  in b', 'def f(a, b):\n    return a not in b'),
  py('py f"{s}"', pyFn('return f"{s}"', 'def f(s):'), pyFn('return f"{t}"', 'def f(t):')),
  py('py kwarg val', pyFn('return g(k=a)'), pyFn('return g(k=b)', 'def f(b):')),
  // grok round 1: comment splitting a gap joins raw gaps before normalisation
  ts('comment gaps joined', 'function f() { return [ /*c*/ ]; }', 'function f() { return []; }'),
  // grok round 1: params_count uses extracted named params, not destructured slots
  ts('destructured slot, count', 'function f([a], b) { return 1; }', 'function f(b) { return 1; }'),
  // grok round 1: Python decorators are excluded from the body hash
  py('py decorator ignored', '@dec\ndef f():\n    return 1\n', 'def f():\n    return 1\n'),
  cs('cs parameter names', 'int F(int a) { return a + 1; }', 'long F(long b) => b + 1;'),
  cs('cs void =>', 'void F() => G();', 'void F() { G(); }'),
  cs('cs async Task =>', 'async Task F() => await G();', 'async Task F() { await G(); }'),
  cs(
    'cs async ValueTask =>',
    'async N.ValueTask F() => await G();',
    'async Task F() { await G(); }',
  ),
  cs(
    'cs async Task<T> =>',
    'async Task<int> F() => await G();',
    'async T F() { return await G(); }',
  ),
  cs('cs Task =>', 'Task F() => G();', 'Task F() { return G(); }'),
  // 6.5.7 to 6.5.10: these say something to a tool, and nothing of what runs.
  cs('cs => #pragma', 'int F() =>\n#pragma warning disable 1\n 1;', 'int F() => 1;'),
  cs('cs => #nullable, #line', 'int F() =>\n#nullable disable\n#line 5\n 1;', 'int F() => 1;'),
  cs('cs #region', 'int F() {\n#region r\n return 1;\n#endregion\n }', 'int F() { return 1; }'),
  // 12.16: `=> throw e` throws, and gives nothing back.
  cs('cs => throw', 'int F() => throw new E();', 'int F() { throw new E(); }'),
  cs('cs void => throw', 'void F() => throw new E();', 'void F() { throw new E(); }'),
  cs('cs lambda => throw', 'D d = () => throw new E();', 'D d = () => { throw new E(); };'),
  cs('cs => after a comment', 'int F() => /* c */ 1;', 'int F() => 1;'),
  cs('cs finalizer =>', '~C() => G();', '~C() { G(); }'),
  cs('cs init =>', 'int P { init => G(); }', 'int P { init { G(); } }'),
  cs('cs void lambda =>', 'D d = void () => G();', 'D d = void () => { G(); };'),
  cs(
    'cs async lambda =>',
    'D d = async () => await G();',
    'D d = async () => { return await G(); };',
  ),
  cs('cs receiver', 'int F(O a) => a.X;', 'int F(O b) => b.X;'),
  cs('cs argument', 'int F(O a) => G(a, a.X(a));', 'int F(O b) => G(b, b.X(b));'),
  cs('cs cast value', 'object F(int a) => (T)a;', 'object F(int b) => (T)b;'),
  cs('cs is value', 'bool F(int a) => a is T;', 'bool F(int b) => b is T;'),
  cs('cs as value', 'object F(O a) => a as T;', 'object F(O b) => b as T;'),
  cs('cs setter =>', 'int P { set => G(); }', 'int P { set { G(); } }'),
  cs('cs => this', 'C F() => this;', 'C F() { return this; }'),
  cs('cs lambda => this', 'D d = () => this;', 'D d = () => { return this; };'),
  cs('cs constructor =>', 'C() => G();', 'C() { G(); }'),
  cs('cs lambda', 'D d = (a, b) => a;', 'D d = delegate (int x, int y) { return x; };'),
  cs('cs @name', 'int F(int @event) => @event;', 'int F(int e) => e;'),
  cs(
    'cs layout',
    'object F(int a)\n  {\n    // why\n    goto  L ; L :\n    return new  { } ;\n  }',
    'object F(int a) { goto L; L: return new { }; }',
  ),
  cs('cs size', 'int[] F(int n) => new int[n];', 'int[] F(int m) => new int[ m ];'),
  cs('cs named argument value', 'int F(int a) => G(k: a);', 'int F(int b) => G(k: b);'),
  cs('cs member value', 'O F(int a) => new O { K = a };', 'O F(int b) => new O { K = b };'),
  // An array's element may be an assignment, and an indexer's argument is a value.
  cs(
    'cs array element',
    'int[] F(int a) => new int[] { a = 1 };',
    'int[] F(int b) => new int[] { b = 1 };',
  ),
  cs('cs [key]', 'O F(int a) => new O { [a] = 1 };', 'O F(int b) => new O { [b] = 1 };'),
  cs('cs new {} value', 'object F(int a) => new { K = a };', 'object F(int b) => new { K = b };'),
  cs('cs $"{a}"', 'string F(int a) => $"{a}";', 'string F(int b) => $"{b}";'),
];

const NON_REF_DIFFER_PAIRS: readonly Pair[] = [
  cs('cs member', 'int F(O a) => o.a;', 'int F(O b) => o.b;'),
  cs('cs ?. member', 'int F(O a) => o?.a;', 'int F(O b) => o?.b;'),
  cs('cs argument name', 'int F(int a) => G(a: 1);', 'int F(int b) => G(b: 1);'),
  cs('cs type', 'object F(int a) => new a();', 'object F(int b) => new b();'),
  cs('cs type argument', 'int F(int a) => G<a>();', 'int F(int b) => G<b>();'),
  cs('cs as', 'object F(int a) => o as a;', 'object F(int b) => o as b;'),
  cs('cs is', 'bool F(int a) => o is a;', 'bool F(int b) => o is b;'),
  cs('cs cast', 'object F(int a) => (a)(o);', 'object F(int b) => (b)(o);'),
  cs('cs initializer', 'O F(int a) => new O { a = 1 };', 'O F(int b) => new O { b = 1 };'),
  cs(
    'cs nested initializer',
    'O F(int a) => new O { K = { a = 1 } };',
    'O F(int b) => new O { K = { b = 1 } };',
  ),
  cs('cs new() initializer', 'O F(int a) => new() { a = 1 };', 'O F(int b) => new() { b = 1 };'),
  cs('cs with', 'R F(int a) => r with { a = 1 };', 'R F(int b) => r with { b = 1 };'),
  // The member of `new { a }` is called `a`.
  cs('cs projection', 'object F(int a) => new { a };', 'object F(int b) => new { b };'),
  cs('cs property pattern', 'bool F(int a) => o is { a: 1 };', 'bool F(int b) => o is { b: 1 };'),
  cs('cs label', 'void F(int a) { goto a; a: G(); }', 'void F(int b) { goto b; b: G(); }'),
  cs('cs nameof', 'string F(int a) => nameof(a);', 'string F(int b) => nameof(b);'),
  py('py attr', pyFn('return o.a'), pyFn('return o.b', 'def f(b):')),
  py('py kwarg name', pyFn('return g(a=1)'), pyFn('return g(b=1)', 'def f(b):')),
  ts('ts shorthand', 'function f(a) { return {a}; }', 'function f(b) { return {b}; }'),
  tsx('tsx <div/>', 'function f(div) { return <div/>; }', 'function f(span) { return <span/>; }'),
  tsx('tsx <a>', 'function f(a) { return <a>{a}</a>; }', 'function f(b) { return <b>{b}</b>; }'),
  tsx('tsx <a:x/>', 'function f(a) { return <a:x/>; }', 'function f(b) { return <b:x/>; }'),
  ts('$0 sentinel', 'function f(a) { return a + $0; }', 'function f($0) { return $0 + $0; }'),
  py('py f"{s=}"', pyFn('return f"{s=}"', 'def f(s):'), pyFn('return f"{t=}"', 'def f(t):')),
  py('py import', pyFn('import a\n    return 1'), pyFn('import b\n    return 1', 'def f(b):')),
  py('py match kw', pyMatch('a'), pyMatch('b')),
  ts('ts prop', 'function f(a) { return o.a; }', 'function f(b) { return o.b; }'),
  ts('ts type_id', 'function f(T) { return T as T; }', 'function f(U) { return U as U; }'),
  // grok round 1: module name in Python from-import is not a parameter reference
  py(
    'py from import',
    'def f(a):\n    from a import x\n    return 1\n',
    'def f(b):\n    from b import x\n    return 1\n',
  ),
  // sabotage (post-implementation): a namespaced JSX attribute name is no reference (survivor #6)
  tsx(
    'tsx xlink:href attr',
    'function f(xlink) { return <svg xlink:href="u" />; }',
    'function f(ylink) { return <svg ylink:href="u" />; }',
  ),
  // sabotage (post-implementation): a from-import alias is kept verbatim, as specified (survivor #9)
  py(
    'py from-import alias',
    'def f(b):\n    from m import a as b\n    return 1\n',
    'def f(c):\n    from m import a as c\n    return 1\n',
  ),
];

describe('METHOD.body_hash (BMO-226 U-a)', () => {
  // catches: a hash on body-less METHODs; a missing hash on a bodied one
  it('bodied METHODs carry a 64-hex body_hash and overload/interface/abstract signatures none', async () => {
    const file = await extract(OVERLOAD_SRC, 'src/a.ts');
    expect(methodOf(file, 'one').properties['body_hash']).toMatch(HEX64);
    const twos = file.nodes.filter((n) => n.label === 'METHOD' && n.properties['name'] === 'two');
    expect(twos.map((n) => n.id)).toEqual([
      'file:src/a.ts:METHOD:two',
      'file:src/a.ts:METHOD:two:1',
    ]);
    const sig = twos.find((n) => n.properties['bodiless'] === true);
    const impl = twos.find((n) => n.properties['bodiless'] !== true);
    if (sig === undefined || impl === undefined) throw new Error('expected overload + impl');
    expectNoHash(sig);
    expect(impl.properties['body_hash']).toMatch(HEX64);

    const sigs = await extract(
      'interface I { m(): void; }\nabstract class A { abstract n(): void; }\n',
      'src/sigs.ts',
    );
    expectNoHash(methodOf(sigs, 'I.m'));
    expectNoHash(methodOf(sigs, 'A.n'));
  });

  // catches: hashing empty or stub bodies
  it('empty and stub bodies get no body_hash (while non-empty controls do)', async () => {
    for (const [path, src] of EMPTY_BODIES) expectNoHash(methodOf(await extract(src, path)));
    expect(await onlyHash('export function f(): number { return 1; }\n', 'src/ok.ts')).toMatch(
      HEX64,
    );
    expect(await onlyHash('def f():\n    return 1\n', 'pkg/ok.py')).toMatch(HEX64);
  });

  // catches: a hash over something other than the specified JSON
  it.each(PINNED_CASES)('pinned sha256: %s', async (_label, path, src, input) => {
    expect(await onlyHash(src, path)).toBe(sha256Json(input));
  });

  // catches: a raw-text hash; arrow not equated; keeping ; or comments; parameter names kept
  it('whitespace, comments, parameter names, ; and function-vs-arrow form are ignored', async () => {
    const [hx, hy, hz, hp, hq] = await Promise.all([
      onlyHash(IS_RECORD_X, 'src/x.ts'),
      onlyHash(IS_RECORD_Y, 'src/y.ts'),
      onlyHash(IS_RECORD_Z, 'src/z.ts'),
      onlyHash(IS_RECORD_P, 'src/p.ts'),
      onlyHash(IS_RECORD_Q, 'src/q.ts'),
    ]);
    const hex = expect.stringMatching(HEX64);
    expect([hx, hy, hz, hp, hq]).toEqual([hex, hex, hex, hex, hex]);
    expect([hy, hz, hq]).toEqual([hx, hx, hp]);
    expect(hp).not.toBe(hx);
  });

  // catches: over-normalising
  it.each(KEPT_DIFFER_PAIRS)('differ on kept syntax: %s', async (_label, pA, a, pB, b) => {
    const [ha, hb] = await Promise.all([onlyHash(a, pA), onlyHash(b, pB)]);
    expect([ha, hb]).toEqual([expect.stringMatching(HEX64), expect.stringMatching(HEX64)]);
    expect(ha).not.toBe(hb);
  });

  // catches: the name in the hash; a kind or signature in the hash
  it('name, kind, signature types and defaults are not in the hash', async () => {
    const [hDouble, hTwice, mFile, nFile] = await Promise.all([
      onlyHash('export function double(n: number): number {\n  return n * 2;\n}\n', 'src/d.ts'),
      onlyHash('export function twice(n: number): number {\n  return n * 2;\n}\n', 'src/t.ts'),
      extract(
        'class A {\n  size(): number { return 0; }\n}\nclass B {\n  size(): number { return 0; }\n}\n',
        'src/m.ts',
      ),
      extract('export function size(): number {\n  return 0;\n}\n', 'src/n.ts'),
    ]);
    const hA = methodOf(mFile, 'A.size').properties['body_hash'];
    const hB = methodOf(mFile, 'B.size').properties['body_hash'];
    const hN = methodOf(nFile, 'size').properties['body_hash'];
    const hex = expect.stringMatching(HEX64);
    expect([hDouble, hTwice, hA, hB, hN]).toEqual([hex, hex, hex, hex, hex]);
    expect(hDouble).toBe(hTwice);
    expect([hB, hN]).toEqual([hA, hA]);
  });

  it.each(IGNORED_EQUAL_PAIRS)('equal when ignored syntax varies: %s', async (_l, pA, a, pB, b) => {
    const [ha, hb] = await Promise.all([onlyHash(a, pA), onlyHash(b, pB)]);
    expect([ha, hb]).toEqual([expect.stringMatching(HEX64), expect.stringMatching(HEX64)]);
    expect(ha).toBe(hb);
  });

  // catches: a TS-only normaliser; a docstring or comment kept; self not renamed by position; attribute names renamed
  it('Python docstring, comment and self name are ignored; attribute names are kept', async () => {
    const [ha, hb, hc] = await Promise.all([
      onlyHash(
        'class User:\n    def to_dict(self):\n        """User as a dict."""\n        return {"id": self.id}\n',
        'pkg/a.py',
      ),
      onlyHash(
        'class Team:\n    def to_dict(me):\n        # same shape\n        return {"id": me.id}\n',
        'pkg/b.py',
      ),
      onlyHash(
        'class Org:\n    def to_dict(self):\n        return {"id": self.name}\n',
        'pkg/c.py',
      ),
    ]);
    const hex = expect.stringMatching(HEX64);
    expect([ha, hb, hc]).toEqual([hex, hex, hex]);
    expect(ha).toBe(hb);
    expect(ha).not.toBe(hc);
  });

  // catches: renaming outside reference positions (each would merge different bodies)
  // One text holds several METHODs here: an event's two accessors, a method and its local functions.
  it.each([
    [
      'accessors of an event',
      'class C { event D E { add => G(); remove => H(); } }',
      'class C { event D E { add { G(); } remove { H(); } } }',
      ['C.add_E', 'C.remove_E'],
    ],
    [
      'local functions',
      'class C { void M() { void L() => G(); int I() => G(); async Task T() => await G(); } }',
      'class C { void M() { void L() { G(); } int I() { return G(); } async Task T() { await G(); } } }',
      ['C.M.L', 'C.M.I', 'C.M.T'],
    ],
  ])('C# %s: `=>` hashes as its block', async (_label, arrows, blocks, names) => {
    const [a, b] = await Promise.all([extract(arrows, 'src/a.cs'), extract(blocks, 'src/b.cs')]);
    const hashes = (file: ExtractedFile) =>
      names.map((name) => methodOf(file, name).properties['body_hash']);
    expect(hashes(a)).toEqual(names.map(() => expect.stringMatching(HEX64)));
    expect(hashes(a)).toEqual(hashes(b));
    expect(new Set(hashes(a)).size).toBe(names.length);
  });

  it.each(NON_REF_DIFFER_PAIRS)(
    'non-reference names are not renamed: %s',
    async (_l, pA, a, pB, b) => {
      const [ha, hb] = await Promise.all([onlyHash(a, pA), onlyHash(b, pB)]);
      expect([ha, hb]).toEqual([expect.stringMatching(HEX64), expect.stringMatching(HEX64)]);
      expect(ha).not.toBe(hb);
    },
  );

  // catches: Python string text between escapes or format specifiers dropped
  it('Python string text and format specifiers are verbatim', async () => {
    const [s1, s2, f1, f2] = await Promise.all([
      onlyHash('def f():\n    return "x \\n y"\n', 'pkg/a.py'),
      onlyHash('def f():\n    return "x\\ny"\n', 'pkg/b.py'),
      onlyHash('def f(x):\n    return f"{x: >5}"\n', 'pkg/a.py'),
      onlyHash('def f(x):\n    return f"{x:>5}"\n', 'pkg/b.py'),
    ]);
    const hex = expect.stringMatching(HEX64);
    expect([s1, s2, f1, f2]).toEqual([hex, hex, hex, hex]);
    expect(s1).not.toBe(s2);
    expect(f1).not.toBe(f2);
  });

  // catches: JS or TSX outside the ts family
  it('JavaScript, TSX and TypeScript copies share a hash', async () => {
    const [js, tsH, tsxH] = await Promise.all([
      onlyHash('function clamp(n) {\n  return n < 0 ? 0 : n;\n}\n', 'a.js'),
      onlyHash('function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n', 'src/b.ts'),
      onlyHash('function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n', 'a.tsx'),
    ]);
    const hex = expect.stringMatching(HEX64);
    expect([js, tsH, tsxH]).toEqual([hex, hex, hex]);
    expect([js, tsxH]).toEqual([tsH, tsH]);
  });

  // decision 398 Q3: a damaged body is still hashed
  it('a damaged body holding an ERROR is hashed', async () => {
    const file = await extract(
      'function f(n: number) {\n  const x = n +;\n  return x;\n}\n',
      'a.ts',
    );
    expect(file.syntaxError).toMatch(/^\d+:\d+ error$/);
    expect(methodOf(file, 'f').properties['body_hash']).toMatch(HEX64);
  });
});
