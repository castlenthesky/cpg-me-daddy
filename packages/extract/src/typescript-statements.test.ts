// The TypeScript and TSX statement reader (U11.5 L6.2a, BMO-159; controller decisions 312, 314, 326)
// on real trees (the pinned wasm grammars). Expected values come from typescript-statements.ts's
// contract and the decisions it cites, never from running code: each line is one shape, its header's
// node type, `raises` when it raises, its calls' text and its closures, a body indented under it.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { buildMethodCfg } from './cfg/build';
import type { Header, StatementShape } from './cfg/types';
import type { SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { typescriptStatements } from './typescript-statements';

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

/** Parses `source` as `file` and runs `use` on its root, releasing the tree whatever happens. */
async function onTree<T>(source: string, file: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: wsPath(file), text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

/** The first node in pre-order that `match` accepts. */
function find(root: SyntaxNode, match: (node: SyntaxNode) => boolean): SyntaxNode {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (match(node)) return node;
    stack.push(...node.namedChildren.toReversed());
  }
  throw new Error('no such node');
}

function field(node: SyntaxNode, name: string): SyntaxNode {
  const child = node.childForFieldName(name);
  if (child === null) throw new Error(`no ${name} on ${node.type}`);
  return child;
}

/** The body of `function f`. */
const functionBody = (root: SyntaxNode): SyntaxNode =>
  field(
    find(
      root,
      (n) => n.type === 'function_declaration' && n.childForFieldName('name')?.text === 'f',
    ),
    'body',
  );

/** The body of the arrow bound to `const <name>`. */
const arrowBody = (root: SyntaxNode, name: string): SyntaxNode =>
  field(
    field(
      find(
        root,
        (n) => n.type === 'variable_declarator' && n.childForFieldName('name')?.text === name,
      ),
      'value',
    ),
    'body',
  );

const flat = (text: string): string => text.replaceAll(/\s+/g, ' ');

function hdr(header: Header): string {
  const parts = [header.node.type];
  if (header.raises) parts.push('raises');
  if (header.calls.length > 0) {
    parts.push(`calls=[${header.calls.map((call) => flat(call.text)).join('; ')}]`);
  }
  if (header.closures !== undefined) {
    const closures = header.closures.map((closure) => `${closure.type} ${flat(closure.text)}`);
    parts.push(`closures=[${closures.join('; ')}]`);
  }
  return parts.join(' ');
}

/** One line per shape, a body indented under its shape; an unread statement as UNREAD. */
function render(nodes: readonly SyntaxNode[], indent: string, out: string[]): void {
  const deeper = `${indent}  `;
  for (const node of nodes) {
    const shape: StatementShape | undefined = typescriptStatements.statement(node);
    if (shape === undefined) {
      out.push(`${indent}UNREAD ${node.type}`);
      continue;
    }
    renderShape(shape, indent, deeper, out);
  }
}

function renderElse(orelse: readonly SyntaxNode[], indent: string, out: string[]): void {
  if (orelse.length === 0) return;
  out.push(`${indent}else`);
  render(orelse, `${indent}  `, out);
}

function renderShape(shape: StatementShape, indent: string, deeper: string, out: string[]): void {
  switch (shape.kind) {
    case 'statement':
      out.push(`${indent}stmt ${shape.type} ${hdr(shape.header)}`);
      break;
    case 'return':
    case 'throw':
    case 'import':
      out.push(`${indent}${shape.kind} ${hdr(shape.header)}`);
      break;
    case 'break':
    case 'continue': {
      const label = shape.label === undefined ? '' : ` ${shape.label}`;
      out.push(`${indent}${shape.kind}${label} ${hdr(shape.header)}`);
      break;
    }
    case 'if':
      for (const branch of shape.branches) {
        out.push(`${indent}if ${hdr(branch.header)} truth=${String(branch.truth)}`);
        render(branch.body, deeper, out);
      }
      renderElse(shape.orelse, indent, out);
      break;
    case 'while':
      out.push(
        `${indent}while ${hdr(shape.header)} truth=${String(shape.truth)} back=${String(shape.backJumpRaises)}`,
      );
      render(shape.body, deeper, out);
      renderElse(shape.orelse, indent, out);
      break;
    case 'for':
      out.push(
        `${indent}for ${shape.forKind ?? 'python'} ${hdr(shape.header)}${shape.forKind === 'classic' ? ` truth=${String(shape.truth)}` : ''}`,
      );
      if (shape.init !== undefined)
        out.push(`${deeper}init ${shape.init.type} ${hdr(shape.init.header)}`);
      if (shape.update !== undefined) {
        out.push(`${deeper}update ${shape.update.type} ${hdr(shape.update.header)}`);
      }
      render(shape.body, deeper, out);
      renderElse(shape.orelse, indent, out);
      break;
    case 'do':
      out.push(`${indent}do ${hdr(shape.header)} truth=${String(shape.truth)}`);
      render(shape.body, deeper, out);
      break;
    case 'switch':
      out.push(`${indent}switch ${hdr(shape.header)}`);
      for (const clause of shape.clauses) {
        out.push(`${deeper}${clause.isDefault ? 'default' : 'case'} ${hdr(clause.header)}`);
        render(clause.body, `${deeper}  `, out);
      }
      break;
    case 'labeled':
      out.push(`${indent}label ${shape.label} ${hdr(shape.header)}`);
      render([shape.body], deeper, out);
      break;
    case 'block':
      out.push(`${indent}block ${hdr(shape.header)}`);
      render(shape.body, deeper, out);
      break;
    case 'try':
      out.push(`${indent}try ${hdr(shape.header)}${shape.star ? ' star' : ''}`);
      render(shape.body, deeper, out);
      for (const handler of shape.handlers) {
        out.push(`${indent}catch${handler.catchAll ? ' all' : ''} ${hdr(handler.header)}`);
        render(handler.body, deeper, out);
      }
      renderElse(shape.orelse, indent, out);
      if (shape.final !== undefined) {
        out.push(`${indent}finally ${hdr(shape.final.header)}`);
        render(shape.final.body, deeper, out);
      }
      break;
    default:
      out.push(`${indent}UNEXPECTED ${shape.kind}`);
  }
}

/** The rendered tier of `function f` (or of the arrow `const <arrow>`), or `NO TIER`. */
async function read(
  source: string,
  options: { readonly file?: string; readonly arrow?: string } = {},
): Promise<string[]> {
  return onTree(source, options.file ?? 'main.ts', (root) => {
    const body = options.arrow === undefined ? functionBody(root) : arrowBody(root, options.arrow);
    const list = typescriptStatements.methodBody(body);
    if (list === undefined) return ['NO TIER'];
    const out: string[] = [];
    render(list, '', out);
    return out;
  });
}

/** `source`'s lines as the body of `function f` (async when asked). */
const inF = (lines: readonly string[], prefix = ''): string =>
  `${prefix}function f(a) {\n${lines.map((l) => `  ${l}`).join('\n')}\n}\n`;

const EXPR = 'stmt expression expression_statement';

describe('typescriptStatements: statement lists (decision 326 Q3)', () => {
  it('drops comments, empty statements, hoisted functions, type-only and ambient statements', async () => {
    const lines = await read(
      inF([
        '// c',
        ';',
        'function g() {}',
        'function* h() {}',
        'interface I {}',
        'type T = number;',
        'declare const z: number;',
        'const enum CE { A }',
        'enum E { A }',
        'class C {}',
        'abstract class A {}',
        'debugger;',
      ]),
    );
    expect(lines).toEqual([
      'stmt enum enum_declaration raises',
      'stmt class class_declaration raises closures=[class_body {}]',
      'stmt class abstract_class_declaration raises closures=[class_body {}]',
      'stmt debugger debugger_statement',
    ]);
  });

  it('filters a nested block the same way, and reads a one-statement body as a list of it', async () => {
    const lines = await read(
      inF(['if (a) { function g() {} ; }', 'if (a) ;', 'if (a) g();', '{ function h() {} g(); }']),
    );
    expect(lines).toEqual([
      'if if_statement raises truth=undefined',
      'if if_statement raises truth=undefined',
      'if if_statement raises truth=undefined',
      `  ${EXPR} raises calls=[g()]`,
      'block statement_block',
      `  ${EXPR} raises calls=[g()]`,
    ]);
  });

  it('gives no flow reader until L6.3', () => {
    expect(typescriptStatements.flow).toBeUndefined();
  });
});

describe('typescriptStatements: no tier (decisions 312 Q2, 326)', () => {
  it.each([
    ['an ERROR node', 'function f() { g(a }\n'],
    ['an anonymous MISSING token and no ERROR', 'function f() { if (a { g(); } }\n'],
    ['a named MISSING node', 'function f() { return a +; }\n'],
    ['a using declaration', 'function f() {\n  using r = open();\n}\n'],
    ['an await using declaration', 'async function f() {\n  await using s = open();\n}\n'],
    [
      'a using declaration in a nested block',
      'function f() {\n  if (a) {\n    using r = open();\n  }\n}\n',
    ],
  ])('answers no tier for %s', async (_what, source) => {
    expect(await read(source)).toEqual(['NO TIER']);
  });

  it('reads valid code that relies on automatic semicolon insertion, and a plain assignment', async () => {
    expect(await read('function f() {\n  g()\n  r = open()\n}\n')).toEqual([
      `${EXPR} raises calls=[g()]`,
      `${EXPR} raises calls=[open()]`,
    ]);
  });

  it('does not read a with statement', async () => {
    expect(await read('function f(o) {\n  with (o) {}\n}\n')).toEqual(['UNREAD with_statement']);
  });
});

describe('typescriptStatements: an arrow METHOD', () => {
  const source = [
    'const ex = (p: number) => p * 2;',
    'const one = () => 1;',
    'const obj = () => ({ a: () => g() });',
    'const blk = () => { return 1; };',
    '',
  ].join('\n');

  it.each([
    ['ex', 'return binary_expression raises'],
    ['one', 'return number'],
    ['obj', 'return parenthesized_expression closures=[arrow_function () => g()]'],
    ['blk', 'return return_statement'],
  ])('reads %s', async (arrow, expected) => {
    expect(await read(source, { arrow })).toEqual([expected]);
  });
});

describe('typescriptStatements: simple statements', () => {
  it('reads expressions, declarations, returns and throws', async () => {
    const lines = await read(
      inF([
        'g(a);',
        'let x;',
        'var y, z = 1;',
        'const { p } = a;',
        'const { q = d() } = a;',
        'let w = h(), v = 2;',
        "const s = [1, 'a'], r = s;",
        'return;',
        'return 1;',
        'return a;',
        "throw new Error('x');",
      ]),
    );
    expect(lines).toEqual([
      `${EXPR} raises calls=[g(a)]`,
      'stmt variable lexical_declaration',
      'stmt variable variable_declaration',
      'stmt variable lexical_declaration raises',
      'stmt variable lexical_declaration raises calls=[d()]',
      'stmt variable lexical_declaration raises calls=[h()]',
      'stmt variable lexical_declaration raises',
      'return return_statement',
      'return return_statement',
      'return return_statement raises',
      "throw throw_statement raises calls=[new Error('x')]",
    ]);
  });

  it('reads labels, labelled and plain jumps, and blocks', async () => {
    const lines = await read(
      inF([
        'L: for (;;) {',
        '  break L;',
        '  continue L;',
        '  break;',
        '  continue;',
        '}',
        'M: { g(); }',
      ]),
    );
    expect(lines).toEqual([
      'label L labeled_statement',
      '  for classic for_statement truth=true',
      '    break L break_statement',
      '    continue L continue_statement',
      '    break break_statement',
      '    continue continue_statement',
      'label M labeled_statement',
      '  block statement_block',
      `    ${EXPR} raises calls=[g()]`,
    ]);
  });
});

describe('typescriptStatements: if', () => {
  it('chains else-if branches through a comment, and keeps an else block as the else part', async () => {
    const lines = await read(
      inF([
        'if (a) g(); else /* c */ if (0) { h(); } else if (b) {} else k();',
        'if (1) {}',
        'if (a) {} else { if (b) {} }',
      ]),
    );
    expect(lines).toEqual([
      'if if_statement raises truth=undefined',
      `  ${EXPR} raises calls=[g()]`,
      'if if_statement truth=false',
      `  ${EXPR} raises calls=[h()]`,
      'if if_statement raises truth=undefined',
      'else',
      `  ${EXPR} raises calls=[k()]`,
      'if if_statement truth=true',
      'if if_statement raises truth=undefined',
      'else',
      '  if if_statement raises truth=undefined',
    ]);
  });

  it('gives each else-if branch its own if_statement as header', async () => {
    const texts = await onTree(
      inF(['if (a) {} else if (0) {} else if (b) {}']),
      'main.ts',
      (root) => {
        const first = typescriptStatements.methodBody(functionBody(root))?.[0];
        if (first === undefined) throw new Error('no statement');
        const shape = typescriptStatements.statement(first);
        if (shape?.kind !== 'if') throw new Error('not an if');
        return shape.branches.map((branch) => branch.header.node.text);
      },
    );
    expect(texts).toEqual([
      'if (a) {} else if (0) {} else if (b) {}',
      'if (0) {} else if (b) {}',
      'if (b) {}',
    ]);
  });
});

describe('typescriptStatements: loops', () => {
  it('reads while, do, classic for and for-in/of/await', async () => {
    const lines = await read(
      inF(
        [
          'while (a) { g(); }',
          'while (true) {}',
          'while (a) g();',
          'do { g(); } while (0);',
          'for (let i = 0; i < n(); i++) {}',
          'for (i = 0, j = 1; ; i++, j++) {}',
          'for (var k = 0; 1; ) {}',
          'for (const q in o) {}',
          'for (q of g()) {}',
          'for await (const q of o) {}',
          'for (const [b, c = d()] of o) {}',
          'for (const q of o) g(q);',
        ],
        'async ',
      ),
    );
    expect(lines).toEqual([
      'while while_statement raises truth=undefined back=false',
      `  ${EXPR} raises calls=[g()]`,
      'while while_statement truth=true back=false',
      'while while_statement raises truth=undefined back=false',
      `  ${EXPR} raises calls=[g()]`,
      'do do_statement truth=false',
      `  ${EXPR} raises calls=[g()]`,
      'for classic for_statement raises calls=[n()] truth=undefined',
      '  init variable lexical_declaration',
      '  update expression update_expression raises',
      'for classic for_statement truth=true',
      '  init expression sequence_expression raises',
      '  update expression sequence_expression raises',
      'for classic for_statement truth=true',
      '  init variable variable_declaration',
      'for in for_in_statement raises',
      'for of for_in_statement raises calls=[g()]',
      'for await for_in_statement raises',
      'for of for_in_statement raises calls=[d()]',
      'for of for_in_statement raises',
      `  ${EXPR} raises calls=[g(q)]`,
    ]);
  });

  it('gives a raising classic init its own raises and calls', async () => {
    expect(await read(inF(['for (let i = s(); ; ) {}']))).toEqual([
      'for classic for_statement truth=true',
      '  init variable lexical_declaration raises calls=[s()]',
    ]);
  });
});

describe('typescriptStatements: switch and try', () => {
  it('reads clauses in order, each body without its test, the default with no parts', async () => {
    const lines = await read(
      inF([
        'switch (a) {',
        '  case g(): x = 2; h();',
        '  default:',
        '  case 3: { k(); }',
        '}',
        'switch (a) {}',
      ]),
    );
    expect(lines).toEqual([
      'switch switch_statement raises',
      '  case switch_case raises calls=[g()]',
      `    ${EXPR} raises`,
      `    ${EXPR} raises calls=[h()]`,
      '  default switch_default',
      '  case switch_case',
      '    block statement_block',
      `      ${EXPR} raises calls=[k()]`,
      'switch switch_statement raises',
    ]);
  });

  it('reads try, a catch-all handler, its parameter, and finally', async () => {
    const lines = await read(
      inF([
        'try { g(); } catch (e) { h(); } finally { k(); }',
        'try {} catch ({ m = d() }) {}',
        'try {} catch {}',
        'try {} finally {}',
        'try {} catch (e: unknown) {}',
      ]),
    );
    expect(lines).toEqual([
      'try try_statement',
      `  ${EXPR} raises calls=[g()]`,
      'catch all catch_clause',
      `  ${EXPR} raises calls=[h()]`,
      'finally finally_clause',
      `  ${EXPR} raises calls=[k()]`,
      'try try_statement',
      'catch all catch_clause raises calls=[d()]',
      'try try_statement',
      'catch all catch_clause',
      'try try_statement',
      'finally finally_clause',
      'try try_statement',
      'catch all catch_clause',
    ]);
  });
});

describe('typescriptStatements: raises (decision 326 Q2, a closed list)', () => {
  it.each([
    ['1;', ''],
    ["'a';", ''],
    ['`t`;', ''],
    ['`t${a}`;', ' raises'],
    ['1n;', ''],
    ['true;', ''],
    ['false;', ''],
    ['null;', ''],
    ['/a/g;', ''],
    ['(1);', ''],
    ['((null));', ''],
    ['(() => g());', ' closures=[arrow_function () => g()]'],
    ['(function () {});', ' closures=[function_expression function () {}]'],
    ['(function* () {});', ' closures=[generator_function function* () {}]'],
    [
      "({ a: 1, 'b': 'x', 3: null, m() {}, get z() { return 1; }, set z(v) {} });",
      ' closures=[method_definition m() {}; method_definition get z() { return 1; }; method_definition set z(v) {}]',
    ],
    ["({ a: { b: [1, 'c'] } });", ''],
    ['({ a });', ' raises'],
    ['({ ...s });', ' raises'],
    ['({ [k]: 1 });', ' raises'],
    [
      '({ [k()]() { g(); } });',
      ' raises calls=[k()] closures=[method_definition [k()]() { g(); }]',
    ],
    ['({ a: b });', ' raises'],
    ["[1, [2, 'x'], () => 0];", ' closures=[arrow_function () => 0]'],
    ['[...a];', ' raises'],
    ['[a];', ' raises'],
    ['undefined;', ' raises'],
    ['NaN;', ' raises'],
    ['Infinity;', ' raises'],
    ['this;', ' raises'],
    ['a.b;', ' raises'],
    ['!0;', ' raises'],
    ['void 0;', ' raises'],
    ['-1;', ' raises'],
    ['typeof 1;', ' raises'],
    ['(1 as number);', ' raises'],
    ['(1 satisfies number);', ' raises'],
    ['a!;', ' raises'],
  ])('%s', async (statement, suffix) => {
    expect(await read(inF([statement]))).toEqual([`${EXPR}${suffix}`]);
  });
});

describe('typescriptStatements: calls, walked as Pass B walks them', () => {
  it('collects CALLs in pre-order, the await as one CALL, and defers closures', async () => {
    const lines = await read(
      inF(
        [
          'g(h(1), () => k(), function () { m(); });',
          'await p(q());',
          'new A(b());',
          'a?.b(c());',
          '(x) => y();',
          'o[f()]();',
          't`a${u()}`;',
        ],
        'async ',
      ),
    );
    expect(lines).toEqual([
      `${EXPR} raises calls=[g(h(1), () => k(), function () { m(); }); h(1)] closures=[arrow_function () => k(); function_expression function () { m(); }]`,
      `${EXPR} raises calls=[await p(q()); q()]`,
      `${EXPR} raises calls=[new A(b()); b()]`,
      `${EXPR} raises calls=[a?.b(c()); c()]`,
      `${EXPR} closures=[arrow_function (x) => y()]`,
      `${EXPR} raises calls=[f()]`,
      `${EXPR} raises calls=[t\`a\${u()}\`; u()]`,
    ]);
  });

  // BMO-175 (decision 345): the awaited call with type arguments is one CALL, the await's; a chain on it
  // is inside the await, each of its calls a CALL over tsc's range, the chain's outermost named call the
  // await's. Each text is the CALL's range (tsc 5.9.3's spans: typescript-calls.test.ts's BMO-175 block).
  it('collects the awaited generic call and the calls of a chain on it, as Pass B walks them', async () => {
    const lines = await read(
      inF(
        [
          'const r = await o.read<Row>(c);',
          'await f<Row>(a).then(c);',
          'const d = await o.read<Row>(c).data;',
          'await m<Row>(a)();',
          'await f()<Row>(a);',
          'await f<Row>(h(a));',
          'await o.sql`q`;',
        ],
        'async ',
      ),
    );
    expect(lines).toEqual([
      'stmt variable lexical_declaration raises calls=[await o.read<Row>(c)]',
      `${EXPR} raises calls=[await f<Row>(a).then(c); f<Row>(a)]`,
      'stmt variable lexical_declaration raises calls=[o.read<Row>(c)]',
      `${EXPR} raises calls=[m<Row>(a)]`,
      `${EXPR} raises calls=[f()]`,
      `${EXPR} raises calls=[await f<Row>(h(a)); h(a)]`,
      `${EXPR} raises calls=[o.sql\`q\`]`,
    ]);
  });
});

// D2 (BMO-185; controller decisions 346d and 346e): a family-1 call (a generic call the grammar binds
// under an operator) is collected as Pass B reads it, through the view: its text is tsc's CALL range
// (typescript-calls.test.ts's family-1 rows). A body holding a family-2 form (typescript-misread.ts's
// M1-M4) has no tier, as decision 327 rules for damage; a misreading outside the body leaves it one.
describe('typescriptStatements: D2', () => {
  it('collects a family-1 call as tsc reads it', async () => {
    const lines = await read(
      inF(['const y = !f<Row>(a).v;', 'a + o.m<Row>(c);', 'await await f<Row>(a);'], 'async '),
    );
    expect(lines).toEqual([
      'stmt variable lexical_declaration raises calls=[f<Row>(a)]',
      `${EXPR} raises calls=[o.m<Row>(c)]`,
      `${EXPR} raises calls=[await f<Row>(a)]`,
    ]);
  });

  it.each([
    ['M1, a tagged template read as comparisons', 'const y = f<Row>`t`;'],
    ['M1, an awaited call after a type assertion', 'const y = <X>await f<Row>(a);'],
    ['M2, a tagged template bound to a new', 'const y = new f<Row>`t`;'],
    ['M3, new new', 'const y = new new C!<Row>(a);'],
    ['M4, `&&` read in type arguments', 'if (a < o.b && c > (o.d)) {}'],
  ])('answers no tier for a body holding %s', async (_what, form) => {
    expect(await read(inF(['g();', form], 'async '))).toEqual(['NO TIER']);
  });

  it('keeps the tier when the misreading lies outside the body', async () => {
    const source = 'const z = f<Row>`t`;\nfunction f(a) {\n  g();\n}\n';
    expect(await read(source)).toEqual([`${EXPR} raises calls=[g()]`]);
  });
});

describe('typescriptStatements: closures (decision 326 Q4), outermost only', () => {
  it('reads class expressions, a nested lambda_named, nested arrows and a class heritage', async () => {
    const lines = await read(
      inF([
        'const C2 = class { m() { return () => 1; } };',
        'const arrow = (p) => g(p);',
        'let w = [() => () => 1, function () {}];',
        'class D extends mix(() => 1) { m() {} }',
      ]),
    );
    expect(lines).toEqual([
      'stmt variable lexical_declaration raises closures=[class_body { m() { return () => 1; } }]',
      'stmt variable lexical_declaration closures=[arrow_function (p) => g(p)]',
      'stmt variable lexical_declaration closures=[arrow_function () => () => 1; function_expression function () {}]',
      'stmt class class_declaration raises closures=[arrow_function () => 1; class_body { m() {} }]',
    ]);
  });

  it('reads closures in a TSX element and calls in its expression containers', async () => {
    const source = 'function f() {\n  return <div onClick={() => g()}>{h()}</div>;\n}\n';
    expect(await read(source, { file: 'main.tsx' })).toEqual([
      'return return_statement raises calls=[h()] closures=[arrow_function () => g()]',
    ]);
  });
});

describe('typescriptStatements: literal truth', () => {
  it.each([
    ['true', '', 'true'],
    ['false', '', 'false'],
    ['0', '', 'false'],
    ['1', '', 'true'],
    ['0.0', '', 'false'],
    ['.0', '', 'false'],
    ['0x0', '', 'false'],
    ['0b0', '', 'false'],
    ['0o0', '', 'false'],
    ['0n', '', 'false'],
    ['0e5', '', 'false'],
    ['1_000', '', 'true'],
    ["''", '', 'false'],
    ["'a'", '', 'true'],
    ['""', '', 'false'],
    ['``', '', 'false'],
    ['`x`', '', 'true'],
    ["'\\n'", '', 'undefined'],
    ['`\\n`', '', 'undefined'],
    ['null', '', 'false'],
    ['/a/', '', 'true'],
    ['((0))', '', 'false'],
    ['undefined', ' raises', 'undefined'],
    ['NaN', ' raises', 'undefined'],
    ['!0', ' raises', 'undefined'],
    ['void 0', ' raises', 'undefined'],
    ['`${a}`', ' raises', 'undefined'],
  ])('if (%s)', async (condition, raises, truth) => {
    expect(await read(inF([`if (${condition}) {}`]))).toEqual([
      `if if_statement${raises} truth=${truth}`,
    ]);
  });
});

/** The CFG of `function f`, each edge as `from -> to kind`, nodes by label or header text. */
async function edgesOf(lines: readonly string[]): Promise<string[]> {
  return onTree(inF(lines), 'main.ts', (root) => {
    const cfg = buildMethodCfg(functionBody(root), typescriptStatements);
    if (cfg === undefined) return ['NO TIER'];
    const name = (index: number): string => {
      const node = cfg.nodes[index];
      if (node === undefined) throw new Error(`no node ${String(index)}`);
      return 'header' in node ? node.header.node.text : node.label;
    };
    return cfg.edges.map((edge) => `${name(edge.from)} -> ${name(edge.to)} ${edge.kind}`);
  });
}

/** A hand-built node: no fields, text `x`, spanning [start, end). */
function fakeNode(
  type: string,
  children: readonly SyntaxNode[] = [],
  span: readonly [number, number] = [0, 1],
  hasError?: boolean,
): SyntaxNode {
  return {
    type,
    startIndex: span[0],
    endIndex: span[1],
    startPosition: { row: 0, column: span[0] },
    endPosition: { row: 0, column: span[1] },
    namedChildren: children,
    childForFieldName: () => null,
    text: 'x',
    ...(hasError === undefined ? {} : { hasError }),
  };
}

/** Every header call of `nodes`, shapes walked in source order. */
function headerCalls(nodes: readonly SyntaxNode[], out: SyntaxNode[]): void {
  for (const node of nodes) {
    const shape = typescriptStatements.statement(node);
    if (shape === undefined) continue;
    switch (shape.kind) {
      case 'if':
        for (const branch of shape.branches) {
          out.push(...branch.header.calls);
          headerCalls(branch.body, out);
        }
        headerCalls(shape.orelse, out);
        break;
      case 'while':
        out.push(...shape.header.calls);
        headerCalls(shape.body, out);
        break;
      case 'for':
        out.push(...(shape.init?.header.calls ?? []), ...shape.header.calls);
        out.push(...(shape.update?.header.calls ?? []));
        headerCalls(shape.body, out);
        break;
      case 'do':
        headerCalls(shape.body, out);
        out.push(...shape.header.calls);
        break;
      case 'switch':
        out.push(...shape.header.calls);
        for (const clause of shape.clauses) {
          out.push(...clause.header.calls);
          headerCalls(clause.body, out);
        }
        break;
      case 'labeled':
        headerCalls([shape.body], out);
        break;
      case 'block':
        headerCalls(shape.body, out);
        break;
      case 'try':
        headerCalls(shape.body, out);
        for (const handler of shape.handlers) {
          out.push(...handler.header.calls);
          headerCalls(handler.body, out);
        }
        if (shape.final !== undefined) {
          out.push(...shape.final.header.calls);
          headerCalls(shape.final.body, out);
        }
        break;
      case 'match':
      case 'with':
        throw new Error(`no ${shape.kind} in TypeScript`);
      default:
        out.push(...shape.header.calls);
    }
  }
}

// Round two (decision 326b): each block closes a gap a test reviewer named (S8 T1-T18).
describe('round two: calls, raises and truth the first round left open', () => {
  it('collects calls in if, else-if, while and do conditions and a switch discriminant (T1, T2)', async () => {
    const lines = await read(
      inF([
        'if (g()) {} else if (h()) {}',
        'while (g()) {}',
        'do {} while (g());',
        'switch (g()) {}',
        'do {} while (a);',
      ]),
    );
    expect(lines).toEqual([
      'if if_statement raises calls=[g()] truth=undefined',
      'if if_statement raises calls=[h()] truth=undefined',
      'while while_statement raises calls=[g()] truth=undefined back=false',
      'do do_statement raises calls=[g()] truth=undefined',
      'switch switch_statement raises calls=[g()]',
      'do do_statement raises truth=undefined',
    ]);
  });

  it('raises for a destructuring whose value does not raise (T3)', async () => {
    expect(await read(inF(['const [m] = [1];', 'let { n } = { n: 1 };']))).toEqual([
      'stmt variable lexical_declaration raises',
      'stmt variable lexical_declaration raises',
    ]);
  });

  it.each([
    ['0x10', 'true'],
    ['0xe', 'true'],
    ['0b10', 'true'],
    ['0o7', 'true'],
    ['0x1n', 'true'],
    ["'a\\n'", 'true'],
  ])('if (%s) is a literal truth (T4, T11)', async (condition, truth) => {
    expect(await read(inF([`if (${condition}) {}`]))).toEqual([`if if_statement truth=${truth}`]);
  });

  it('gives a classic for with a literal false test truth false (T4)', async () => {
    expect(await read(inF(['for (; 0; ) {}']))).toEqual(['for classic for_statement truth=false']);
  });

  it('keeps a final else statement after a comment (T5)', async () => {
    expect(await read(inF(['if (a) {} else /* c */ k();']))).toEqual([
      'if if_statement raises truth=undefined',
      'else',
      `  ${EXPR} raises calls=[k()]`,
    ]);
  });

  it('skips comments in a switch and filters a clause body (T6)', async () => {
    const lines = await read(
      inF([
        'switch (a) {',
        '  // c',
        '  case /* d */ 1: // e',
        '    g();',
        '  // falls through',
        '  default: /* x */',
        '    function q() {}',
        '    h();',
        '}',
      ]),
    );
    expect(lines).toEqual([
      'switch switch_statement raises',
      '  case switch_case',
      `    ${EXPR} raises calls=[g()]`,
      '  default switch_default',
      `    ${EXPR} raises calls=[h()]`,
    ]);
  });

  it('collects calls in an expression-bodied arrow (T7)', async () => {
    expect(await read('const c = () => g(h());\n', { arrow: 'c' })).toEqual([
      'return call_expression raises calls=[g(h()); h()]',
    ]);
  });

  // The computed name `[k()]` runs with the statement, where the class stands (ECMA-262 15.7.14): sprint 13P.
  it("collects a class's computed names, no other call under it, and reads decorator closures (T8)", async () => {
    const lines = await read(
      inF([
        'const C = class extends g() { [k()]() {} x = m(); static { n(); } };',
        '@dec(() => 1) class K extends h() { x = g(); }',
      ]),
    );
    expect(lines).toEqual([
      'stmt variable lexical_declaration raises calls=[k()] closures=[class_body { [k()]() {} x = m(); static { n(); } }]',
      'stmt class class_declaration raises closures=[arrow_function () => 1; class_body { x = g(); }]',
    ]);
  });

  it("collects a declared class's computed names on the class (loop 13, sprint 13P)", async () => {
    expect(await read(inF(['class K { [k()]() { g(); } static [m()] = g(); }']))).toEqual([
      'stmt class class_declaration raises calls=[k(); m()] closures=[class_body { [k()]() { g(); } static [m()] = g(); }]',
    ]);
  });

  it('keeps a classic update call on the update (T9)', async () => {
    expect(await read(inF(['for (; c(); step()) {}']))).toEqual([
      'for classic for_statement raises calls=[c()] truth=undefined',
      '  update expression call_expression raises calls=[step()]',
    ]);
  });

  it('collects no call from an enum (T11)', async () => {
    expect(await read(inF(['enum E { A = g() }']))).toEqual(['stmt enum enum_declaration raises']);
  });

  it.each([
    ['((x = g()) => 1);', ' closures=[arrow_function (x = g()) => 1]'],
    ['({ m(x = g()) {} });', ' closures=[method_definition m(x = g()) {}]'],
    ['({ [k()]: 1 });', ' raises calls=[k()]'],
    ['({ /* c */ a: 1 });', ''],
    ['[1, /* c */ 2];', ''],
  ])('%s (T12, T16, C2)', async (statement, suffix) => {
    expect(await read(inF([statement]))).toEqual([`${EXPR}${suffix}`]);
  });

  it('answers no tier for using in a classic for init (T13)', async () => {
    expect(await read('function f() {\n  for (using z = open(); ;) {}\n}\n')).toEqual(['NO TIER']);
  });
});

describe('round two: closures come from header parts only (T14)', () => {
  it('lists a compound header part closures, never its body ones', async () => {
    const lines = await read(
      inF([
        'if (xs.some((x) => x)) { const k = () => 1; }',
        'try { (() => 1); } catch (e) {}',
        'try {} catch ({ m = () => 1 }) {}',
        'while (ok(() => 1)) {}',
        'for (const q of xs.map((y) => y)) {}',
        'throw wrap(() => 1);',
      ]),
    );
    expect(lines).toEqual([
      'if if_statement raises calls=[xs.some((x) => x)] closures=[arrow_function (x) => x] truth=undefined',
      '  stmt variable lexical_declaration closures=[arrow_function () => 1]',
      'try try_statement',
      `  ${EXPR} closures=[arrow_function () => 1]`,
      'catch all catch_clause',
      'try try_statement',
      'catch all catch_clause raises closures=[arrow_function () => 1]',
      'while while_statement raises calls=[ok(() => 1)] closures=[arrow_function () => 1] truth=undefined back=false',
      'for of for_in_statement raises calls=[xs.map((y) => y)] closures=[arrow_function (y) => y]',
      'throw throw_statement raises calls=[wrap(() => 1)] closures=[arrow_function () => 1]',
    ]);
  });
});

describe('round two: lists, labels and overloads (T15, T18, decision 326b C4)', () => {
  it('filters try, catch, finally, do and labelled-loop bodies', async () => {
    const lines = await read(
      inF([
        'try { // c',
        '  function p() {} g(); } catch { ; h(); } finally { function q() {} k(); }',
        'do { ; g(); } while (0);',
        'L: for (;;) { function r() {} break L; }',
      ]),
    );
    expect(lines).toEqual([
      'try try_statement',
      `  ${EXPR} raises calls=[g()]`,
      'catch all catch_clause',
      `  ${EXPR} raises calls=[h()]`,
      'finally finally_clause',
      `  ${EXPR} raises calls=[k()]`,
      'do do_statement truth=false',
      `  ${EXPR} raises calls=[g()]`,
      'label L labeled_statement',
      '  for classic for_statement truth=true',
      '    break L break_statement',
    ]);
  });

  it('drops an overload signature, and reads a labelled empty statement as an empty block', async () => {
    const lines = await read(
      inF(['function g(): void;', 'function g() {}', 'g();', 'L: ;', 'M: {}', 'h();']),
    );
    expect(lines).toEqual([
      `${EXPR} raises calls=[g()]`,
      'block labeled_statement',
      'label M labeled_statement',
      '  block statement_block',
      `${EXPR} raises calls=[h()]`,
    ]);
  });

  it.each([['L: ;'], ['L: {}']])(
    '%s between two statements leaves the CFG as if absent',
    async (labeled) => {
      expect(await edgesOf(['g();', labeled, 'h();'])).toEqual(await edgesOf(['g();', 'h();']));
    },
  );
});

describe('round two: the ERROR and zero-width walk whatever the flag (T10)', () => {
  it('answers no tier for an ERROR under a body with no flag', () => {
    const body = fakeNode('statement_block', [
      fakeNode('expression_statement', [fakeNode('ERROR')]),
    ]);
    expect(typescriptStatements.methodBody(body)).toBeUndefined();
  });

  it('answers no tier for a zero-width named node under a body whose flag is false', () => {
    const body = fakeNode(
      'statement_block',
      [fakeNode('expression_statement', [fakeNode('identifier', [], [1, 1])])],
      [0, 2],
      false,
    );
    expect(typescriptStatements.methodBody(body)).toBeUndefined();
  });

  it('reads an empty body with no flag as an empty list', () => {
    expect(typescriptStatements.methodBody(fakeNode('statement_block', [], [0, 2]))).toEqual([]);
  });
});

describe('round two: calls against Pass B (T17)', () => {
  it('every header call is one Pass B CALL; the rest are deferred in closures', async () => {
    const source = [
      'async function f(a) {',
      '  g1(() => d1());',
      '  const v = h1(function () { d2(); });',
      '  if (h2()) { h3(); } else if (h4()) {}',
      '  while (h5()) { break; }',
      '  do { h6(); } while (h7());',
      '  for (let i = h8(); h9(); h10()) {}',
      '  for (const q of h11()) {}',
      '  switch (h12()) { case h13(): h14(); default: }',
      '  try { await h15(); } catch ({ m = h16() }) {} finally { h17(); }',
      '  L: { h18(); }',
      '  const o = { [h19()]: 1, m(x = d3()) { d4(); } };',
      '  const C = class extends n1() { x = n2(); };',
      '  class K extends n3() {}',
      '  let w = [(p = d5()) => d6()];',
      '  throw new E1(h20());',
      '}',
      '',
    ].join('\n');
    const { callTexts, passB } = await onTree(source, 'main.ts', (root) => {
      const calls: SyntaxNode[] = [];
      headerCalls(typescriptStatements.methodBody(functionBody(root)) ?? [], calls);
      const outcome = createExtractor().extract({
        path: wsPath('main.ts'),
        grammarId: 'typescript',
        root,
        revision_id: '5d'.repeat(32),
        lineCount: 18,
      });
      if (outcome.kind !== 'ok') throw new Error(outcome.kind);
      const rows = source.split('\n');
      const textOf = (r: { startRow: number; startColumn: number; endColumn: number }) =>
        (rows[r.startRow] ?? '').slice(r.startColumn, r.endColumn);
      return {
        callTexts: calls.map((call) => call.text),
        passB: outcome.file.nodes.filter((n) => n.label === 'CALL').map((n) => textOf(n.range)),
      };
    });
    expect(new Set(callTexts).size).toBe(callTexts.length);
    expect(callTexts.filter((text) => !passB.includes(text))).toEqual([]);
    expect(passB.filter((text) => !callTexts.includes(text)).toSorted()).toEqual([
      'd1()',
      'd2()',
      'd3()',
      'd4()',
      'd5()',
      'd6()',
    ]);
    expect(callTexts.length).toBe(22);
  });
});

// Post-implementation sabotage gaps (decision C15): each closes a surviving mutant of L6.2a's reader.
// The expected values come from the contract, not from the implementation.
describe('sabotage gaps (post-implementation)', () => {
  // Survivor #15: an array-pattern catch parameter destructures (iterates), so it raises.
  it('raises for an array-pattern catch parameter', async () => {
    expect(await read(inF(['try {} catch ([m]) {}']))).toEqual([
      'try try_statement',
      'catch all catch_clause raises',
    ]);
  });

  // Survivor #19: only an expression body methodBody gave reads as a return; any other expression
  // node is a type the statement list does not name, so statement() answers undefined.
  it('answers undefined for an expression node methodBody did not give', async () => {
    const shape = await onTree(inF(['g();']), 'main.ts', (root) =>
      typescriptStatements.statement(find(root, (n) => n.type === 'call_expression')),
    );
    expect(shape).toBeUndefined();
  });
});

// BMO-221 (decisions 366, 367, 376): non-literal import() is a header call (awaited over the await
// expression); literal import() is no call, while a call inside its options argument is.
describe('typescriptStatements: dynamic import() (BMO-221)', () => {
  it('collects non-literal await import(p) and calls in literal import() attributes, never literal import() itself', async () => {
    const lines = await read(
      inF(
        ['await import(a);', 'g();', "import('./b');", "import('./c', { with: k() });"],
        'async ',
      ),
    );
    expect(lines).toEqual([
      `${EXPR} raises calls=[await import(a)]`,
      `${EXPR} raises calls=[g()]`,
      `${EXPR} raises`,
      `${EXPR} raises calls=[k()]`,
    ]);
  });
});
