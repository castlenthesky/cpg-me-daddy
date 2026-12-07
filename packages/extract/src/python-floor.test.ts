// BMO-160 1a part B (R5, R6; decisions 322, 322b, 336, 336b): pythonFloorOf, a Python file's syntax
// floor, on real trees (the pinned wasm grammar), and ExtractedFile.pythonFloor. Expected values come
// from the spec's form rules and from CPython: every form row's text fails ast.parse on CPython 3.11
// and parses on its release (3.12, 3.14 or 3.15), and every near-miss parses on 3.11 (checked on
// 3.11.14, 3.12.16, 3.14.2 and 3.15.2; node_modules/.ctl/pv/red/cpython-check.txt). Each tree shape a
// value depends on (the node at `at`, an ERROR around a form) is guarded in the test.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { ExtractOutcome, FloorForm, PythonFloor, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonFloorOf } from './python-floor';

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

/** Parses `text` as `language` and runs `use` on its root, releasing the tree whatever happens. */
async function onTree<T>(
  text: string,
  use: (root: SyntaxNode) => T,
  language: 'python' | 'typescript' = 'python',
): Promise<T> {
  const key = wsPath(language === 'python' ? 'm.py' : 'm.ts');
  const parsed = await service.parse({ key, text, language });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const at = (n: SyntaxNode): string =>
  `${String(n.startPosition.row + 1)}:${String(n.startPosition.column)}`;

/** Every named node in pre-order, as `type@line:column`; `inError` keeps only those under an ERROR. */
function nodes(root: SyntaxNode, inError = false): string[] {
  const out: string[] = [];
  const visit = (n: SyntaxNode, under: boolean) => {
    if (!inError || under) out.push(`${n.type}@${at(n)}`);
    for (const c of n.namedChildren) visit(c, under || n.type === 'ERROR');
  };
  visit(root, false);
  return out;
}

/** The node type each form's `at` names (the spec's "at = ..."). */
const NODE_OF: Readonly<Record<FloorForm, readonly string[]>> = {
  'type-parameters': ['type_parameter'],
  'type-alias': ['type_alias_statement'],
  'fstring-nested-quote': ['interpolation'],
  'fstring-backslash': ['interpolation'],
  'fstring-comment': ['interpolation'],
  'fstring-newline': ['interpolation'],
  'fstring-nested-depth': ['interpolation'],
  't-string': ['string'],
  'except-without-parens': ['except_clause'],
  'comprehension-unpacking': ['list_comprehension', 'set_comprehension', 'generator_expression'],
};

const floor = (release: PythonFloor['release'], form: FloorForm, where: string): PythonFloor => ({
  release,
  form,
  at: where,
});

type Row = readonly [name: string, text: string, expected: PythonFloor];

interface Reading {
  /** The tree's hasError: false for every row, so a wrong undefined cannot pass for an ERROR. */
  readonly damaged: boolean;
  /** The shape guard: a node of the form's type starts at the expected `at`. */
  readonly shaped: boolean;
  readonly floor: PythonFloor | undefined;
}

async function readForm(text: string, expected: PythonFloor): Promise<Reading> {
  return onTree(text, (root) => {
    const here = nodes(root);
    return {
      damaged: root.hasError === true,
      shaped: NODE_OF[expected.form].some((type) => here.includes(`${type}@${expected.at}`)),
      floor: pythonFloorOf(root),
    };
  });
}

/** What readForm gives for a form row: a clean tree, the node in place, the floor. */
const formReading = (expected: PythonFloor): Reading => ({
  damaged: false,
  shaped: true,
  floor: expected,
});

async function readNearMiss(text: string): Promise<Omit<Reading, 'shaped'>> {
  return onTree(text, (root) => ({ damaged: root.hasError === true, floor: pythonFloorOf(root) }));
}

// PEP 695 (Type Parameter Syntax); What's New in Python 3.12: generic functions and classes.
const TYPE_PARAMETERS: readonly Row[] = [
  ['tp-def', `def f[T](x: T) -> T:\n    return x\n`, floor('3.12', 'type-parameters', '1:5')],
  ['tp-class', `class C[T]:\n    pass\n`, floor('3.12', 'type-parameters', '1:7')],
  ['tp-async', `async def g[T]():\n    pass\n`, floor('3.12', 'type-parameters', '1:11')],
  [
    'tp-method',
    `class C:\n    def m[T](self, x: T) -> T:\n        return x\n`,
    floor('3.12', 'type-parameters', '2:9'),
  ],
  [
    'tp-decorated-splat',
    `@d\ndef f[*Ts, **P]():\n    pass\n`,
    floor('3.12', 'type-parameters', '2:5'),
  ],
  ['tp-bound', `def f[T: int]():\n    pass\n`, floor('3.12', 'type-parameters', '1:5')],
];

// PEP 695; What's New in Python 3.12: the `type` statement.
const TYPE_ALIAS: readonly Row[] = [
  ['ta-plain', `type X = int\n`, floor('3.12', 'type-alias', '1:0')],
  ['ta-generic', `type L[T] = list[T]\n`, floor('3.12', 'type-alias', '1:0')],
  ['ta-nested', `def f():\n    type X = int\n`, floor('3.12', 'type-alias', '2:4')],
  // UTF-16 columns: é is one code unit, 😀 two (four UTF-8 bytes), so `type` is at column 11.
  ['ta-utf16', `s = "é😀"; type X = int\n`, floor('3.12', 'type-alias', '1:11')],
];

// PEP 701 (Syntactic formalization of f-strings); What's New in Python 3.12: quote reuse, backslashes
// and comments in replacement fields, multi-line fields, arbitrary nesting.
const FSTRING: readonly Row[] = [
  ['nq-double', `x = f"{"a"}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-single', `x = f'{'a'}'\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-inner-fstring', `x = f"{f"{y}"}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-inner-prefix', `x = f"{b"a"}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-outer-prefix', `x = rf"{"a"}"\n`, floor('3.12', 'fstring-nested-quote', '1:7')],
  ['nq-triple', `x = f"""{"""a"""}"""\n`, floor('3.12', 'fstring-nested-quote', '1:8')],
  // The innermost "a" reuses the outer f-string's quote through the middle f'...'. The nearest
  // enclosing f-string whose delimiter "a"'s starts with is the outer one: its field, 1:6.
  ['nq-through-nested', `x = f"{f'{"a"}'}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  // 'a' reuses the middle f'...''s quote, not the outer one's: the middle f-string's field, 1:9.
  ['nq-nearest', `x = f"{f'{'a'}'}"\n`, floor('3.12', 'fstring-nested-quote', '1:9')],
  // Sabotage gap (mutant #19): the NEAREST enclosing f-string wins. The inner """a""" starts with
  // the middle f"..."'s quote and with the outer f"""..."""'s; the middle " does not reuse the
  // outer """, so the only reuse is the inner string's, in the middle f-string's field, 1:11
  // (searched outermost first it would be the outer field, 1:8). 3.11 rejects it, 3.12 and 3.14 accept
  // it, and the tree is clean.
  [
    'nq-nearest-over-outer',
    `x = f"""{f"{"""a"""}"}"""\n`,
    floor('3.12', 'fstring-nested-quote', '1:11'),
  ],
  // Starts with, not equals: """ starts with ".
  ['nq-starts-with', `x = f"{"""a"""}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  // A capital F prefix is an f-string too.
  ['nq-capital-f', `x = F"{"a"}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-in-call', `x = f"{g("a")}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['nq-in-spec-expr', `x = f"{y:{"a"}}"\n`, floor('3.12', 'fstring-nested-quote', '1:6')],
  ['bs-expr', `x = f"{'\\n'.join(y)}"\n`, floor('3.12', 'fstring-backslash', '1:6')],
  // A format_expression inside the specifier counts.
  ['bs-spec-expr', `x = f"{y:{'\\t'}}"\n`, floor('3.12', 'fstring-backslash', '1:6')],
  // No escape_sequence node holds these backslashes: a raw string's, an unknown escape's (\d), and a
  // line_continuation's. The field's text holds each.
  ['bs-raw', `x = f"{r'\\d'}"\n`, floor('3.12', 'fstring-backslash', '1:6')],
  ['bs-plain', `x = f"{'\\d'}"\n`, floor('3.12', 'fstring-backslash', '1:6')],
  ['bs-continuation', `x = f"""{a + \\\nb}"""\n`, floor('3.12', 'fstring-backslash', '1:8')],
  ['cm-triple', `x = f"""{y # c\n}"""\n`, floor('3.12', 'fstring-comment', '1:8')],
  // The comment is inside a parenthesized expression, not a direct child of the field.
  ['cm-deep', `x = f"""{(y # c\n)}"""\n`, floor('3.12', 'fstring-comment', '1:8')],
  ['nl-binary', `x = f"{y\n+ 1}"\n`, floor('3.12', 'fstring-newline', '1:6')],
  ['nl-tuple', `x = f'{(y,\nz)}'\n`, floor('3.12', 'fstring-newline', '1:6')],
  // Decided per f-string: the outer f"""...""" may hold a newline, the inner f'...' may not. Its
  // field, 1:11.
  ['nl-per-fstring', `x = f"""{f'{y\n}'}"""\n`, floor('3.12', 'fstring-newline', '1:11')],
  ['nd-three', `x = f"{y:{z:{w}}}"\n`, floor('3.12', 'fstring-nested-depth', '1:6')],
];

// PEP 750 (Template Strings); What's New in Python 3.14: the t and T prefixes, alone or with r/R.
const T_STRING: readonly Row[] = [
  ['ts-lower', `x = t"a{b}"\n`, floor('3.14', 't-string', '1:4')],
  ['ts-upper', `x = T"a"\n`, floor('3.14', 't-string', '1:4')],
  ['ts-rt', `x = rt"a"\n`, floor('3.14', 't-string', '1:4')],
  ['ts-Tr', `x = Tr'a'\n`, floor('3.14', 't-string', '1:4')],
  ['ts-triple', `x = t'''a'''\n`, floor('3.14', 't-string', '1:4')],
];

// PEP 758 (Allow except and except* expressions without parentheses); What's New in Python 3.14.
const EXCEPT: readonly Row[] = [
  [
    'ex-two',
    `try:\n    pass\nexcept A, B:\n    pass\n`,
    floor('3.14', 'except-without-parens', '3:0'),
  ],
  [
    'ex-star',
    `try:\n    pass\nexcept* A, B:\n    pass\n`,
    floor('3.14', 'except-without-parens', '3:0'),
  ],
  [
    'ex-three-dotted',
    `try:\n    pass\nexcept A, b.B, C:\n    pass\n`,
    floor('3.14', 'except-without-parens', '3:0'),
  ],
  [
    'ex-second-clause',
    `try:\n    pass\nexcept A:\n    pass\nexcept B, C:\n    pass\n`,
    floor('3.14', 'except-without-parens', '5:0'),
  ],
  // The last type is a member (an attribute), not an identifier.
  [
    'ex-member',
    `try:\n    pass\nexcept A, b.B:\n    pass\n`,
    floor('3.14', 'except-without-parens', '3:0'),
  ],
];

// PEP 798 (Unpacking in Comprehensions); What's New in Python 3.15.
const COMPREHENSION: readonly Row[] = [
  ['cu-list', `x = [*a for a in b]\n`, floor('3.15', 'comprehension-unpacking', '1:4')],
  ['cu-set', `x = {*a for a in b}\n`, floor('3.15', 'comprehension-unpacking', '1:4')],
  ['cu-generator', `x = (*a for a in b)\n`, floor('3.15', 'comprehension-unpacking', '1:4')],
];

describe('pythonFloorOf: one row per form variant (R5)', () => {
  it.each(TYPE_PARAMETERS)('%s: type-parameters, 3.12 (PEP 695)', async (_n, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
  it.each(TYPE_ALIAS)('%s: type-alias, 3.12 (PEP 695)', async (_n, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
  it.each(FSTRING)('%s: an f-string form, 3.12 (PEP 701)', async (_n, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
  it.each(T_STRING)('%s: t-string, 3.14 (PEP 750)', async (_n, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
  it.each(EXCEPT)('%s: except-without-parens, 3.14 (PEP 758)', async (_n, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
  it.each(COMPREHENSION)(
    '%s: comprehension-unpacking, 3.15 (PEP 798)',
    async (_n, text, expected) => {
      expect(await readForm(text, expected)).toEqual(formReading(expected));
    },
  );
});

describe('pythonFloorOf: near-misses are no form (R5; each parses on CPython 3.11)', () => {
  it.each([
    // PEP 695's near-misses: subscripts in annotations and expressions
    ['near-annotation', `x: list[int] = []\n`],
    ['near-dict-annotation', `x: dict[str, int]\n`],
    ['near-subscript', `a[T]\n`],
    ['near-def-annotations', `def f(x: list[int]) -> dict[str, int]:\n    pass\n`],
    // `type` as a name
    ['near-type-assign', `type = 1\n`],
    ['near-type-call', `type(x)\n`],
    ['near-type-attr', `x.type\n`],
    ['near-type-def', `def type():\n    pass\n`],
    // PEP 701's near-misses: a different quote, a triple-quoted outer string
    ['near-fq-single-in-double', `x = f"{'a'}"\n`],
    ['near-fq-double-in-single', `x = f'{"a"}'\n`],
    ['near-fq-single-in-triple', `x = f"""{'a'}"""\n`],
    ['near-fq-double-in-triple', `x = f"""{"a"}"""\n`],
    // a backslash in the f-string's text outside any field
    ['near-backslash-literal', `x = f"a\\n{y}"\n`],
    // a backslash in the format_specifier's own literal text: CPython 3.11 accepts it
    ['spec-backslash', `x = f"{y:\\x3e10}"\n`],
    ['near-hash-in-string', `x = f"{'#'}"\n`],
    ['near-newline-triple', `x = f"""{a +\nb}"""\n`],
    ['near-depth-two', `x = f"{y:{w}}"\n`],
    // The depth counts within one f-string: the nested f'...' starts it again (two, then two).
    ['nd-nested-fstring', `x = f"{x:{f'{y:{z}}'}}"\n`],
    // PEP 750's near-misses
    ['near-fstring', `x = f"x"\n`],
    ['near-rb', `x = rb"x"\n`],
    ['near-identifier-t', `t = 1\nx = t\n`],
    ['near-t-in-content', `x = 't"x"'\n`],
    // PEP 758's near-misses: parenthesized, one type, `as`, bare
    ['near-except-tuple', `try:\n    pass\nexcept (A, B):\n    pass\n`],
    ['near-except-tuple-as', `try:\n    pass\nexcept (A, B) as e:\n    pass\n`],
    ['near-except-one', `try:\n    pass\nexcept A:\n    pass\n`],
    ['near-except-one-as', `try:\n    pass\nexcept A as e:\n    pass\n`],
    ['near-except-star-tuple', `try:\n    pass\nexcept* (A, B):\n    pass\n`],
    ['near-bare-except', `try:\n    pass\nexcept:\n    pass\n`],
    // PEP 798's near-misses: unpacking outside a comprehension's body
    ['near-star-target', `a, *b = c\n`],
    ['near-list-splats', `x = [*a, *b]\n`],
    ['near-call-splat', `f(*a)\n`],
    ['near-dict-splats', `x = {**a, **b}\n`],
    ['near-splat-in-iterable', `x = [y for y in (*a, *b)]\n`],
  ])('%s', async (_name, text) => {
    expect(await readNearMiss(text)).toEqual({ damaged: false, floor: undefined });
  });

  // Not a CPython near-miss: every release rejects it (3.11 to 3.13 "multiple exception types must be
  // parenthesized", 3.14 and 3.15 "... when using 'as'"). By the contract it is no form (`as` is
  // there), and the pinned grammar parses it clean, as A then `B as e`.
  it('ex-as-noparen: two types with `as` and no parentheses is no form', async () => {
    const text = `try:\n    pass\nexcept A, B as e:\n    pass\n`;
    expect(await readNearMiss(text)).toEqual({ damaged: false, floor: undefined });
  });

  it('an empty module has no floor', async () => {
    expect(await readNearMiss('')).toEqual({ damaged: false, floor: undefined });
  });
});

describe('pythonFloorOf: the floor is the highest release, the first such form in pre-order (R5)', () => {
  it.each<Row>([
    // a 3.14 form after a 3.12 one, and before one: the 3.14 form either way
    ['max-312-then-314', `type X = int\ny = t"a"\n`, floor('3.14', 't-string', '2:4')],
    ['max-314-then-312', `y = t"a"\ntype X = int\n`, floor('3.14', 't-string', '1:4')],
    [
      'max-315-314-312',
      `type X = int\ny = t"a"\nx = [*a for a in b]\n`,
      floor('3.15', 'comprehension-unpacking', '3:4'),
    ],
    // a 3.14 form inside a 3.12 one: the inner, higher one
    ['max-inside-312', `def f[T]():\n    return t"a"\n`, floor('3.14', 't-string', '2:11')],
    // two forms of one release: the first in pre-order (the def is visited before its body)
    [
      'pre-def-before-alias',
      `def f[T]():\n    type X = int\n`,
      floor('3.12', 'type-parameters', '1:5'),
    ],
    [
      'pre-alias-before-def',
      `type X = int\ndef f[T]():\n    pass\n`,
      floor('3.12', 'type-alias', '1:0'),
    ],
    // the clause is visited before the t-string in its block
    [
      'pre-except-before-tstring',
      `try:\n    pass\nexcept A, B:\n    x = t"a"\n`,
      floor('3.14', 'except-without-parens', '3:0'),
    ],
    // two fields of one f-string: the first field's form (a newline), not the second's (a backslash)
    ['pre-two-fields', `x = f"{y\n}{'\\n'}"\n`, floor('3.12', 'fstring-newline', '1:6')],
    // Pre-order, not the order of the `at` strings ('10:5' sorts before '2:0').
    [
      'pre-line-ten',
      `x = 1\ntype A = int\n${'y = 1\n'.repeat(7)}def f[T]():\n    pass\n`,
      floor('3.12', 'type-alias', '2:0'),
    ],
  ])('%s', async (_name, text, expected) => {
    expect(await readForm(text, expected)).toEqual(formReading(expected));
  });
});

describe('pythonFloorOf: never descends into an ERROR (R5)', () => {
  // Damaged trees (no CPython check: none parses anywhere). The guards pin where the ERROR sits.
  it('a t-string inside an ERROR subtree is not found', async () => {
    const [inError, got] = await onTree(`x = t"a" +\ny = 2\n`, (root) => [
      nodes(root, true),
      pythonFloorOf(root),
    ]);
    expect(inError).toContain('string@1:4');
    expect(got).toBeUndefined();
  });

  it('an unpacking comprehension inside an ERROR subtree is not found', async () => {
    const [inError, got] = await onTree(`x = [*a for a in b] +\ny = 2\n`, (root) => [
      nodes(root, true),
      pythonFloorOf(root),
    ]);
    expect(inError).toContain('list_comprehension@1:4');
    expect(got).toBeUndefined();
  });

  it('the form outside the ERROR is the floor, not the higher one inside it', async () => {
    const [inError, got] = await onTree(`type X = int\nx = t"a" +\ny = 2\n`, (root) => [
      nodes(root, true),
      pythonFloorOf(root),
    ]);
    expect(inError).toContain('string@2:4');
    expect(inError).not.toContain('type_alias_statement@1:0');
    expect(got).toEqual(floor('3.12', 'type-alias', '1:0'));
  });

  it('a root that is an ERROR gives undefined, though a t-string is under it', async () => {
    const [type, all, got] = await onTree(`x = [1, 2 t"a"\n`, (root) => [
      root.type,
      nodes(root),
      pythonFloorOf(root),
    ]);
    expect(type).toBe('ERROR');
    expect(all).toContain('string@1:10');
    expect(got).toBeUndefined();
  });

  it('damage elsewhere does not hide a form outside the ERROR', async () => {
    const [damaged, inError, got] = await onTree(`f(t"a" +)\n`, (root) => [
      root.hasError,
      nodes(root, true),
      pythonFloorOf(root),
    ]);
    expect(damaged).toBe(true);
    expect(inError).not.toContain('string@1:2');
    expect(got).toEqual(floor('3.14', 't-string', '1:2'));
  });
});

// R6: the Python extractor sets ExtractedFile.pythonFloor from pythonFloorOf(request.root) when it is
// defined, on the file of an ok and of a truncated outcome; absent (no key) otherwise.
describe('ExtractedFile.pythonFloor (R6)', () => {
  const REV = '5d'.repeat(32);
  const extractPython = (root: SyntaxNode, budget?: { maxNodes: number }): ExtractOutcome =>
    createExtractor().extract({
      path: wsPath('m.py'),
      grammarId: 'python',
      root,
      revision_id: REV,
      lineCount: 2,
      ...(budget !== undefined ? { budget } : {}),
    });

  it('is set on the file of an ok outcome', async () => {
    const outcome = await onTree(`x = 1\ny = t"a"\n`, (root) => extractPython(root));
    expect(outcome.kind).toBe('ok');
    expect(outcome.kind !== 'failed' && outcome.file.pythonFloor).toEqual(
      floor('3.14', 't-string', '2:4'),
    );
  });

  it('is set on the file of a truncated outcome', async () => {
    const outcome = await onTree(`type X = int\ny = 2\n`, (root) =>
      extractPython(root, { maxNodes: 1 }),
    );
    expect(outcome.kind).toBe('truncated');
    expect(outcome.kind !== 'failed' && outcome.file.pythonFloor).toEqual(
      floor('3.12', 'type-alias', '1:0'),
    );
  });

  it('is absent, not undefined, when the file has no form', async () => {
    // A guard against an implementation that sets the key to undefined.
    const outcome = await onTree(`x = f"{'a'}"\ny = [*a, *b]\n`, (root) => extractPython(root));
    expect(outcome.kind).toBe('ok');
    expect(outcome.kind !== 'failed' && 'pythonFloor' in outcome.file).toBe(false);
  });

  it('a TypeScript file never has it', async () => {
    const outcome = await onTree(
      'type X = number;\nconst y = `a${1}`;\n',
      (root) =>
        createExtractor().extract({
          path: wsPath('m.ts'),
          grammarId: 'typescript',
          root,
          revision_id: REV,
          lineCount: 2,
        }),
      'typescript',
    );
    expect(outcome.kind).toBe('ok');
    expect(outcome.kind !== 'failed' && 'pythonFloor' in outcome.file).toBe(false);
  });
});
