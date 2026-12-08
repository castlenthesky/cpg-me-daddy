// D2 (BMO-185; owner decision 346, controller decisions 346d, 346e and 346f), family 2: where
// tree-sitter-typescript 0.23.2 reads a generic call or generic tagged template otherwise than tsc 5.9.3
// does, with no ERROR, and no view can repair it, the FILE is marked damaged: ExtractedFile.syntaxError
// `<line>:<column> misread` at the `<` that C-EXTRACT's M1-M5 name (typescript-misread.ts). Each flagged
// form is one tsc reads otherwise than the grammar (tsc: a call where the grammar reads comparisons, or
// comparisons where it reads a call); each clean form is one both read alike. Every point is counted
// from the form's text by the rule; the forms sit on line 2 of `inG`, 2 columns in.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter } from './python';
import { tsxAdapter, typeScriptAdapter } from './typescript';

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
  if (!isWorkspacePath(value)) throw new Error(`${value} is not a workspace path`);
  return value;
}

/** Parses `source` at `path` (its extension picks the grammar) and runs `use` on the root. */
async function onTree<T>(source: string, path: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: wsPath(path), text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

/** Extracts `source` at `path`; throws unless the outcome is ok. */
async function extract(source: string, path = 'main.ts'): Promise<ExtractedFile> {
  return onTree(source, path, (root) => {
    const outcome = createExtractor().extract({
      path: wsPath(path),
      grammarId: path.endsWith('.tsx') ? 'tsx' : path.endsWith('.js') ? 'javascript' : 'typescript',
      root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  });
}

/** Each CALL as `<kind> <callee_name> <range>`, in the file's node order. */
const calls = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map(
      (n) =>
        `${String(n.properties.kind)} ${String(n.properties.callee_name)} ${formatRange(n.range)}`,
    );

/** Lines as the body of `async function g(o: any, a: any, c: any)`, 2 columns in. */
const inG = (...lines: readonly string[]): string =>
  ['async function g(o: any, a: any, c: any) {', ...lines.map((l) => `  ${l}`), '}', ''].join('\n');

/** A form and its point, `<line>:<column>` (line 2 of `inG`), as one row. */
type Row = readonly [string, string];

// M1: comparisons where tsc reads type arguments (at the earliest `<` that pairs with the closer).
const M1: readonly Row[] = [
  ['const y = <X>await f<Row>(a);', '2:22'],
  ['const y = <X>!o.m<Row>(a, c);', '2:19'],
  ['h(!f<Row, U>(a));', '2:6'],
  ['const y = [!f<Row, U>(a)];', '2:15'],
  ['const y = a < !o.b > (c);', '2:14'],
  ['const y = a < o! > (c);', '2:14'],
  ['const y = f<Row>`t${a}`;', '2:13'],
  ['const y = f<Row>`t` * f<Row>`t`;', '2:13'],
  ['const y = a < f<A | B>(a);', '2:14'],
  // Round two (the reviews): a `<<` opener; `>>` and `>>>` closers, each closing nested lists (the earliest
  // opener); `typeof`, `-` before a number and `import(...)` between are no blockers.
  ['const y = !f<<T>(x: T) => T>(a);', '2:14'],
  ['h(f<<T>(x: T) => T>(a));', '2:5'],
  ['h(!f<Row, A<U>>(a));', '2:6'],
  ['h(!f<Row, A<B<!U>>>(a));', '2:6'],
  ['h(!f<Row, typeof o>(a));', '2:6'],
  ['h(!f<Row, -1>(a));', '2:6'],
  ["h(!f<import('m'), U>(a));", '2:6'],
  ['const y = a < import(o) > (c);', '2:14'],
  // Sabotage gap: a region wholly between is not looked into; here an object holding a mapped type's
  // `in` (tsc: the call `f<Row, { [K in T]: U }>(a)`).
  ['h(!f<Row, { [K in T]: U }>(a));', '2:6'],
];

// M2: a tagged template on type arguments, bound to an arrow or a `new` (at its type arguments' `<`).
const M2: readonly Row[] = [
  ['const k = () => f<Row>`t`;', '2:19'],
  ['const y = new f<Row>`t`;', '2:17'],
  ['const y = new f<Row>`t`.v;', '2:17'],
  // Round two: the right edge two steps deep (an arrow, then a type assertion).
  ['const k = () => <X>f<Row>`t`;', '2:22'],
];

// M3: `new new C!<T>(a)` (at its type arguments' `<`).
const M3: readonly Row[] = [['const y = new new C!<Row>(a);', '2:22']];

// M4: `&&` or `||` in an expression's type arguments, a CALL tsc does not have (at their `<`).
const M4: readonly Row[] = [
  ['if (a < o.b && c > (o.d)) {}', '2:8'],
  ['c &&= a < o.b && c > (o.d);', '2:10'],
  ['const y = a < o.b || c > (o.d) || o;', '2:14'],
  // Round two: a new_expression's and an instantiation_expression's type arguments (tsc: comparisons; the
  // second is a tsc syntax error the grammar reads clean, and M5 does not flag its `;`).
  ['const y = new C < o.b && c > (o.d);', '2:18'],
  ['const y = a < o.b && c >;', '2:14'],
];

// M5 (decision 346f): type arguments followed by a token tsc's canFollowTypeArgumentsInExpression refuses
// (tsc: comparisons, or a syntax error, where the grammar reads type arguments), one row per follower: `>`
// (here of `>>`, and of `>>>`), `<`, `+`, `-`, and on the same line `++`, `--`, `[` and `!`; a new_expression;
// a comment skipped (at the type arguments' `<`).
const M5: readonly Row[] = [
  ['h(a < c, o.b >> (o.d));', '2:6'],
  ['h(a < c, o.b >>> (o.d));', '2:6'],
  ['h(a < c, o.b > <X>o.d);', '2:6'],
  ['h(a < c, o.b > +o.d);', '2:6'],
  ['h(a < c, o.b > -o.d);', '2:6'],
  ['f<Row>++;', '2:3'],
  ['f<Row>--;', '2:3'],
  ['const y = f<Row>[0];', '2:13'],
  ['const y = f<Row>!;', '2:13'],
  ['const y = new C<Row> + c;', '2:17'],
  ['const y = f<Row> /* c */ + c;', '2:13'],
];

// Read alike by tsc and the grammar: genuine comparisons and shifts (no region, a blocker between, or
// no closer), and generic calls the grammar reads right; strings and comments in type arguments.
const CLEAN: readonly string[] = [
  'const y = o.x > (c);',
  'const y = o.x > `t`;',
  'const y = a >> (c);',
  'const y = (a < o.b) > (c);',
  'const y = a < o.b ? c > (o.d) : o.e;',
  'const y = a < o.b ? c : o.d > (o.e);',
  'const y = o.x ? a < o.b : c > (o.d);',
  'const y = a < o.b + 1 > (c);',
  'const y = a < o.b - c > (o.d);',
  'const y = a <= o.b > (c);',
  'const y = a < o.b == c > (o.d);',
  'const y = a < o.b !== c > (o.d);',
  'const y = a < o.b > c;',
  'const y = a < o.b >= (c);',
  'const y = o[a < c] > (o.d);',
  'const y = a < o.b, z = c > (o.d);',
  'const y = a < -o.b > (c);',
  'const y = a < o.b() > (c);',
  'const y = { k: a < o.b, j: c > (o.d) };',
  'switch (a) { case a < o.b: c > (o.d); }',
  'const y = a < o.b; c > (o.d);',
  'const y = a < o.b ?? c > (o.d);',
  'const y = a < o.b && c > `t`;',
  'const y = a < o.b === c > `t`;',
  'for (let i = 0; i < c; i++) if (o.v > (a)) {}',
  'const y = a < o.b.c > (o.d);',
  'const y = a < 1 > (c);',
  'const y = f<Row>(a) + g<U>(c);',
  'const y = <X>f<Row>(a);',
  "const y = f<'&&'>(a);",
  'const y = f<A /* && */>(a);',
  "const y = f<`a${'||'}b`>(a);",
  // Round two (the reviews): each blocker between the two operators.
  'const y = a < o.b * c > (o.d);',
  'const y = a < o.b / c > (o.d);',
  'const y = a < o.b % c > (o.d);',
  'const y = a < o.b ** c > (o.d);',
  'const y = a < o.b ^ c > (o.d);',
  'const y = a < o.b in c > (o.d);',
  'const y = a < o.b instanceof c > (o.d);',
  'const y = a < o.b != c > (o.d);',
  'const y = a < o.b <= c > (o.d);',
  'const y = a < o.b >= c > (o.d);',
  'h(a < o.b || c, c > `t`);',
  'h(a < c, o.b = c, c > (o.d));',
  'h(a < c, o.b += c, c > (o.d));',
  'h(a < c++, c > (o.d));',
  'const y = a < await o.b > (c);',
  'const y = a < ~o > (c);',
  'const y = a < +o.b > (c);',
  'const y = a < delete o.b > (c);',
  'const y = a < void o.b > (c);',
  // An opener after its closer; an opener alone in a region (a switch case, arguments, an array, a
  // template substitution).
  'const y = [c > (o.d), a < o.b];',
  'switch (a) { case a < o.b: case c > (o.d): }',
  'const y = h(a < o.b) > (c);',
  'const y = [a < o.b] > (c);',
  'const y = `${a < o.b}${c > (o.d)}`;',
  // M2: the right edge stops at a region (parentheses, arguments); a new with arguments is no tag's edge.
  'const y = (f<Row>)`t`;',
  'const y = (() => f<Row>)`t`;',
  'const y = h(f<Row>)`t`;',
  'const y = new f<Row>()`t`;',
  'const y = new f<Row>(a)`t`;',
  // M3: the inner new has arguments, so tsc gives the outer new the type arguments, as the grammar does.
  'const y = new new C()!<Row>(a);',
  // M4: a template literal type's text, and a logical operator in a generic call's arguments.
  'const y = f<`a&&b`>(a);',
  'const y = f<`a||b`>(a);',
  'const y = f<Row>(a && c);',
  // M5's excluded followers: `<<`, `<=`, `!=`, `;`, and a type query's type arguments in a type.
  'h(f<Row> << c, a);',
  'h(f<Row> <= c, a);',
  'h(f<Row> != c, a);',
  'const y = f<Row>;',
  'const y = new C<Row>;',
  'let x: typeof f<Row> | c;',
  'let x: Array<typeof f<Row>>;',
];

describe('D2 family 2: the FILE is marked misread at the first misread point', () => {
  for (const [family, rows] of [
    ['M1', M1],
    ['M2', M2],
    ['M3', M3],
    ['M4', M4],
    ['M5', M5],
  ] as const) {
    for (const [form, point] of rows) {
      it(`${family}: ${form} is misread at ${point}`, async () => {
        expect((await extract(inG(form))).syntaxError).toBe(`${point} misread`);
      });
    }
  }

  for (const form of CLEAN) {
    it(`clean: ${form}`, async () => {
      expect((await extract(inG(form))).syntaxError).toBeUndefined();
    });
  }

  it('clean: a generator whose yield lies between the two operators (a blocker)', async () => {
    const file = await extract(
      'function* k(o: any, a: any, c: any) {\n  h(a < c, yield o.b, c > (o.d));\n}\n',
    );
    expect(file.syntaxError).toBeUndefined();
  });

  // tsc refuses `+` (as `<`, `>` and `-`) after type arguments even across a line break, but `++`, `[` and
  // `!` only on the same line: after a line break tsc reads type arguments. The grammar reads them so
  // before `[` and after a `new` (clean), but reads comparisons before `++` and `!`: M1's line-break closer
  // (decision 346h) flags those. Post-implementation (controller decision 346h, approved by name): the
  // `++c` and `!c` rows were round two's clean controls; tsc's reading makes them misread at 2:3 and 2:13.
  it('across a line break: `+` is still refused; `[` and a new are read alike; `++` and `!` are misread', async () => {
    const files = await Promise.all([
      extract(inG('const y = f<Row>', '  + c;')),
      extract(inG('const y = f<Row>', '  [0];')),
      extract(inG('const y = f<Row> // c', '  [0];')),
      extract(inG('const y = f<Row> /*', '*/ [0];')),
      extract(inG('f<Row>', '++c;')),
      extract(inG('const y = f<Row>', '!c;')),
      extract(inG('const y = new C<Row>', '  ++c;')),
    ]);
    expect(files.map((f) => f.syntaxError)).toEqual([
      '2:13 misread',
      undefined,
      undefined,
      undefined,
      '2:3 misread',
      '2:13 misread',
      undefined,
    ]);
  });

  // Decision 346h: M1's closer followed by a line break. tsc reads `f<Row>` as type arguments and ends the
  // statement, so `!g(c)` is a statement of its own (the grammar: one declaration raising g(c)); a lone `+`
  // after the line break is refused, so that form stays M5's (the grammar's instantiation); a closer whose
  // opener is in parentheses has no opener in its region, so it is clean.
  // Sabotage gap: after a line break, a closer whose right operand starts with `<` or a lone `+` or `-` is
  // none (tsc refuses type arguments before those tokens even across a line break): comparisons both ways.
  it("M1's closer after a line break is none before `<` or a lone `+` or `-`", async () => {
    const files = await Promise.all([
      extract(inG('const y = a < !o.b >', '  + c;')),
      extract(inG('const y = a < !o.b >', '  -c;')),
      extract(inG('const y = a < !o.b >', '  <X>c;')),
    ]);
    expect(files.map((f) => f.syntaxError)).toEqual([undefined, undefined, undefined]);
  });

  it("M1's closer followed by a line break (decision 346h)", async () => {
    const files = await Promise.all([
      extract(inG('const y = f<Row>', '  !g(c);')),
      extract(inG('const y = a < o.b >', '  + c;')),
      extract(inG('const y = (a < o.b) >', '  c;')),
    ]);
    expect(files.map((f) => f.syntaxError)).toEqual(['2:13 misread', '2:14 misread', undefined]);
  });

  // `+=` and `-=` are no refusal. The grammar has its own ERROR at them (an instantiation is no assignment
  // target), 2:12; a rule refusing them would report the earlier `<`, 2:5.
  it('M5: `+=` and `-=` are not refused (the tree damage is the first point)', async () => {
    const files = await Promise.all([
      extract(inG('h(f<Row> += c, a);')),
      extract(inG('h(f<Row> -= c, a);')),
    ]);
    expect(files.map((f) => f.syntaxError)).toEqual(['2:12 error', '2:12 error']);
  });

  it('clean: a class body whose fields compare (each field its own region)', async () => {
    const file = await extract('class K {\n  x = a < o.b;\n  y = c > (o.d);\n}\n');
    expect(file.syntaxError).toBeUndefined();
  });

  it('tsx reads as typescript: a tagged template and a split call are misread, JSX children clean', async () => {
    const [tagged, split, jsx] = await Promise.all([
      extract(inG('const y = f<Row>`t`;'), 'main.tsx'),
      extract(inG('h(!f<Row, U>(a));'), 'main.tsx'),
      extract(inG('const y = <div>{a < o.b}{c > (o.d)}</div>;'), 'main.tsx'),
    ]);
    expect([tagged.syntaxError, split.syntaxError, jsx.syntaxError]).toEqual([
      '2:13 misread',
      '2:6 misread',
      undefined,
    ]);
  });

  it('the first point in source order wins, between misreadings and against the tree damage', async () => {
    const twoMisreads = await extract(inG('if (a < o.b && c > (o.d)) {}', 'const y = f<Row>`t`;'));
    const misreadFirst = await extract(inG('const y = f<Row>`t`;', 'await ) f<Row>(h(a));'));
    const damageFirst = await extract(inG('await ) f<Row>(h(a));', 'const y = f<Row>`t`;'));
    // R1's damage form: its ERROR is at 2:8 (typescript-calls.test.ts pins it).
    expect([twoMisreads, misreadFirst, damageFirst].map((f) => f.syntaxError)).toEqual([
      '2:8 misread',
      '2:13 misread',
      '2:8 error',
    ]);
  });

  it('a damaged FILE keeps what the walker reads: a call beside the misreading is still a CALL', async () => {
    const file = await extract(inG('const y = f<Row>`t`;', 'h(a);'));
    expect([file.syntaxError, calls(file)]).toEqual(['2:13 misread', ['call h 3:2-3:6']]);
  });

  // M4: the grammar's CALL (one tsc does not have) is kept, as L5f keeps what the walker reads.
  it('a damaged FILE keeps the grammar CALL an M4 misreading gives', async () => {
    const file = await extract(inG('if (a < o.b && c > (o.d)) {}'));
    expect([file.syntaxError, calls(file)]).toEqual(['2:8 misread', ['call a 2:6-2:26']]);
  });

  // Every region is searched: module level, a class body, a function nested in a METHOD.
  it('a misreading is found at module level, in a class body and in a nested function', async () => {
    const files = await Promise.all([
      extract('const z = f<Row>`t`;\n'),
      extract('class K {\n  x = f<Row>`t`;\n}\n'),
      extract(inG('function n() { return f<Row>`t`; }')),
    ]);
    expect(files.map((f) => f.syntaxError)).toEqual([
      '1:11 misread',
      '2:7 misread',
      '2:25 misread',
    ]);
  });
});

describe('D2: LanguageAdapter.misreadAt', () => {
  it('typescript and tsx answer the first point; python and javascript have no hook', async () => {
    const source = inG('const y = a;', 'const z = new f<Row>`t`;', 'h(!f<Row, U>(a));');
    const ts = await onTree(source, 'main.ts', (root) => typeScriptAdapter.misreadAt?.(root));
    const tsx = await onTree(source, 'main.tsx', (root) => tsxAdapter.misreadAt?.(root));
    expect([ts, tsx, 'misreadAt' in pythonAdapter, 'misreadAt' in javaScriptAdapter]).toEqual([
      { row: 2, column: 17 },
      { row: 2, column: 17 },
      false,
      false,
    ]);
  });

  it('answers undefined for a clean tree', async () => {
    const point = await onTree(inG('const y = !f(a) + g<Row>(c);'), 'main.ts', (root) =>
      typeScriptAdapter.misreadAt?.(root),
    );
    expect(point).toBeUndefined();
  });

  // tsc reads a .js file with no type arguments (parseTypeArgumentsInExpression), and so does the
  // javascript grammar: each of these is comparisons there, a clean FILE with no CALL, as before D2.
  it('javascript is unchanged: the same text is comparisons, a clean FILE with no CALL', async () => {
    const file = await extract(
      [
        'async function g(o, a, c) {',
        '  const y = !f < T > (a);',
        '  const z = f < T > `t`;',
        '  if (a < o.b && c > (o.d)) {}',
        '}',
        '',
      ].join('\n'),
      'main.js',
    );
    expect([file.syntaxError, calls(file)]).toEqual([undefined, []]);
  });
});
