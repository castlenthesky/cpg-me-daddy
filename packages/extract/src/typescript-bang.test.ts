// Sprint 15N (loop 15; closes decision 649): `!`, `as` and `satisfies` on the operand that TypeScript gives them.
// tree-sitter-typescript 0.23.2 reads `a && b!.c()` as `(a && b)!.c()` and `a || b as T` as `(a || b) as T`, with no
// ERROR: a call `b.c!()` after an operator was no CALL, and nothing said so.
//
// Expected values, none from this code:
// - TREES: the TypeScript compiler's own parser (5.9.3), the same expressions over the same text;
// - TWINS: a `!` leaves nothing at run time, so the same text with a space in its place tells the same;
// - CALLS and metrics: by hand, from the brackets that the language puts.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { rebindOperators } from './typescript-bang';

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

async function onTree<T>(source: string, path: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: wsPath(path), text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const extract = (source: string, path: string): Promise<ExtractedFile> =>
  onTree(source, path, (root) => {
    const outcome = createExtractor().extract({
      path: wsPath(path),
      grammarId: path.endsWith('x') ? 'tsx' : 'typescript',
      root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  });

const PATHS = ['a.ts', 'a.tsx'];

// ── Trees ──

const KINDS: ReadonlyMap<ts.SyntaxKind, string> = new Map([
  [ts.SyntaxKind.NonNullExpression, 'non_null_expression'],
  [ts.SyntaxKind.PropertyAccessExpression, 'member_expression'],
  [ts.SyntaxKind.ElementAccessExpression, 'subscript_expression'],
  [ts.SyntaxKind.CallExpression, 'call_expression'],
  [ts.SyntaxKind.TaggedTemplateExpression, 'call_expression'],
  [ts.SyntaxKind.NewExpression, 'new_expression'],
  [ts.SyntaxKind.AsExpression, 'as_expression'],
  [ts.SyntaxKind.SatisfiesExpression, 'satisfies_expression'],
  [ts.SyntaxKind.TypeAssertionExpression, 'type_assertion'],
  [ts.SyntaxKind.ParenthesizedExpression, 'parenthesized_expression'],
  [ts.SyntaxKind.TypeOfExpression, 'unary_expression'],
  [ts.SyntaxKind.VoidExpression, 'unary_expression'],
  [ts.SyntaxKind.DeleteExpression, 'unary_expression'],
  [ts.SyntaxKind.AwaitExpression, 'await_expression'],
  [ts.SyntaxKind.YieldExpression, 'yield_expression'],
  [ts.SyntaxKind.PostfixUnaryExpression, 'update_expression'],
  [ts.SyntaxKind.ConditionalExpression, 'ternary_expression'],
]);

/** What the grammar calls the expression `node`; undefined for what it has no such node for, or that is none. */
function kindOf(node: ts.Node): string | undefined {
  if (ts.isPrefixUnaryExpression(node)) {
    const isUpdate = [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
      node.operator,
    );
    return isUpdate ? 'update_expression' : 'unary_expression';
  }
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    const isAssignment =
      kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
    return isAssignment || kind === ts.SyntaxKind.CommaToken ? undefined : 'binary_expression';
  }
  return KINDS.get(node.kind);
}

/** Each expression of `source` as `<kind> <its text>`, in order of place, the longer first: tsc's reading. */
function byCompiler(source: string, path: string): readonly string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: (readonly [number, number, string])[] = [];
  const visit = (node: ts.Node): void => {
    const kind = kindOf(node);
    if (kind !== undefined) found.push([node.getStart(), node.getEnd(), kind]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return listed(found, source);
}

const NAMES = new Set([...KINDS.values(), 'binary_expression']);

/** The same of a tree of the grammar's nodes. */
function byGrammar(root: SyntaxNode, source: string): readonly string[] {
  const found: (readonly [number, number, string])[] = [];
  const visit = (node: SyntaxNode): void => {
    if (NAMES.has(node.type)) found.push([node.startIndex, node.endIndex, node.type]);
    node.namedChildren.forEach(visit);
  };
  visit(root);
  return listed(found, source);
}

const listed = (found: readonly (readonly [number, number, string])[], source: string) =>
  found
    .toSorted(([a, b, k], [c, d, l]) => a - c || d - b || k.localeCompare(l))
    .map(([from, to, kind]) => `${kind} ${from}: ${source.slice(from, to)}`);

/** Forms the grammar misreads, each inside an async function. */
const MISREAD = [
  // every binary operator, and what follows the `!`
  '&&',
  '||',
  '??',
  '|',
  '^',
  '&',
  '==',
  '!=',
  '===',
  '!==',
  '<',
  '>',
  '<=',
  '>=',
  'in',
  'instanceof',
  '<<',
  '>>',
  '>>>',
  '+',
  '-',
  '*',
  '/',
  '%',
].flatMap((operator) => [`a ${operator} b!.c(d)`, `a ${operator} b!`]);

const MORE_MISREAD = [
  // every prefix operator
  ...['!', '-', '+', '~', 'typeof ', 'void ', 'delete ', '++', '--', '!!', '- -', 'a && !'].map(
    (prefix) => `${prefix}b!.c`,
  ),
  // the rest of the chain
  ...[
    'b![0]',
    'b!(c)',
    'b!`t`',
    'b!?.c',
    'b!?.(c)',
    'b!++',
    'b!.c--',
    'b!!',
    'b!.c!.d!(e)![0]!',
  ].map((chain) => `a && ${chain}`),
  'a && b!.c<T>(d)',
  'a && this!.#c!()',
  'a && /* x */ b /* y */ ! /* z */ .c()',
  'a && b!\n  // why\n  .c()\n  .d()',
  // `new` takes the first arguments of the chain
  'new B!',
  'new B!()',
  'new B!.C()',
  'new a.B!.C<T>(x).d',
  'new B!`t`',
  'new B!.C().d!()',
  'a && new B!.C(x).d',
  '!new B!.C',
  'new new B!()()',
  'new new B!.C().D!()',
  'new new B!',
  // an operator after the chain takes what it binds to
  'a && b!.c() === d',
  'a === b!.c && d',
  'a + b! * c',
  'a * b! + c',
  'a - b! - c',
  'a || b && c! === d && e',
  'a | b & c! === d + e! * f!.g',
  '!a! === b',
  '-a! * b',
  'a! && b! && c!',
  'a && b! in c',
  'a ?? b!.c ?? d',
  'a * b! ** c ** d',
  'a == b! > c',
  'a << b! > c',
  'a && typeof b!.c === "x"',
  // where an expression can stand
  'x = a && b!',
  'x ??= a || b!.c',
  'a && b! ? c : d',
  'a ? b && c! : d || e!',
  'f(a && b!, !c!)',
  '[...a || b!]',
  '{ x: a && b! }',
  '`${a && b!}`',
  '(a && b!, c)',
  '() => a && b!.c',
  'a[b + c!]',
  '(x = a || b!) => x',
  'a && (b + c!.d)',
  'await (a || b!)',
  'class { x = a && b!; }',
  // casts
  'a || b as T',
  'a && b as T',
  'a === b as T',
  'a ?? b as T ?? c',
  'a | b as T',
  'a || b satisfies T',
  'a && b! as T',
  'a && b!.c as T satisfies U',
  'a && b as T && c',
  'await f() as T',
  'await f() as T satisfies U',
  '!await f() as T',
  'a && await f() as T || b',
  'a + await f() as T',
  'a && b! + await f!() as T === c',
  'a - await c as T * d',
  'a + b * await c as T',
  'typeof await b!.c as T === c',
  'a ?? await b as T ?? c',
  'f(await a as T, b || c! as U)',
  'a || [b] as const',
  'await f() as const',
  // `**` is the one operator that the grammar binds looser than a cast
  'a ** b as T',
  'a * b ** c satisfies T',
  'a ** b as T ** c',
  'a ** b ** c as T && d',
  'a ** b! as T',
  // `yield` takes all that follows
  'yield a && b!.c()',
  'yield* a || b!',
  'yield a || b as T',
  // the grammar has the operator before a generic call in its callee
  'await g<T>(x)!',
  '!g<T>(x)!.c()',
  'a && await g<T>(x)![0]',
  '-g<T>(x)!.c<U>()!',
  // in what an expression read again holds
  'a && b!.map((x) => x || c!.d(x))',
  'new B!.C(a && b!.c())',
  'a || b![c && d!]',
  'a && b!`${c || d!}`',
  'a && ((x = c || d!) => x)!(e)',
];

/** Forms it reads as tsc does. */
const AS_IT_IS = [
  'a!.b!(c)',
  'a! && b',
  'a!',
  'a = b!',
  'a += b!.c',
  'a ? b : c!.d',
  '(a, b!.c)',
  '(a && b)!.c',
  'await a!.b()',
  'a && await b!.c()',
  '() => a!',
  'a ** b!.c',
  'a != b',
  'a !== !b',
  '!a',
  'f(!a)',
  'a as T',
  'a! as T',
  '(await a) as T',
  '(a || b) as T',
  'a + b as T',
  'a < b as T',
  '!a as T',
  'a ** (b as T)',
  'yield a!',
  'yield a as T',
  'yield_(a!)',
  '`!${a}!`',
  '"b!.c"',
  '/b!/.test(a)',
  'a /* b! as T */ && c',
];

const inAsync = (code: string): string =>
  `async function* f() {\n  return ${code.startsWith('{') ? `(${code})` : code};\n}\n`;

describe.each(PATHS)('the tree of an expression is the compiler`s (%s)', (path) => {
  it.each([...MISREAD, ...MORE_MISREAD])('%s', async (code) => {
    const source = inAsync(code);
    const [before, after] = await onTree(source, path, (root) => [
      byGrammar(root, source),
      byGrammar(rebindOperators(root), source),
    ]);
    const want = byCompiler(source, path);
    expect(after).toEqual(want);
    // Else the form shows nothing.
    expect(before).not.toEqual(want);
  });

  it.each(AS_IT_IS)('and the tree itself when there is nothing to do: %s', async (code) => {
    const source = inAsync(code);
    await onTree(source, path, (root) => {
      expect(byGrammar(root, source)).toEqual(byCompiler(source, path));
      expect(rebindOperators(root)).toBe(root);
    });
  });
});

describe('an old assertion, in a .ts file alone', () => {
  it.each(['<T>a!.b', '<T>a!', 'a && <T>b!.c', '<T>a! + b', '<T>await f() as U', '!<T>a!.b()'])(
    '%s',
    async (code) => {
      const source = inAsync(code);
      const read = await onTree(source, 'a.ts', (root) => byGrammar(rebindOperators(root), source));
      expect(read).toEqual(byCompiler(source, 'a.ts'));
    },
  );
});

/** Numbers from 0 to 1 that are the same at every run (mulberry32). */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Whether tsc has a syntax error for `source` (a program would say it too, and takes 3 seconds more here). */
function isRefused(source: string, path: string): boolean {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const errors: unknown = Reflect.get(file, 'parseDiagnostics');
  if (!Array.isArray(errors)) throw new Error('no parseDiagnostics');
  return errors.length > 0;
}

/** Expressions of every operator above, in and out of brackets. */
function expressionsOf(random: () => number): () => string {
  const pick = (from: readonly string[]): string => from[Math.floor(random() * from.length)] ?? '';
  const upTo = (n: number): readonly number[] => [...Array(Math.floor(random() * n)).keys()];
  const OPERATORS = '&& || | ^ & === > <= in instanceof << + * **'.split(' ');
  const atom = (depth: number): string =>
    random() < 0.2 && depth < 3
      ? `(${expression(depth + 1)})`
      : pick(['a', 'this', 'f(x)', 'o.p', 'o[0]', 'new B', 'new B()', 'new B!()', 'new B!.C()']);
  const operand = (depth: number): string =>
    pick(['', '', '', '!', '-', 'typeof ', 'void ', '!!', 'await ']) +
    atom(depth) +
    upTo(4)
      .map(() => pick(['!', '!', '!.c', '.d', '![1]', '!(y)', '(z)', '!?.e', '!`t`']))
      .join('');
  // After a type `|`, `&`, `<` and `[` are the type's.
  const cast = (): string =>
    random() < 0.15
      ? `${pick([' as T', ' satisfies U'])}${pick([' && a', ' === b!', ' * c', ''])}`
      : '';
  const expression = (depth: number): string =>
    operand(depth) +
    cast() +
    upTo(5)
      .map(() => ` ${pick(OPERATORS)} ${operand(depth)}`)
      .join('')
      .replace(/^ (?:[|&]|<<) /, ' + ') +
    cast();
  return () => expression(0);
}

describe.each(PATHS)('any expression (%s)', (path) => {
  it('of 3,000 made by chance each is read as the compiler reads it', async () => {
    const next = expressionsOf(randomOf(15));
    const wrong: unknown[] = [];
    let changed = 0;
    for (let i = 0; i < 3000; i += 1) {
      const source = inAsync(next());
      await onTree(source, path, (root) => {
        const read = rebindOperators(root);
        // `-a ** b` and `new B?.c` are no TypeScript.
        if (root.hasError === true || isRefused(source, path)) return;
        if (read !== root) changed += 1;
        const [got, want] = [byGrammar(read, source), byCompiler(source, path)];
        if (got.join('\n') !== want.join('\n')) wrong.push({ source, got, want });
      });
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(changed).toBeGreaterThan(1000);
  });
});

/** What the fields of `path` lead to from `node`. */
const field = (node: SyntaxNode | null | undefined, ...path: readonly string[]) =>
  path.reduce<SyntaxNode | null | undefined>((n, name) => n?.childForFieldName(name), node);

describe('a node of the new tree', () => {
  const source = 'x(1);\nconst y = a &&\n  /* é */ b!\n    .c(d) === e;\n';
  const LINES = source.split('\n');
  const at = ({ row, column }: SyntaxNode['startPosition']): number =>
    LINES.slice(0, row).reduce((sum, line) => sum + line.length + 1, column);
  it('has the text and the place of its code', async () => {
    await onTree(source, 'a.ts', (root) => {
      const wrong: string[] = [];
      const visit = (node: SyntaxNode): void => {
        if (node.text !== source.slice(node.startIndex, node.endIndex)) wrong.push(node.type);
        if (at(node.startPosition) !== node.startIndex) wrong.push(`${node.type} start`);
        if (at(node.endPosition) !== node.endIndex) wrong.push(`${node.type} end`);
        node.namedChildren.forEach(visit);
      };
      const read = rebindOperators(root);
      expect(read).not.toBe(root);
      visit(read);
      expect(wrong).toEqual([]);
    });
  });

  it('has the fields of its kind', async () => {
    await onTree('a && new B!.C<T>(x).d! === e;', 'a.ts', (root) => {
      const and = rebindOperators(root).namedChildren[0]?.namedChildren[0];
      const texts = [
        ['left'],
        ['operator'],
        ['right', 'left'],
        ['right', 'operator'],
        ['right', 'right'],
      ].map((path) => field(and, ...path)?.text);
      expect(texts).toEqual(['a', '&&', 'new B!.C<T>(x).d!', '===', 'e']);
      const made = field(
        and?.childForFieldName('right')?.childForFieldName('left')?.namedChildren[0],
        'object',
      );
      expect(
        ['constructor', 'type_arguments', 'arguments', 'function'].map(
          (name) => field(made, name)?.text,
        ),
      ).toEqual(['B!.C', '<T>', '(x)', undefined]);
    });
  });
});

const FIELDS = [
  'left',
  'right',
  'operator',
  'argument',
  'object',
  'property',
  'index',
  'function',
  'constructor',
  'arguments',
  'type_arguments',
  'optional_chain',
];

/** All of `node` but its place. */
const whole = (node: SyntaxNode): unknown => [
  node.type,
  node.text,
  FIELDS.map((name) => [name, field(node, name)?.type, field(node, name)?.text]),
  node.namedChildren.map(whole),
];

/** The first node with the text `code` under `root`, the outermost. */
function nodeOf(root: SyntaxNode, code: string): SyntaxNode | undefined {
  if (root.text === code && root.type !== 'expression_statement') return root;
  for (const child of root.namedChildren) {
    const found = nodeOf(child, code);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe.each(PATHS)(
  'is the node that the grammar makes of its code in parentheses (%s)',
  (path) => {
    it.each([
      'b!.c<T>(d)',
      'b!?.c',
      'b!.#c',
      'b![0]',
      'b!?.[0]',
      'b!?.(d)',
      'b!`t`',
      'b!++',
      'b!.c--',
      'b /* x */ ! /* y */ .c(/* z */ d)',
      'new B!.C<T>(x)',
      'new B!.C(/* x */ d)',
      'new B!',
      'typeof b!.c',
      'await b!.c',
      '++b!.c',
      'b as T',
      'b satisfies T<U>',
      '[b] as const',
      'b! as /* x */ T',
    ])('%s', async (code) => {
      const [read, plain] = await Promise.all(
        [`a || ${code};`, `a || (${code});`].map((source) =>
          onTree(source, path, (root) => {
            const node = nodeOf(rebindOperators(root), code);
            return node === undefined ? undefined : whole(node);
          }),
        ),
      );
      expect(read).toBeDefined();
      expect(read).toEqual(plain);
    });
  },
);

// ── What an extract tells ──

/** Each CALL as `<kind> <receiver>.<callee> <range>`, in order of place. */
const calls = (file: ExtractedFile): readonly string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map(({ properties: p, range }) => {
      const receiver = p['receiver_text'] === undefined ? '' : `${String(p['receiver_text'])}.`;
      return `${String(p['kind'])} ${receiver}${String(p['callee_name'])} ${formatRange(range)}`;
    })
    .toSorted((a, b) => a.localeCompare(b));

describe.each(PATHS)('a call after an operator (%s)', (path) => {
  it.each<readonly [code: string, ...calls: string[]]>([
    // excalidraw's actions, zod's schemas.ts, mastra's agent.ts
    ['!this.checked!(s);', 'call this.checked 1:1-1:17'],
    ['n > max && ch.def.when!(p);', 'call ch.def.when 1:11-1:26'],
    ['a && b!.c();', 'call b!.c 1:5-1:11'],
    ['a && b!.c() === d!.e();', 'call b!.c 1:5-1:11', 'call d!.e 1:16-1:22'],
    ['a && b!.c!();', 'call b!.c 1:5-1:12'],
    ['!f!(x);', 'call f 1:1-1:6'],
    ['new B!();', 'new B 1:0-1:8'],
    ['new a.B!.C(x).d();', 'call new a.B!.C(x).d 1:0-1:17', 'new a.B!.C 1:0-1:13'],
    ['a || f!`x`;', 'call f 1:5-1:10'],
    ['a && b![0]!();'],
    ['a && b!.map((x) => x || c!.d(x));', 'call b!.map 1:5-1:32', 'call c!.d 1:24-1:31'],
    ['new B!.C(a && b!.c());', 'call b!.c 1:14-1:20', 'new B!.C 1:0-1:21'],
  ])('%s', async (source, ...want) => {
    const file = await extract(source, path);
    expect(calls(file)).toEqual(want);
    expect(file.syntaxError).toBeUndefined();
  });

  it('the same below blank lines, where the tree begins after them', async () => {
    const file = await extract(`${'\n'.repeat(40)}a && b!.c!();`, path);
    expect(calls(file)).toEqual(['call b!.c 41:5-41:12']);
  });

  it('after a `!` on a type, which is no TypeScript, nothing is lost', async () => {
    expect(calls(await extract('a || b as T! && c.d();', path))).toEqual(['call c.d 1:16-1:21']);
  });

  it('the same in a file that is damaged elsewhere', async () => {
    const file = await extract('a && b!.c();\nlet x = ;\n', path);
    expect(calls(file)).toEqual(['call b!.c 1:5-1:11']);
    expect(file.syntaxError).toBeDefined();
  });

  it.each([
    ['await f() as T', 'await f 1:28-1:37'],
    ['await o.f() satisfies T', 'await o.f 1:28-1:39'],
    ['!await f() as T', 'await f 1:29-1:38'],
    ['a && await f!(x) as T || b', 'await f 1:33-1:44'],
  ])('an awaited call is one under a cast: %s', async (code, want) => {
    expect(calls(await extract(`async function h() { return ${code}; }`, path))).toEqual([want]);
  });
});

it('a call after an operator in JSX', async () => {
  const file = await extract('const q = <p x={a && b!.c()}>{d || e!.f()}</p>;', 'a.tsx');
  expect(calls(file)).toEqual(['call b!.c 1:21-1:27', 'call e!.f 1:35-1:41']);
});

it('a comment before the operand is none of the digest (body-hash.ts)', async () => {
  const [read, plain] = await Promise.all(
    ['/* x */', '       '].map(async (gap) => {
      const file = await extract(`function f() { return a && ${gap} b!; }`, 'a.ts');
      return file.nodes.find((n) => n.label === 'METHOD')?.properties['body_hash'];
    }),
  );
  expect(read).toBeDefined();
  expect(read).toBe(plain);
});

/** What differs for the text alone: digests, and a receiver as written. */
const TEXTUAL = new Set(['body_hash', 'revision_id', 'receiver_text']);

const told = (file: ExtractedFile): readonly string[] =>
  [
    ...file.nodes.map((n) => [
      n.label,
      n.id,
      formatRange(n.range),
      Object.entries(n.properties).filter(([key]) => !TEXTUAL.has(key)),
    ]),
    ...file.edges.map((e) => [e.type, e.from.key, e.to.key]),
    ...file.refSites,
  ]
    .map((each) => JSON.stringify(each))
    .toSorted();

describe.each(PATHS)('a `!` after an operator and a space in its place (%s)', (path) => {
  const BODY = [
    'export function f(a: any, b: any, c: any) {',
    '  if (a && b!.ok() === c) { a!.go(); }',
    '  while (!b!.c || a > c! && b!.d(a)) { b = a ?? c!.next(); }',
    '  const g = (x: any) => x || b!.c!(x);',
    '  return a && b!.c ? !g!(a) : -c!.d;',
    '}',
    '',
  ].join('\n');

  it('tell the same', async () => {
    const plain = BODY.replaceAll(/(?<=[\w)])!(?!=)/g, ' ');
    expect(told(await extract(BODY, path))).toEqual(told(await extract(plain, path)));
  });
});

describe('code that is not finished', () => {
  it('is read, wherever it ends', async () => {
    const code = 'x = a && new B!.C<T>(d)![0] === await e!.f!() as T || !(g! && h)!.i;';
    for (let end = 1; end <= code.length; end += 1) {
      const file = await extract(code.slice(0, end), 'a.ts');
      expect(file.path).toBe('a.ts');
    }
  });
});
