// D2 (BMO-185; owner decision 346, controller decisions 346d and 346e), family 2: where
// tree-sitter-typescript 0.23.2 reads a generic call or generic tagged template otherwise than tsc 5.9.3
// does, with no ERROR, and no view can repair it, the FILE is marked damaged: ExtractedFile.syntaxError
// `<line>:<column> misread` at the `<` that C-EXTRACT's M1-M4 name (typescript-misread.ts). Each flagged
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
];

// M2: a tagged template on type arguments, bound to an arrow or a `new` (at its type arguments' `<`).
const M2: readonly Row[] = [
  ['const k = () => f<Row>`t`;', '2:19'],
  ['const y = new f<Row>`t`;', '2:17'],
  ['const y = new f<Row>`t`.v;', '2:17'],
];

// M3: `new new C!<T>(a)` (at its type arguments' `<`).
const M3: readonly Row[] = [['const y = new new C!<Row>(a);', '2:22']];

// M4: `&&` or `||` in an expression's type arguments, a CALL tsc does not have (at their `<`).
const M4: readonly Row[] = [
  ['if (a < o.b && c > (o.d)) {}', '2:8'],
  ['c &&= a < o.b && c > (o.d);', '2:10'],
  ['const y = a < o.b || c > (o.d) || o;', '2:14'],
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
];

describe('D2 family 2: the FILE is marked misread at the first misread point', () => {
  for (const [family, rows] of [
    ['M1', M1],
    ['M2', M2],
    ['M3', M3],
    ['M4', M4],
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
